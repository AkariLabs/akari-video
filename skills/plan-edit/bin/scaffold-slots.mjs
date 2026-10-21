#!/usr/bin/env node
// scaffold-slots.mjs — build a no-media edit.json made only of placeholder slots.
//
// Input is the result of the slot dialogue (planning/slot-plan.json):
//   { "output": { "width": 1920, "height": 1080, "fps": 30 },
//     "slots": [ { "id": "slot-hook", "lane": "visual", "track": "v-main",
//                  "at": 0, "duration": 90, "intent": "Open with the claim",
//                  "expects": { "kind": "video" }, "route": "shoot" } ] }
//
// Contract: docs/contract-2026-10-21-placeholder-v1.md (slot leaves, field names).
// The plan.json provisional-slot role is retired; this writes edit.json v2 only.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROUTES = new Set(['shoot', 'import', 'author', 'generate', 'external', 'undecided']);
const KINDS = new Set(['video', 'image', 'audio', 'part']);
const LANES = new Set(['visual', 'audio']);
const AUDIO_ROLES = new Set(['sfx', 'narration', 'bgm', 'speech']);
const EXPECTS_KEYS = new Set(['kind', 'aspect', 'min_px', 'audio', 'alpha', 'color']);
const SLOT_KEYS = new Set(['intent', 'expects', 'role', 'route', 'drafts', 'frame', 'fit', 'on_audio',
  'on_short', 'on_long', 'look', 'depends', 'notes', 'from', 'audio_defaults']);
const DEPENDENCY_AS = new Set(['first_frame', 'last_frame', 'reference']);
const AUDIO_DEFAULT_KEYS = new Set(['gain_db', 'mute', 'fade_in', 'fade_out', 'ducking', 'duck_db',
  'duck_attack', 'duck_release']);

export class SlotPlanError extends Error {
  constructor(errors) {
    super(`invalid slot plan:\n- ${errors.join('\n- ')}`);
    this.name = 'SlotPlanError';
    this.errors = errors;
  }
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value);
const isNonEmptyString = value => typeof value === 'string' && value.trim().length > 0;
const round3 = value => Math.round(value * 1000) / 1000;

function fail(errors, condition, message) {
  if (!condition) errors.push(message);
  return condition;
}

function cleanName(value, fallback) {
  const raw = isNonEmptyString(value) ? value.trim() : fallback;
  return String(raw).replace(/\s*\[(?:video|image|audio)\]$/u, '').trim();
}

function normalizeExpects(value, path, errors) {
  if (!fail(errors, isRecord(value), `${path} must be an object`)) return null;
  if (!fail(errors, KINDS.has(value.kind), `${path}.kind must be one of ${[...KINDS].join(', ')}`)) return null;
  const expects = { kind: value.kind };
  for (const key of Object.keys(value)) {
    if (key === 'kind') continue;
    if (!EXPECTS_KEYS.has(key)) { errors.push(`${path}.${key} is not a slot expects field`); continue; }
    if (key === 'aspect' && !isNonEmptyString(value.aspect)) { errors.push(`${path}.aspect must be a non-empty string`); continue; }
    if (key === 'min_px' && (!Array.isArray(value.min_px) || value.min_px.length !== 2
      || !value.min_px.every(number => isFiniteNumber(number) && number > 0))) {
      errors.push(`${path}.min_px must be [width, height] of positive numbers`); continue;
    }
    if (key === 'audio' && !['none', 'optional', 'required'].includes(value.audio)) { errors.push(`${path}.audio must be none, optional, or required`); continue; }
    if (key === 'alpha' && typeof value.alpha !== 'boolean') { errors.push(`${path}.alpha must be a boolean`); continue; }
    if (key === 'color' && !['rec709', 'log'].includes(value.color)) { errors.push(`${path}.color must be rec709 or log`); continue; }
    expects[key] = value[key];
  }
  return expects;
}

