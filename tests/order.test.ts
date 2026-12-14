import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chunkOrder } from '../src/bandsaw/notes/order.ts';

const none = () => false;

describe('chunkOrder', () => {
  it('puts the view first (left to right), then alternates outward from the playhead', () => {
    // 10 chunks of 2 s; view 6–9 s covers chunks 3 and 4; playhead in chunk 4
    assert.deepEqual(chunkOrder(10, 2, none, 6, 9, 9), [3, 4, 5, 6, 2, 7, 1, 8, 0, 9]);
  });

  it('continues outward from a playhead outside the view', () => {
    assert.deepEqual(chunkOrder(8, 2, none, 0, 3, 10), [0, 1, 5, 6, 4, 7, 3, 2]);
  });

  it('skips computed chunks and returns each chunk once', () => {
    const done = new Set([0, 3, 4]);
    const order = chunkOrder(8, 2, (i) => done.has(i), 6, 9, 9);
    assert.deepEqual(order, [5, 6, 2, 7, 1]);
    assert.equal(new Set(order).size, order.length);
  });

  it('clamps ranges outside the file and handles a zero-length view', () => {
    assert.deepEqual(chunkOrder(4, 2, none, -5, 100, 100), [0, 1, 2, 3]);
    assert.deepEqual(chunkOrder(4, 2, none, 3, 3, 3), [1, 2, 0, 3]);
  });

  it('is empty when everything is computed or there are no chunks', () => {
    assert.deepEqual(chunkOrder(5, 2, () => true, 0, 10, 0), []);
    assert.deepEqual(chunkOrder(0, 2, none, 0, 1, 0), []);
  });
});
