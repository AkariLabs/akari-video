#!/usr/bin/env node
import fs from 'node:fs/promises';
import { createReadStream, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
let schema;
let editSchema;
let schemaCheckerPromise;
const playbookSchema = () => schema ??= JSON.parse(readFileSync(path.join(root, 'playbook.schema.json'), 'utf8'));
function itemSchema() {
  if (!editSchema) {
    try { editSchema = JSON.parse(readFileSync(path.join(root, 'edit.schema.json'), 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      editSchema = { $defs: {} };
    }
  }
  return editSchema;
}
function schemaChecker() {
  schemaCheckerPromise ??= (async () => {
    try {
      // optional-import: ajv/dist/2020.js — 同梱しない CLI では下の ERR_MODULE_NOT_FOUND で基本検査に落ちる
      const { default: Ajv2020 } = await import('ajv/dist/2020.js');
      return new Ajv2020({ allErrors: true, strict: false }).compile(playbookSchema());
    } catch (error) {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || !/(?:package|module) 'ajv(?:\/dist\/2020\.js)?'/u.test(error.message)) throw error;
      return null;
    }
  })();
  return schemaCheckerPromise;
}
const headings = ['目的とできあがり', '流れ', '設定値', '必要な素材（仮枠）', '使った部品', '要る道具', 'ライセンス', '出どころ'];

async function sha256File(file) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}

// ajv を同梱しない CLI では、schema の required と基本的な型だけを確認する。
function checkBasicShape(value, definition, location = '') {
  const rule = definition.$ref ? playbookSchema().$defs[definition.$ref.split('/').at(-1)] : definition;
  const errors = [];
  const typeMatches = rule.type === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value)
    : rule.type === 'array' ? Array.isArray(value)
      : rule.type === 'integer' ? Number.isInteger(value)
        : rule.type === 'number' ? typeof value === 'number' && Number.isFinite(value)
          : rule.type ? typeof value === rule.type : true;
  if (!typeMatches) return [`${location || '/'} must be ${rule.type}`];
  if (rule.type === 'object') {
    for (const key of rule.required ?? []) {
      if (!Object.hasOwn(value, key)) errors.push(`${location || '/'} must have required property '${key}'`);
    }
    for (const [key, property] of Object.entries(rule.properties ?? {})) {
      if (Object.hasOwn(value, key)) errors.push(...checkBasicShape(value[key], property, `${location}/${key}`));
    }
  } else if (rule.type === 'array' && rule.items) {
    for (const [index, item] of value.entries()) errors.push(...checkBasicShape(item, rule.items, `${location}/${index}`));
  }
  return errors;
}

const TEMPLATE_MEDIA_REF = /^template\/media\/[^./][^/]*$/u;
const TEMPLATE_DRAFT_REF = /^template\/drafts\/[^./][^/]*$/u;
const SLOT_EXPECTS_KINDS = ['video', 'image', 'audio', 'part'];
const SLOT_DEPENDS_AS = ['first_frame', 'last_frame', 'reference'];

function checkSlotShape(item, location, editSchema, errors) {
  const slot = item?.slot;
  if (!slot || typeof slot !== 'object' || Array.isArray(slot)) { errors.push(`${location}/slot が必要です`); return; }
  const slotRule = editSchema.$defs.slotV2;
  for (const key of Object.keys(slot)) if (!Object.hasOwn(slotRule?.properties ?? {}, key)) errors.push(`${location}/slot/${key} は itemV2 にありません`);
  if (slot.expects !== undefined && !SLOT_EXPECTS_KINDS.includes(slot.expects?.kind)) errors.push(`${location}/slot/expects.kind が不正です`);
  if (Array.isArray(slot.depends)) {
    for (const dependency of slot.depends) {
      if (typeof dependency?.slot !== 'string' || !dependency.slot.trim()) errors.push(`${location}/slot/depends に slot がありません`);
      else if (!SLOT_DEPENDS_AS.includes(dependency.as)) errors.push(`${location}/slot/depends の as が不正です`);
    }
  }
  const frame = slot.frame;
  if (frame !== undefined && (!frame || typeof frame !== 'object'
    || !['x', 'y', 'w', 'h'].every(key => Number.isFinite(frame[key]))
    || frame.x < 0 || frame.y < 0 || frame.w <= 0 || frame.h <= 0
    || frame.x + frame.w > 1 + 1e-9 || frame.y + frame.h > 1 + 1e-9)) {
    errors.push(`${location}/slot/frame は 0..1 の箱である必要があります`);
  }
}

