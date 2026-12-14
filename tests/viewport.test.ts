import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { close } from './close.ts';
import { MIN_SECONDS_PER_PIXEL, Viewport } from '../src/bandsaw/waveform/viewport.ts';

describe('Viewport', () => {
  it('fits the whole track on construction', () => {
    const v = new Viewport(100, 500);
    assert.equal(v.start, 0);
    close(v.secondsPerPixel, 0.2);
    close(v.end, 100);
  });

  it('cannot zoom out past fit or in past the minimum', () => {
    const v = new Viewport(100, 500);
    v.zoomAt(250, 0.1);
    close(v.secondsPerPixel, 0.2);
    assert.equal(v.start, 0);
    v.zoomAt(250, 1e9);
    assert.equal(v.secondsPerPixel, MIN_SECONDS_PER_PIXEL);
    assert.equal(MIN_SECONDS_PER_PIXEL, 0.000125);
  });

  it('clamps the start at both ends when panning', () => {
    const v = new Viewport(100, 500);
    v.zoomAt(0, 4); // 0.05 s/px, 25 s visible
    v.pan(-1000);
    assert.equal(v.start, 0);
    v.pan(1e6);
    close(v.start, 75);
    close(v.end, 100);
    v.pan(-100); // 5 s earlier
    close(v.start, 70);
  });

  it('zoomAt keeps the time under the anchor fixed', () => {
    const v = new Viewport(100, 500);
    v.zoomAt(100, 4);
    v.pan(300);
    for (const [x, f] of [[123, 2], [400, 3], [0, 1.5], [250, 0.5]] as const) {
      const t = v.xToTime(x);
      v.zoomAt(x, f);
      close(v.xToTime(x), t, 9);
    }
  });

  it('zoomAt at the edges stays inside the track', () => {
    const v = new Viewport(100, 500);
    v.zoomAt(500, 4);
    close(v.end, 100);
    v.zoomAt(0, 0.5);
    assert.ok(v.start >= 0);
    assert.ok(v.end <= 100 + 1e-9);
  });

  it('ignores invalid zoom factors', () => {
    const v = new Viewport(100, 500);
    v.zoomAt(10, 2);
    const spp = v.secondsPerPixel;
    for (const f of [0, -1, NaN, Infinity]) v.zoomAt(10, f);
    assert.equal(v.secondsPerPixel, spp);
  });

  it('timeToX and xToTime round trip', () => {
    const v = new Viewport(60, 800);
    v.zoomAt(200, 5);
    v.pan(123);
    for (const x of [0, 1, 399.5, 800]) close(v.timeToX(v.xToTime(x)), x, 9);
    assert.equal(v.timeToX(v.start), 0);
    close(v.timeToX(v.end), 800);
  });

  it('setWidth keeps a zoomed view and re-fits a fitted one', () => {
    const v = new Viewport(100, 500);
    v.setWidth(1000);
    close(v.secondsPerPixel, 0.1);
    close(v.end, 100);
    v.setWidth(250);
    close(v.secondsPerPixel, 0.4);
    v.zoomAt(0, 4);
    v.pan(200);
    const { start, secondsPerPixel } = v;
    v.setWidth(300);
    close(v.start, start);
    assert.equal(v.secondsPerPixel, secondsPerPixel);
    v.setWidth(100000); // wider than the zoom allows: clamp to fit
    assert.equal(v.start, 0);
    close(v.end, 100);
  });

  it('setWidth clamps the start when the view would run past the end', () => {
    const v = new Viewport(100, 500);
    v.zoomAt(0, 4);
    v.pan(1e6); // start = 75
    v.setWidth(1000);
    assert.ok(v.end <= 100 + 1e-9);
    close(v.start, 50);
  });

  it('ensureVisible leaves visible times alone and pages off-screen ones to ~10% in', () => {
    const v = new Viewport(100, 500);
    v.zoomAt(0, 5); // 0.04 s/px, 20 s visible
    v.ensureVisible(10);
    assert.equal(v.start, 0);
    v.ensureVisible(30);
    close(v.start, 28);
    close(v.timeToX(30), 50);
    v.ensureVisible(5); // behind the view (loop wrap)
    close(v.start, 3);
    v.ensureVisible(99);
    close(v.end, 100);
    v.ensureVisible(1);
    assert.equal(v.start, 0);
  });

  it('handles degenerate sizes without NaN', () => {
    for (const v of [new Viewport(0, 500), new Viewport(100, 0), new Viewport(0, 0)]) {
      v.zoomAt(0, 2);
      v.pan(10);
      v.ensureVisible(5);
      v.setWidth(v.width);
      v.fit();
      for (const n of [v.start, v.secondsPerPixel, v.end, v.timeToX(1), v.xToTime(1)]) {
        assert.equal(Number.isFinite(n), true);
      }
      assert.equal(v.start, 0);
      assert.ok(v.secondsPerPixel >= MIN_SECONDS_PER_PIXEL);
    }
    const v = new Viewport(100, 0);
    v.setWidth(500);
    close(v.secondsPerPixel, 0.2);
  });

  it('a track shorter than one pixel-width at max zoom is shown at max zoom', () => {
    const v = new Viewport(0.05, 1000); // fit would be 0.00005 s/px
    assert.equal(v.secondsPerPixel, MIN_SECONDS_PER_PIXEL);
    assert.equal(v.start, 0);
  });
});
