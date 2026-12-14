# STEM-ZIPS.md - bandsaw stem download and zip upload

Plan for "Stem Zips" in `REQUIREMENTS.md`. Status: implemented (2026-11-22; gotchas in `CONTINUITY.md`, bandsaw section). Outstanding: the manual checks under Tests.

## Decisions

Owner decisions (2026-11-22):

* Stems are saved as 16-bit FLAC (our own encoder; browsers can't encode FLAC, but all target browsers decode it).
* The zip includes the original file, byte for byte, so re-uploading restores the Mix lane exactly.
* Naming: `Song.mp3` → `Song_stems.zip` containing `Song.mp3`, `Song_drums.flac`, `Song_bass.flac`, …
* Upload accepts any zip of audio files (e.g. DAW multitrack exports), not only bandsaw's own.

Defaults chosen during planning (revisit if wrong):

* **No manifest file.** The zip is just audio, and bandsaw's own zips are recognized by their names (rules below), so a renamed or hand-made zip loads the same way.
* **Download is offered only after a separation in this session.** After a zip upload the user already has the zip, so there is no re-download.
* **FLACs are encoded only when "Download stems" is clicked** (owner decision); the button shows "Preparing stems… n/m" until the zip is ready.
  * The stems' sample arrays are transferred to the playback worklet, and Signalsmith Stretch can't hand them back. So when separation finishes, each stem is first quantized to the 16-bit PCM the FLAC will hold anyway (lossless with respect to the download) and kept as a `Blob`.
  * That is half the size of float copies (~640 MB for a 10-minute 6-stem song, ~250 MB for 4 minutes), and browsers may page large Blobs to disk. It is dropped when the next file loads.
* **Mute, solo, volume and transpose are not applied.** The download holds the raw stems.
* **At most 15 tracks plus the Mix.** Playback renders every track through one 2-channel-per-track worklet output and a channel splitter, and both are limited to 32 channels. A zip with more audio files is refused with an error naming the limit.
* **Zip upload works on every device**, like opening a file. Phones may struggle with many tracks (stretch CPU and memory); there is no extra guard.
* **No auto-offer after a zip upload.** "Separate…" stays available; it separates the Mix lane and replaces the uploaded tracks, just like re-separating today.

## Design

### Download

1. **When separation finishes** (`applyStems`), before the stems are handed to the engine, each stem is quantized to interleaved 16-bit PCM (clamped to ±1 and rounded, no dither) and kept as a `Blob`.
2. **Header button "Download stems"** next to "Separate…".
   * It is hidden until a separation finishes and stays hidden after a plain or zip load.
   * On click, an export worker encodes the stems one at a time (one stem's PCM in memory at once) and returns each FLAC with its CRC-32.
   * Meanwhile the button is disabled and reads "Preparing stems… n/m".
   * Then the zip is built and downloaded with a temporary `<a download>`. Loading another file cancels a preparation in progress.
   * Zip contents: the original `File` (kept by reference from `openFile`, CRC-32 computed at click time), then the stems in model order.
3. **Names:**
   * The base is the original name minus its last extension. The zip is `<base>_stems.zip`, and each stem is `<base>_<stem>.flac` with the model's stem names (`drums`, `bass`, `other`, `vocals`, `guitar`, `piano`).
   * `/`, `\` and control characters are replaced with `_`.
   * When the session came from a zip and was then re-separated, the base is the Mix file's name, or the zip's name when the Mix was summed.

### FLAC encoder (`stems/flac.ts`, pure)

* **Structure:**
  * `fLaC` marker, a STREAMINFO block, then fixed 4096-sample blocks (the last one shorter).
  * MD5 left as zero, which the spec allows to mean "not computed".
  * 16-bit samples at the buffer's sample rate. Mono stays mono.
* **Each frame:**
  * Stereo coding: whichever of left/right, left/side, right/side and mid/side gives the fewest bits.
  * Per subframe: CONSTANT for digital silence (common in sparse stems), otherwise the best FIXED predictor of order 0–4.
  * Residuals in partitioned Rice coding, searching partition orders 0–8 and parameters 0–14 (escape if needed).
  * Frame-header CRC-8 and frame CRC-16.
* **Expected size:** ~40–60% of 16-bit WAV for busy stems and far less for mostly silent ones. Speed should be well over 50 M samples/s in a worker, so a few seconds for 10 minutes × 6 stems (the wait after clicking).
* **No LPC.** It would gain ~5–10% more compression for much more code.

### Zip (`stems/zip.ts`, pure)

* **Writer:**
  * STORE only (FLAC and MP3 don't deflate), with sizes and CRC known up front, so there are no data descriptors.
  * UTF-8 names (general-purpose flag bit 11) and a DOS timestamp of the download time.
  * Output is a `Blob` assembled from parts, never one giant buffer.
  * It refuses past 4 GB (no zip64 writing; a 10-minute 6-stem zip is ~300 MB).
* **Reader:**
  * Reads `File.slice`s, never the whole zip at once: the end-of-central-directory record (zip64 included), then the central directory, then each entry from its local header.
  * Methods: 0 (store) and 8 (deflate, via `DecompressionStream('deflate-raw')`).
  * Encrypted entries and other methods are skipped and reported.
  * Name encoding: UTF-8 when flagged, otherwise CP437 bytes read as Latin-1 (good enough for names).

### Zip upload (`stems/session.ts` pure, `stems/load-zip.ts`)

1. **Detection:** a picked or dropped file is treated as a zip when it starts with `PK\x03\x04` (or `PK\x05\x06` for an empty zip). Otherwise the current path is unchanged. The picker's `accept` adds `.zip` and the drop overlay reads "Drop an audio or zip file".
2. **Entries:** files with an audio extension (`.flac .wav .mp3 .m4a .aac .ogg .opus .aif .aiff .caf .webm`). Folders are flattened, and `__MACOSX/` and dotfiles are ignored.
3. **Planning** (`planSession(paths)`, pure and unit-tested). On base names without extension:
   * **Mix:**
     * A file whose base B prefixes every other base followed by a separator (`_`, `-`, space, `.`) is the original, e.g. `Song` among `Song_drums`, `Song_bass`, which also catches a DAW's `Song.wav` bounce next to `Song_Kick.wav`.
     * Failing that, a file whose label (below) is `mix`.
     * Failing that, there is no Mix file, and the Mix is the sum of all tracks.
   * **Labels:** the longest prefix shared by all non-Mix bases, cut at a separator, is stripped (`Song_drums` → `drums`). An empty remainder keeps the full base.
   * **Stem roles:** a label equal (case-insensitively) to a model stem name gets that stem's role and a capitalized label (`Drums`). The role drives note bars (none for drums) and the chord lane (harmony = bass + other + guitar + piano roles, bass note = bass role). Other labels are shown as they are, get note bars, and don't feed the chord lane.
     * With no harmony roles, the chord lane falls back to the Mix and its low band, as it does before separation.
   * **Order:** roles in 6-stem order (drums, bass, other, vocals, guitar, piano), then the rest by numeric-aware name order (`Intl.Collator`, numeric).
4. **Loading:**
   * Entries are decoded one at a time with the engine's `decodeAudioData`, which resamples to the context rate. The file label shows "Decoding 3/7…".
   * Entries that fail to decode are skipped and listed in the dismissable error ("Skipped 2 files that couldn't be decoded: a.wav, b.ogg").
   * Errors that stop the load:
     * No audio entries.
     * Nothing decodable.
     * More than 15 tracks besides the Mix.
   * All tracks and the Mix are padded with silence to the longest. A summed Mix is built in float without normalizing.
5. **One file:** a zip with a single audio file and no Mix just opens that file as a normal file.
6. **Apply:**
   * `engine.loadBuffer(mix, label)` is a new method split out of `load(file)`, so `load` = decode + `loadBuffer`. The file label shows the zip's name.
   * Then the same path as separation's `applyStems`, generalized to `applyTracks([{ label, stem, channels }])`:
     * The Mix lane is on top and muted.
     * Per-lane mute, solo and volume.
     * Note strips and chords follow the roles above.
   * The tempo grid and the pre-separation chord frames come from the Mix.
   * `separate.load(mix, { offer: false })`.
   * The Download button stays hidden.

### Code changes

* **New (`src/bandsaw/stems/`):** `crc32.ts`, `flac.ts`, `zip.ts`, `session.ts` (planning, names), `export.worker.ts` + `stem-export.ts` (`exportStems(...)`, see Interfaces), `load-zip.ts`.
* **Changed:**
  * `audio/engine.ts`: `loadBuffer`.
  * `client.ts`:
    * Zip branch in `openFile`.
    * `applyStems` → `applyTracks` with roles on `Layer`; `HARMONY_STEMS` and `hasNotes` read the role, not the lane name.
    * The kept original `File`, the exporter and the download button.
  * `separate-panel.ts`: an option to load without offering.
  * `file-drop.ts`: overlay text.
  * `index.astro`: button, `accept`.
  * `page.css`: as needed.
  * `separate/tracks.ts`: `hasNotes` takes a role.

## Interfaces

All in `src/bandsaw/stems/`:

```ts
// crc32.ts
export function crc32(data: Uint8Array, crc?: number): number; // incremental: pass the previous result

// flac.ts
export function quantize16(channels: readonly Float32Array[]): Int16Array; // interleaved, clamped, rounded
export function encodeFlac(pcm: Int16Array, channels: 1 | 2, sampleRate: number): Uint8Array; // interleaved 16-bit in

// zip.ts
export interface ZipInput { name: string; data: Blob | Uint8Array; crc: number }
export function writeZip(entries: readonly ZipInput[], date?: Date): Blob; // STORE; throws past 4 GB
export interface ZipEntry { name: string; size: number; supported: boolean; read(): Promise<Uint8Array> }
export function isZip(file: Blob): Promise<boolean>; // PK\x03\x04 or PK\x05\x06
export function readZip(file: Blob): Promise<ZipEntry[]>; // files only (no directories); rejects with a user-facing Error

// session.ts
export const MAX_TRACKS = 15; // besides the Mix
export function isAudioPath(path: string): boolean; // audio extension, not __MACOSX/ or a dotfile
export interface SessionTrack { index: number; label: string; stem: string | null } // index into the paths given
export function planSession(paths: readonly string[]): { mix: number | null; tracks: SessionTrack[] };
export function baseName(fileName: string): string; // folder and last extension stripped, unsafe characters → _
export const zipName: (base: string) => string; // `${base}_stems.zip`
export const stemFileName: (base: string, stem: string) => string; // `${base}_${stem}.flac`

// stem-export.ts (drives export.worker.ts)
export interface PcmStem { name: string; pcm: Blob; channels: 1 | 2; sampleRate: number } // name: model stem name
export function pcmStem(name: string, channels: readonly Float32Array[], sampleRate: number): PcmStem;
export function exportStems(original: File | null, base: string, stems: readonly PcmStem[],
  onprogress: (done: number, total: number) => void, signal: AbortSignal): Promise<Blob>; // AbortError on abort
```

## Tests

* **Unit** (`node:test`; Node has `DecompressionStream` and `zlib.deflateRawSync` for fixtures):
  * CRC-32 against known vectors.
  * Zip write → read round trip, deflated entries made with zlib, UTF-8 names, `__MACOSX` and dotfile skipping, an encrypted or unknown method skipped, a zip64 EOCD read.
  * `planSession` on bandsaw names, DAW bounces, a lone `mix` file, no Mix, folders, case, roles, order and label stripping.
  * FLAC: frame layout, CRCs, Rice coding, stereo modes, and a round trip through a small test-only decoder (fixed predictors + Rice only, ~100 lines under `tests/`) proving bit-exact 16-bit output for noise, tones, silence, clipping, mono, odd lengths and short last blocks.
* **Browser** (Playwright, all 5 projects):
  * FLAC from our encoder decodes bit-exactly with `decodeAudioData`.
  * Fake separation → Download stems: the button's disabled/preparing/ready states, then the zip's file names, the original's bytes and the decoded stems (`page.waitForEvent('download')`).
  * Upload that zip → Mix + stem lanes with the same names, Mix muted, mute/solo/volume work, Drums has no strip, chords read the stems, Separate isn't auto-offered, Download hidden.
  * Generic zip (no Mix, odd names, different lengths and a mono file) → summed Mix, labels, order, padding.
  * Errors: empty zip, no audio, an undecodable entry (skipped and listed), too many tracks.
  * A single-file zip opens as a normal file.
* **Manual:**
  * A real 6-stem separation downloaded and re-uploaded.
  * The zip opens in Finder and the FLACs play in other software (and `afconvert` decodes them).
  * Download size and encode time for a 10-minute song.

## Workstreams

1. **Pure core:** CRC, FLAC encoder, zip reader/writer, `planSession`, with unit tests.
2. **Engine and client:** `loadBuffer`, `applyTracks` with roles, exporter worker, download button, zip loading, separate-panel option. Then the browser tests.
3. **Review**, full suite, docs (`REQUIREMENTS.md`, `CONTINUITY.md`, `PLAN.md`).
