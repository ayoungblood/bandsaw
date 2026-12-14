# REQUIREMENTS.md - bandsaw

bandsaw shall be a simple, client-side web app for manually transcribing music. The user loads an audio file, slows it down without changing pitch, loops sections, freezes and loops tiny slices of audio under the mouse, and reads the pitch (Hz, note/octave, cent offset) at any point. The MVP targets recordings of isolated parts (a single instrument or voice).

bandsaw is a tool on akirayoungblood.com at `/projects/bandsaw/` (source in `src/bandsaw/`). It was migrated from a standalone repository; see `MIGRATION.md`.

## Stack & Constraints

* TypeScript in the site's Astro build (static output).
* UI: `index.astro` markup plus vanilla TypeScript modules (`client.ts` → `mountBandsaw(root)`), no UI framework. Audio, DSP, and waveform-rendering code lives in plain, framework-independent modules; the UI modules only wire state to controls.
* No backend. All processing happens in the browser and audio files never leave the user's machine.
* Must run on plain static HTTPS hosting. The core tool needs no special headers. Stem separation's multithreaded WASM backend needs cross-origin isolation (`SharedArrayBuffer`), provided by host headers on `/projects/bandsaw/` (COOP `same-origin`, COEP `credentialless`). Where they're missing or unsupported (Safari), separation falls back to single-threaded WASM.
* Targets the site's browsers (current Chrome, Edge, Safari, Firefox and derivatives, Opera) on desktop and mobile, with responsive layout down to phone width. Stem separation targets desktop only.
* Audio: Web Audio API. All playback (time-stretch and grain engine) runs in `AudioWorklet` processors that read the decoded buffer. Use `latencyHint: 'interactive'`.
* Rendering: Canvas 2D.

## Features

### File Loading

* Drag-and-drop anywhere on the window, plus a file-picker button. Loading a file replaces the current one.
* Decode with `AudioContext.decodeAudioData()`. Accept anything the browser can decode; MP3, WAV, FLAC, and M4A/AAC must work in all target browsers. Show a clear error if decoding fails.
* A zip of audio files opens as a multi-track session (see Stem Zips).

### Waveform

* Full-track waveform drawn from precomputed min/max peaks so zooming and panning stay smooth.
* Playhead line (playback position) and hover cursor line (mouse position), shown independently.
* Pinch or Ctrl+wheel zooms around the mouse; plain wheel/trackpad scroll pans. Maximum zoom is 0.125 ms per pixel (about 5.5 samples per pixel at 44.1 kHz), so individual notes and wave cycles can be targeted.

### Playback

* Play/pause via button and `Space` (a button or select focused with the keyboard keeps `Space`). Clicking the waveform seeks; `←`/`→` move the playhead by 1/20 of the visible span and `+`/`−` zoom around it.
* Speed slider from 0.25× to 1.0× in 0.05× steps, pitch preserved. No speeds above 1.0×.
* Time-stretching runs in an AudioWorklet on the decoded buffer. Evaluate Signalsmith Stretch (MIT, WASM/AudioWorklet, on npm) first, and SoundTouch second. Do not use `HTMLMediaElement.preservesPitch`: it requires a separate media-element playback path and its quality varies by browser.

### Transpose

