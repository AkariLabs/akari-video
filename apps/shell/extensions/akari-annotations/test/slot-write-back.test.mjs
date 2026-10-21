// 仮枠のパネル編集の書き戻り（contract-2026-10-21-placeholder-v1.md §1.1・§10）。
// パネル → slotPanelPatch → 既存の item-field（updateTreeV2Item で { slot } を当てる）→ edit.json の往復を見る。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { slotPanelPatch } = require('../lib/common/slot-panel.js');
const { updateTreeV2Item } = require('../lib/common/edit-v2-mutations.js');
const { slotState } = require('@akari-video/edit-store');

const doc = () => ({
  version: 2,
  output: { width: 1920, height: 1080, fps: 30 },
  sources: [{ id: 'src-1', path: 'assets/broll/shop.mp4' }],
  tracks: [{
    id: 'v1', lane: 'visual', items: [
      { id: 'clip-1', at: 0, duration: 90, source: { kind: 'media', src: 'src-1', in: 0, out: 3 } },
      {
        id: 'slot-1', at: 90, duration: 120,
        source: { kind: 'slot' },
        slot: { route: 'generate', expects: { kind: 'video' }, intent: '店の寄り' }
      }
    ]
  }]
});

const item = (value, id = 'slot-1') => value.tracks[0].items.find(entry => entry.id === id);

/** ウィジェットの item-field 書き込みと同じ形（path は 'slot.*'）。 */
const write = (document, path, value) => updateTreeV2Item(document, 'slot-1', { slot: slotPanelPatch(item(document), path, value) });

test('目的の編集は slot 欄へだけ書き、source・id・尺は動かさない', () => {
  const before = doc();
  const after = write(before, 'slot.intent', 'ゆっくり回り込む寄り');
  assert.deepEqual(item(after).slot, {
    route: 'generate', expects: { kind: 'video' }, intent: 'ゆっくり回り込む寄り'
  });
  assert.deepEqual(item(after).source, { kind: 'slot' });
  assert.equal(item(after).at, 90);
  assert.equal(item(after).duration, 120);
  assert.deepEqual(item(before).slot.intent, '店の寄り', '元の文書は変わらない');
});

test('作り方・下書き・設定は積み上がり、状態は編集のたびに導出し直される', () => {
  let value = doc();
  for (const [path, next] of [
    ['slot.route', 'author'],
    ['slot.drafts', { author: { ref: 'parts/title.html' } }],
    ['slot.frame', { x: 0.5, y: 0.14, w: 0.44, h: 0.58 }],
    ['slot.fit', 'cover'],
    ['slot.on_short', 'freeze'],
    ['slot.look', 'presets/looks/warm.json'],
    ['slot.audio_defaults', { gain_db: -18, ducking: true }]
  ]) value = write(value, path, next);
  assert.deepEqual(item(value).slot, {
    route: 'author',
    expects: { kind: 'video' },
    intent: '店の寄り',
    drafts: { author: { ref: 'parts/title.html' } },
    frame: { x: 0.5, y: 0.14, w: 0.44, h: 0.58 },
    fit: 'cover',
    on_short: 'freeze',
    look: 'presets/looks/warm.json',
    audio_defaults: { gain_db: -18, ducking: true }
  });
  assert.equal(slotState(item(value)), 'empty');
});

test('埋まった item の slot 欄も同じ経路で編集でき、状態は「埋まった」のまま', () => {
  const value = doc();
  item(value).source = { kind: 'media', src: 'src-1', in: 0, out: 4 };
  const after = write(value, 'slot.intent', '差し替えた後のメモ');
  assert.equal(item(after).source.kind, 'media');
  assert.equal(item(after).slot.intent, '差し替えた後のメモ');
  assert.equal(slotState(item(after)), 'filled');
});

test('壊れた値は edit.json に届かない（例外は i18n キー付き）', () => {
  const value = doc();
  assert.throws(() => write(value, 'slot.frame', { x: 0.8, y: 0, w: 0.4, h: 1 }),
    error => error.key === 'annotations.slotPanel.message.invalidFrame');
  assert.throws(() => write(value, 'slot.route', 'hyperframes'),
    error => error.key === 'annotations.slotPanel.message.invalidRoute');
  assert.deepEqual(item(value).slot.frame, undefined);
});
