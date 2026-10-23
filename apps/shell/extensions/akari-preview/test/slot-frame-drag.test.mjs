import assert from 'node:assert/strict';
import test from 'node:test';
import { slotFrameFromDrag } from '../lib/common/slot-frame-drag.js';

const output = { width: 1920, height: 1080 };
const frame = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
const drag = (mode, dx, dy, options, from = frame) => slotFrameFromDrag(from, mode, { dx, dy }, output, options);

test('move shifts x / y only and keeps the size', () => {
  assert.deepEqual(drag('move', 192, 108), { x: 0.35, y: 0.35, w: 0.5, h: 0.5 });
  assert.deepEqual(drag('move', -96, 54), { x: 0.2, y: 0.3, w: 0.5, h: 0.5 });
});

test('move is clamped so the box stays inside the output', () => {
  assert.deepEqual(drag('move', 99999, 99999), { x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
  assert.deepEqual(drag('move', -99999, -99999), { x: 0, y: 0, w: 0.5, h: 0.5 });
});

test('move can leave the output when clamp is off', () => {
  assert.deepEqual(drag('move', 1920, -1080, { clamp: false }), { x: 1.25, y: -0.75, w: 0.5, h: 0.5 });
});

test('se grows from the top-left corner and keeps it fixed', () => {
  assert.deepEqual(drag('se', 192, 108), { x: 0.25, y: 0.25, w: 0.6, h: 0.6 });
});

test('nw grows toward the top-left and keeps the bottom-right corner fixed', () => {
  assert.deepEqual(drag('nw', -192, -108), { x: 0.15, y: 0.15, w: 0.6, h: 0.6 });
});

test('ne keeps the bottom-left corner fixed', () => {
  assert.deepEqual(drag('ne', 192, -108), { x: 0.25, y: 0.15, w: 0.6, h: 0.6 });
});

test('sw keeps the top-right corner fixed', () => {
  assert.deepEqual(drag('sw', -192, 108), { x: 0.15, y: 0.25, w: 0.6, h: 0.6 });
});

test('a corner drag cannot push the moving edge outside the output', () => {
  assert.deepEqual(drag('se', 99999, 99999), { x: 0.25, y: 0.25, w: 0.75, h: 0.75 });
  assert.deepEqual(drag('nw', -99999, -99999), { x: 0, y: 0, w: 0.75, h: 0.75 });
});

test('size never goes below the minimum and never flips', () => {
  assert.deepEqual(drag('se', -99999, -99999), { x: 0.25, y: 0.25, w: 0.05, h: 0.05 });
  assert.deepEqual(drag('nw', 99999, 99999), { x: 0.7, y: 0.7, w: 0.05, h: 0.05 });
  assert.deepEqual(drag('se', -99999, -99999, { minSize: 0.2 }), { x: 0.25, y: 0.25, w: 0.2, h: 0.2 });
});

test('values are rounded to four decimals', () => {
  assert.deepEqual(drag('move', 1, 1), { x: 0.2505, y: 0.2509, w: 0.5, h: 0.5 });
});

test('zero or invalid delta leaves the frame unchanged', () => {
  assert.deepEqual(drag('move', 0, 0), frame);
  assert.deepEqual(drag('se', NaN, Infinity), frame);
});