function normalizeFrame(value, path, errors) {
  if (!fail(errors, isRecord(value), `${path} must be an object`)) return null;
  const frame = {};
  for (const key of ['x', 'y', 'w', 'h']) {
    if (!fail(errors, isFiniteNumber(value[key]), `${path}.${key} must be a finite number`)) return null;
    frame[key] = value[key];
  }
  if (frame.x < 0 || frame.x > 1 || frame.y < 0 || frame.y > 1) errors.push(`${path}.x / y must be within 0..1`);
  if (frame.w <= 0 || frame.h <= 0) errors.push(`${path}.w / h must be positive`);
  if (frame.x + frame.w > 1 + 1e-9 || frame.y + frame.h > 1 + 1e-9) errors.push(`${path}.x + w / y + h must not exceed 1`);
  return frame;
}

function normalizeDrafts(value, path, errors) {
  if (!fail(errors, isRecord(value), `${path} must be an object`)) return null;
  const drafts = {};
  for (const [route, entry] of Object.entries(value)) {
    if (!ROUTES.has(route)) { errors.push(`${path}.${route} is not a route`); continue; }
    const reference = typeof entry === 'string' ? entry : entry?.ref;
    if (!isNonEmptyString(reference)) { errors.push(`${path}.${route}.ref must be a non-empty string`); continue; }
    drafts[route] = { ref: reference.trim() };
  }
  return drafts;
}

function normalizeNotes(value, path, errors) {
  if (!Array.isArray(value)) { errors.push(`${path} must be an array`); return null; }
  const notes = [];
  const seen = new Set();
  for (const [index, entry] of value.entries()) {
    const notePath = `${path}[${index}]`;
    if (typeof entry === 'string') {
      if (!isNonEmptyString(entry)) { errors.push(`${notePath} must be a non-empty string`); continue; }
      const id = `n${index + 1}`;
      seen.add(id);
      notes.push({ id, by: 'plan', text: entry.trim() });
      continue;
    }
    if (!isRecord(entry)) { errors.push(`${notePath} must be a string or an object`); continue; }
    const id = isNonEmptyString(entry.id) ? entry.id : `n${index + 1}`;
    if (seen.has(id)) { errors.push(`${notePath}.id duplicates ${id}`); continue; }
    if (!isNonEmptyString(entry.text)) { errors.push(`${notePath}.text must be a non-empty string`); continue; }
    seen.add(id);
    notes.push({ id, by: 'plan', text: entry.text });
  }
  return notes;
}

function normalizeDepends(value, path, errors) {
  if (!Array.isArray(value)) { errors.push(`${path} must be an array`); return null; }
  const depends = [];
  for (const [index, entry] of value.entries()) {
    const dependencyPath = `${path}[${index}]`;
    if (!isRecord(entry) || !isNonEmptyString(entry.slot)) { errors.push(`${dependencyPath}.slot must be a slot id`); continue; }
    if (!DEPENDENCY_AS.has(entry.as)) { errors.push(`${dependencyPath}.as must be one of ${[...DEPENDENCY_AS].join(', ')}`); continue; }
    depends.push({ slot: entry.slot, as: entry.as });
  }
  return depends;
}

function normalizeAudioDefaults(value, path, errors) {
  if (!isRecord(value)) { errors.push(`${path} must be an object`); return null; }
  const defaults = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!AUDIO_DEFAULT_KEYS.has(key)) { errors.push(`${path}.${key} is not an audio default`); continue; }
    if (key === 'mute' || key === 'ducking') {
      if (typeof entry !== 'boolean') { errors.push(`${path}.${key} must be a boolean`); continue; }
    } else if (!isFiniteNumber(entry)) { errors.push(`${path}.${key} must be a finite number`); continue; }
    if (key === 'gain_db' && (entry < -60 || entry > 12)) { errors.push(`${path}.gain_db must be within -60..12`); continue; }
    if (key === 'duck_db' && (entry < -40 || entry > 0)) { errors.push(`${path}.duck_db must be within -40..0`); continue; }
    if ((key === 'fade_in' || key === 'fade_out') && entry < 0) { errors.push(`${path}.${key} must be >= 0`); continue; }
    if (key === 'duck_attack' && (entry < 0 || entry > 2)) { errors.push(`${path}.duck_attack must be within 0..2`); continue; }
    if (key === 'duck_release' && (entry < 0 || entry > 5)) { errors.push(`${path}.duck_release must be within 0..5`); continue; }
    defaults[key] = entry;
  }
  return defaults;
}