function checkItemShape(item, location = 'template/item.json', lane = 'visual') {
  const editSchema = itemSchema();
  const sourceKind = item?.source?.kind;
  const suffix = sourceKind === 'slot' ? (lane === 'audio' ? 'AudioMedia' : 'Media')
    : { media: 'Media', html: 'Html', shape: 'Shape', telop: 'Telop', filter: 'Filter',
      group: 'Group', captions: 'Captions', caption: 'Caption' }[sourceKind];
  if (!suffix) return [`${location} source.kind が itemV2 ではありません`];
  const rule = editSchema.$defs[`itemV2${suffix}`];
  const errors = [];
  if (!rule) return [`${location} の itemV2 schema が見つかりません`];
  if (!item || typeof item !== 'object' || Array.isArray(item)) return [`${location} は itemV2 ではありません`];
  for (const key of rule.required) if (!Object.hasOwn(item, key)) errors.push(`${location} に ${key} がありません`);
  for (const key of Object.keys(item)) if (!Object.hasOwn(rule.properties, key)) errors.push(`${location}/${key} は itemV2 にありません`);
  if (typeof item.id !== 'string' || !item.id.trim() || !Number.isInteger(item.at) || item.at < 0
    || !Number.isInteger(item.duration) || item.duration < 0) errors.push(`${location} の id/at/duration が不正です`);
  // 空の仮枠（source.kind: slot）の source は slot 専用の定義で見る。
  const sourceRule = editSchema.$defs[sourceKind === 'slot' ? 'itemSourceSlotV2' : `itemSource${suffix}V2`];
  if (sourceRule) {
    for (const key of sourceRule.required ?? []) if (!Object.hasOwn(item.source ?? {}, key)) errors.push(`${location}/source に ${key} がありません`);
    for (const key of Object.keys(item.source ?? {})) if (!Object.hasOwn(sourceRule.properties ?? {}, key)) errors.push(`${location}/source/${key} は不正です`);
    for (const [key, value] of Object.entries(item.source ?? {})) {
      const field = sourceRule.properties?.[key];
      if (!field) continue;
      const primitive = field.$ref ? editSchema.$defs[field.$ref.split('/').at(-1)] : field;
      if (primitive?.const !== undefined && value !== primitive.const
        || primitive?.enum && !primitive.enum.includes(value)
        || primitive?.type === 'string' && (typeof value !== 'string' || !value.trim())
        || primitive?.type === 'number' && (!Number.isFinite(value) || value < (primitive.minimum ?? 0))
        || primitive?.type === 'integer' && (!Number.isInteger(value) || value < (primitive.minimum ?? 0)))
        errors.push(`${location}/source/${key} は edit.schema の形ではありません`);
    }
    if (sourceKind === 'group' && item.source.canvas !== undefined) {
      const canvas = item.source.canvas;
      if (!canvas || !['user', 'plan'].includes(canvas.origin) || canvas.durationMode !== 'fixed'
        || Object.keys(canvas).some(key => !['origin', 'durationMode', 'intent', 'background'].includes(key)))
        errors.push(`${location}/source/canvas は edit.schema の形ではありません`);
    }
    if (sourceKind === 'slot') checkSlotShape(item, location, editSchema, errors);
  }
  if (Array.isArray(item.items)) item.items.forEach((child, index) => errors.push(...checkItemShape(child, `${location}/items/${index}`, lane)));
  else if (item.items !== undefined) errors.push(`${location}/items は配列である必要があります`);
  return errors;
}

function newTemplateState() {
  return { errors: [], warnings: [], referenced: new Set(), drafts: new Set(), nodes: new Map() };
}

// 断片（group 1 つ）と template.tracks[] の両方に使う走査。message の location は
// 元の断片では 'template/item.json' のまま（既存の出力を変えない）。
function walkTemplateNode(node, location, state) {
  if (!node || typeof node !== 'object') return;
  if (state.nodes.has(node.id)) state.errors.push(`${location} の id が重複しています: ${node.id}`);
  state.nodes.set(node.id, node);
  const source = node.source ?? {};
  for (const key of ['src', 'path', 'baked', 'derivedFrom', 'standin']) {
    if (typeof source[key] !== 'string') continue;
    const ref = source[key];
    if (!TEMPLATE_MEDIA_REF.test(ref)) state.errors.push(`素材参照は template/media/ の相対パスだけです: ${ref}`);
    else state.referenced.add(ref);
  }
  if (typeof node.mask === 'string') {
    if (!TEMPLATE_MEDIA_REF.test(node.mask)) state.errors.push(`素材参照は template/media/ の相対パスだけです: ${node.mask}`);
    else state.referenced.add(node.mask);
  }
  if (node.keyframes && !Array.isArray(node.keyframes) && typeof node.keyframes.path === 'string')
    state.errors.push(`断片の外部キーフレームはテンプレに入れられません: ${node.keyframes.path}`);
  for (const draft of Object.values(node.slot?.drafts ?? {})) {
    if (typeof draft?.ref === 'string' && TEMPLATE_DRAFT_REF.test(draft.ref)) state.drafts.add(draft.ref);
  }
  for (const child of node.items ?? []) walkTemplateNode(child, location, state);
}

