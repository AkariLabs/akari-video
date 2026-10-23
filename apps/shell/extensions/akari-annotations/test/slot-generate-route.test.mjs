// 仮枠の「AI で作る」: 右パネルに生成の下書きと「生成する」、採用は bindSlot。
// widget の実メソッドは AST で取り出し、偽の依存で動かす（ソースの文字列照合だけにしない）。
import './helpers/ja-language.mjs';
import { readInspectorSource } from './helpers/inspector-source.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';

import { TREE_ITEM_SECTIONS } from '../lib/browser/inspector/sections/tree-item-sections.js';
import { generationFields } from '../lib/browser/inspector/generation-fields.js';
import * as slotGeneration from '../lib/common/slot-generation.js';
import { slotDraftPatch } from '../lib/common/slot-panel.js';

const { adoptSlotCandidate, slotGenerationIdentity } = slotGeneration;

const model = {
  kind: 'video', id: 'fal:h3-i2v', family: 'MiniMax H3',
  inputs: { first_frame: 'optional', last_frame: 'optional', reference_images: { max: 0 }, reference_audios: { max: 0 }, negative_prompt: false },
  duration: { kind: 'range', min: 5, max: 15 }, resolutions: ['720p'], audio_out: true, as_of: '2026-09-12',
  price: { by_resolution: { '720p': 0.06 } }
};
const required = { ...model, id: 'fal:kling-v3-standard-i2v', family: 'Kling', inputs: { ...model.inputs, first_frame: 'required' } };

const slot = (extra = {}) => ({
  route: 'generate', expects: { kind: 'video' }, intent: '手触りが伝わる寄り',
  frame: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, fit: 'cover', on_short: 'freeze', ...extra
});
const snapshot = (overrides = {}) => ({
  kind: 'item', id: 'slot-1', itemKind: 'item', trackId: 'v1',
  outputStart: 0, playheadSeconds: 0, duration: 6, durationFrames: 180,
  sourceKind: 'slot', source: { kind: 'slot' }, slot: slot(),
  trackName: '映像', clipName: '仮枠', ...overrides
});
const fieldsFor = (calls = []) => generationFields({
  snapshot: {}, catalogRow: model,
  draft: { modelId: model.id, inputs: { prompt: '寄り', first_frame: null, last_frame: null, reference_images: [] },
    output: { duration_s: 6, resolution: '720p', audio_out: true } },
  defaults: { catalog: [model], compareMode: false, state: 'none' },
  actions: Object.fromEntries(['update', 'copyAdjacent', 'generate', 'resume', 'retry'].map(name =>
    [name, async (...args) => { calls.push([name, ...args]); return { ok: true }; }]))
});
const routeFieldNames = (overrides, generation) => TREE_ITEM_SECTIONS(
  snapshot(overrides), async () => ({ ok: true }), undefined, undefined, {}, generation
).find(section => section.id === 'slot-route').fields.map(field => field.name);

test('route = generate: 作り方の節に生成の下書きと「生成する」が出て、下書き参照の欄は代わる', async () => {
  const calls = [];
  const generation = fieldsFor(calls);
  const names = routeFieldNames({}, generation);
  for (const name of ['slot-route', 'slot-expects-kind', 'generation-model', 'prompt', 'generation-duration', 'generation-estimate', 'generation-actions', 'slot-role']) {
    assert.ok(names.includes(name), `${name} が作り方の節に出る`);
  }
  assert.equal(names.includes('slot-draft-generate'), false);
  // 節の中の「生成する」は widget が渡した generate に届く。
  const section = TREE_ITEM_SECTIONS(snapshot(), async () => ({ ok: true }), undefined, undefined, {}, generation)
    .find(entry => entry.id === 'slot-route');
  const actions = section.fields.find(field => field.name === 'generation-actions');
  const run = actions.actions.find(action => action.name === 'generate');
  assert.ok(run);
  await run.action();
  assert.deepEqual(calls.map(call => call[0]), ['generate']);
  // 比較モードのモデル欄は出さない設計ではなく、仮枠は通常モードなのでモデル欄が出る。
  assert.equal(section.fields.find(field => field.name === 'generation-model').label, 'モデル');
});

