import assert from 'node:assert/strict';
import test from 'node:test';
import { apply, durationFrames, emptyEdit, findItem, mainTrack } from '../src/operations.mjs';

const media = {
  a: { name: 'a.mp4', path: 'media/a.mp4', kind: 'video', duration: 6 },
  b: { name: 'b.mp4', path: 'media/b.mp4', kind: 'video', duration: 4 },
  photo: { name: 'photo.jpg', path: 'media/photo.jpg', kind: 'image', duration: 0 },
  song: { name: 'song.mp3', path: 'media/song.m4a', kind: 'audio', duration: 30 },
};
const start = () => apply(emptyEdit(), [{ type: 'add-media', src: 'a' }, { type: 'add-media', src: 'b' }], media).edit;
const layout = edit => mainTrack(edit).items.map(item => [item.id, item.at, item.duration]);

test('素材は本編の最後に隙間なく並び、入力は変わらない', () => {
  const empty = emptyEdit();
  const { edit, createdIds } = apply(empty, [{ type: 'add-media', src: 'a' }, { type: 'add-media', src: 'photo' }], media);
  assert.deepEqual(createdIds, ['cut-1', 'cut-2']);
  assert.deepEqual(layout(edit), [['cut-1', 0, 180], ['cut-2', 180, 90]]);
  assert.equal(empty.tracks.length, 0);
});

test('長い曲は本編の終わりにそろえ、本編がなければそのまま置く', () => {
  const placed = apply(start(), [{ type: 'add-media', src: 'song', at: 60 }], media).edit;
  const { item } = findItem(placed, 'audio-1');
  assert.deepEqual([item.at, item.duration, item.source.out], [60, 240, 8]);
  assert.equal(durationFrames(placed), 300);
  assert.equal(durationFrames(apply(emptyEdit(), [{ type: 'add-media', src: 'song' }], media).edit), 900);
});

test('先頭を切ると後ろが詰まり、素材より前には戻せない', () => {
  const edit = apply(start(), [{ type: 'trim-start', id: 'cut-1', delta: 30 }], media).edit;
  assert.deepEqual(layout(edit), [['cut-1', 0, 150], ['cut-2', 150, 120]]);
  assert.equal(findItem(edit, 'cut-1').item.source.in, 1);
  assert.throws(() => apply(edit, [{ type: 'trim-start', id: 'cut-1', delta: -31 }], media));
});

test('分割しても全体の長さと素材の続きが保たれる', () => {
  const { edit } = apply(start(), [{ type: 'split', id: 'cut-1', frame: 60 }], media);
  const items = mainTrack(edit).items;
  assert.equal(items.length, 3);
  assert.equal(durationFrames(edit), 300);
  assert.equal(items[0].source.out, items[1].source.in);
});

test('並べ替えても隙間ができない', () => {
  assert.deepEqual(layout(apply(start(), [{ type: 'reorder', id: 'cut-2', index: 0 }], media).edit), [['cut-2', 0, 120], ['cut-1', 120, 180]]);
});

test('素材を消すと使っているクリップも消え、空のトラックは残らない', () => {
  const edit = apply(start(), [{ type: 'remove-source', src: 'a' }, { type: 'remove-source', src: 'b' }], media).edit;
  assert.deepEqual([edit.sources, edit.tracks], [[], []]);
});

test('1 つでも当てられない操作があれば全体を拒否する', () => {
  const edit = start();
  const before = JSON.stringify(edit);
  assert.throws(() => apply(edit, [{ type: 'set', id: 'cut-1', opacity: 0.5 }, { type: 'set', id: 'nothing', opacity: 1 }], media));
  assert.throws(() => apply(edit, [{ type: 'set', id: 'cut-1', opacity: 4 }], media));
  assert.throws(() => apply(edit, [{ type: 'add-media', src: 'unknown' }], media));
  assert.equal(JSON.stringify(edit), before);
});