function checkTemplateMedia(playbook, state) {
  const declared = new Set();
  for (const media of playbook.template?.media ?? []) {
    if (declared.has(media.path)) state.errors.push(`template.media の path が重複しています: ${media.path}`);
    declared.add(media.path);
    if (media.source === 'site') state.errors.push(`site の素材はテンプレに入れられません: ${media.path}`);
    if (!['CC0-1.0', playbook.license].includes(media.license))
      state.errors.push(`素材のライセンスがテンプレより厳しいです: ${media.path}`);
    if (!state.referenced.has(media.path)) state.warnings.push(`使われていない素材: ${media.path}`);
  }
  for (const ref of state.referenced) if (!declared.has(ref)) state.errors.push(`template.media に未掲載の素材: ${ref}`);
}

const isPlanGroup = node => node?.source?.kind === 'group' && node.source.canvas?.origin === 'plan';
const isSlotLeaf = node => node?.source?.kind === 'slot';

function checkTemplateSlots(playbook, state) {
  const linked = new Set();
  const usedItems = new Set();
  const placeholders = new Set((playbook.placeholders ?? []).map(slot => slot.id));
  const byId = new Map((playbook.placeholders ?? []).map(slot => [slot.id, slot]));
  for (const slot of playbook.template?.slots ?? []) {
    if (!placeholders.has(slot.placeholder) || linked.has(slot.placeholder)) state.errors.push(`スロットの placeholder が不正です: ${slot.placeholder}`);
    linked.add(slot.placeholder);
    const target = state.nodes.get(slot.item);
    if (!target || (!isSlotLeaf(target) && !isPlanGroup(target)) || usedItems.has(slot.item))
      state.errors.push(`スロットの item は断片内の仮枠である必要があります: ${slot.item}`);
    usedItems.add(slot.item);
    const expectsKind = target?.slot?.expects?.kind;
    const declaredKind = byId.get(slot.placeholder)?.kind;
    if (isSlotLeaf(target) && expectsKind && declaredKind && expectsKind !== declaredKind)
      state.warnings.push(`placeholders[${slot.placeholder}].kind と slot の expects.kind が違います: ${declaredKind} / ${expectsKind}`);
  }
  for (const id of placeholders) if (!linked.has(id)) state.warnings.push(`スロットに結ばれていない仮枠: ${id}`);
}

function checkTemplateDepends(state) {
  for (const [id, node] of state.nodes) {
    const depends = node?.slot?.depends;
    if (!Array.isArray(depends)) continue;
    for (const dependency of depends) {
      if (typeof dependency?.slot !== 'string' || !dependency.slot.trim()) continue;
      if (dependency.slot === id) state.errors.push(`depends が自分を指しています: ${dependency.slot}`);
      else if (!state.nodes.has(dependency.slot)) state.errors.push(`depends の参照切れ: ${dependency.slot}`);
    }
  }
}