test('他の route・生成の欄が無いときは今までどおりの下書き参照の欄', () => {
  const generation = fieldsFor();
  for (const route of ['shoot', 'import', 'author', 'external', 'undecided']) {
    const names = routeFieldNames({ slot: slot({ route }) }, generation);
    assert.ok(names.includes(`slot-draft-${route}`), route);
    assert.equal(names.some(name => name.startsWith('generation-') || name === 'prompt'), false, route);
  }
  assert.ok(routeFieldNames({}, undefined).includes('slot-draft-generate'));
  assert.ok(routeFieldNames({}, []).includes('slot-draft-generate'));
});

test('生成の identity は空の仮枠（route = generate）だけ。key は slot:<itemId>', () => {
  assert.deepEqual(slotGenerationIdentity(snapshot()), { key: 'slot:slot-1', itemId: 'slot-1', sourcePath: '', duration: 6 });
  assert.equal(slotGenerationIdentity(snapshot({ slot: slot({ route: 'shoot' }) })), undefined);
  assert.equal(slotGenerationIdentity(snapshot({ source: { kind: 'media', src: 'a' }, sourceKind: 'media' })), undefined);
  assert.equal(slotGenerationIdentity(snapshot({ slot: undefined })), undefined);
  assert.equal(slotGenerationIdentity({ kind: 'cut', id: 'x' }), undefined);
  assert.equal(slotGenerationIdentity(undefined), undefined);
});

const editDoc = (slotOverrides = {}, laneExtra = {}) => ({
  version: 2, output: { fps: 30, width: 1920, height: 1080 },
  sources: [{ id: 'old', path: 'assets/old.mp4' }],
  tracks: [{ id: 'v1', lane: 'visual', items: [
    { id: 'slot-1', name: '寄り [video]', at: 30, duration: 180, source: { kind: 'slot' }, slot: slot(slotOverrides) },
    { id: 'tail', at: 210, duration: 60, source: { kind: 'media', src: 'old', in: 0, out: 2 } }
  ], ...laneExtra }]
});
const candidate = (extra = {}) => ({ ok: true, relativePath: 'assets/generated/candidates/slot-1/h3-1.mp4',
  durationSeconds: 4, width: 1920, height: 1080, hasAudio: true, ...extra });

test('採用は bindSlot を通る: slot 欄は不変（下書きの参照だけ足す）、frame / fit / on_short が効く', () => {
  const before = editDoc();
  const frozen = structuredClone(before);
  const { doc, warnings } = adoptSlotCandidate(before, 'slot-1', candidate());
  assert.deepEqual(before, frozen, '元の文書は変えない');
  const item = doc.tracks[0].items[0];
  assert.equal(item.source.kind, 'media');
  assert.equal(doc.sources.find(source => source.id === item.source.src).path, 'assets/generated/candidates/slot-1/h3-1.mp4');
  assert.deepEqual([item.id, item.at, item.duration], ['slot-1', 30, 180], '枠の尺が正');
  // 4 秒の素材が 6 秒の枠に入る → on_short: freeze
  assert.equal(item.source.out, 4);
  assert.deepEqual(item.source.freeze, { at_sec: 4, duration_sec: 2 }, 'on_short: freeze で残り 2 秒を止め絵にする');
  // frame（中央 0.5 角）+ fit: cover が transform に写る（1920x1080 の素材を半分の箱に）。
  assert.equal(item.transform.scale, 0.5);
  assert.deepEqual([item.transform.x, item.transform.y], [0, 0]);
  // slot 欄は drafts の参照だけが増える。
  const { drafts, ...rest } = item.slot;
  const { drafts: _before, ...expected } = slot();
  assert.deepEqual(rest, expected);
  assert.deepEqual(drafts, { generate: { ref: '.akari/generation/slot-1.inputs.json' } });
  assert.deepEqual(warnings, []);
  assert.equal(doc.tracks[0].items[1].id, 'tail');
});

test('採用: 既にある他の route の下書き参照は残し、種類違い・未完成の候補は何も書き換えず投げる', () => {
  const withShoot = editDoc({ drafts: { shoot: { ref: 'drafts/shoot.md' }, generate: { ref: 'drafts/old.json' } } });
  const { doc } = adoptSlotCandidate(withShoot, 'slot-1', candidate());
  assert.deepEqual(doc.tracks[0].items[0].slot.drafts, {
    shoot: { ref: 'drafts/shoot.md' }, generate: { ref: '.akari/generation/slot-1.inputs.json' }
  });
  const frozen = structuredClone(withShoot);
  assert.throws(() => adoptSlotCandidate(withShoot, 'slot-1', candidate({ ok: false })));
  assert.throws(() => adoptSlotCandidate(withShoot, 'slot-1', candidate({ relativePath: undefined })));
  assert.throws(() => adoptSlotCandidate(withShoot, 'missing', candidate()));
  assert.throws(() => adoptSlotCandidate(withShoot, 'slot-1', candidate({ relativePath: 'assets/generated/x.wav' })));
  assert.deepEqual(withShoot, frozen);
});

