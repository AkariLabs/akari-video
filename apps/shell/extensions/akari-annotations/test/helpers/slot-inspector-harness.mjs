// インスペクターの仮枠の生成まわりを、widget の実メソッドで動かす共有部品。
// メソッドは AST で取り出し、外部（サービス・ファイル・ダイアログ）だけ偽物にする。
// 選択のスナップショットは手書きせず、本番の treeItemSnapshot が作ったものを使う。
import { createRequire } from 'node:module';

import { readInspectorSource } from './inspector-source.mjs';
import { findFixtureItem, realSnapshot, slotFixture } from './real-slot-snapshot.mjs';
import * as slotGeneration from '../../lib/common/slot-generation.js';
import { slotDraftPatch } from '../../lib/common/slot-panel.js';

const require = createRequire(import.meta.url);
const ts = require('typescript');

export const model = {
  kind: 'video', id: 'fal:h3-i2v', family: 'MiniMax H3',
  inputs: { first_frame: 'optional', last_frame: 'optional', reference_images: { max: 0 }, reference_audios: { max: 0 }, negative_prompt: false },
  duration: { kind: 'range', min: 5, max: 15 }, resolutions: ['720p'], audio_out: true, as_of: '2026-09-12',
  price: { by_resolution: { '720p': 0.06 } }
};

const source = readInspectorSource();
const ast = ts.createSourceFile('widget.ts', source, ts.ScriptTarget.Latest, true);
const widgetClass = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'AkariInspectorWidget');
const methodSource = name => {
  const found = widgetClass.members.find(node => node.name?.getText(ast) === name);
  if (!found) throw new Error(`method not found: ${name}`);
  return found.getText(ast);
};

export const METHODS = ['slotIdentity', 'loadSlotGeneration', 'loadGeneration', 'startSlotGeneration', 'confirmAndStartGeneration',
  'ensureSlotDraftRef', 'adoptVideoCandidate', 'startVideoCandidates', 'updateGenerationDraft', 'scheduleGenerationDraftWrite'];

/** 実アプリと同じ形のスナップショット（treeItemSnapshot の実物）。slot-2 は route = generate の空の仮枠。 */
export function slotSnapshot(id = 'slot-2', mutate) {
  const doc = slotFixture();
  mutate?.(findFixtureItem(doc, id), doc);
  return realSnapshot(doc, id);
}

export function createHarnessClass(extraMethods = [], overrides = {}) {
  const names = [...new Set([...METHODS, ...extraMethods])];
  const code = ts.transpileModule(`class Harness { ${names.map(methodSource).join('\n')} }`,
    { compilerOptions: { target: ts.ScriptTarget.ES2021 } }).outputText;
  const dependencies = {
    t: key => key,
    ConfirmDialog: class { async open() { return true; } },
    slotIdentityOf: slotGeneration.slotGenerationIdentity,
    generationFields: { modelSide: () => undefined, rememberReferences: () => {} },
    window: { setTimeout: callback => { callback(); return 1; }, clearTimeout: () => {} },
    slotDraftFromSaved: slotGeneration.slotDraftFromSaved,
    slotGenerationDraftRef: slotGeneration.slotGenerationDraftRef,
    slotInitialDraft: slotGeneration.slotInitialDraft,
    adoptSlotCandidate: slotGeneration.adoptSlotCandidate, slotDraftPatch,
    videoApprovalMessage: () => 'approve?', activeEditRequest: () => ({}),
    clearVideoPlayer: () => {}, replaceVideoInEdit: () => { throw new Error('media 経路は呼ばない'); },
    ...overrides
  };
  return new Function(...Object.keys(dependencies), `${code}; return Harness;`)(...Object.values(dependencies));
}

/** 偽のサービスをつけた widget。保存済みの下書きは `saved`（itemId -> 中身）で渡す。 */
export function createHarness({ Harness = createHarnessClass(), saved = {}, catalog = [model], shot, files = {} } = {}) {
  const h = new Harness();
  Object.assign(h, {
    generationCatalog: [], generationDrafts: new Map(), generationTabDrafts: new Map(), generationTabLoads: new Set(),
    generationLoads: new Set(), generationStates: new Map(), generationValidations: new Map(), generationDone: new Map(),
    aiVideoStates: new Map(), generationDraftTimers: new Map(), generationFinal: new Set(), model: { snapshot: shot ?? slotSnapshot() }, notices: [], renders: 0,
    render() { this.renders++; }, showFieldNotice(text) { this.notices.push(text); },
    renderVideoCandidates() {}, syncVideoProgressRows() {}, refreshVideoTimelineProgress: async () => {},
    refreshVideoEstimate: async function (identity) {
      this.aiVideoStates.get(identity.key).estimate = { models: [{ modelId: model.id }] };
    },
    pollVideoCandidates: async () => {}, persistGenerationDraft: async () => {},
    validateGenerationDraft: async () => {},
    workspaceService: { ready: Promise.resolve(), tryGetRoots: () => [{ resource: { toString: () => 'file:///project', resolve: path => `file:///project/${path}` } }] },
    fileService: { read: async uri => {
      const match = Object.entries({ ...files, ...Object.fromEntries(Object.entries(saved).map(([id, value]) =>
        [`.akari/generation/${id}.inputs.json`, JSON.stringify(value)])) }).find(([path]) => String(uri).endsWith(path));
      if (!match) throw new Error('ENOENT');
      return { value: { toString: () => match[1] } };
    } },
    layerAudioService: {
      readGenerationCatalog: async () => ({ models: catalog }),
      readGenerationDefaults: async () => ({ video: model.id }),
      startGenerateVideoBatch: async () => ({ ok: true, candidates: [] }),
      readVideoCandidates: async () => ({ routes: [], completed: 0, candidates: [], results: [], running: false })
    },
    commitWrite: async () => ({ ok: true })
  });
  return h;
}

export const identityOf = snapshot => slotGeneration.slotGenerationIdentity(snapshot);