function validateTemplateStructure(playbook, { item, tracks } = {}) {
  const state = newTemplateState();
  if (item !== undefined) {
    if (!item || item.source?.kind !== 'group' || item.source.canvas?.origin !== 'user')
      state.errors.push('template/item.json は canvas.origin: user の group 項目である必要があります');
    state.errors.push(...checkItemShape(item));
    walkTemplateNode(item, 'template/item.json', state);
  }
  if (tracks !== undefined) {
    if (!Array.isArray(tracks)) state.errors.push('template.tracks は配列である必要があります');
    for (const [trackIndex, track] of (Array.isArray(tracks) ? tracks : []).entries()) {
      const trackLocation = `template.tracks[${trackIndex}]`;
      if (!track || typeof track !== 'object' || Array.isArray(track)) { state.errors.push(`${trackLocation} は object である必要があります`); continue; }
      if (!['visual', 'audio'].includes(track.lane)) state.errors.push(`${trackLocation}.lane は visual / audio のどちらかです`);
      if (typeof track.id !== 'string' || !track.id.trim()) state.errors.push(`${trackLocation}.id がありません`);
      else if (state.nodes.has(track.id)) state.errors.push(`${trackLocation}.id が重複しています: ${track.id}`);
      else state.nodes.set(track.id, { id: track.id, lane: track.lane, track: true });
      if (!Array.isArray(track.items)) { state.errors.push(`${trackLocation}.items は配列である必要があります`); continue; }
      for (const [itemIndex, entry] of track.items.entries()) {
        const location = `${trackLocation}.items[${itemIndex}]`;
        state.errors.push(...checkItemShape(entry, location, track.lane));
        walkTemplateNode(entry, location, state);
        const expectsKind = entry?.slot?.expects?.kind;
        if (track.lane === 'audio' && expectsKind !== undefined && expectsKind !== 'audio')
          state.errors.push(`${location} は audio レーンに置けません（expects.kind: ${expectsKind}）`);
        if (track.lane === 'visual' && expectsKind === 'audio')
          state.errors.push(`${location} は visual レーンに置けません（expects.kind: audio）`);
      }
    }
  }
  checkTemplateMedia(playbook, state);
  checkTemplateSlots(playbook, state);
  checkTemplateDepends(state);
  return state;
}

/** Pure fragment checks; file integrity is checked separately by validateTemplateFiles. */
export function validateTemplateFragment(playbook, item) {
  const state = validateTemplateStructure(playbook, { item });
  return { errors: state.errors, warnings: state.warnings, referenced: state.referenced };
}

/** template v0.1: template.tracks[] の検査（lane 整合・id 一意・slots[].item・depends の参照）。 */
export function validateTemplateTracks(playbook, tracks) {
  const state = validateTemplateStructure(playbook, { tracks });
  return { errors: state.errors, warnings: state.warnings, referenced: state.referenced };
}

async function validateTemplateFiles(playbook, baseDir) {
  const errors = []; const warnings = [];
  if (!baseDir) return { errors: ['depth 3 の検査には baseDir が必要です'], warnings };
  const rootReal = await fs.realpath(baseDir);
  const template = playbook.template ?? {};
  const tracks = Array.isArray(template.tracks) ? template.tracks : undefined;
  let item;
  // template v0.1: tracks があれば item.json は要らない。track の無い従来の形は item.json が正本。
  if (tracks === undefined || template.item !== undefined) {
    try {
      const itemFile = await fs.realpath(path.join(baseDir, 'template', 'item.json'));
      if (!itemFile.startsWith(`${rootReal}${path.sep}`)) throw new Error('作り方の外を指しています');
      item = JSON.parse(await fs.readFile(itemFile, 'utf8'));
    }
    catch (error) { return { errors: [`template/item.json を読めません: ${error.message}`], warnings }; }
  }
  const structure = validateTemplateStructure(playbook, { item, tracks });
  errors.push(...structure.errors); warnings.push(...structure.warnings);
  for (const media of template.media ?? []) {
    if (!TEMPLATE_MEDIA_REF.test(media.path ?? '')) continue;
    try {
      const mediaFile = await fs.realpath(path.join(baseDir, media.path));
      if (!mediaFile.startsWith(`${rootReal}${path.sep}`)) throw new Error('作り方の外を指しています');
      const actual = await sha256File(mediaFile);
      if (actual !== media.sha256) errors.push(`sha256 が一致しません: ${media.path}`);
    } catch (error) { errors.push(`素材を読めません: ${media.path}: ${error.message}`); }
  }
  // 生成のレシピ（slot.drafts[].ref）は template/drafts/ に同梱する。hash は要求しない（素材ではない）。
  for (const ref of structure.drafts) {
    try {
      const draftFile = await fs.realpath(path.join(baseDir, ref));
      if (!draftFile.startsWith(`${rootReal}${path.sep}`)) throw new Error('作り方の外を指しています');
    } catch (error) { errors.push(`drafts を読めません: ${ref}: ${error.message}`); }
  }
  return { errors, warnings };
}

