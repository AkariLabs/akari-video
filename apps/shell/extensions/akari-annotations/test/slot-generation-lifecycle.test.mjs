// 仮枠の生成まわりの状態の出入り（レビュー所見 2・3・5）。widget の実メソッド + 本番の形のスナップショット。
//   npm run build && node --test test/slot-generation-lifecycle.test.mjs
import './helpers/ja-language.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { createHarness, identityOf, slotSnapshot } from './helpers/slot-inspector-harness.mjs';

const KEY = 'slot:slot-2';
const ready = async () => {
  const h = createHarness();
  const identity = identityOf(h.model.snapshot);
  assert.ok(identity, '本番のスナップショットから identity が取れる');
  await h.loadGeneration(identity);
  h.aiVideoStates.set(KEY, { selected: new Set(), thumbnails: new Map(), running: false });
  return { h, identity };
};

test('所見2 完了: 生成が終わったら「生成中」を戻す', async () => {
  const { h, identity } = await ready();
  assert.deepEqual(await h.confirmAndStartGeneration(identity), { ok: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.aiVideoStates.get(KEY).running, false);
  assert.equal(h.generationStates.get(KEY), 'none');
});

test('所見2 失敗: 生成の呼び出しが落ちても「生成中」は戻り、エラーが残る', async () => {
  const { h, identity } = await ready();
  h.layerAudioService.startGenerateVideoBatch = async () => { throw new Error('boom'); };
  await h.confirmAndStartGeneration(identity);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.generationStates.get(KEY), 'none');
  assert.equal(h.aiVideoStates.get(KEY).error, 'boom');
  assert.equal(h.aiVideoStates.get(KEY).running, false);
});

test('所見2 キャンセル: 実行中に running が外されて終わっても「生成中」は戻る', async () => {
  const { h, identity } = await ready();
  h.layerAudioService.startGenerateVideoBatch = async () => { h.aiVideoStates.get(KEY).running = false; return { ok: true, candidates: [] }; };
  await h.confirmAndStartGeneration(identity);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.generationStates.get(KEY), 'none');
});

test('所見2 承認ダイアログで取りやめても「生成中」にならない', async () => {
  const Harness = (await import('./helpers/slot-inspector-harness.mjs')).createHarnessClass([], {
    ConfirmDialog: class { async open() { return false; } }
  });
  const h = createHarness({ Harness });
  const identity = identityOf(h.model.snapshot);
  await h.loadGeneration(identity);
  h.aiVideoStates.set(KEY, { selected: new Set(), thumbnails: new Map(), running: false });
  await h.confirmAndStartGeneration(identity);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.generationStates.get(KEY), 'none');
});

test('所見2 実行中に下書きを読み直しても、走っている間は「生成中」を保つ', async () => {
  const { h, identity } = await ready();
  h.aiVideoStates.get(KEY).running = true;
  await h.loadGeneration(identity);
  assert.equal(h.generationStates.get(KEY), 'generating');
  h.aiVideoStates.get(KEY).running = false;
  await h.loadGeneration(identity);
  assert.equal(h.generationStates.get(KEY), 'none');
});

test('所見3: 読み込み中に別の項目へ移って戻っても、下書きが読まれて生成 UI が出る（A → B → A）', async () => {
  const h = createHarness();
  const a = slotSnapshot('slot-2');
  const b = slotSnapshot('slot-1');
  h.model.snapshot = a;
  const identity = identityOf(a);
  const pending = h.loadGeneration(identity);
  h.model.snapshot = b; // 読み込み中に B へ移る
  await pending;
  assert.equal(h.generationDrafts.has(KEY), false, 'B を見ている間は A の下書きを置かない');
  h.model.snapshot = a; // A に戻る
  // render() の判定どおり: 読み込み済みフラグが無ければ再読み込みする。
  assert.equal(h.generationLoads.has(KEY), false, '中断した読み込みのフラグは残らない');
  await h.loadGeneration(identityOf(a));
  assert.equal(h.generationDrafts.has(KEY), true);
});

test('所見5: 「生成する」を続けて押しても、承認と生成は 1 回だけ', async () => {
  let approvals = 0;
  let batches = 0;
  const Harness = (await import('./helpers/slot-inspector-harness.mjs')).createHarnessClass([], {
    ConfirmDialog: class { async open() { approvals++; await new Promise(resolve => setImmediate(resolve)); return true; } }
  });
  const h = createHarness({ Harness });
  const identity = identityOf(h.model.snapshot);
  await h.loadGeneration(identity);
  h.aiVideoStates.set(KEY, { selected: new Set(), thumbnails: new Map(), running: false });
  h.layerAudioService.startGenerateVideoBatch = async () => { batches++; return { ok: true, candidates: [] }; };
  const first = await h.confirmAndStartGeneration(identity);
  const second = await h.confirmAndStartGeneration(identity);
  assert.equal(first.ok, true);
  assert.equal(second.ok, false, '2 回目は弾く');
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(approvals, 1);
  assert.equal(batches, 1);
  // 終わったあとは、もう一度押せる。
  const third = await h.confirmAndStartGeneration(identity);
  assert.equal(third.ok, true);
});

// --- 所見6: 下書きの参照（slot.drafts.generate.ref）---------------------------------
const tickMany = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };

test('所見6: 下書きの参照の書き込みは直列化され、素早い連続でも commit は 1 回', async () => {
  const h = createHarness();
  const writes = [];
  h.commitWrite = async request => { writes.push(request); await new Promise(resolve => setImmediate(resolve)); return { ok: true }; };
  // スナップショットは非同期にしか更新されない（ここでは更新されないまま）ので、素朴な実装は 3 回積む。
  await Promise.all([h.ensureSlotDraftRef('slot-2'), h.ensureSlotDraftRef('slot-2'), h.ensureSlotDraftRef('slot-2')]);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], { kind: 'item-field', id: 'slot-2', path: 'slot.drafts',
    value: { generate: { ref: '.akari/generation/slot-2.inputs.json' } } });
});

test('所見6: 下書きの保存が失敗したら参照は書かない。成功したあとにだけ書く', async () => {
  const h = createHarness();
  const identity = identityOf(h.model.snapshot);
  await h.loadGeneration(identity);
  const writes = [];
  h.commitWrite = async request => { writes.push(request); return { ok: true }; };
  h.persistGenerationDraft = async () => { throw new Error('disk full'); };
  assert.equal((await h.updateGenerationDraft(identity, 'inputs.prompt', '新しい指示')).ok, true);
  await tickMany();
  assert.equal(writes.length, 0, '保存に失敗したので、存在しないファイルを指す参照は書かない');
  assert.ok(h.notices.some(text => text.includes('disk full')));

  h.persistGenerationDraft = async () => {};
  await h.updateGenerationDraft(identity, 'inputs.prompt', 'もう一度');
  await tickMany();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].path, 'slot.drafts');
});

test('所見6: 参照が既にあれば何も書かない（Undo を積まない）', async () => {
  const h = createHarness({ shot: slotSnapshot('slot-2', item => {
    item.slot.drafts = { generate: { ref: '.akari/generation/slot-2.inputs.json' } };
  }) });
  const writes = [];
  h.commitWrite = async request => { writes.push(request); return { ok: true }; };
  await h.ensureSlotDraftRef('slot-2');
  assert.equal(writes.length, 0);
});
