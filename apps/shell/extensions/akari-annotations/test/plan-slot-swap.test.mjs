import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { planSlotDrop, swapPlannedSlot } = require('../lib/common/material-replacement.js');
const { readEditV2 } = require('@akari-video/edit-store/lib/edit-v2.js');
const doc = { version: 2, output: { width: 1920, height: 1080, fps: 30 },
  sources: [{ id: 'old', path: 'assets/broll/old.mp4' }], tracks: [
  { id: 'v1', lane: 'visual', items: [{ id: 'slot', at: 30, duration: 90,
    source: { kind: 'group', canvas: { origin: 'plan', durationMode: 'fixed', intent: 'video' } },
    items: [{ id: 'child', at: 5, duration: 60,
      source: { kind: 'media', src: 'old', in: 2, out: 4, framing: { fit: 'cover' },
        transition_out: { type: 'dissolve', duration: 0.5 }, fx: [], gain_db: -3, mute: true,
        chroma_key: { color: '#00ff00', similarity: 0.2, smoothness: 0.1, spill: 0.1 } } }] }] }
] };
test('planned slot swaps one visual child and keeps frame bounds', () => {
  assert.equal(planSlotDrop(doc, 'slot', 'video').action, 'swap');
  assert.equal(planSlotDrop(doc, 'slot', 'audio').action, 'reject');
  const value = swapPlannedSlot(doc, { slotId: 'slot', relativePath: 'assets/broll/new.mp4', kind: 'video', actualDurationS: 2 });
  assert.equal(value.doc.tracks[0].items[0].items.length, 1);
  assert.equal(value.doc.tracks[0].items[0].items[0].duration, 90);
  assert.equal(value.short, true);
});

test('old plan group keeps the group and the child settings instead of becoming a media item', () => {
  const value = swapPlannedSlot(doc, { slotId: 'slot', relativePath: 'assets/broll/new.mp4', kind: 'video', actualDurationS: 2 });
  const group = value.doc.tracks[0].items[0];
  assert.equal(group.id, 'slot');
  assert.equal(group.source.kind, 'group');
  assert.deepEqual(group.source.canvas, { origin: 'plan', durationMode: 'fixed', intent: 'video' });
  assert.equal(group.items.length, 1);
  const child = group.items[0];
  assert.equal(child.id, 'child');
  assert.equal(child.at, 0);
  assert.equal(child.duration, 90);
  assert.equal(child.source.src, 'src-1');
  assert.equal(child.source.in, 0);
  assert.equal(child.source.out, 2);
  assert.deepEqual(child.source.freeze, { at_sec: 2, duration_sec: 1 });
  assert.deepEqual(child.source.framing, { fit: 'cover' });
  assert.deepEqual(child.source.transition_out, { type: 'dissolve', duration: 0.5 });
  assert.deepEqual(child.source.fx, []);
  assert.equal(child.source.gain_db, -3);
  assert.equal(child.source.mute, true);
  assert.deepEqual(child.source.chroma_key, { color: '#00ff00', similarity: 0.2, smoothness: 0.1, spill: 0.1 });
  // media に items が残らない = schema で壊れない。
  assert.doesNotThrow(() => readEditV2(value.doc));
});

test('empty image slot rejects video before insertion', () => {
  const empty = structuredClone(doc);
  empty.tracks[0].items[0].name = 'Photo [image]';
  empty.tracks[0].items[0].items = [];
  assert.equal(planSlotDrop(empty, 'slot', 'video').action, 'reject');
  assert.equal(planSlotDrop(empty, 'slot', 'image').action, 'insert');
});
