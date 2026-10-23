// 仮枠（source.kind: "slot"）の生成の下書き: 置き場は .akari/generation/<itemId>.inputs.json、
// 素材 sidecar は作らない。候補の生成も同じ下書きを --inputs で渡す。
import './timeline-harness-dependencies.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { setLanguage } from '@akari-video/i18n';
import { after as resetLanguageAfter } from 'node:test';
setLanguage('ja');
resetLanguageAfter(() => setLanguage(undefined));
const { AkariAnnotationsServiceImpl } = await import('../lib/node/akari-annotations-service.js');
const { slotDraftFromSaved, slotGenerationDraftRef, slotInitialDraft } = await import('../lib/common/slot-generation.js');

const slotEdit = () => ({
  version: 2, output: { fps: 30 }, sources: [],
  tracks: [{ id: 'visual', lane: 'visual', items: [
    { id: 'group-1', at: 0, duration: 360, items: [
      { id: 'slot-a', name: '寄り', at: 0, duration: 180, source: { kind: 'slot' },
        slot: { route: 'generate', intent: 'ゆっくり回り込む寄り', expects: { kind: 'video' } } }
    ] }
  ] }]
});

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'akari-slot-generation-'));
  await writeFile(path.join(root, 'edit.json'), JSON.stringify(slotEdit()));
  return root;
}
const requestFor = (root, extra = {}) => ({
  projectRootUri: pathToFileURL(root).toString(), itemId: 'slot-a', modelId: 'fal:h3-i2v',
  inputs: { prompt: '手触りの寄り', first_frame: null, reference_images: [], reference_videos: [], reference_audios: [], extra: {} },
  output: { duration_s: 6, resolution: '768P' }, ...extra
});

test('仮枠の下書きは .akari/generation/<itemId>.inputs.json に書かれ、読み戻せる（入れ子の group の中でも）', async () => {
  const root = await fixture();
  try {
    const before = await readFile(path.join(root, 'edit.json'), 'utf8');
    const service = new AkariAnnotationsServiceImpl();
    const result = await service.writeGenerationDraft(requestFor(root));
    assert.deepEqual(result, { ok: true, path: slotGenerationDraftRef('slot-a') });
    const saved = JSON.parse(await readFile(path.join(root, result.path), 'utf8'));
    assert.equal(saved.kind, 'video');
    assert.equal(saved.status, 'planned');
    const draft = slotDraftFromSaved(saved);
    assert.equal(draft.modelId, 'fal:h3-i2v');
    assert.equal(draft.inputs.prompt, '手触りの寄り');
    assert.equal(draft.output.duration_s, 6);

    // 2 回目は同じ場所を上書きする。素材 sidecar も edit.json の書き換えも起きない。
    await service.writeGenerationDraft(requestFor(root, { inputs: { ...requestFor(root).inputs, prompt: '二回目' } }));
    assert.equal(slotDraftFromSaved(JSON.parse(await readFile(path.join(root, result.path), 'utf8'))).inputs.prompt, '二回目');
    assert.equal(await readFile(path.join(root, 'edit.json'), 'utf8'), before);
    assert.deepEqual((await readdir(root)).sort(), ['.akari', 'edit.json']);
    assert.deepEqual((await readdir(path.join(root, '.akari', 'generation'))).sort(), ['slot-a.inputs.json']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('仮枠の itemId が不正なら書かない', async () => {
  const root = await fixture();
  try {
    const service = new AkariAnnotationsServiceImpl();
    await assert.rejects(() => service.writeGenerationDraft(requestFor(root, { itemId: '../escape' })));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('候補の生成は仮枠の下書きを --inputs に渡す（尺は枠から、素材パスは空）', async () => {
  const root = await fixture();
  try {
    const service = new AkariAnnotationsServiceImpl();
    await service.writeGenerationDraft(requestFor(root));
    const calls = [];
    service.generationCli = {
      startCandidateWithInputs: async (...args) => { calls.push(args); return { ok: false, reason: '検証用の停止', stdout: '' }; }
    };
    const batch = { projectRootUri: pathToFileURL(root).toString(), itemId: 'slot-a', models: ['fal:h3-i2v'] };
    const estimate = await service.estimateVideoBatch(batch);
    assert.equal(estimate.models[0].error, undefined);
    assert.equal(typeof estimate.models[0].estimateUsd, 'number');
    await service.startGenerateVideoBatch({ ...batch, approved: true });
    assert.equal(calls.length, 1);
    const [projectRoot, itemId, modelId, inputsPath] = calls[0];
    assert.equal(path.basename(inputsPath), 'slot-a.inputs.json');
    assert.equal(itemId, 'slot-a');
    assert.equal(modelId, 'fal:h3-i2v');
    assert.ok(path.resolve(inputsPath).startsWith(path.resolve(projectRoot)));
    // 進捗の置き場は素材 sidecar ではなく .akari/generation/ の中。
    assert.deepEqual((await readdir(root)).sort(), ['.akari', 'edit.json']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('初回の下書きは既定モデル・枠の尺・仮枠の目的から作る', () => {
  const draft = slotInitialDraft({ modelId: 'fal:h3-i2v', durationSeconds: 6, intent: ' 寄り ', resolution: '768P' });
  assert.equal(draft.modelId, 'fal:h3-i2v');
  assert.equal(draft.inputs.prompt, '寄り');
  assert.equal(draft.inputs.first_frame, null);
  assert.equal(draft.output.duration_s, 6);
  assert.equal(slotInitialDraft({ modelId: 'x', durationSeconds: 3 }).inputs.prompt, null);
  assert.equal(slotDraftFromSaved({ kind: 'still' }), undefined);
  assert.equal(slotDraftFromSaved(null), undefined);
});