function buildSlot(slot, index, errors) {
  const path = `slots[${index}]`;
  if (!isRecord(slot)) { errors.push(`${path} must be an object`); return null; }
  const id = isNonEmptyString(slot.id) ? slot.id.trim() : '';
  if (!fail(errors, id.length > 0 && !/\s/u.test(id), `${path}.id must be a non-empty id without whitespace`)) return null;
  const lane = slot.lane;
  if (!fail(errors, LANES.has(lane), `${path}.lane must be visual or audio`)) return null;
  if (!fail(errors, Number.isInteger(slot.at) && slot.at >= 0, `${path}.at must be an integer frame >= 0`)) return null;
  if (!fail(errors, Number.isInteger(slot.duration) && slot.duration > 0, `${path}.duration must be an integer frame > 0`)) return null;
  if (!fail(errors, isNonEmptyString(slot.intent), `${path}.intent must be a non-empty string`)) return null;
  const expects = normalizeExpects(slot.expects, `${path}.expects`, errors);
  if (!expects) return null;
  if (expects.kind === 'audio' && lane !== 'audio') errors.push(`${path}.expects.kind audio requires lane audio`);
  if (expects.kind !== 'audio' && lane === 'audio') errors.push(`${path}.expects.kind ${expects.kind} cannot be on the audio lane`);

  const route = slot.route ?? 'undecided';
  if (!fail(errors, ROUTES.has(route), `${path}.route must be one of ${[...ROUTES].join(', ')}`)) return null;
  const track = isNonEmptyString(slot.track) ? slot.track.trim() : (lane === 'audio' ? 'a-slots' : 'v-slots');
  if (!fail(errors, !/\s/u.test(track), `${path}.track must not contain whitespace`)) return null;

  const slotField = { intent: slot.intent.trim(), expects };
  if (Object.hasOwn(slot, 'role')) {
    if (!fail(errors, isNonEmptyString(slot.role), `${path}.role must be a non-empty string`)) return null;
    slotField.role = slot.role.trim();
  }
  slotField.route = route;
  if (Object.hasOwn(slot, 'drafts')) {
    const drafts = normalizeDrafts(slot.drafts, `${path}.drafts`, errors);
    if (drafts && Object.keys(drafts).length) slotField.drafts = drafts;
  }
  if (Object.hasOwn(slot, 'frame')) {
    const frame = normalizeFrame(slot.frame, `${path}.frame`, errors);
    if (frame) slotField.frame = frame;
  }
  if (Object.hasOwn(slot, 'fit')) {
    if (!['contain', 'cover'].includes(slot.fit)) errors.push(`${path}.fit must be contain or cover`);
    else slotField.fit = slot.fit;
  }
  for (const key of ['on_audio', 'on_short', 'on_long']) {
    if (!Object.hasOwn(slot, key)) continue;
    if (!isNonEmptyString(slot[key])) errors.push(`${path}.${key} must be a non-empty string`);
    else slotField[key] = slot[key];
  }
  if (Object.hasOwn(slot, 'look')) {
    if (!isNonEmptyString(slot.look)) errors.push(`${path}.look must be a non-empty string`);
    else slotField.look = slot.look.trim();
  }
  if (Object.hasOwn(slot, 'depends')) {
    const depends = normalizeDepends(slot.depends, `${path}.depends`, errors);
    if (depends && depends.length) slotField.depends = depends;
  }
  if (Object.hasOwn(slot, 'notes')) {
    const notes = normalizeNotes(slot.notes, `${path}.notes`, errors);
    if (notes && notes.length) slotField.notes = notes;
  }
  if (Object.hasOwn(slot, 'from')) {
    if (!isNonEmptyString(slot.from)) errors.push(`${path}.from must be a non-empty string`);
    else slotField.from = slot.from.trim();
  }
  if (Object.hasOwn(slot, 'audio_defaults')) {
    const defaults = normalizeAudioDefaults(slot.audio_defaults, `${path}.audio_defaults`, errors);
    if (defaults && Object.keys(defaults).length) slotField.audio_defaults = defaults;
  }
  for (const key of Object.keys(slotField)) {
    if (!SLOT_KEYS.has(key)) errors.push(`${path}.${key} is not a slot field`);
  }

  const source = { kind: 'slot' };
  if (Object.hasOwn(slot, 'standin')) {
    if (!isNonEmptyString(slot.standin)) errors.push(`${path}.standin must be a non-empty string`);
    else source.standin = slot.standin.trim();
  }
  if (Object.hasOwn(slot, 'transition_out')) {
    if (slot.transition_out !== null && !isRecord(slot.transition_out)) errors.push(`${path}.transition_out must be an object or null`);
    else source.transition_out = slot.transition_out;
  }

  const item = {
    id,
    name: cleanName(slot.name, slot.intent),
    at: slot.at,
    duration: slot.duration,
    source,
    slot: slotField,
  };
  if (lane === 'audio') item.role = AUDIO_ROLES.has(slotField.role) ? slotField.role : 'sfx';
  return { item, lane, track };
}

