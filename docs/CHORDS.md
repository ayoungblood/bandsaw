# CHORDS.md - bandsaw chords, key, transpose and stem volume

Plan for "Chords", "Transpose" and the stem volume bullet of "Stem Separation" in `REQUIREMENTS.md`. Status: implemented (2026-11-22; measurements and gotchas in `CONTINUITY.md`, bandsaw section). Outstanding: chord accuracy against real charts (none exist for the test songs; only mix-vs-stems agreement and the two published keys were checked), chord quality on distorted guitar (reads as 7ths or flips maj/min), and listening checks of transpose quality.

## Decisions

Owner decisions (2026-11-21):

* Polyphonic analysis is in scope for chords and key.
* Vocabulary: triads (maj, min, dim, aug, sus2, sus4) and 7ths (7, maj7, m7), with slash bass.
* Labels follow transpose (what is heard).
* The chord lane needs a tempo grid; one chord per beat.

Defaults chosen during planning (revisit if wrong):

* One chord lane for the whole view, under the ruler (not per stem). After separation it rereads the stems.
* Key-aware spelling for chords and key only; note bars keep sharps.
* Stem volume: −∞ to +6 dB per lane; transpose resets per file.

## Design

### Chord analysis (`src/bandsaw/chords/`)

Two stages, like the note bars:

1. **Frames** (worker, once per audio source): mono harmony signal and bass signal, decimated to ~22 kHz. Per frame (hop ~46 ms), a log-frequency spectrum from a Hann FFT (≥ 8192 samples at 22 kHz for bass resolution), folded into:
   * a **treble chroma** (12 bins, ~110 Hz-5 kHz) from the harmony signal, with harmonic suppression (e.g. NNLS-style approximate transcription or simple harmonic-sum weighting) and log compression;
   * a **bass chroma** (~40-250 Hz) from the bass signal.
   Bins are centred on the A4 reference, refined by a whole-file tuning estimate (± 50¢) so off-tuned recordings bin correctly. Store frames, not beats, so grid changes are cheap.
2. **Beat chords** (cheap, main thread or worker, rerun on grid change): average frames within each beat (weighting frames by beat overlap), match against templates (12 roots × 9 qualities + no chord) with a cosine or log-likelihood score, then Viterbi smoothing with a self-transition bonus (chords rarely change mid-bar), and confidence → no chord. Slash bass from the beat's bass chroma when it is a chord tone other than the root and clearly dominant.
3. **Key**: Krumhansl-Schmuckler (or Temperley) correlation of the whole-file chroma, major/minor × 12; used for spelling and shown as `Key: …`.

Sources: before separation, harmony = mix, bass = mix low-passed (< ~250 Hz). After separation: harmony = bass + other + guitar + piano stems (4-stem: bass + other), bass = Bass stem. Separation completing replaces the mix-based frames.

Measure accuracy where possible: synthetic chord progressions (harmonic tones with inversions, bass line, drum noise) for unit tests; real songs from the scratchpad stems (see `CONTINUITY.md` note-bar retune) checked against published chord sheets where available (Josh Woodward publishes chords for his songs).

### Transpose (`audio/`)

* `Playback.schedule` passes `semitones = st + cents / 100` (Signalsmith Stretch supports fractional semitones); changes are rescheduled click-free.
* Grain and Cycle scrub read at rate `2^(T/1200)` (ScrubCore/GrainCore phase increment); Cycle loops the transposed period.
* Display: one `transpose` value (cents) in app state; all label paths (`dsp/notes.ts` naming, pitch panel, peaks, spectrum axis mapping, note bars, chord lane, key) shift Hz by `2^(T/1200)` before naming.

### Stem volume (`separate/tracks.ts`, `audio/playback.ts`, lane heads)

* Per-track volume (linear gain from dB, 0 at −∞) multiplies the mute/solo gain in `tracks.ts`; `Bank.setTrackGains` already smooths on the audio thread, so no new click handling is needed. `audibleMono` weights by the same gains.
* Lane head: compact horizontal slider (or drag control) beside M/S, `title`/`aria-valuetext` showing dB, double-click resets.

## Workstreams

1. **Chord core** (pure modules + worker + unit tests + real-song evaluation).
2. **Transpose and stem volume** (audio, state, labels, lane heads, unit and browser tests). Runs in parallel with 1.
3. **Chord lane UI** after 1 and 2: lane under the ruler, toggle and key readout in the tempo row, tracker wiring before/after separation, hover tones, browser tests.
4. Review, full suite, docs.
