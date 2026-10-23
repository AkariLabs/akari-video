import assert from 'node:assert/strict';
import test from 'node:test';
import { slotCardProjection } from '../lib/common/slot-card-projection.js';

// 構造だけ写した fixture: 最下段に全面 html 2 件、途中の段と最上段に slot、hidden の段に slot。
const tracks = [{ id: 'bg' }, { id: 'photos' }, { id: 'v1' }, { id: 'ghost' }];
const trackZ = { bg: 0, photos: 1, v1: 2, ghost: 3 };
const zForTrack = id => trackZ[id];
const output = { width: 1920, height: 1080 };
const frame = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
const cards = [
  { id: 'a', name: 'A', intent: 'first', at: 10, duration: 5, track: 2, frame },
  { id: 'b', name: '', at: 12, duration: 5, track: 2 },
  { id: 'c', name: 'C', at: 12, duration: 3, track: 1, frame },
  { id: 'd', name: 'D', at: 10, duration: 20, track: 3, frame }
];
const project = (t, hidden, zForItem) => slotCardProjection(cards, tracks, t, output, zForTrack, hidden, zForItem);

test('cards in the time range are projected with the frame box in output px', () => {
  assert.deepEqual(project(11, ['ghost']), [{
    id: 'a', trackId: 'v1', z: 2, name: 'A', intent: 'first', box: { x: 480, y: 270, w: 960, h: 540 }
  }]);
});

test('a card without a frame covers the whole output', () => {
  const [full] = project(16, ['ghost']);
  assert.equal(full.id, 'b');
  assert.deepEqual(full.box, { x: 0, y: 0, w: 1920, h: 1080 });
});

test('every card at the same time is returned, lower track first, above the html background z', () => {
  const result = project(13, ['ghost']);
  assert.deepEqual(result.map(c => [c.id, c.trackId]), [['c', 'photos'], ['a', 'v1'], ['b', 'v1']]);
  const htmlBackgroundZ = zForTrack('bg');
  assert.ok(result.every(c => c.z > htmlBackgroundZ));
  assert.ok(result[0].z < result[1].z);
});

test('hidden tracks are not projected and the range is half open', () => {
  assert.equal(project(11, []).some(c => c.id === 'd'), true);
  assert.equal(project(11, new Set(['ghost'])).some(c => c.id === 'd'), false);
  assert.deepEqual(project(15, ['ghost']).map(c => c.id), ['b']);
  assert.deepEqual(project(9.99, ['ghost']), []);
});

test('per-item stack z overrides the track z and unknown tracks are skipped', () => {
  const z = project(13, ['ghost'], (id, trackZValue) => id === 'c' ? 50 : trackZValue);
  assert.equal(z.at(-1).id, 'c');
  const orphan = slotCardProjection([{ id: 'x', at: 0, duration: 1, track: 9 }], tracks, 0.5, output, zForTrack);
  assert.deepEqual(orphan, []);
});
