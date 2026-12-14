import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { close } from './close.ts';
import {
  chooseBackends,
  estimateSeconds,
  loadCalibration,
  saveCalibration,
  secondsPerSegment,
  speedup,
  updateCalibration,
} from '../src/bandsaw/separate/capability.ts';

describe('chooseBackends', () => {
  it('orders webgpu, wasm-mt, wasm and keeps two cores free', () => {
    const c = chooseBackends({ gpu: true, isolated: true, cores: 11 });
    assert.deepEqual(c, { backends: ['webgpu', 'wasm-mt', 'wasm'], threads: 9, note: null });
  });

  it('skips what is unavailable and never uses fewer than one thread', () => {
    assert.deepEqual(chooseBackends({ gpu: false, isolated: false, cores: 2 }), { backends: ['wasm'], threads: 1, note: null });
    assert.deepEqual(chooseBackends({ gpu: false, isolated: true, cores: 4 }).backends, ['wasm-mt', 'wasm']);
  });

  it('notes low memory and missing WebAssembly', () => {
    assert.match(chooseBackends({ gpu: true, isolated: false, cores: 8, memory: 2 }).note ?? '', /memory/);
    assert.equal(chooseBackends({ gpu: true, isolated: false, cores: 8, memory: 8 }).note, null);
    const none = chooseBackends({ gpu: false, isolated: false, cores: 8, wasm: false });
    assert.deepEqual(none.backends, []);
    assert.ok(none.note);
  });
});

describe('estimate', () => {
  it('reproduces the measured seeds', () => {
    assert.equal(secondsPerSegment('htdemucs_6s', 'webgpu', 9), 2.2);
    assert.equal(secondsPerSegment('htdemucs_6s', 'wasm', 9), 10.1);
    close(secondsPerSegment('htdemucs_6s', 'wasm-mt', 9), 10.1 / 2.6, 6); // single / (1 + 8 × 0.2)
    assert.equal(speedup(1), 1);
  });

  it('multiplies by the segment count', () => {
    close(estimateSeconds('htdemucs_6s', 'webgpu', 1, 0.5), 2.2, 6); // one segment
    close(estimateSeconds('htdemucs_6s', 'webgpu', 1, 60), 11 * 2.2, 6); // ceil(60 s × 44100 / 257985) = 11
    assert.ok(estimateSeconds('htdemucs', 'webgpu', 1, 60) < estimateSeconds('htdemucs_6s', 'wasm', 1, 60));
  });
});

describe('calibration', () => {
  it('averages measurements and normalizes wasm-mt to one thread', () => {
    let cal = updateCalibration({}, 'htdemucs_6s', 'webgpu', 1, 4);
    assert.equal(secondsPerSegment('htdemucs_6s', 'webgpu', 1, cal), 4);
    cal = updateCalibration(cal, 'htdemucs_6s', 'webgpu', 1, 2);
    assert.equal(secondsPerSegment('htdemucs_6s', 'webgpu', 1, cal), 3);
    assert.equal(secondsPerSegment('htdemucs_6s', 'wasm', 1, cal), 10.1); // other backends keep their seed

    const mt = updateCalibration({}, 'htdemucs', 'wasm-mt', 9, 3);
    close(secondsPerSegment('htdemucs', 'wasm-mt', 9, mt), 3, 6);
    close(secondsPerSegment('htdemucs', 'wasm-mt', 3, mt), (3 * speedup(9)) / speedup(3), 6);
  });
});

describe('calibration storage', () => {
  const store = new Map<string, string>();
  const stub = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  const install = (impl: unknown) => Object.defineProperty(globalThis, 'localStorage', { value: impl, configurable: true });
  afterEach(() => {
    store.clear();
    Reflect.deleteProperty(globalThis, 'localStorage');
  });

  it('round-trips and ignores junk', () => {
    install(stub);
    saveCalibration({ 'htdemucs:wasm': 8 });
    assert.deepEqual(loadCalibration(), { 'htdemucs:wasm': 8 });
    store.set('bandsaw.separation.speed.v1', '{"a":"x","b":-1,"c":2}');
    assert.deepEqual(loadCalibration(), { c: 2 });
    store.set('bandsaw.separation.speed.v1', 'not json');
    assert.deepEqual(loadCalibration(), {});
  });

  it('survives throwing or missing storage', () => {
    install({
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    assert.deepEqual(loadCalibration(), {});
    saveCalibration({ x: 1 });
    Reflect.deleteProperty(globalThis, 'localStorage');
    assert.deepEqual(loadCalibration(), {});
  });
});