/**
 * Pure builder: dialogue result -> edit.json v2 whose leaves are slot placeholders.
 * Throws SlotPlanError with every structural problem it can find.
 */
export function buildSlotEdit(plan) {
  const errors = [];
  if (!isRecord(plan)) throw new SlotPlanError(['the slot plan must be an object']);
  if (!Array.isArray(plan.slots)) throw new SlotPlanError(['slots must be an array']);
  const output = plan.output ?? { width: 1920, height: 1080, fps: 30 };
  if (!isRecord(output)) errors.push('output must be an object');
  else {
    if (!isFiniteNumber(output.width) || output.width <= 0) errors.push('output.width must be a positive number');
    if (!isFiniteNumber(output.height) || output.height <= 0) errors.push('output.height must be a positive number');
    if (!Number.isInteger(output.fps) || output.fps < 1) errors.push('output.fps must be an integer >= 1');
  }
  if (plan.sources !== undefined && !Array.isArray(plan.sources)) errors.push('sources must be an array');

  const built = [];
  const ids = new Map();
  for (const [index, slot] of plan.slots.entries()) {
    const value = buildSlot(slot, index, errors);
    if (!value) continue;
    if (ids.has(value.item.id)) { errors.push(`slots[${index}].id duplicates ${value.item.id}`); continue; }
    ids.set(value.item.id, value);
    built.push(value);
  }
  // Dependency references are checked after all ids exist, and before cycles.
  const edges = new Map();
  for (const value of built) {
    const dependencies = value.item.slot.depends ?? [];
    edges.set(value.item.id, dependencies.map(dependency => dependency.slot));
    for (const dependency of dependencies) {
      if (dependency.slot === value.item.id) errors.push(`slot ${value.item.id} cannot depend on itself`);
      else if (!ids.has(dependency.slot)) errors.push(`slot ${value.item.id} depends on missing slot ${dependency.slot}`);
    }
  }
  const state = new Map();
  const visit = id => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'visiting') { errors.push(`slot depends form a cycle at ${id}`); return; }
    state.set(id, 'visiting');
    for (const next of edges.get(id) ?? []) if (ids.has(next)) visit(next);
    state.set(id, 'done');
  };
  for (const id of edges.keys()) visit(id);

  if (errors.length) throw new SlotPlanError(errors);

  const groups = new Map();
  for (const value of built) {
    if (!groups.has(value.track)) groups.set(value.track, { id: value.track, lane: value.lane, items: [] });
    const group = groups.get(value.track);
    if (group.lane !== value.lane) errors.push(`track ${value.track} mixes visual and audio lanes`);
    group.items.push(value.item);
  }
  if (errors.length) throw new SlotPlanError(errors);
  const tracks = [...groups.values()].filter(track => track.lane === 'visual')
    .concat([...groups.values()].filter(track => track.lane === 'audio'));

  return {
    version: 2,
    output,
    sources: plan.sources ?? [],
    tracks,
  };
}

function eachSlotItem(edit, visit) {
  const walk = items => {
    for (const item of Array.isArray(items) ? items : []) {
      if (!isRecord(item)) continue;
      visit(item);
      walk(item.items);
    }
  };
  for (const track of Array.isArray(edit?.tracks) ? edit.tracks : []) walk(track?.items);
}

/**
 * One `plan` line per slot, so the script panel and the timeline point at the same ids.
 * `extraLines` are memo/plan rows from the dialogue; they are appended and sorted.
 */
