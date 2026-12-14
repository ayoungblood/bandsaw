# SEPARATION.md - bandsaw stem separation

Plan for "Stem Separation" in `REQUIREMENTS.md`. Status: implemented 2026-11-21 (details and gotchas in `CONTINUITY.md`, bandsaw section). Verified end to end with both real models in Chrome (WebGPU). Outstanding: real WebGPU-failure fallback, Firefox/Safari, peak memory on a 10-minute track, the Cloudflare `_headers` once deployed, and listening tests on real songs.

## Decisions

Owner decisions (2026-11-21):

* Demucs (Hybrid Transformer Demucs v4, `htdemucs`), run fully in the browser.
* Backend order: WebGPU if it works, then multithreaded WASM, then single-threaded WASM.
* After a file loads, offer separation with an estimated time for the backend this device will use; the user may decline.
* Separated stems appear as tracks in the waveform view, each with mute and solo.
* A large one-time model download is acceptable (the owner OK'd ~80 MB; real sizes are below). Desktop only.
* Two models, chosen in the offer bar: 6 stems (`htdemucs_6s`: drums, bass, other, vocals, guitar, piano; 285 MB, default) and 4 stems (`htdemucs`: drums, bass, other, vocals; 181 MB, ~3× faster on GPU). The last choice is remembered (`localStorage`).
* fp32 graphs for every backend, loaded from Hugging Face at pinned commits.
* The site will be hosted on Cloudflare Pages (not hosted yet). Cross-origin isolation comes from `public/_headers`; the dev and preview servers send the same headers.

Defaults chosen during planning (revisit if wrong):

* The file is playable immediately; separation runs in the background with progress and Cancel. Declining leaves a "Separate" button in the header for later.
* Loading another file cancels a running separation and discards stems.
* Stems are not persisted. The model is cached in Cache Storage, and per-backend measured speed in `localStorage` (estimate calibration). Both are wrapped so failures fall back to "download again" / "default estimate".
* The scrub grain, pitch readout, spectrum and Cycle finder follow what is audible (the mono mixdown of the unmuted/soloed tracks). The tempo grid stays on the original mix.
* Owner decision (2026-11-21): note bars become a 22 px strip under each stem lane except Drums, from that stem's own mono (one NoteTracker per noted stem). The Mix lane has none.

## Research (2026-11-21)

Existing MIT-licensed `htdemucs` ONNX exports for onnxruntime-web (Demucs itself is MIT):

| Export | Size | Graph | Notes |
|---|---|---|---|
| `timcsy/demucs-web-onnx` `htdemucs_embedded.onnx` | 181 MB fp32 | inputs waveform `[1,2,343980]` + spectrogram `[1,4,2048,336]`; outputs `x` `[1,4,4,2048,336]` (freq), `xt` `[1,4,2,343980]` (time) | STFT/iSTFT in JS; used by the `demucs-web` library with `['webgpu','wasm']` |
| `monteslu/htdemucs-web-onnx` | 126 MB (21 pieces, mixed fp16) | same I/O as above, split at encoder/transformer/decoder blocks | WebGPU only. ~22× realtime on an RX 7600. Pins 16 normalization nodes of piece 0 to CPU (`forceCpuNodeNames`) or WebGPU gives NaN. Full fp16 badly degrades drums/bass. fp32 is bit-identical to timcsy |
| `StemSplitio/htdemucs-6s-onnx` | 258 MB fp32 / 136 MB fp16 weights | `mix` `[1,2,343980]` → `stems` `[1,6,2,343980]`, STFT inside | 6 stems; native CPU RTF 0.20 on M4 Pro, ~1.1 GB RAM |
| `kramp/htdemucs-6s-webgpu-onnx` | 285 MB | as above | `ConstantOfShape` in the iSTFT folded to a constant so WebGPU can run it |

Corrections to the earlier estimate: the 4-stem model is 126–181 MB and the 6-stem model 258–285 MB, not ~80 MB. StemSplitio's 136 MB fp16-weights 6-stem file is a smaller fallback, but it lacks kramp's WebGPU fix and its quality is unchecked.

Model facts (from the Demucs source, `demucs/htdemucs.py`, `spec.py`, `apply.py`, `separate.py`):

* 44.1 kHz stereo; segment 343980 samples (7.8 s). The 6-stem graph takes `mix` `[1,2,343980]` (values in [−1, 1] after normalization) and returns `stems` `[1,6,2,343980]` in the order drums, bass, other, vocals, guitar, piano, so STFT/iSTFT run inside the graph.
* The 4-stem graph needs the spectrogram computed in JS: `torch.stft(n_fft 4096, hop 1024, hann, normalized=True, center=True, reflect)`, after reflect-padding by `1536` left and `1536 + 336·1024 − len` right; drop the Nyquist bin and keep frames `2…2+336`. Real/imag interleaved per channel → 4 planes.
* Output = `xt + iSTFT(mask(x))`, with the same offsets inverted.
* Whole-track normalization outside the model: `ref = mean over channels`; `wav = (wav − mean(ref)) / std(ref)`; outputs are multiplied back.
* Chunking (`apply_model`): overlap 0.25, triangular weight per segment (transition power 1), weighted overlap-add divided by the summed weight; the last segment is zero-padded to the segment length. `shifts` = 0.

## Measurements (2026-11-21, Apple M3 Pro 11-core, Chrome, onnxruntime-web 1.31.1)

Seconds per 343980-sample segment (7.8 s of audio). With 25% overlap, a track needs `ceil(samples / 257985)` segments.

| Model | WebGPU | WASM 9 threads | WASM 1 thread | Native CPU (onnxruntime-node) |
|---|---|---|---|---|
| 6 stems, kramp (STFT in graph) | 2.2 | 3.3 | 10.5 | 2.05 |
| 4 stems, timcsy (STFT in JS) | 0.71 + JS STFT | 2.9 + JS STFT | not measured (~9) | |

* `StemSplitio/htdemucs-onnx` (4 stems, 316 MB, STFT in graph) fails on WebGPU: "Provider type for ConstantOfShape node '/real_istft/ConstantOfShape' is not set", even with `['webgpu','wasm']`. So the 4-stem option uses timcsy's external-STFT graph.
* No NaN/Inf on WebGPU with either chosen graph. WebGPU and WASM outputs agree (mean |y| 0.03192 vs 0.03193).
* Pinned files:
  * `kramp/htdemucs-6s-webgpu-onnx@0c850a01007f48d94900b21b49a0d0ae1a17239f/htdemucs_6s.onnx`: 284797240 B; `mix` `[1,2,343980]` → `stems` `[1,6,2,343980]`.
  * `timcsy/demucs-web-onnx@92e33df61cfc9eb820272aaa62d2ef6dcf4d950d/htdemucs_embedded.onnx`: 180534758 B; `input` `[1,2,343980]` + `x` `[1,4,2048,336]` → `output` `[1,4,4,2048,336]` (freq), `add_67` `[1,4,2,343980]` (time).
* Hugging Face resolve URLs redirect to a CDN with `access-control-allow-origin: *` and Range support.
* onnxruntime-web 1.31.1's WebGPU build uses `ort-wasm-simd-threaded.asyncify.wasm` (28.7 MB), which exceeds Cloudflare Pages' 25 MiB per-file limit. It loads from jsDelivr at the pinned version (CORS + CORP `cross-origin`) instead of being bundled; the build must not emit it.

## Design

### Modules

```
src/bandsaw/separate/
  capability.ts       backend detection (WebGPU adapter, crossOriginIsolated + threads), estimate() (pure apart from detection)
  types.ts            shared types, MODELS, the Separator interface (the contract between core and UI)
  spec.ts             Demucs STFT/iSTFT for the 4-stem graph (pure)
  fake.ts             DEV-only fake separator for browser tests
  chunks.ts           normalization, segment plan, triangular weights, overlap-add (pure)
  model.ts            model URL + pinned revision, download with progress, Cache Storage
  separate.worker.ts  onnxruntime-web session; runs segments; posts progress and stems (transferred)
  separate.ts         main thread: resample to/from 44.1 kHz, worker lifecycle, cancel, backend fallback
  tracks.ts           track list and mute/solo state → audible gains and audible mono (pure)
separate-panel.ts     UI: offer bar, progress/ETA, Cancel, errors
```

### Backends and runtime

* `onnxruntime-web` from npm (MIT). Its `.wasm`/`.mjs` assets are self-hosted through Vite asset URLs (`ort.env.wasm.wasmPaths`), not a CDN.
* Detection order:
  1. WebGPU: `navigator.gpu.requestAdapter()` succeeds and the adapter isn't a fallback adapter. Session `['webgpu']` in the worker, with piece-0-style normalization nodes pinned to CPU if NaNs appear. The first segment's output is checked for NaN/Inf. On a session error or bad output, fall back to WASM and remember it for the session.
  2. Multithreaded WASM: `crossOriginIsolated` is true. `numThreads = max(1, hardwareConcurrency − 2)`, leaving headroom for audio and UI.
  3. Single-threaded WASM.
* Each model is one fp32 graph that serves every backend, loaded from its pinned revision (`MODELS` in `separate/types.ts`). The 4-stem graph needs `spec.ts` (STFT/iSTFT in JS, below).
* Cross-origin isolation: multithreaded WASM needs `SharedArrayBuffer`, so the page must be served with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless` (or `require-corp`). Owner decision: host headers, scoped to `/projects/bandsaw/*`. `credentialless` keeps the cross-origin Google Fonts working without CORP headers (Chrome, Firefox). Safari doesn't support `credentialless`, so it stays non-isolated: single-threaded WASM, with WebGPU unaffected. The site's other pages are unchanged.

### Pipeline

1. Main thread: resample the decoded `AudioBuffer` (context rate, often 48 kHz) to 44.1 kHz stereo with an `OfflineAudioContext`; duplicate mono to both channels.
2. Worker: normalize, plan segments, then for each segment `session.run` → weighted overlap-add into 6 stereo stem buffers. Post progress after each segment. Never have two `run()` calls in flight. Cancel takes effect between segments and releases the session.
3. Main thread: denormalize, resample each stem back to the context rate (OfflineAudioContext), build each stem's mono and `PeakPyramid`, and hand the stems to the engine.

### Estimate

* Shown before starting: `duration × rtf(backend)` plus the download size when the model isn't cached, e.g. `~40 s on GPU · 285 MB download (once)`.
* `rtf` seeds are measured during implementation on the dev machine for each backend. MT scales the single-thread figure by `threads × efficiency`. After each run, the measured rtf per backend is stored (an exponential moving average) and replaces the seed on that device.
* While running: ETA from the measured time per segment, and "Downloading model… n%" first.
* Rough expectations to verify: WebGPU 5–20× realtime, MT WASM about realtime, single-threaded WASM 3–6× slower than realtime.

### Playback and mixing

* `Playback` keeps one Signalsmith Stretch node, fed with all tracks as channels (2 per track; 14 with the Mix). A `ChannelSplitter` → per-track `GainNode` → stereo sum follows. One `schedule()` keeps every track sample-aligned through rate changes, loops and seeks. CPU cost grows with the channel count; measure 14 channels at 0.25× (**fallback**: one node per track, scheduled with identical anchors).
* `Engine.setTracks(buffers)` replaces the channels without moving the playhead (pause → swap → resume at the same position). `Engine.setTrackGains(gains)` ramps over ~10 ms (no clicks).
* Mute/solo (`tracks.ts`): standard semantics. If any track is soloed, only soloed tracks play; otherwise unmuted tracks play. Changes rebuild the audible mono (a sum of track monos, ~10 ms for 10 minutes), which is sent to the grain worklet and swapped into the Analyzer, spectrum, Cycle finder and note tracker.
* The original mix is a track row too. Default: after separation the Mix row stays on top, muted, so the user hears the stems (whose sum is close to the mix) and can A/B against the original with solo.

### Waveform UI

* One shared ruler, grid, loop region and playhead across every lane; lanes stack vertically (each ≥ 48 px; 7 lanes with the Mix; the view grows, then scrolls vertically when the window is too short). The note lane stays at the bottom.
* Each lane has an HTML header on the left: stem name, `M` and `S` toggle buttons (`aria-pressed`). Muted lanes are drawn dimmed; per-stem colors come from CSS variables.
* Seek, loop drag, scrub and zoom behave as today, whichever lane the pointer is over. Scrubbing plays the audible mix.
* Before separation, or after declining, the view is unchanged (one lane, no header).

### Offer and progress UI (`separate-panel.ts`)

* A bar under the header after decode: `Separate into drums, bass, other, vocals, guitar and piano? ~1 min on GPU · 285 MB download (once)` [Separate] [Not now]. While running: progress, ETA, backend name, and Cancel. Errors are shown in the existing error box, with the backend that failed.
* On devices with no usable backend, or below a memory floor (`navigator.deviceMemory < 4` where reported), the bar says separation isn't available here.

### Memory

* 6 stems × stereo × 10 min × 48 kHz × 4 B ≈ 1.4 GB, plus the original, the 44.1 kHz working copies in the worker and ~1.1 GB for the CPU session. Stem PCM is transferred (not copied) to the worklet once its mono and peaks exist, and worker buffers are released before resampling back. Target: a 10-minute track on an 8 GB desktop. Measure peak memory; if it doesn't fit, warn above a measured duration.

## Workstreams

1. `chunks.ts`, `tracks.ts`, `capability.ts` estimate math, with unit tests.
2. Worker + model download/cache + backend fallback. A dev page/script checks output against a Python Demucs reference on a short clip (target: per-stem correlation ≥ 0.999).
3. Multi-track `Playback`/`Engine` (`setTracks`, `setTrackGains`), audible-mono plumbing.
4. Multi-lane waveform rendering and lane headers.
5. Offer/progress panel, estimate calibration, errors.
6. Host headers for cross-origin isolation, docs, CONTINUITY.

## Tests

* **Unit:** segment plan and weights sum to a constant in overlaps; normalization round trip; mute/solo gain truth table; audible mono equals the sum of audible tracks; estimate formula and calibration update.
* **Browser (no real model):** an injectable fake separator (deterministic band-split "stems") drives the offer bar, progress, Cancel, lanes, M/S buttons and audible output. Assert: mute changes the analyser level, solo isolates a fake stem's frequency band, the playhead and loop stay aligned across lanes, and there are no console errors.
* **Opt-in real model** (`E2E_DEMUCS=1`, Chromium): separates a 10 s fixture on WebGPU and on WASM; stems correlate with a checked-in reference.
* **Manual:** WebGPU in Chrome, Edge and Safari; Firefox (WebGPU or fallback); timing on the owner's machine to seed the estimates.