* A Transpose control next to Speed shifts the pitch of everything heard: semitones (−12 to +12, integer steps) plus fine cents (−50 to +50, 1¢ steps), at any speed and without changing tempo. All tracks, grain scrubbing and Cycle mode are transposed; the metronome is not.
* Changes are click-free and apply while playing. Transpose resets to 0 when a new file loads.
* Labels follow what is heard: the pitch readout (Hz, note, cents), the strongest peaks, the spectrum and spectrogram axes, note bars, the chord lane and the key are all shifted by the transpose. Analysis is not rerun; only labels (and the spectrum's frequency mapping) shift. Names and cents are computed against the A4 reference, which describes the tuning being compared against.
* "Tune to 440": a button, shown when A4 isn't 440 Hz, sets the fine cents so the recording is heard at A4 = 440 Hz and sets the A4 reference to 440 Hz.

### Loop Region

* Dragging on the waveform selects a loop region (A–B); a click without dragging still seeks. `[` and `]` set A and B at the playhead.
* A and B markers are drawn on the waveform and can be dragged to adjust.
* `L` toggles looping on and off; `Esc` clears the region. While looping is on, playback wraps from B to A without a gap or click.

### Scrubbing

* Holding `Shift` while hovering the waveform pauses playback and continuously loops a short slice of audio centered on the cursor.
* Moving the mouse while `Shift` is held moves the slice with it.
* Grains are Hann-windowed and overlap-added at 50% (constant gain, no clicks). Grain length is user-adjustable from 20 to 100 ms, default 50 ms.
* Releasing `Shift` (or the window losing focus) stops the loop. If the track was playing, playback resumes from where it paused.
* A Grain / Cycle selector next to the grain-length control chooses the scrub mode; `Shift` (or a long-press on touch) scrubs in the selected mode. Default: Grain.
* **Cycle mode** loops exactly one detected wave period under the cursor, however long it is. The period comes from the same MPM pitch detection as the readout; the loop plays at fractional-sample precision, so the pitch matches the detected fundamental exactly. Moving the cursor crossfades to the new cycle without clicks. Where nothing cyclic is found (no pitch, or clarity below the readout's threshold), it falls back to the grain at that position and returns to a cycle as soon as one is found. The waveform highlights the looped cycle (or the grain span when falling back).

### Pitch Readout

* Fixed panel showing frequency (Hz, 1 decimal), nearest note and octave (scientific pitch notation, sharps), cent offset (signed integer), and a clarity indicator. Below a clarity threshold, the note and cents show `—`. Example: `F#3  −13¢  183.6 Hz`.
* Analyzes the audio at the hover cursor while the mouse is over the waveform, otherwise at the playhead. Updates every animation frame.
* Reads the original decoded audio (mono mixdown), not the stretched or grain output, so speed and grain settings don't affect results.
* Uses the McLeod Pitch Method, which provides the clarity value directly. The analysis window is independent of grain length and long enough for low bass notes (≥ 80 ms).
* Reference pitch defaults to A4 = 440 Hz, since many recordings aren't tuned to 440. It can be set either in Hz (shown and accepted with 2 decimals; arrows step 0.1 Hz) or as a cents offset from 440 Hz (1 decimal; arrows step 1¢). Arrow steps move exactly one step from the current value, even when it isn't a multiple of the step. The range is ±100¢ (415.3–466.2 Hz), and the two fields stay in sync.
* Detection is monophonic: it reports a single dominant fundamental. It is reliable on isolated parts; on dense mixes it may lock onto the loudest part or make octave errors, and the clarity indicator is the user's cue.
* Strongest peaks: below the main readout, list the 3–5 strongest spectral peaks (30 Hz–5 kHz) at the same position, each as Hz, note, and cents. Uses a Hann-windowed FFT of ≥ 180 ms with parabolic peak interpolation; peaks weaker than a threshold relative to the strongest are omitted.

### Spectrum Panel

* A panel to the right of the pitch readout (below it on narrow screens) shows the audio at the same position as the readout: the hover cursor, or the playhead. A toggle switches between two views, Spectrum (default) and Spectrogram; the choice is kept for the session.
* Both views use a log frequency axis from 30 Hz to 5 kHz (matching the peaks list), with a marker and label at every C, and highlight the detected fundamental and the strongest peaks from the readout.
* **Spectrum**: the magnitude spectrum (dB) of the same Hann-windowed FFT the peak list uses, drawn as a filled curve and updated every animation frame.
* **Spectrogram**: a time × frequency heat map of ±1 s around the position (brightness = magnitude in dB), with a line at the position. It scrolls as the position moves and must stay smooth at frame rate (compute columns incrementally and cache them; no full recompute per frame).
* Reads the original mono audio, like the readout, so speed and scrub settings don't affect it.

### Tempo

* Tempo is off by default. A mode control chooses Off, Manual, or Auto; both active modes take a user-supplied time signature (numerator 1–16, denominator 2/4/8/16). BPM counts the denominator note.
* **Manual**: constant tempo. The user sets BPM (20–300, 0.01 steps; 60–900 in 6/8, 9/8 and 12/8, where BPM counts eighths), the time signature, and an offset: the time of bar 1, beat 1 from the track start (ms precision, nudge buttons, and "Set 1 at playhead"). Tap tempo (button and `T`) sets BPM from taps made while listening, measured in track time so it works at any speed. The beat nearest the last tap moves onto it.
* **Auto**: detects beats from onsets in the decoded audio and follows tempo drift. The result is a list of beat times, not one BPM. It shows the average BPM and a confidence value, and warns when confidence is low. When it finds fewer than 2 beats it shows "No beats found" and draws no grid. It guesses the downbeat from accent strength. The user can correct it with ×2, ÷2, and shift-downbeat ±1 beat (refused if the result leaves the Manual BPM range; applying the inverse undoes a correction exactly). Edit in Manual, or switching the mode to Manual while Manual is unedited for this file, pre-fills BPM and offset from a straight-line fit of the auto beats. Analysis must not block the UI, and a 10-minute track should finish in a few seconds.
* **Grid display**: vertical lines in the waveform at every beat. Each bar's beat 1 is highlighted (brighter, with the bar number in the ruler). Subdivision lines appear when zoomed in far enough, and lines thin out when zoomed out so they never become denser than a few pixels.
* **Bar.beat readout**: the playhead position (and the cursor position while hovering or touching) is shown as bar.beat next to the time, the bar padded to three columns so the width stays fixed up to bar 999. Bars before bar 1 are numbered 0, −1, …
* **Snap**: when the grid is on, setting loop points snaps to the grid. This covers drag-select, marker drag, `[`/`]`, and Set A/B. The resolution is Off, Bar, Beat, ½ or ¼ beat (default Beat). Snapping is directional, so A stays strictly before B: a loop never collapses or inverts, and a short drag whose ends snap to one point becomes one snap step long. Holding Alt while dragging bypasses snap (on touch, set snap to Off); seeking never snaps.
* **Metronome**: an optional click on every beat, with beat 1 accented and an adjustable level. It is aligned with the heard audio at any speed and across loop wraps, and is silent while paused or grain-scrubbing. It must not click or drift relative to playback.
* Tempo values reset when a new file loads; mode, time signature, snap, and metronome settings are kept. Nothing is persisted across reloads.

### Note Bars

* When a tempo grid exists (Manual or Auto), a note lane under the waveform shows detected notes as colored bars. With tempo Off, the lane is hidden. A Notes toggle in the tempo row turns it off (default on).
* A note is shown only when confidence is high:
  * it holds a steady pitch for at least an eighth note (two sixteenth-note cells); vibrato up to about ±60¢ counts as steady;
  * its start is snapped to the nearest grid line, marked by an onset or by a pitch change at the boundary: legato from another note, a scoop, or an entry from silence, breath or a consonant;
  * the fundamental has high clarity, and the note is no more than 40 dB below the file's peak (drops most bleed in stems).
  Most of the track may show no notes; showing nothing is preferable to showing a wrong note. Thresholds are tuned on Demucs stems of real songs.
* Bars are quantized to the grid: they span whole sixteenth-note cells, like a piano roll. Adjacent cells with the same pitch merge into one bar.
* Color is by pitch class: 12 evenly spaced hues, so all Cs share a hue. Octave is shown as lightness. Colors must stay distinguishable and legible on the dark theme.
* Each bar is labeled with the note and its median cent offset against the current A4 reference, e.g. `C#3 +8¢`. When the bar is too narrow, the label shortens to the note name and then disappears.
* Detection is monophonic and reads the original mono audio, like the pitch readout. Speed and grain settings don't affect it. Changing A4 relabels the bars without re-analysis; changing the grid re-segments without re-running pitch detection.
* Detection must not block the UI. The visible range should fill in within about a second of loading or changing the grid, and the rest of a 10-minute track in the background.

### Stem Separation

Plan: `SEPARATION.md`.

* Splits a mixed song into six stems (drums, bass, other, vocals, guitar, piano) with Demucs v4 (`htdemucs_6s`), entirely in the browser; audio never leaves the device.
* Backend order: WebGPU when available and producing valid output, else multithreaded WASM, else single-threaded WASM. A failing backend falls back to the next without user action.
* After a file loads, a bar offers separation with an estimated time for this device's backend, plus the model download size if it isn't cached yet. The user can accept or decline; declining leaves a Separate button for later. The estimate improves on later runs from measured speed.
* The file stays fully usable while separation runs in the background. Progress shows a percentage, an ETA and the backend, with Cancel. Loading another file cancels it.
* The model (one-time download, cached by the browser) is fetched only after the user accepts.
* When done, each stem appears as its own lane in the waveform view, sharing the ruler, grid, loop region and playhead, with Mute and Solo buttons per lane (standard semantics: any solo plays only soloed lanes). The original mix stays as a lane for A/B comparison.
* All tracks stay sample-aligned through speed changes, loops and seeks; mute/solo changes are click-free.
* Scrubbing, the pitch readout, the spectrum and Cycle mode follow the audible tracks; the tempo grid stays on the original mix.
* Each lane (Mix included) has a volume control next to Mute and Solo: −∞ to +6 dB, default 0 dB, double-click (or double-tap) resets. Volume changes are click-free, combine with mute/solo, and reset when a new separation loads. Scrubbing, the readout and the spectrum follow the audible mix including volumes.
* Note bars: after separation, every stem lane except Drums has its own note strip under its waveform, detected from that stem alone (unaffected by mute/solo), under the same rules as Note Bars. The Mix lane has none.
* Desktop only. Handles a 10-minute track on an 8 GB desktop. Stems are not persisted across reloads; the user can download them as a zip and open it later (see Stem Zips).

### Stem Zips

Plan: `STEM-ZIPS.md`.

* **Download:** after a separation, a "Download stems" button saves a zip named `<base>_stems.zip`, where `<base>` is the original file name without its extension.
  * It holds the original file unchanged and one 16-bit FLAC per stem, named `<base>_<stem>.flac` (`Song_drums.flac`).
  * The stems are raw: mute, solo, volume and transpose are not applied.
  * The FLACs are encoded in a worker only when the button is clicked; the button shows "Preparing stems… n/m" until the zip downloads.
* **Upload:** opening a zip (picker or drop) loads its audio files as tracks, shown and played exactly like separated stems: lanes with Mute, Solo and volume, note strips, and the chord lane. The Mix lane is on top and muted.
  * Any zip of audio files is accepted, not only bandsaw's. Folders are flattened, non-audio files are ignored, and files that fail to decode are skipped with a message naming them.
  * **Mix:** a file whose name prefixes all the others (`Song.mp3` beside `Song_drums.flac`), or else one named `mix`. Without either, the Mix is the sum of all tracks. The tempo grid reads the Mix.
  * **Lane names:** file names without the prefix they all share (`Song_drums.flac` → Drums).
  * **Stem roles:** names matching a Demucs stem (drums, bass, other, vocals, guitar, piano) follow that stem's rules: no note strip for Drums, and the chord lane reads bass + other + guitar + piano with Bass for the bass note. Other tracks get note strips and don't feed the chord lane. With no matching harmony tracks, the chord lane reads the Mix.
  * **Order:** stems in Demucs order first, then the rest by name.
  * Tracks of different lengths or sample rates are aligned at the start and padded with silence to the longest.
  * At most 15 tracks plus the Mix; more is refused with an error.
  * A zip with a single audio file opens it as a normal file.
  * Separation isn't offered automatically after a zip upload, but "Separate…" still works on the Mix and replaces the tracks. "Download stems" appears only after a separation.

### Chords

* When a tempo grid exists, a chord lane (22 CSS px) under the ruler shows one chord per beat, merged into one block while unchanged, snapped to beats. A Chords toggle in the tempo row turns it off (default on). With tempo Off, the lane is hidden.
* Vocabulary: major, minor, diminished, augmented, sus2, sus4, dominant 7, major 7 and minor 7 on all 12 roots, plus "no chord" (shown as an empty block). When the bass note is a chord tone other than the root, the label shows it as a slash chord (`C/E`).
* Before separation it reads the mix (the bass from its low band). After separation it rereads the stems: bass + other + guitar + piano for the harmony (never drums or vocals), and the Bass stem for the bass note. Mute, solo and stem volume don't affect it.
* The detected key of the song is shown next to the toggle (e.g. `Key: A minor`). Chord and key names are spelled for that key (B♭ in F major, A♯ in F♯ major); note bars keep sharps.
* Blocks are colored by root, with the note-bar hue of that pitch class, and labeled; narrow blocks shorten, then drop, the label. Hovering a block shows its chord tones.
* Changing the grid re-assigns chords without recomputing the audio analysis; changing A4 or transpose relabels only. Analysis runs in a worker; a 10-minute track should finish within a few seconds.
* Showing nothing is preferable to showing a wrong chord: low-confidence beats are "no chord".

### Touch

Mouse and keyboard behavior is unchanged; touch input branches on `PointerEvent.pointerType`.

* Waveform (`touch-action: none`): tap seeks, one-finger drag pans, two-finger pinch zooms around the midpoint. A/B markers can be dragged; touch hit zones are at least 44 px wide.
* Scrub: press and hold (~300 ms, little movement) starts the grain at the finger, replacing Shift. Dragging while holding moves it; lifting stops it and resumes playback if it was playing. The pitch readout follows the finger, or the playhead when nothing is touched.
* Loop: Set A and Set B buttons (at the playhead) replace `[`/`]`. Drag-to-select stays mouse-only.
* Layout: the transport wraps into rows, the pitch panel stacks below the waveform, buttons are touch-sized, and keyboard hints are hidden on touch-only devices (`@media (hover: none)`).
* iOS: resume the AudioContext on the first `pointerup`/`touchend`, and set `navigator.audioSession.type = 'playback'` where supported so the ringer switch doesn't silence Web Audio. Mobile Safari memory is limited (a 10-minute stereo file needs ~200 MB+ across copies); measure and consider a duration warning.

## Non-Functional Requirements

* Grain position changes are audible within ~10 ms of the mouse event (excluding device output latency). The pitch readout follows within one animation frame.
* No audible clicks on grain moves, loop start/stop, play/pause, or speed changes.
* No per-grain node creation; the grain engine reuses a single worklet.
* Handles tracks up to 10 minutes without UI jank. Longer files are refused with a message (the previous file stays loaded).

## Out of Scope

* Separation models other than Demucs, exporting a mixdown (with mute/solo/volume applied) or single stems, and persisting stems across reloads other than through the zip.
* Polyphonic analysis other than the chord lane and key (no polyphonic note bars or transcription).
* A full-track spectrogram view (only the local ±1 s spectrogram in the spectrum panel is in scope).
* Polyphonic note bars, and note bars without a tempo grid.
* Tempo changes in Manual mode (tempo maps), meter changes within a track, and persisting tempo per file.
* MIDI export or notation/score editing.