export async function validatePlaybook(playbook, { markdown, baseDir, skillsDir = path.resolve(root, '../../skills') } = {}) {
  const errors = [];
  const warnings = [];
  const checkSchema = await schemaChecker();
  if (checkSchema) {
    if (!checkSchema(playbook)) {
      errors.push(...checkSchema.errors.map(error => `${error.instancePath || '/'} ${error.message}`));
    }
  } else {
    errors.push(...checkBasicShape(playbook, playbookSchema()));
    warnings.push('ajv が無いため schema の詳細な検査を省きました');
  }
  for (const previewPath of [playbook?.preview?.cover, ...(Array.isArray(playbook?.preview?.frames) ? playbook.preview.frames : [])]) {
    if (typeof previewPath !== 'string') continue;
    if (!previewPath || path.isAbsolute(previewPath) || /^[a-zA-Z]:[\\/]/.test(previewPath)
      || previewPath.includes('..') || previewPath.startsWith('\\\\')) {
      errors.push(`preview のパスは playbook.json からの相対パスで、.. を含められません: ${previewPath}`);
    }
  }
  for (const [index, item] of (Array.isArray(playbook?.placeholders) ? playbook.placeholders : []).entries()) {
    if (['own', 'site'].includes(item?.sample?.source)) errors.push(`placeholders[${index}].sample に own / site は使えません`);
  }
  const placeholderIds = new Set((Array.isArray(playbook?.placeholders) ? playbook.placeholders : []).map(item => item?.id));
  const beatIds = new Set();
  for (const [index, beat] of (Array.isArray(playbook?.beats) ? playbook.beats : []).entries()) {
    if (beatIds.has(beat?.id)) errors.push(`beats[${index}].id は重複できません`);
    beatIds.add(beat?.id);
    if (beat?.placeholder && !placeholderIds.has(beat.placeholder)) {
      warnings.push(`beats[${index}].placeholder が見つかりません: ${beat.placeholder}`);
    }
  }
  for (const [index, item] of (Array.isArray(playbook?.parts) ? playbook.parts : []).entries()) {
    if (['own', 'site'].includes(item?.source)) errors.push(`parts[${index}] に own / site は使えません`);
  }
  if (playbook?.depth === 3) {
    if (!playbook.template) errors.push('depth 3 には template が必要です');
    const result = await validateTemplateFiles(playbook, baseDir);
    errors.push(...result.errors); warnings.push(...result.warnings);
  } else if (playbook?.template !== undefined) errors.push('depth 1/2 に template は置けません');
  const skillNames = new Set([...(Array.isArray(playbook?.steps) ? playbook.steps.map(step => step?.skill) : []),
    ...(Array.isArray(playbook?.requires?.skills) ? playbook.requires.skills : [])].filter(Boolean));
  for (const skill of skillNames) {
    try { await fs.access(path.join(skillsDir, skill, 'SKILL.md')); }
    catch { warnings.push(`スキルが見つかりません: ${skill}`); }
  }
  if (markdown !== undefined) {
    const found = [...markdown.matchAll(/^## (.+?)\s*$/gmu)].map(match => match[1].trim());
    for (const heading of headings) if (!found.includes(heading)) errors.push(`playbook.md に見出しがありません: ${heading}`);
    if (playbook?.beats && !found.includes('内訳')) errors.push('playbook.md に見出しがありません: 内訳');
  }
  return { ok: errors.length === 0, errors, warnings };
}

export async function validatePlaybookFiles(jsonPath, markdownPath = path.join(path.dirname(jsonPath), 'playbook.md')) {
  const playbook = JSON.parse(await fs.readFile(jsonPath, 'utf8'));
  const markdown = await fs.readFile(markdownPath, 'utf8');
  return validatePlaybook(playbook, { markdown, baseDir: path.dirname(jsonPath) });
}

async function runCliIfMain() {
  if (!process.argv[1]) return;
  const [requested, actual] = await Promise.all([
    fs.realpath(path.resolve(process.argv[1])).catch(() => ''),
    fs.realpath(fileURLToPath(import.meta.url))
  ]);
  if (requested !== actual) return;
  const jsonPath = process.argv[2];
  if (!jsonPath) {
    console.error('使い方: node packages/schemas/validate-playbook.mjs <playbook.json> [playbook.md]');
    process.exitCode = 2;
  } else {
    try {
      const result = await validatePlaybookFiles(path.resolve(jsonPath), process.argv[3] ? path.resolve(process.argv[3]) : undefined);
      for (const warning of result.warnings) console.warn(`WARN: ${warning}`);
      if (result.ok) console.log(`OK: ${jsonPath}`);
      else { for (const error of result.errors) console.error(`ERROR: ${error}`); process.exitCode = 1; }
    } catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
void runCliIfMain().catch(error => { console.error(error.message); process.exitCode = 1; });
