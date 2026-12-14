import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CHORD_LANE, layoutLanes, NOTE_LANE, RULER_HEIGHT } from '../src/bandsaw/waveform/render.ts';

const lane = (strip: boolean) => ({ notes: strip ? [] : null });

describe('layoutLanes', () => {
  it('gives one lane the whole canvas under the ruler, its strip at the bottom', () => {
    assert.deepEqual(layoutLanes(300, [lane(true)]), [{ top: RULER_HEIGHT, wave: 300 - RULER_HEIGHT - NOTE_LANE, strip: 300 - NOTE_LANE }]);
    assert.deepEqual(layoutLanes(300, [lane(false)]), [{ top: RULER_HEIGHT, wave: 300 - RULER_HEIGHT, strip: null }]);
  });

  it('gives every waveform the same height and each strip to its own lane', () => {
    const height = 16 + 7 * 60 + 5 * NOTE_LANE;
    const boxes = layoutLanes(height, [false, false, true, true, true, true, true].map(lane));
    assert.ok(boxes.every((b) => b.wave === 60));
    assert.deepEqual(boxes.map((b) => b.strip === null), [true, true, false, false, false, false, false]);
    assert.equal(boxes[2].top, RULER_HEIGHT + 2 * 60);
    assert.equal(boxes[2].strip, boxes[2].top + 60);
    assert.equal(boxes[3].top, boxes[2].strip! + NOTE_LANE); // the next lane starts under the strip
    const last = boxes[6];
    assert.equal(last.strip! + NOTE_LANE, height);
  });

  it('does not depend on which lanes have strips for the total', () => {
    const boxes = layoutLanes(500, [lane(true), lane(false), lane(true)]);
    const last = boxes[2];
    assert.equal(last.strip! + NOTE_LANE, 500);
    assert.equal(boxes[1].top, boxes[0].strip! + NOTE_LANE);
  });

  it('puts the chord lane under the ruler and the waveforms under it, filling the same canvas', () => {
    assert.equal(CHORD_LANE, 22);
    assert.deepEqual(layoutLanes(300, [lane(false)], true), [{ top: RULER_HEIGHT + CHORD_LANE, wave: 300 - RULER_HEIGHT - CHORD_LANE, strip: null }]);
    const boxes = layoutLanes(500, [lane(true), lane(false), lane(true)], true);
    assert.equal(boxes[0].top, RULER_HEIGHT + CHORD_LANE);
    assert.equal(boxes[2].strip! + NOTE_LANE, 500);
    assert.ok(boxes.every((b) => b.wave === boxes[0].wave));
    assert.deepEqual(layoutLanes(400, [lane(true)], false), layoutLanes(400, [lane(true)]));
  });
});