export function buildSlotScript(edit, { extraLines = [] } = {}) {
  if (!Array.isArray(extraLines)) throw new SlotPlanError(['scriptLines must be an array']);
  const fps = edit?.output?.fps;
  if (!Number.isInteger(fps) || fps < 1) throw new SlotPlanError(['edit.output.fps must be an integer >= 1']);
  const lines = [];
  const seen = new Set();
  eachSlotItem(edit, item => {
    if (item.source?.kind !== 'slot' || !isRecord(item.slot)) return;
    const id = `p-${item.id}`;
    if (seen.has(id)) throw new SlotPlanError([`script line id ${id} is duplicated`]);
    seen.add(id);
    const text = (isNonEmptyString(item.slot.intent) ? item.slot.intent : item.name || item.id).slice(0, 500);
    const line = { id, kind: 'plan', at: round3(item.at / fps), text, slot: item.id };
    if (Number.isFinite(item.duration) && item.duration > 0) line.duration = round3(item.duration / fps);
    lines.push(line);
  });
  for (const [index, line] of extraLines.entries()) {
    if (!isRecord(line)) throw new SlotPlanError([`scriptLines[${index}] must be an object`]);
    if (!isNonEmptyString(line.id)) throw new SlotPlanError([`scriptLines[${index}].id must be a non-empty string`]);
    if (!['plan', 'memo'].includes(line.kind)) throw new SlotPlanError([`scriptLines[${index}].kind must be plan or memo`]);
    if (!isFiniteNumber(line.at) || line.at < 0) throw new SlotPlanError([`scriptLines[${index}].at must be a number >= 0`]);
    if (!isNonEmptyString(line.text)) throw new SlotPlanError([`scriptLines[${index}].text must be a non-empty string`]);
    if (seen.has(line.id)) throw new SlotPlanError([`scriptLines[${index}].id duplicates ${line.id}`]);
    seen.add(line.id);
    lines.push({ ...line });
  }
  lines.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { version: 0, kind: 'akari-script', lines };
}

async function writeAtomic(target, text) {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(temporary, text);
  await fs.rename(temporary, target);
}

async function writeJson(target, value, force) {
  if (!force) {
    try { await fs.access(target); throw new Error(`refusing to overwrite ${target} (pass --force)`); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  await writeAtomic(target, `${JSON.stringify(value, null, 2)}\n`);
}

function parseArgs(argv) {
  const options = { project: process.cwd(), out: null, script: null, noScript: false, force: false };
  const positional = [];
  for (let index = 0; index < argv.length;) {
    const argument = argv[index];
    if (argument === '--force') { options.force = true; index += 1; continue; }
    if (argument === '--no-script') { options.noScript = true; index += 1; continue; }
    if (['--project', '--out', '--script'].includes(argument)) {
      if (!argv[index + 1]) throw new Error(`${argument} needs a value`);
      options[argument.slice(2)] = argv[index + 1];
      index += 2;
      continue;
    }
    if (argument.startsWith('--')) throw new Error(`unknown option ${argument}`);
    positional.push(argument);
    index += 1;
  }
  if (positional.length !== 1) throw new Error('usage: scaffold-slots.mjs <slot-plan.json> [--project <dir>] [--out <edit.json>] [--script <script.json>] [--no-script] [--force]');
  options.input = positional[0];
  return options;
}

if (process.argv[1] && await fs.realpath(path.resolve(process.argv[1])).catch(() => '') === await fs.realpath(fileURLToPath(import.meta.url))) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const plan = JSON.parse(await fs.readFile(options.input, 'utf8'));
    const edit = buildSlotEdit(plan);
    const project = path.resolve(options.project);
    const out = path.resolve(options.out ?? path.join(project, 'edit.json'));
    const script = options.noScript ? null : buildSlotScript(edit, { extraLines: plan.scriptLines ?? [] });
    const scriptPath = script ? path.resolve(options.script ?? path.join(project, 'planning', 'script.json')) : null;
    await writeJson(out, edit, options.force);
    const summary = [`slots: ${edit.tracks.reduce((total, track) => total + track.items.length, 0)}`,
      `tracks: ${edit.tracks.map(track => `${track.id}(${track.lane})`).join(', ')}`];
    if (script) {
      await writeJson(scriptPath, script, options.force);
      summary.push(`script lines: ${script.lines.length} -> ${scriptPath}`);
    }
    console.log(`wrote ${out}`);
    for (const line of summary) console.log(line);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