// --- widget の実メソッド -------------------------------------------------
const widgetSource = readInspectorSource();
const ast = ts.createSourceFile('widget.ts', widgetSource, ts.ScriptTarget.Latest, true);
const widgetClass = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'AkariInspectorWidget');
const methodSource = name => widgetClass.members.find(node => node.name?.getText(ast) === name).getText(ast);
const METHODS = ['slotIdentity', 'loadSlotGeneration', 'loadGeneration', 'startSlotGeneration', 'confirmAndStartGeneration',
  'ensureSlotDraftRef', 'adoptVideoCandidate'];
const code = ts.transpileModule(`class Harness { ${METHODS.map(methodSource).join('\n')} }`,
  { compilerOptions: { target: ts.ScriptTarget.ES2021 } }).outputText;
const dependencies = {
  t: key => key, ConfirmDialog: class { async open() { return true; } },
  slotIdentityOf: slotGenerationIdentity,
  generationFields: { modelSide: () => undefined },
  slotDraftFromSaved: slotGeneration.slotDraftFromSaved,
  slotGenerationDraftRef: slotGeneration.slotGenerationDraftRef,
  slotInitialDraft: slotGeneration.slotInitialDraft,
  adoptSlotCandidate, slotDraftPatch,
  clearVideoPlayer: () => {}, replaceVideoInEdit: () => { throw new Error('media 経路は呼ばない'); }
};
const Harness = new Function(...Object.keys(dependencies), `${code}; return Harness;`)(...Object.values(dependencies));

function harness({ saved, catalog = [required, model], defaultModel = 'fal:kling-v3-standard-i2v', shot = snapshot() } = {}) {
  const h = new Harness();
  Object.assign(h, {
    generationCatalog: [], generationDrafts: new Map(), generationTabDrafts: new Map(), generationTabLoads: new Set(),
    generationLoads: new Set(), generationStates: new Map(), generationValidations: new Map(), generationDone: new Map(),
    aiVideoStates: new Map(), model: { snapshot: shot }, notices: [], renders: 0,
    render() { this.renders++; }, showFieldNotice(text) { this.notices.push(text); },
    validateGenerationDraft: async () => {},
    workspaceService: { ready: Promise.resolve(), tryGetRoots: () => [{ resource: { toString: () => 'file:///project', resolve: path => `file:///project/${path}` } }] },
    fileService: { read: async uri => {
      if (!saved || !String(uri).endsWith('.akari/generation/slot-1.inputs.json')) throw new Error('ENOENT');
      return { value: { toString: () => JSON.stringify(saved) } };
    } },
    layerAudioService: {
      readGenerationCatalog: async () => ({ models: catalog }),
      readGenerationDefaults: async () => ({ video: defaultModel })
    }
  });
  return h;
}

test('widget: 下書きが無ければ既定の絵なしモデル・枠の尺・仮枠の目的から作り、あれば読み戻す', async () => {
  const fresh = harness();
  await fresh.loadGeneration(slotGenerationIdentity(fresh.model.snapshot));
  const draft = fresh.generationDrafts.get('slot:slot-1');
  // 既定が「最初の絵が必須」のモデルでも、絵のない仮枠では作れる行に寄せる。
  assert.equal(draft.modelId, 'fal:h3-i2v');
  assert.equal(draft.inputs.prompt, '手触りが伝わる寄り');
  assert.equal(draft.inputs.first_frame, null);
  assert.equal(draft.output.duration_s, 6);
  assert.equal(fresh.generationStates.get('slot:slot-1'), 'none');
  assert.ok(fresh.renders >= 1);
  assert.deepEqual(fresh.notices, []);

  const saved = harness({ saved: { kind: 'video', status: 'planned', model: { id: 'fal:kling-v3-standard-i2v' },
    inputs: { prompt: '保存した指示', first_frame: null }, output: { duration_s: 9, resolution: null } } });
  await saved.loadGeneration(slotGenerationIdentity(saved.model.snapshot));
  const restored = saved.generationDrafts.get('slot:slot-1');
  assert.equal(restored.modelId, 'fal:kling-v3-standard-i2v');
  assert.equal(restored.inputs.prompt, '保存した指示');
  assert.equal(restored.output.duration_s, 6, '尺は枠が正');
});

