import { createEngine } from './audio/create.ts';
import { keyLabel, detectKey } from './chords/key.ts';
import { chordsFromFrames } from './chords/match.ts';
import { ChordTracker } from './chords/track-chords.ts';
import type { Chord, ChordFrames, Key } from './chords/types.ts';
import { DEFAULT_GRAIN_MS, MAX_RATE, type Engine, type EngineState } from './audio/engine.ts';
import { mixToMono } from './dsp/buffer.ts';
import { Analyzer, type Reading } from './dsp/analysis.ts';
import { heardReference, NO_TRANSPOSE, transposeCents, transposeFactor } from './dsp/transpose.ts';
import { mountFileDrop } from './file-drop.ts';
import { hasModifier, isTextEntry, ownsSpace } from './keys.ts';
import { setText } from './format.ts';
import { segmentNotes } from './notes/segment.ts';
import { NoteTracker } from './notes/track-notes.ts';
import type { Note } from './notes/types.ts';
import { mountPitchPanel } from './pitch-panel.ts';
import { mountSeparatePanel } from './separate-panel.ts';
import { createSeparator } from './separate/separate.ts';
import { hasNotes, TrackSet } from './separate/tracks.ts';
import type { Separator } from './separate/types.ts';
import { loadZip, type ZipSession, type ZipTrack } from './stems/load-zip.ts';
import { baseName, zipName } from './stems/session.ts';
import { exportStems, pcmStem, type PcmStem } from './stems/stem-export.ts';
import { isZip } from './stems/zip.ts';
import { analyzeTempo } from './tempo/analyze.ts';
import { beatEvents } from './tempo/grid.ts';
import type { Grid } from './tempo/types.ts';
import { mountTempoPanel } from './tempo-panel.ts';
import { TempoStore } from './tempo-state.ts';
import { mountTransport } from './transport.ts';
import { mountSpectrumPanel } from './spectrum-panel.ts';
import { PeakPyramid } from './waveform/peaks.ts';
import { mountWaveform, type Lane } from './waveform-view.ts';

/**
 * One track: its stem role (null for the Mix and for zip tracks that match no stem), its mono mixdown and peaks, and, if it
 * gets note bars, a tracker over its own mono (independent of mute and solo) with the notes segmented from it on `grid`.
 */
interface Layer {
  stem: string | null;
  mono: Float32Array;
  pyramid: PeakPyramid;
  noted: boolean;
  tracker: NoteTracker | null;
  notes: Note[];
  grid: Grid | null; // the grid `notes` was segmented on, null when hidden
}

const IDLE: EngineState = {
  loaded: false,
  fileName: null,
  duration: 0,
  sampleRate: 44100,
  playing: false,
  rate: MAX_RATE,
  loop: null,
  grainActive: false,
  grainCenter: 0,
  grainMs: DEFAULT_GRAIN_MS,
  scrubMode: 'grain',
  grainCycle: null,
  transpose: NO_TRANSPOSE,
};

const HARMONY_STEMS = ['bass', 'other', 'guitar', 'piano']; // the roles the chord lane reads from tracks (never drums or vocals)
const isHarmony = (l: Layer) => !!l.stem && HARMONY_STEMS.includes(l.stem);
const AUDIBLE_MS = 80; // mute/solo toggles settle this long before the analysis follows

// DEV only: browser tests set `window.__bandsawFakeSeparator` (true, 'unsupported' or 'error') to get a fast fake
// (separate/fake.ts) instead of the model.
const fake = import.meta.env.DEV ? (window as unknown as { __bandsawFakeSeparator?: true | 'unsupported' | 'error' }).__bandsawFakeSeparator : undefined;
const separator: Promise<Separator> = fake
  ? import('./separate/fake.ts').then((m) => m.createFakeSeparator(fake === true ? 'ok' : fake))
  : Promise.resolve(createSeparator());

