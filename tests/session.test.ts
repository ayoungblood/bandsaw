import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_TRACKS, baseName, isAudioPath, planSession, stemFileName, zipName,
} from '../src/bandsaw/stems/session.ts'; // prettier-ignore

/** Plans `paths` and renders the result as "mix label[=stem]" strings for readable assertions. */
function plan(paths: string[]) {
  const { mix, tracks } = planSession(paths);
  return {
    mix: mix === null ? null : paths[mix],
    tracks: tracks.map((t) => (t.stem ? `${t.label}=${t.stem}` : t.label)),
    files: tracks.map((t) => paths[t.index]),
  };
}

describe('isAudioPath', () => {
  it('accepts the audio extensions, any case', () => {
    for (const ext of ['flac', 'wav', 'mp3', 'm4a', 'aac', 'ogg', 'opus', 'aif', 'aiff', 'caf', 'webm', 'WAV', 'Mp3']) {
      assert.ok(isAudioPath(`Song.${ext}`), ext);
    }
  });

  it('rejects other files, __MACOSX and dotfiles', () => {
    assert.ok(!isAudioPath('notes.txt'));
    assert.ok(!isAudioPath('cover.jpg'));
    assert.ok(!isAudioPath('flac'));
    assert.ok(!isAudioPath('__MACOSX/Song.wav'));
    assert.ok(!isAudioPath('Song/__MACOSX/x/Song.wav'));
    assert.ok(!isAudioPath('.DS_Store.wav'));
    assert.ok(!isAudioPath('Song/._Song_drums.wav'));
    assert.ok(isAudioPath('Song/stems/Song_drums.wav'));
    assert.ok(isAudioPath('a\\b\\c.flac'));
  });
});

describe('names', () => {
  it('baseName strips folders and the last extension and sanitizes', () => {
    assert.equal(baseName('Song.mp3'), 'Song');
    assert.equal(baseName('dir/sub/Song.v2.mp3'), 'Song.v2');
    assert.equal(baseName('dir\\Song.wav'), 'Song');
    assert.equal(baseName('Song'), 'Song');
    assert.equal(baseName('.hidden'), '.hidden');
    assert.equal(baseName('a\tb\u0001c.wav'), 'a_b_c');
  });

  it('builds the zip and stem names', () => {
    assert.equal(zipName('Song'), 'Song_stems.zip');
    assert.equal(stemFileName('Song', 'drums'), 'Song_drums.flac');
  });

  it('allows 15 tracks besides the Mix', () => {
    assert.equal(MAX_TRACKS, 15);
  });
});

describe('planSession', () => {
  it('reads bandsaw zips: the original is the Mix, stems get roles in model order', () => {
    const paths = ['Song_piano.flac', 'Song_vocals.flac', 'Song.mp3', 'Song_bass.flac', 'Song_drums.flac', 'Song_other.flac', 'Song_guitar.flac'];
    const p = plan(paths);
    assert.equal(p.mix, 'Song.mp3');
    assert.deepEqual(p.tracks, ['Drums=drums', 'Bass=bass', 'Other=other', 'Vocals=vocals', 'Guitar=guitar', 'Piano=piano']);
    assert.deepEqual(p.files, ['Song_drums.flac', 'Song_bass.flac', 'Song_other.flac', 'Song_vocals.flac', 'Song_guitar.flac', 'Song_piano.flac']);
  });

  it('takes a DAW bounce next to its tracks as the Mix, with other separators and numeric order', () => {
    const p = plan(['My Song - Kick.wav', 'My Song - Synth 10.wav', 'My Song.wav', 'My Song - Synth 2.wav', 'My Song - Bass.wav']);
    assert.equal(p.mix, 'My Song.wav');
    assert.deepEqual(p.tracks, ['Bass=bass', 'Kick', 'Synth 2', 'Synth 10']);
  });

  it('treats a track labeled "mix" as the Mix when no name prefixes the rest', () => {
    const p = plan(['Song_Mix.wav', 'Song_Kick.wav', 'Song_Snare.wav']);
    assert.equal(p.mix, 'Song_Mix.wav');
    assert.deepEqual(p.tracks, ['Kick', 'Snare']);
    assert.equal(plan(['drums.wav', 'mix.wav', 'bass.wav']).mix, 'mix.wav');
  });

  it('has no Mix when nothing qualifies, and keeps full names without a shared prefix', () => {
    const p = plan(['guitar L.wav', 'Lead.wav', 'bass.wav']);
    assert.equal(p.mix, null);
    assert.deepEqual(p.tracks, ['Bass=bass', 'guitar L', 'Lead']);
  });

  it('strips only up to a separator, and keeps the name when nothing remains', () => {
    assert.deepEqual(plan(['Song_drone.wav', 'Song_drums.wav']).tracks, ['Drums=drums', 'drone']);
    assert.deepEqual(plan(['Kick.wav', 'Kick2.wav']).tracks, ['Kick', 'Kick2']);
    assert.deepEqual(plan(['a_.wav', 'a_b.wav']).tracks, ['a_', 'b']);
  });

  it('matches roles and prefixes case-insensitively', () => {
    const p = plan(['song_DRUMS.wav', 'Song.mp3', 'SONG_Bass.wav']);
    assert.equal(p.mix, 'Song.mp3');
    assert.deepEqual(p.tracks, ['Drums=drums', 'Bass=bass']);
  });

  it('uses base names, ignoring folders', () => {
    const p = plan(['Song/Song.wav', 'Song/stems/Song_drums.wav', 'Song/stems/Song_Gtr 1.wav']);
    assert.equal(p.mix, 'Song/Song.wav');
    assert.deepEqual(p.tracks, ['Drums=drums', 'Gtr 1']);
  });

  it('gives a duplicate role to the first file only', () => {
    const p = plan(['a/drums.wav', 'b/drums.wav', 'bass.wav']);
    assert.deepEqual(p.tracks, ['Drums=drums', 'Bass=bass', 'drums']);
    assert.deepEqual(p.files, ['a/drums.wav', 'bass.wav', 'b/drums.wav']);
  });

  it('handles one file and no files', () => {
    assert.deepEqual(planSession(['Song.mp3']), { mix: null, tracks: [{ index: 0, label: 'Song', stem: null }] });
    assert.deepEqual(planSession([]), { mix: null, tracks: [] });
    assert.deepEqual(planSession(['mix.wav']).mix, null);
  });

  it('indexes into the given paths', () => {
    const { mix, tracks } = planSession(['Song_bass.flac', 'Song.mp3', 'Song_drums.flac']);
    assert.equal(mix, 1);
    assert.deepEqual(tracks.map((t) => t.index), [2, 0]);
  });
});