test('widget: 別の項目へ選択が移っていたら下書きを置かない', async () => {
  const moved = harness();
  const identity = slotGenerationIdentity(moved.model.snapshot);
  moved.model.snapshot = snapshot({ id: 'other' });
  await moved.loadGeneration(identity);
  assert.equal(moved.generationDrafts.has('slot:slot-1'), false);
});

test('widget: 「生成する」は下書きのモデル 1 本の候補作りになり、旧 1 本経路（startGenerateVideo）は呼ばない', async () => {
  const h = harness();
  await h.loadGeneration(slotGenerationIdentity(h.model.snapshot));
  const identity = slotGenerationIdentity(h.model.snapshot);
  const started = [];
  h.startVideoCandidates = async (...args) => { started.push(args); };
  h.layerAudioService.startGenerateVideo = async () => { throw new Error('旧経路は呼ばない'); };
  assert.deepEqual(await h.confirmAndStartGeneration(identity), { ok: true });
  assert.deepEqual(started, [[identity, ['fal:h3-i2v']]]);
  assert.equal(h.aiVideoStates.has('slot:slot-1'), true);

  const invalid = harness();
  await invalid.loadGeneration(slotGenerationIdentity(invalid.model.snapshot));
  invalid.generationValidations.set('slot:slot-1', { ok: false });
  invalid.startVideoCandidates = async () => { throw new Error('検証に失敗したら始めない'); };
  assert.equal((await invalid.confirmAndStartGeneration(slotGenerationIdentity(invalid.model.snapshot))).ok, false);
});

test('widget: 下書きを触ると仮枠の slot.drafts.generate.ref に下書きの相対パスだけを書く（二重には書かない）', async () => {
  const h = harness();
  const writes = [];
  h.commitWrite = async request => { writes.push(request); return { ok: true }; };
  await h.ensureSlotDraftRef('slot-1');
  assert.deepEqual(writes, [{ kind: 'item-field', id: 'slot-1', path: 'slot.drafts',
    value: { generate: { ref: '.akari/generation/slot-1.inputs.json' } } }]);
  h.model.snapshot = snapshot({ slot: slot({ drafts: { generate: { ref: '.akari/generation/slot-1.inputs.json' } } }) });
  await h.ensureSlotDraftRef('slot-1');
  assert.equal(writes.length, 1);
  h.model.snapshot = snapshot({ id: 'other' });
  await h.ensureSlotDraftRef('slot-1');
  assert.equal(writes.length, 1);
});

test('widget: 候補を採用すると commitEditMutation の中で bindSlot が走り、下書きの状態を片付ける', async () => {
  const h = harness();
  await h.loadGeneration(slotGenerationIdentity(h.model.snapshot));
  const identity = slotGenerationIdentity(h.model.snapshot);
  const picked = candidate();
  h.aiVideoStates.set(identity.key, { selected: new Set(), thumbnails: new Map(), running: false,
    picked: picked.relativePath, batch: { routes: [], completed: 1, candidates: [picked], results: [], running: false } });
  h.clearVideoCandidatePreview = () => {};
  h.renderVideoCandidates = () => {};
  const edit = editDoc();
  let committed;
  h.stillWidgetManager = { getWidgets: () => [{ isDisposed: false, location: { root: { toString: () => 'file:///project' } },
    commitEditMutation: async (label, mutate) => { committed = { label, doc: mutate(structuredClone(edit)) }; } }] };
  await h.adoptVideoCandidate(identity);
  assert.equal(h.aiVideoStates.get(identity.key).error, undefined);
  const item = committed.doc.tracks[0].items[0];
  assert.equal(item.source.kind, 'media');
  assert.equal(item.slot.drafts.generate.ref, '.akari/generation/slot-1.inputs.json');
  assert.equal(h.generationDrafts.has(identity.key), false);
  assert.equal(h.generationLoads.has(identity.key), false);
  assert.equal(h.generationDone.has(identity.key), false, '仮枠は旧「生成済み」の記録を作らない');
});
