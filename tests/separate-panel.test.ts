import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { backendName, estimateText, formatSpan, progressText } from '../src/bandsaw/separate-panel.ts';
import type { Capability } from '../src/bandsaw/separate/types.ts';

const cap: Capability = { backends: ['wasm-mt'], threads: 7, note: null };

describe('formatSpan', () => {
  it('rounds to whole seconds under 30 s and to 5 s above', () => {
    assert.equal(formatSpan(0.2), '1 s');
    assert.equal(formatSpan(29.4), '29 s');
    assert.equal(formatSpan(42), '40 s');
    assert.equal(formatSpan(70), '1 min 10 s');
    assert.equal(formatSpan(120), '2 min');
    assert.equal(formatSpan(3725), '62 min 5 s');
  });
});

describe('estimate and progress text', () => {
  it('names the backend', () => {
    assert.equal(backendName('webgpu', 4), 'GPU');
    assert.equal(backendName('wasm-mt', 7), 'CPU (7 threads)');
    assert.equal(backendName('wasm', 1), 'CPU (1 thread)');
  });

  it('shows the download only when the model is not cached', () => {
    assert.equal(estimateText({ backend: 'webgpu', seconds: 70, downloadBytes: 284797240 }, cap), '~1 min 10 s on GPU · 285 MB download (once)');
    assert.equal(estimateText({ backend: 'wasm-mt', seconds: 200, downloadBytes: 0 }, cap), '~3 min 20 s on CPU (7 threads)');
  });

  it('describes each phase', () => {
    assert.deepEqual(progressText({ phase: 'download', loaded: 50, total: 200 }, cap), { text: 'Downloading model 25%', fraction: 0.25 });
    assert.deepEqual(progressText({ phase: 'download', loaded: 50, total: 0 }, cap), { text: 'Downloading model…', fraction: null });
    assert.deepEqual(progressText({ phase: 'prepare', backend: 'wasm' }, cap), { text: 'Preparing on CPU (1 thread)…', fraction: null });
    assert.deepEqual(progressText({ phase: 'separate', backend: 'webgpu', done: 3, total: 10, etaSeconds: 42 }, cap), { text: 'Separating 30% · ~40 s left', fraction: 0.3 });
    assert.deepEqual(progressText({ phase: 'separate', backend: 'webgpu', done: 0, total: 10, etaSeconds: null }, cap), { text: 'Separating 0%', fraction: 0 });
    assert.equal(progressText({ phase: 'finish' }, cap).text, 'Finishing…');
  });
});