export function mountBandsaw(root: HTMLElement): void {
  const q = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const header = q('header');
  const fileLabel = q('.file');
  const openButton = q<HTMLButtonElement>('[data-open]');
  const downloadButton = q<HTMLButtonElement>('[data-download-stems]');
  const view = q('[data-view]');
  const empty = q('[data-empty]');
  const status = q('[data-status]');

  let engine: Engine | null = null;
  let es = IDLE;
  // One layer per track (just the file's mix before separation). `lanes` is what the waveform draws; `trackSet`
  // (mute/solo, null before separation) decides what is heard.
  let layers: Layer[] = [];
  let lanes: Lane[] = [];
  let trackSet: TrackSet | null = null;
  let heard = ''; // the audibility `audio.mono` was built for
  let audibleTimer = 0;
  let analyzer: Analyzer | null = null;
  let a4 = 440;
  let error: string | null = null;
  let loading = false;
  let loadText = 'Decoding…';
  let loadId = 0;
  let token = 0;
  let pending: File | null = null; // dropped before the engine finished starting
  // What "Download stems" saves: the loaded file (null when unavailable, e.g. a summed zip Mix), the name the zip is
  // based on, and the stems quantized at separation (the arrays are the engine's after that). Null: nothing to download.
  let source: { original: File | null; name: string } | null = null;
  let exportable: { original: File | null; base: string; stems: PcmStem[] } | null = null;
  let separable = false; // the loaded file can still be separated (not a zip, not separated yet)
  let exporting: AbortController | null = null;
  let wave: { id: number; destroy: () => void } | null = null;
  let errorBox: HTMLElement | null = null;
  const tempo = new TempoStore(analyzeTempo);
  // `audio.mono` is what is heard (the scrub, readout and spectrum follow it). Note bars: each noted layer's tracker
  // starts once tempo is on with notes on (the grid may still be on its way) and lives until the next file loads or
  // separation; the strips show once there is a grid.
  let audio: { mono: Float32Array; sampleRate: number; duration: number } | null = null;
  const tracking = () => !!audio && tempo.state.mode !== 'off' && tempo.state.notes;
  const stripsShown = () => tracking() && !!tempo.grid;
  const disposeTrackers = () => layers.forEach((l) => l.tracker?.dispose());
  // Chord lane: one tracker computes the frames of the mix (harmony = the mix, its bass = the mix's low band) and, after
  // separation, of the stem sum (bass + other + guitar + piano, with the Bass stem for the bass note). Mute, solo and volume
  // never reach it. The frames keep showing until the replacements arrive; grid changes only rerun `chordsFromFrames`.
  let chordTracker: ChordTracker | null = null;
  let chordFrames: ChordFrames | null = null;
  let chordKey: Key | null = null;
  let chordsFor: 'mix' | 'stems' | null = null; // the source of `chordFrames`
  let chordSource: 'mix' | 'stems' = 'mix'; // the source wanted
  let chordGrid: Grid | null = null; // the grid `chordLane` was assigned on, null while hidden
  let chordLane: { chords: Chord[]; key: Key | null } = { chords: [], key: null };
  const chordsWanted = () => !!audio && tempo.state.mode !== 'off' && tempo.state.chords;
  const snap = tempo.snap.bind(tempo);
  // A new loop end snaps to the grid without reaching or crossing the other end; a playhead already past the
  // other end keeps the engine's crossing rule (the other end moves to the track edge).
  const snapPoint = (which: 'a' | 'b', t: number) => {
    const { a, b } = es.loop ?? { a: 0, b: es.duration };
    return which === 'a' ? snap(t, t < b ? { before: b } : {}) : snap(t, t > a ? { after: a } : {});
  };

  // Labels name the audio's frequencies against the heard reference (A4 shifted by transpose); analysis is never rerun.
  const labelReference = () => heardReference(a4, es.transpose);
  const showPitch = mountPitchPanel(q('.pitch'));
  const spectrum = mountSpectrumPanel(q('.spectrum'), labelReference);
  const showReading = (reading: Reading | null) => {
    showPitch(reading, transposeFactor(es.transpose));
    spectrum.show(reading);
  };
  const updateTransport = mountTransport(q('.transport'), () => engine, { get: () => a4, set: (hz) => (a4 = hz) }, snapPoint);
  const keyReadout = q('[data-key]');
  const showBarBeat = mountTempoPanel(q('[data-tempo]'), tempo, () => engine, q('[data-barbeat]'));
  mountFileDrop(root, openButton, q<HTMLInputElement>('[data-file-input]'), openFile);
  const separate = mountSeparatePanel(q('[data-separate]'), q<HTMLButtonElement>('[data-separate-open]'), separator, {
    onresult: ({ stems }) => {
      const base = baseName(source?.name ?? '');
      const sampleRate = engine?.state.sampleRate ?? 0;
      const pcm = stems.map((s) => pcmStem(s.name, s.channels, sampleRate)); // before applyTracks hands the arrays to the engine
      const label = (name: string) => name[0].toUpperCase() + name.slice(1);
      void applyTracks(stems.map((s) => ({ label: label(s.name), stem: s.name, channels: s.channels }))).then((ok) => {
        if (ok) separable = false;
        if (ok && source) {
          exporting?.abort(); // a download in progress holds the previous stems
          exportable = { original: source.original, base, stems: pcm };
        }
        render();
      });
    },
    onerror: (message) => {
      error = message;
      render();
    },
  });

  // "Download stems": encodes the separated stems when clicked (the button counts them off) and saves them with the original
  // as a zip. Loading another file cancels it.
  downloadButton.addEventListener('click', async () => {
    if (!exportable || exporting) return;
    const { original, base, stems } = exportable;
    const run = (exporting = new AbortController());
    downloadButton.disabled = true;
    setText(downloadButton, `Preparing stems… 0/${stems.length}`);
    try {
      const blob = await exportStems(original, base, stems, (done, total) => setText(downloadButton, `Preparing stems… ${done}/${total}`), run.signal);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = zipName(base);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    } catch (err) {
      if (!run.signal.aborted) {
        error = `Couldn’t prepare the stems: ${err instanceof Error ? err.message : err}`;
        render();
      }
    } finally {
      if (exporting === run) exporting = null;
      downloadButton.disabled = false;
      setText(downloadButton, 'Download stems');
    }
  });

  // The key readout follows transpose (render runs on engine state changes) and is hidden with the lane.
  function showKey() {
    keyReadout.hidden = !(chordGrid && chordKey);
    if (chordGrid && chordKey) setText(keyReadout, `Key: ${keyLabel(chordKey, transposeCents(es.transpose))}`);
  }

  function render() {
    setText(fileLabel, loading ? loadText : (es.fileName ?? 'No file loaded'));
    downloadButton.hidden = !exportable;
    fileLabel.classList.toggle('dim', !es.fileName);
    openButton.disabled = !engine || loading;
    updateTransport(es);
    showKey();

    const ready = engine && es.loaded && lanes.length && analyzer ? { engine } : null;
    if (ready && wave?.id !== loadId) {
      wave?.destroy();
      const options = {
        ...ready,
        lanes: () => lanes,
        analyzer: () => analyzer!,
        ontoggle: toggleTrack,
        onvolume: setVolume,
        state: () => es,
        a4: labelReference,
        grid: () => tempo.grid,
        chords: () => (chordGrid ? chordLane : null),
        snap,
        onreading: showReading,
        ontime: showBarBeat,
        onview: (t0: number, t1: number, playhead: number) => tracking() && layers.forEach((l) => l.tracker?.focus(t0, t1, playhead)),
      };
      wave = { id: loadId, destroy: mountWaveform(view, options) };
    } else if (!ready && wave) {
      wave.destroy();
      wave = null;
    }
    empty.hidden = !!ready;
    setText(status, loading ? loadText : !engine && !error ? 'Starting audio engine…' : 'Drop an audio file anywhere');

    if (error && !errorBox) {
      errorBox = document.createElement('div');
      errorBox.className = 'error';
      errorBox.setAttribute('role', 'alert');
      const dismiss = document.createElement('button');
      dismiss.type = 'button';
      dismiss.textContent = 'Dismiss';
      dismiss.addEventListener('click', () => {
        error = null;
        render();
      });
      errorBox.append(document.createElement('span'), dismiss);
      header.after(errorBox);
    } else if (!error && errorBox) {
      errorBox.remove();
      errorBox = null;
    }
    if (error && errorBox) setText(errorBox.firstElementChild!, error);
  }

  async function openFile(file: File) {
    if (!engine) {
      pending = file;
      return;
    }
    const mine = ++token;
    engine.cancelLoad(); // an earlier file still decoding must not land while this one unzips
    const kept = { exportable, separable }; // restored if this file fails before replacing the current one
    let installed = false;
    loading = true;
    loadText = 'Decoding…';
    error = null;
    exporting?.abort();
    exportable = null;
    separate.load(null);
    render();
    try {
      let zip: ZipSession | null = null;
      let opened = file;
      if (await isZip(file)) {
        const loaded = await loadZip(file, (data) => engine!.decode(data), (done, total) => {
          if (mine !== token) return;
          loadText = `Decoding ${done}/${total}…`;
          render();
        });
        if (mine !== token) return;
        if ('single' in loaded) opened = loaded.single;
        else zip = loaded;
      }
      if (zip) await engine.loadBuffer(zip.mix, file.name);
      else await engine.load(opened);
      if (mine !== token) return;
      installed = true;
      const mono = engine.mono;
      if (!mono) throw new Error('Decoded audio is unavailable.');
      clearTimeout(audibleTimer);
      trackSet = null;
      heard = '';
      disposeTrackers();
      chordTracker?.dispose();
      chordTracker = null;
      [chordFrames, chordKey, chordsFor, chordSource, chordGrid] = [null, null, null, 'mix', null];
      layers = [{ stem: null, mono, pyramid: new PeakPyramid(mono), noted: true, tracker: null, notes: [], grid: null }];
      lanes = layers.map((l) => ({ name: 'Mix', pyramid: l.pyramid, muted: false, soloed: false, db: 0, audible: true, notes: null }));
      analyzer = new Analyzer(mono, engine.state.sampleRate);
      spectrum.load(mono, engine.state.sampleRate);
      audio = { mono, sampleRate: engine.state.sampleRate, duration: engine.state.duration };
      tempo.load(mono, engine.state.sampleRate, engine.state.duration);
      source = zip ? { original: zip.mixFile, name: zip.mixName } : { original: opened, name: opened.name };
      syncNotes();
      syncChords();
      showReading(null);
      loadId++;
      separable = !zip;
      separate.load(engine.buffer, { offer: separable });
      if (zip?.tracks.length) await applyTracks(zip.tracks);
      if (zip?.skipped.length && mine === token && !error) error = skippedMessage(zip.skipped);
    } catch (err) {
      if (mine === token) {
        error = err instanceof Error ? err.message : String(err);
        if (!installed) ({ exportable, separable } = kept); // the previous file, if any, stays loaded with its stems
        separate.load(engine.buffer, { offer: installed || separable });
      }
    } finally {
      if (mine === token) loading = false;
      render();
    }
  }

  const skippedMessage = (names: string[]) => `Skipped ${names.length} ${names.length === 1 ? 'file' : 'files'} that couldn’t be decoded: ${names.join(', ')}`;

  // Tracks (from separation or a zip): the Mix and each track is a lane with mute, solo and volume. Playback gains follow at
  // once; the analysis (readout, spectrum, Cycle finder) is rebuilt for what is heard once toggling settles. Note bars are
  // per track (not the Mix, nor the drums) and don't depend on mute and solo. The tracks are as long as the loaded file; their
  // arrays are the engine's afterwards. Resolves false when the load was replaced or playback failed.
  async function applyTracks(tracks: ZipTrack[]): Promise<boolean> {
    const mine = token;
    const buffer = engine?.buffer;
    if (!engine || !buffer || !layers.length) return false;
    const trackLayers = tracks.map(({ stem, channels }): Layer => {
      const mono = mixToMono({ numberOfChannels: channels.length, length: channels[0].length, getChannelData: (c) => channels[c] });
      return { stem, mono, pyramid: new PeakPyramid(mono), noted: hasNotes(stem), tracker: null, notes: [], grid: null };
    });
    const set = TrackSet.separated(tracks.map((t) => t.label));
    const mix = Array.from({ length: Math.min(buffer.numberOfChannels, 2) }, (_, c) => buffer.getChannelData(c).slice());
    try {
      await engine.setTracks([mix, ...tracks.map((t) => t.channels)], set.gains()); // the tracks' arrays are detached now
    } catch (err) {
      if (mine === token) {
        error = `Couldn’t play the tracks: ${err instanceof Error ? err.message : err}`;
        render();
      }
      return false;
    }
    if (mine !== token) return false;
    trackSet = set;
    disposeTrackers();
    layers = [{ ...layers[0], noted: false, tracker: null, notes: [], grid: null }, ...trackLayers];
    lanes = layers.map((l, i) => ({ name: set.names[i], pyramid: l.pyramid, muted: false, soloed: false, db: 0, audible: true, notes: null }));
    syncLanes();
    syncNotes();
    chordTracker?.dispose();
    chordTracker = null;
    chordSource = trackLayers.some(isHarmony) ? 'stems' : 'mix';
    syncChords();
    followAudible();
    return true;
  }

  function syncLanes() {
    const audible = trackSet?.audible();
    lanes.forEach((lane, i) => {
      lane.muted = trackSet?.muted[i] ?? false;
      lane.soloed = trackSet?.soloed[i] ?? false;
      lane.db = trackSet?.volumes[i] ?? 0;
      lane.audible = audible?.[i] ?? true;
    });
  }

  function toggleTrack(kind: 'mute' | 'solo', index: number) {
    if (kind === 'mute') changeTracks((set) => set.toggleMute(index));
    else changeTracks((set) => set.toggleSolo(index));
  }

  function setVolume(index: number, db: number) {
    changeTracks((set) => set.setVolume(index, db));
  }

  function changeTracks(change: (set: TrackSet) => void) {
    if (!engine || !trackSet) return;
    change(trackSet);
    engine.setTrackGains(trackSet.gains());
    syncLanes();
    clearTimeout(audibleTimer);
    audibleTimer = window.setTimeout(followAudible, AUDIBLE_MS);
  }

  /** Points scrub, Cycle, readout and spectrum at the mono mixdown of the audible tracks, weighted by volume. The tempo grid stays on the mix. */
  function followAudible() {
    clearTimeout(audibleTimer);
    const key = trackSet?.gains().join() ?? '';
    if (!engine || !audio || !trackSet || key === heard) return;
    heard = key;
    const mono = trackSet.audibleMono(layers.map((l) => l.mono));
    audio.mono = mono;
    analyzer = new Analyzer(mono, audio.sampleRate);
    spectrum.load(mono, audio.sampleRate);
    engine.setAudibleMono(mono);
  }

  window.addEventListener('keydown', (e) => {
    if (!engine || isTextEntry(e.target) || hasModifier(e)) return;
    const key = e.key.toLowerCase();
    if (key === ' ' && ownsSpace(e.target)) return;
    if (key === ' ') e.preventDefault(); // don't also activate a clicked button or move a slider
    if (e.repeat || !es.loaded) return;
    if (key === ' ') engine.togglePlay();
    else if (key === '[') engine.setLoopPoint('a', snapPoint('a', engine.position));
    else if (key === ']') engine.setLoopPoint('b', snapPoint('b', engine.position));
    else if (key === 't') tempo.tap(engine.position, performance.now());
    else if (key === 'l') engine.toggleLoop();
    else if (key === 'escape') engine.clearLoop();
  });
  // The metronome follows the current grid; replacing its source resyncs it, so only do that when the grid changes.
  let clickGrid: Grid | null = null;
  function syncClick() {
    if (!engine) return;
    const { on, level } = tempo.state.click;
    const grid = on ? tempo.grid : null;
    if (grid !== clickGrid) engine.setMetronome(grid && ((t0, t1) => beatEvents(grid, t0, t1)));
    clickGrid = grid;
    engine.setMetronomeLevel(level);
  }
  tempo.subscribe(syncClick);

  // Re-segments a noted layer when its tracker updates (`updated`), the grid changes, or the strips are shown again; A4
  // only relabels. Each lane's strip shows its layer's notes, or nothing (null) while hidden or for an unnoted layer.
  function syncNotes(updated?: Layer) {
    const shown = stripsShown();
    const grid = shown ? tempo.grid : null;
    layers.forEach((layer, i) => {
      if (layer.noted) {
        if (tracking() && !layer.tracker && audio) {
          layer.tracker = new NoteTracker(layer.mono, audio.sampleRate, audio.duration);
          layer.tracker.onupdate = () => syncNotes(layer);
        }
        if (grid !== layer.grid || layer === updated) {
          layer.grid = grid;
          layer.notes = grid && layer.tracker ? segmentNotes(layer.tracker.track, grid) : [];
        }
      }
      lanes[i].notes = layer.noted && shown ? layer.notes : null;
    });
  }
  tempo.subscribe(() => syncNotes());

  /** Starts the frames for the wanted source (own copies: the tracker takes its arrays). */
  function startChords() {
    if (!audio) return;
    const source = chordSource;
    const stems = source === 'stems' ? layers.filter(isHarmony) : [];
    const harmony = stems.length ? new Float32Array(stems[0].mono.length) : layers[0].mono.slice();
    for (const { mono } of stems) for (let i = 0; i < harmony.length; i++) harmony[i] += mono[i];
    const bass = layers.find((l) => l.stem === 'bass')?.mono.slice() ?? null;
    const tracker = (chordTracker = new ChordTracker(harmony, source === 'stems' ? bass : null, audio.sampleRate));
    tracker.onframes = (frames) => {
      chordTracker = null;
      [chordFrames, chordsFor, chordGrid] = [frames, source, null];
      chordKey = detectKey(frames);
      syncChords();
    };
  }

  // Starts the tracker once tempo is on with chords on (the grid may still be on its way), and assigns chords to the grid
  // whenever it changes or new frames arrive. The lane shows (empty at first) once there is a grid, so the layout doesn't jump
  // when the frames arrive.
  function syncChords() {
    if (chordsWanted() && !chordTracker && chordsFor !== chordSource) startChords();
    const grid = chordsWanted() ? tempo.grid : null;
    if (grid !== chordGrid) {
      chordGrid = grid;
      if (grid) chordLane = { chords: chordFrames ? chordsFromFrames(chordFrames, grid) : [], key: chordKey };
    }
    showKey();
  }
  tempo.subscribe(syncChords);

  // Buttons keep focus where it was (they prevent mousedown so Space doesn't re-click them), so a pointerdown anywhere
  // else first releases a focused field (committing its value) or a keyboard-focused button/select; either would
  // otherwise keep Space, and a field the shortcuts too.
  window.addEventListener(
    'pointerdown',
    (e) => {
      const active = document.activeElement;
      if (ownsSpace(active) && !(active as HTMLElement).contains(e.target as Node)) (active as HTMLElement).blur();
    },
    true,
  );

  window.addEventListener('keyup', (e) => {
    if (e.key === ' ' && !ownsSpace(e.target)) e.preventDefault(); // Firefox clicks buttons on Space keyup
  });

  // iOS: keep the ringer switch from muting Web Audio (Safari 17+), and unlock the AudioContext from a
  // real gesture, since a long-press scrub starts the grain from a timer rather than the touch itself.
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  if (session) session.type = 'playback';
  const unlock = () => {
    if (!engine) return;
    engine.resume();
    window.removeEventListener('pointerup', unlock, true);
    window.removeEventListener('touchend', unlock, true);
  };
  window.addEventListener('pointerup', unlock, true);
  window.addEventListener('touchend', unlock, true);

  createEngine().then(
    (e) => {
      engine = e;
      es = e.state;
      e.subscribe((s) => {
        es = s;
        render();
      });
      syncClick();
      render();
      if (pending) openFile(pending);
      pending = null;
    },
    (err) => {
      error = `Audio engine failed to start: ${err instanceof Error ? err.message : err}`;
      render();
    },
  );
  render();
}
