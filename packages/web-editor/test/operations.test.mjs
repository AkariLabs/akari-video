import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fragmentSlots } from '../src/fragment-slots.mjs';
import { onlyRegistersExport } from '../src/export-registration.mjs';
import { applyOperations, TITLE_FRAGMENT_PATH } from '../src/operations.mjs';

const sample = JSON.parse(readFileSync(new URL('../../../test-project/edit.json', import.meta.url), 'utf8'));
const durations = new Map([['main', 10], ['a-1', 2], ['a-2', 2], ['a-3', 30]]);
const find = (edit, id) => edit.tracks.flatMap(track => track.items).find(item => item.id === id);
const run = (operations, edit = sample, slots) => applyOperations(edit, operations, { durations, slots });

test('trim は後続を詰め、ほかのトラックの中身を消さず、入力を変えない', () => {
  const before = JSON.stringify(sample);
  const withTitle = run([{ type: 'add-text', at: 100, duration: 60, text: 'a' }]).edit;
  const { edit } = run([{ type: 'trim', id: 'cut-1', duration: 90 }], withTitle);
  assert.deepEqual([find(edit, 'cut-1').duration, find(edit, 'cut-1').source.out], [90, 3]);
  assert.equal(find(edit, 'cut-2').at, 90);
  assert.equal(find(edit, 'n-0002').at, 120);
  assert.equal(find(edit, 'bgm').at, 0);
  assert.deepEqual([find(edit, 'title-1').at, find(edit, 'title-1').duration], [100, 60]);
  assert.equal(JSON.stringify(sample), before);
});

test('trim で伸ばすと後続を送り、素材の長さは超えられない', () => {
  const { edit } = run([{ type: 'trim', id: 'cut-1', duration: 200 }]);
  assert.equal(find(edit, 'cut-2').at, 200);
  assert.equal(find(edit, 'n-0002').at, 230);
  assert.ok(Math.abs(find(edit, 'cut-1').source.out - 200 / 30) < 1e-9);
  assert.throws(() => run([{ type: 'trim', id: 'cut-2', duration: 151 }]), /150/u);
});

test('trim は消える演出を新しい終わりに残す', () => {
  const edit = structuredClone(sample);
  find(edit, 'cut-1').fade_out = 0.5;
  assert.equal(find(run([{ type: 'trim', id: 'cut-1', duration: 60 }], edit).edit, 'cut-1').fade_out, 0.5);
});

test('ripple: false は重なる延長を拒否する', () => {
  assert.throws(() => run([{ type: 'trim', id: 'cut-1', duration: 160, ripple: false }]), { code: 'invalid_operation' });
});

test('テロップの追加と文字の変更は source.params だけを使う', () => {
  const added = run([{ type: 'add-text', at: 0, duration: 30, text: '<b>一</b>' }]);
  assert.deepEqual(added.createdIds, ['title-1']);
  assert.equal(added.needsTitleFragment, true);
  assert.deepEqual(find(added.edit, 'title-1').source, { kind: 'html', path: TITLE_FRAGMENT_PATH, params: { title: '<b>一</b>' } });
  const slots = new Map([[TITLE_FRAGMENT_PATH, ['title']]]);
  const { edit } = run([{ type: 'set-text', id: 'title-1', text: '二' }], added.edit, slots);
  assert.equal(find(edit, 'title-1').source.params.title, '二');
  assert.throws(() => run([{ type: 'set-text', id: 'title-1', slot: '__proto__', text: 'x' }], added.edit, slots));
  assert.throws(() => run([{ type: 'set-text', id: 'cut-1', text: 'x' }]));
});

test('分割・削除・移動', () => {
  const split = run([{ type: 'split', id: 'cut-1', frame: 60 }]);
  assert.equal(split.createdIds.length, 1);
  assert.equal(find(split.edit, split.createdIds[0]).at, 60);
  assert.equal(find(run([{ type: 'remove', id: 'cut-1' }]).edit, 'cut-2').at, 0);
  assert.throws(() => run([{ type: 'move', id: 'cut-2', at: 100 }]), /cut-1/u);
});

test('1 つでも不正な操作があれば全体を拒否する', () => {
  for (const bad of [{ type: 'constructor' }, { type: 'trim', id: 'cut-1', duration: 1.5 }, { type: 'trim', id: 'none', duration: 3 }, null]) {
    assert.throws(() => run([{ type: 'trim', id: 'cut-1', duration: 90 }, bad]), { code: 'invalid_operation' });
  }
});

test('断片の枠を既定の文字つきで読む', () => {
  assert.deepEqual(fragmentSlots('<!-- <i data-akari-slot="x"></i> --><p data-akari-slot="title">A &amp; <b>B</b></p><i data-akari-slot=\'sub\'></i>'),
    [{ slot: 'title', fallback: 'A & B' }, { slot: 'sub', fallback: '' }]);
});

test('書き出しの登録だけの変更を見分ける', () => {
  const after = { ...sample, sources: [...sample.sources, { id: 'x', path: 'exports/x.mp4', proxy: null }] };
  assert.equal(onlyRegistersExport(sample, after), true);
  assert.equal(onlyRegistersExport(sample, { ...after, tracks: [] }), false);
});
