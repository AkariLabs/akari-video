#!/usr/bin/env node
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const categories = new Set(['film', 'short-drama', 'mv', 'explainer', 'product', 'vlog', 'cm', 'education', 'clip', 'logo']);
const execFileAsync = promisify(execFile);

async function readOptional(file, fallback = {}) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

function slug(value) {
  return String(value).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    || `p-${createHash('sha256').update(String(value)).digest('hex').slice(0, 10)}`;
}

function asArray(value) { return Array.isArray(value) ? value : []; }
function stableById(items) { return items.sort((a, b) => a.id.localeCompare(b.id)); }

/** 袋（group）の子まで降りて item を 1 つずつ見る。直下だけを見ると子の尺を取りこぼす。 */
function eachItem(edit, visit) {
  const walk = items => asArray(items).forEach(item => { visit(item); walk(item.items); });
  for (const track of asArray(edit.tracks)) walk(track.items);
}

async function validateOutput(book, markdown) {
  const modulePath = path.join(repoRoot, 'packages', 'schemas', 'validate-playbook.mjs');
  try {
    await fs.access(modulePath);
    const { validatePlaybook } = await import(pathToFileURL(modulePath).href);
    return validatePlaybook(book, { markdown });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // A skill copied into a project has no monorepo packages directory. Keep its
    // deterministic writer usable there and enforce the core closed-v0 rules.
    const errors = [];
    if (book.version !== 0 || book.kind !== 'akari-playbook' || !book.name || !categories.has(book.category)) errors.push('必須項目または category が不正です');
    if (book.placeholders.some(item => ['own', 'site'].includes(item.sample?.source))) errors.push('own / site の見本は使えません');
    if (book.parts.some(item => ['own', 'site'].includes(item.source))) errors.push('own / site の部品は使えません');
    for (const heading of ['目的とできあがり', '流れ', '設定値', '必要な素材（仮枠）', ...(book.beats ? ['内訳'] : []), '使った部品', '要る道具', 'ライセンス', '出どころ']) {
      if (!markdown.includes(`## ${heading}`)) errors.push(`見出しがありません: ${heading}`);
    }
    return { ok: errors.length === 0, errors, warnings: [] };
  }
}

function sourceRole(source, observations) {
  const observation = observations.find(item => item.sourceId === source.id || item.id === source.id || item.path === source.path);
  const role = observation?.role ?? observation?.tags?.role ?? source.role;
  if (role) return String(role);
  if (/\.(mp3|wav|m4a|flac)$/i.test(source.path)) return '音声（要確認）';
  if (/\.(png|jpg|jpeg|webp)$/i.test(source.path)) return '静止画（要確認）';
  return '映像（要確認）';
}

function sourceKind(source, observations) {
  const observation = observations.find(item => item.sourceId === source.id || item.id === source.id || item.path === source.path);
  if (['video', 'image', 'audio'].includes(observation?.kind)) return observation.kind;
  if (/\.(mp3|wav|m4a|flac)$/i.test(source.path)) return 'audio';
  if (/\.(png|jpg|jpeg|webp)$/i.test(source.path)) return 'image';
  return 'video';
}

function durationsBySource(edit) {
  const durations = new Map();
  const fps = edit.output?.fps || 30;
  eachItem(edit, item => {
    const id = item.source?.src;
    if (id) durations.set(id, (durations.get(id) ?? 0) + (item.duration ?? 0) / fps);
  });
  return durations;
}

function collectPlaceholders(edit, analysis, references) {
  const observations = asArray(analysis.sources ?? analysis.assets ?? analysis.observations);
  const durations = durationsBySource(edit);
  const grouped = new Map();
  const usedIds = new Set();
  for (const source of asArray(edit.sources)) {
    const role = sourceRole(source, observations);
    const kind = sourceKind(source, observations);
    const key = `${kind}\0${role}`;
    if (!grouped.has(key)) grouped.set(key, { id: slug(role), role, kind, durationHintSec: 0 });
    const item = grouped.get(key);
    item.durationHintSec += durations.get(source.id) ?? 0;
    const library = /^assets\/([^/]+)\/([^/]+)\//.exec(source.path ?? '');
    const ref = library && asArray(references.references).find(entry => entry.category === library[1] && entry.id === library[2]);
    const observation = observations.find(entry => entry.sourceId === source.id || entry.id === source.id || entry.path === source.path);
    const origin = observation?.source ?? observation?.origin ?? (ref ? 'lab' : 'own');
    if (['own', 'site'].includes(origin)) item.externalSource = true;
    if (!['own', 'site'].includes(origin) && ref && !item.sample) {
      item.sample = { category: ref.category, id: ref.id, source: origin };
    }
  }
  const output = stableById([...grouped.values()].map(item => {
    if (item.externalSource) delete item.sample;
    delete item.externalSource;
    item.durationHintSec = Math.round(item.durationHintSec * 100) / 100;
    let candidate = item.id;
    for (let n = 2; usedIds.has(candidate); n++) candidate = `${item.id}-${n}`;
    item.id = candidate;
    usedIds.add(candidate);
    return item;
  }));
  return output;
}

async function collectParts(project, references, styles) {
  const parts = [];
  for (const ref of asArray(references.references)) {
    if (['own', 'site'].includes(ref.source)) continue;
    if (!ref.category || !ref.id) continue;
    const libraryRoot = process.env.AKARI_LIBRARY_ROOT ?? path.join(process.env.AKARI_HOME ?? path.join(os.homedir(), '.akari'), 'assets');
    const meta = await readOptional(path.join(project, 'assets', ref.category, ref.id, 'meta.json'),
      await readOptional(path.join(libraryRoot, ref.category, ref.id, 'meta.json')));
    if (['own', 'site'].includes(meta.source)) continue;
    const license = ref.license ?? meta.license;
    if (!license) continue;
    parts.push({ kind: 'asset', category: ref.category, id: ref.id,
      source: ref.source ?? meta.source ?? 'lab', license, ...(ref.tier ?? meta.tier ? { tier: ref.tier ?? meta.tier } : {}) });
  }
  for (const entry of asArray(styles.entries)) {
    if (['own', 'site'].includes(entry.source)) continue;
    if (!entry.style_uid) continue;
    const styleRoot = path.join(process.env.AKARI_HOME ?? path.join(os.homedir(), '.akari'), 'styles');
    const meta = await readOptional(path.join(styleRoot, entry.style_uid, 'meta.json'));
    if (['own', 'site'].includes(meta.source)) continue;
    const license = entry.license ?? meta.license;
    if (!license) continue;
    parts.push({ kind: 'style', id: slug(entry.id ?? entry.style_uid), uid: entry.style_uid,
      revision: entry.revision ?? 0, source: entry.source ?? meta.source ?? 'builtin', license });
  }
  return stableById([...new Map(parts.map(item => [`${item.kind}:${item.id}`, item])).values()]);
}

function defaultSteps(decisions) {
  const approved = asArray(decisions.decisions ?? decisions.entries).some(item =>
    ['approved', 'accepted'].includes(item.status ?? item.decision));
  return [
    { id: 'intake', title: '素材を置く', what: '要確認: 素材を置き、analyze-footage で確かめる', skill: 'analyze-footage', checkpoint: false },
    { id: 'script', title: '台本を確定する', what: '要確認: planning/ に台本と構成を書く', skill: 'plan-video', checkpoint: approved },
    { id: 'cut', title: 'カットを整える', what: '要確認: edit.json のカットを整える', skill: 'plan-edit', checkpoint: false },
    { id: 'export', title: '書き出す', what: '要確認: exports/ に書き出す', skill: 'render-cut', checkpoint: false }
  ];
}

function settingsFromEdit(edit, intake, priorSettings = {}) {
  const width = edit.output?.width;
  const height = edit.output?.height;
  const aspect = width && height ? (width < height ? '9:16' : width === height ? '1:1' : '16:9') : '16:9';
  const fps = Number.isInteger(edit.output?.fps) ? edit.output.fps : 30;
  const seconds = [];
  const gains = { ...(priorSettings.audio?.roles ?? {}) };
  let transition;
  eachItem(edit, item => {
    seconds.push(((item.at ?? 0) + (item.duration ?? 0)) / fps);
    if (item.role && Number.isFinite(item.gain_db) && gains[item.role] === undefined) gains[item.role] = item.gain_db;
    if (transition === undefined) transition = item.source?.transition_out?.kind ?? item.source?.transition_out?.type;
  });
  return { aspect, fps, targetDurationSec: Number.isFinite(intake.target?.duration_s) && intake.target.duration_s > 0
    ? intake.target.duration_s : Math.ceil(Math.max(0, ...seconds)),
    ...(priorSettings.captions ? { captions: priorSettings.captions } : {}),
    transitions: { default: priorSettings.transitions?.default ?? transition ?? 'cut' },
    ...(Object.keys(gains).length ? { audio: { roles: gains } } : {}) };
}

function collectBeats(edit, analysis, script, planMarkdown, captions, placeholders) {
  const fps = edit.output?.fps || 30;
  const available = new Set(placeholders.map(item => item.id));
  const visualTracks = asArray(edit.tracks).filter(track => track.lane === 'visual' && track.id !== 'playbook-placeholders-audio');
  const mainTrack = visualTracks.find(track => track.id === 'playbook-placeholders')
    ?? visualTracks.reduce((best, track) => {
      const mediaCount = candidate => asArray(candidate.items).filter(item => item.source?.kind === 'media' && item.source?.src).length;
      return !best || mediaCount(track) > mediaCount(best) ? track : best;
    }, null);
  const visualCuts = asArray(mainTrack?.items).filter(item => Number.isFinite(item.at) && Number.isFinite(item.duration) && item.duration > 0)
    .sort((a, b) => a.at - b.at || String(a.id).localeCompare(String(b.id)));
  const end = Math.max(0, ...visualCuts.map(item => (item.at + item.duration) / fps));
  const plans = asArray(script?.lines).filter(line => line?.kind === 'plan' && Number.isFinite(line.at) && line.at >= 0 && typeof line.text === 'string' && line.text.trim())
    .sort((a, b) => a.at - b.at || String(a.id).localeCompare(String(b.id)));
  const used = new Set();
  const uniqueId = (value) => {
    const base = slug(value);
    let candidate = base;
    for (let n = 2; used.has(candidate); n++) candidate = `${base}-${n}`;
    used.add(candidate);
    return candidate;
  };
  if (plans.length) return plans.map((line, index) => {
    const next = plans[index + 1]?.at ?? end;
    const [titlePart, ...noteParts] = line.text.split(/:\s*/u);
    const title = titlePart.trim() || line.text.trim();
    const note = noteParts.join(': ').trim();
    return { id: uniqueId(line.beat || line.id || title), at: line.at,
      duration: line.duration > 0 ? line.duration : Math.max(0.01, next - line.at || 5),
      title, ...(note ? { note } : {}),
      ...(available.has(line.placeholder) ? { placeholder: line.placeholder } : {}) };
  });

  const headings = [];
  for (const match of String(planMarkdown).matchAll(/^#{2,4}\s+(.+)$/gmu)) {
    const timed = /^(?:(\d+):)?(\d{1,2}):(\d{2})\s*[—–-]?\s*(.+)$/u.exec(match[1].trim());
    const at = timed ? Number(timed[1] ?? 0) * 3600 + Number(timed[2]) * 60 + Number(timed[3]) : undefined;
    headings.push({ at, timed: Boolean(timed), title: (timed ? timed[4] : match[1]).trim() });
  }
  const captionRows = Array.isArray(captions) ? captions : asArray(captions?.captions);
  for (const item of captionRows) {
    const chapterText = /^(?:#{1,4}\s*|第[一二三四五六七八九十0-9]+章\s*)/u.exec(item?.text ?? '');
    if (!['chapter', 'heading'].includes(item?.kind ?? item?.type) && !chapterText) continue;
    const at = item.at ?? item.start;
    const title = (item.title ?? item.text)?.replace(/^(?:#{1,4}\s*)/u, '');
    if (Number.isFinite(at) && typeof title === 'string' && title.trim()) headings.push({ at, timed: true, title: title.trim() });
  }
  for (const [index, heading] of headings.filter(item => !item.timed).entries()) heading.at = visualCuts[index]?.at / fps;
  headings.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  const sources = new Map(asArray(edit.sources).map(source => [source.id, source]));
  const observations = asArray(analysis.sources ?? analysis.assets ?? analysis.observations);
  const placeholderForCut = cut => {
    const source = sources.get(cut.source?.src);
    const role = source ? sourceRole(source, observations) : cut.source?.canvas?.intent;
    return placeholders.find(item => item.role === role)?.id;
  };
  const timedHeadings = headings.filter(heading => heading.timed);
  if (timedHeadings.length) {
    const chapters = timedHeadings.filter((heading, index) => index === 0 || heading.at !== timedHeadings[index - 1].at);
    return chapters.map((heading, index) => {
      const at = heading.at;
      const until = chapters[index + 1]?.at ?? Math.max(end, at + 5);
      const overlapByRole = new Map();
      for (const cut of visualCuts) {
        const overlap = Math.max(0, Math.min(until, (cut.at + cut.duration) / fps) - Math.max(at, cut.at / fps));
        const placeholder = placeholderForCut(cut);
        if (overlap > 0 && placeholder) overlapByRole.set(placeholder, (overlapByRole.get(placeholder) ?? 0) + overlap);
      }
      const placeholder = [...overlapByRole].sort((a, b) => b[1] - a[1])[0]?.[0];
      return { id: uniqueId(heading.title), at, duration: Math.max(0.01, until - at), title: heading.title,
        ...(placeholder ? { placeholder } : {}) };
    });
  }
  if (!visualCuts.length) return headings.filter(heading => Number.isFinite(heading.at)).map((heading, index, timed) => ({
    id: uniqueId(heading.title), at: heading.at,
    duration: Math.max(0.01, (timed[index + 1]?.at ?? end) - heading.at || 5), title: heading.title }));
  return visualCuts.map((cut, index) => {
    const at = cut.at / fps;
    const heading = headings.find(item => item.at === at);
    const placeholder = placeholderForCut(cut);
    const role = placeholders.find(item => item.id === placeholder)?.role;
    const title = heading?.title || cut.name || role || `カット ${index + 1}`;
    return { id: uniqueId(cut.id || title), at, duration: cut.duration / fps, title,
      ...(placeholder ? { placeholder } : {}) };
  });
}

function table(rows) { return `| ${rows.map(row => row.map(value => String(value ?? '—').replaceAll('|', '\\|')).join(' | ')).join(' |\n| ')} |`; }
function renderMarkdown(book) {
  const steps = book.steps.map((step, index) => `${index + 1}. **${step.title}** — ${step.what}${step.checkpoint ? ' ☑ ここで確認' : ''}`).join('\n');
  const settings = table([['キー', '値', '意味'], ['---', '---', '---'], ...Object.entries(book.settings).map(([key, value]) => [key, JSON.stringify(value), '次のプロジェクトの初期値'])]);
  const placeholders = table([['役割', '種類', '尺の目安', '見本'], ['---', '---', '---', '---'], ...asArray(book.placeholders).map(item => [item.role, item.kind, item.durationHintSec ?? '—', item.sample ? `${item.sample.category}/${item.sample.id}` : 'なし'])]);
  const beats = book.beats?.length
    ? table([['時刻（秒）', '見出し', 'メモ', '仮枠'], ['---', '---', '---', '---'], ...book.beats.map(item => [`${item.at}–${item.at + item.duration}`, item.title, item.note ?? '—', item.placeholder ?? '—'])])
    : 'なし';
  const parts = table([['種類', '名前', '入手先', 'ライセンス'], ['---', '---', '---', '---'], ...asArray(book.parts).map(item => [item.kind, item.id, item.source, item.license])]);
  return `# ${book.name}\n\n${book.category} の作り方。流れと仮枠を再利用できます。\n\n## 目的とできあがり\n\n${book.category}、${book.settings.aspect}、目標 ${book.settings.targetDurationSec} 秒。${book.preview?.frames?.length ? '' : '\n\n見本のコマはまだ（書き出し後に記録し直す）'}\n\n## 流れ\n\n${steps}\n\n## 設定値\n\n${settings}\n\n## 必要な素材（仮枠）\n\n${placeholders}\n\n## 内訳\n\n${beats}\n\n## 使った部品\n\n${parts}\n\n## 要る道具\n\nCLI ${book.requires.cli}。道具: ${book.requires.tools.join('、') || 'なし'}。スキル: ${book.requires.skills.join('、') || 'なし'}。無い道具は別の道具または手作業で補います。\n\n## ライセンス\n\n${book.license}（要確認）。外部由来の素材は見本を付けず仮枠にしました。\n\n## 出どころ\n\n${book.provenance.fromProject} / ${book.provenance.recordedAt} / AKARI ${book.provenance.akariVersion}\n`;
}

async function latestExport(project) {
  const directory = path.join(project, 'exports');
  let files;
  try { files = await fs.readdir(directory); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const videos = await Promise.all(files.filter(file => /\.(mp4|mov|m4v|webm)$/i.test(file)).map(async file => {
    const fullPath = path.join(directory, file);
    const stat = await fs.stat(fullPath);
    return stat.isFile() ? { path: fullPath, modified: stat.mtimeMs } : null;
  }));
  return videos.filter(Boolean).sort((a, b) => b.modified - a.modified)[0]?.path ?? null;
}

function frameTimes(edit, outputDuration) {
  const fps = edit.output?.fps || 30;
  const cuts = asArray(edit.tracks).filter(track => track.lane === 'visual')
    .flatMap(track => asArray(track.items))
    .filter(item => item.source?.kind === 'media' && Number.isFinite(item.at) && Number.isFinite(item.duration) && item.duration > 0);
  const editDuration = Math.max(0, ...cuts.map(item => (item.at + item.duration) / fps));
  const count = Math.min(5, Math.max(3, cuts.length));
  return Array.from({ length: count }, (_, index) => {
    const start = outputDuration * index / count;
    const end = outputDuration * (index + 1) / count;
    const selected = cuts.map(item => ({ duration: item.duration,
      midpoint: (item.at + item.duration / 2) / fps * outputDuration / (editDuration || outputDuration) }))
      .filter(item => item.midpoint >= start && item.midpoint < end)
      .sort((a, b) => b.duration - a.duration)[0];
    return Math.min(outputDuration - 0.05, Math.max(0, selected?.midpoint ?? (start + end) / 2));
  });
}

async function clearPreviewFrames(directory) {
  await fs.mkdir(directory, { recursive: true });
  for (const file of await fs.readdir(directory)) {
    if (file.toLowerCase().endsWith('.png')) await fs.rm(path.join(directory, file));
  }
}

async function createPreview(project, edit) {
  const video = await latestExport(project);
  if (!video) return undefined;
  const ffmpeg = process.env.AKARI_FFMPEG ?? 'ffmpeg';
  const ffprobe = process.env.AKARI_FFPROBE ?? 'ffprobe';
  const directory = path.join(project, 'planning', 'playbook-preview', 'frames');
  await clearPreviewFrames(directory);
  try {
    const { stdout } = await execFileAsync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', video]);
    const duration = Number(stdout.trim());
    if (!Number.isFinite(duration) || duration <= 0) throw new Error(`書き出しの尺を取得できません: ${video}`);
    const width = edit.output?.width || 1920;
    const height = edit.output?.height || 1080;
    const frameWidth = width >= height ? 640 : Math.max(1, Math.round(640 * width / height));
    const frameHeight = height >= width ? 640 : Math.max(1, Math.round(640 * height / width));
    const frames = [];
    for (const [index, at] of frameTimes(edit, duration).entries()) {
      const filename = `${String(index + 1).padStart(2, '0')}.png`;
      await execFileAsync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(at), '-i', video,
        '-frames:v', '1', '-vf', `scale=${frameWidth}:${frameHeight}:force_original_aspect_ratio=increase,crop=${frameWidth}:${frameHeight}`,
        path.join(directory, filename)]);
      frames.push(`playbook-preview/frames/${filename}`);
    }
    return { frames };
  } catch (error) {
    await clearPreviewFrames(directory);
    throw error;
  }
}

async function installPlaybook(project, book) {
  const destination = path.join(process.env.AKARI_HOME ?? path.join(os.homedir(), '.akari'), 'playbooks', book.id);
  const installed = await readOptional(path.join(destination, 'playbook.json'), null);
  if (installed && installed.playbookVersion >= book.playbookVersion) return false;
  await fs.mkdir(destination, { recursive: true });
  await fs.cp(path.join(project, 'planning', 'playbook.md'), path.join(destination, 'playbook.md'));
  await fs.rm(path.join(destination, 'preview'), { recursive: true, force: true });
  const shelfBook = structuredClone(book);
  if (book.preview?.frames?.length) {
    const frameDirectory = path.join(destination, 'preview', 'frames');
    await fs.mkdir(frameDirectory, { recursive: true });
    shelfBook.preview.frames = [];
    for (const frame of book.preview.frames) {
      const filename = path.basename(frame);
      await fs.cp(path.join(project, 'planning', frame), path.join(frameDirectory, filename));
      shelfBook.preview.frames.push(`preview/frames/${filename}`);
    }
  }
  if (book.preview?.cover) {
    await fs.mkdir(path.join(destination, 'preview'), { recursive: true });
    await fs.cp(path.join(project, 'planning', book.preview.cover), path.join(destination, 'preview', 'cover.png'));
    shelfBook.preview.cover = 'preview/cover.png';
  }
  await writeAtomic(path.join(destination, 'playbook.json'), `${JSON.stringify(shelfBook, null, 2)}\n`);
  return true;
}

export async function installExistingPlaybook(projectRoot) {
  const project = path.resolve(projectRoot);
  const planning = path.join(project, 'planning');
  const book = JSON.parse(await fs.readFile(path.join(planning, 'playbook.json'), 'utf8'));
  const markdown = await fs.readFile(path.join(planning, 'playbook.md'), 'utf8');
  const validation = await validateOutput(book, markdown);
  if (!validation.ok) throw new Error(`作り方が不正です: ${validation.errors.join('; ')}`);
  return installPlaybook(project, book);
}

async function writeAtomic(file, data) {
  const temp = `${file}.${process.pid}.tmp`;
  try { await fs.writeFile(temp, data, { flag: 'wx' }); await fs.rename(temp, file); }
  finally { await fs.rm(temp, { force: true }); }
}

async function planningEvidence(project) {
  const planning = path.join(project, 'planning');
  const docs = [];
  try {
    for (const file of await fs.readdir(planning)) {
      if (!file.endsWith('.json') || file === 'playbook.json') continue;
      const value = await readOptional(path.join(planning, file));
      docs.push(value);
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return docs;
}

export async function recordPlaybook(projectRoot, { name, category, license = 'CC0-1.0', now = new Date(), install = false }) {
  if (!name || !categories.has(category)) throw new Error('name と category（定義済み語彙）が必要です');
  const project = path.resolve(projectRoot);
  const edit = await readOptional(path.join(project, 'edit.json'));
  const intake = await readOptional(path.join(project, '.akari', 'intake.json'));
  const analysis = await readOptional(path.join(project, 'analysis.json'));
  const references = await readOptional(path.join(project, '.akari', 'asset-references.json'));
  const styles = await readOptional(path.join(project, '.akari', 'style-usage.json'));
  const decisions = await readOptional(path.join(project, 'decisions.json'));
  const prior = await readOptional(path.join(project, 'planning', 'playbook.json'), null);
  const packageJson = await readOptional(path.join(repoRoot, 'packages', 'akari-launcher', 'package.json'));
  const planningDocs = await planningEvidence(project);
  const script = await readOptional(path.join(project, 'planning', 'script.json'));
  const captions = await readOptional(path.join(project, 'captions.json'));
  const planMarkdown = await fs.readFile(path.join(project, 'planning', 'plan.md'), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const recordedSteps = planningDocs.flatMap(doc => asArray(doc.steps)).filter(step => step.id && step.title && step.what);
  const steps = recordedSteps.length ? recordedSteps.map(step => ({ id: slug(step.id), title: String(step.title), what: String(step.what),
    ...(step.skill ? { skill: slug(step.skill) } : {}), checkpoint: Boolean(step.checkpoint) })) : defaultSteps(decisions);
  const tools = [...new Set(planningDocs.flatMap(doc => asArray(doc.requires?.tools)).filter(item => typeof item === 'string'))].sort();
  const skills = [...new Set([...steps.map(step => step.skill).filter(Boolean),
    ...planningDocs.flatMap(doc => asArray(doc.requires?.skills)).filter(item => typeof item === 'string')])].sort();
  const book = {
    version: 0, kind: 'akari-playbook', id: prior?.id ?? slug(name), name,
    playbookVersion: (prior?.playbookVersion ?? 0) + 1, depth: 2, category,
    tags: { form: [], length: [], technique: [], tools: [], style: [], industry: [], materials: [], scale: [] },
    requires: { cli: `>=${packageJson.version ?? '0.0.0'}`, tools, skills },
    steps, settings: settingsFromEdit(edit, intake, prior?.settings),
    placeholders: collectPlaceholders(edit, analysis, references), parts: await collectParts(project, references, styles),
    license, provenance: { fromProject: path.basename(project), recordedAt: now.toISOString(),
      akariVersion: packageJson.version ?? '0.0.0', recordedBy: 'record-playbook' }
  };
  const beats = collectBeats(edit, analysis, script, planMarkdown, captions, book.placeholders);
  if (beats.length) book.beats = beats;
  try {
    book.preview = await createPreview(project, edit);
  } catch (error) {
    console.warn(`WARN: 見本のコマを作れませんでした: ${error.message}`);
  }
  if (!book.preview) delete book.preview;
  const markdown = renderMarkdown(book);
  book.tags.tools = tools;
  const validation = await validateOutput(book, markdown);
  if (!validation.ok) throw new Error(`作り方が不正です: ${validation.errors.join('; ')}`);
  const planning = path.join(project, 'planning');
  await fs.mkdir(planning, { recursive: true });
  await writeAtomic(path.join(planning, 'playbook.json'), `${JSON.stringify(book, null, 2)}\n`);
  await writeAtomic(path.join(planning, 'playbook.md'), markdown);
  if (install) await installPlaybook(project, book);
  return book;
}

// ---------------------------------------------------------------------------
// template v0.1 — 骨組みの抜き出し（contract-2026-10-16-template-v0.md の追記 /
// placeholder-v1 §9）。役割の集約（depth 2）は上の recordPlaybook のまま変えない。
// ---------------------------------------------------------------------------

const TEMPLATE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const NAME_KIND = /\[(video|image|audio|part)\]$/u;
const SLOT_MATERIAL_FIELDS = ['audio', 'gain_db', 'mute', 'fade_in', 'fade_out', 'ducking', 'duck_db',
  'duck_attack', 'duck_release', 'provenance', 'script', 'reading'];
const AUDIO_DEFAULT_FIELDS = ['gain_db', 'mute', 'fade_in', 'fade_out', 'ducking', 'duck_db', 'duck_attack', 'duck_release'];
// 生成ジョブ ID・失敗状態・採用済み判定は持ち越さない（Astra §5 の 3）。
const DRAFT_UNINHERITED_FIELDS = ['job', 'jobId', 'job_id', 'status', 'state', 'adopted', 'selected', 'error',
  'errorMessage', 'failure', 'history', 'locked', 'review'];
const CODE_PART_KINDS = new Set(['html', 'vgpu', 'three']);

function findDocItem(document, itemId) {
  const find = items => {
    for (const item of asArray(items)) {
      if (item?.id === itemId) return item;
      const nested = find(item?.items);
      if (nested) return nested;
    }
  };
  for (const track of asArray(document.tracks)) {
    const found = find(track.items);
    if (found) return found;
  }
  return undefined;
}

function localUnbind(document, itemId) {
  const copy = structuredClone(document);
  const item = findDocItem(copy, itemId);
  if (!item) throw new Error(`item が見つかりません: ${itemId}`);
  if (item.source?.kind === 'slot') return copy;
  const standin = item.source?.standin;
  // unbindSlot（edit-store）と同じく、素材に写した transition_out は仮枠の葉へ戻す。
  const transitionOut = item.source?.kind === 'media' && Object.hasOwn(item.source, 'transition_out')
    ? structuredClone(item.source.transition_out) : undefined;
  item.source = { kind: 'slot', ...(typeof standin === 'string' ? { standin } : {}),
    ...(transitionOut !== undefined ? { transition_out: transitionOut } : {}) };
  for (const key of SLOT_MATERIAL_FIELDS) delete item[key];
  return copy;
}

/** 同梱できない CLI では edit-store の unbindSlot を使えないため、同じ挙動の写しに落ちる。 */
async function loadUnbindSlot() {
  const modulePath = path.join(repoRoot, 'packages', 'edit-store', 'lib', 'index.js');
  try {
    await fs.access(modulePath);
    const module = await import(pathToFileURL(modulePath).href);
    const store = module.default ?? module;
    if (typeof store.unbindSlot === 'function') {
      return (document, itemId) => store.unbindSlot(document, { itemId }).edit;
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  }
  return localUnbind;
}

function kindOfPath(file) {
  if (typeof file !== 'string') return undefined;
  if (/\.(mp4|mov|m4v|webm|mkv)$/iu.test(file)) return 'video';
  if (/\.(png|jpe?g|webp|gif|avif)$/iu.test(file)) return 'image';
  if (/\.(wav|mp3|m4a|aac|flac|ogg|opus)$/iu.test(file)) return 'audio';
  return undefined;
}

function intentOf(item) {
  return String(item.name ?? item.id).replace(NAME_KIND, '').trim() || String(item.id);
}

async function sha256Of(file) {
  return createHash('sha256').update(await fs.readFile(file)).digest('hex');
}

/** 存在しない末尾を許して realpath を解決する（既存の祖先は実体で見る）。 */
async function realpathAllowMissing(target) {
  const missing = [];
  let current = target;
  for (;;) {
    try {
      return path.join(await fs.realpath(current), ...missing.reverse());
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    missing.push(current.slice(parent.length).replace(/^[\\/]/u, ''));
    current = parent;
  }
}

/**
 * プロジェクト内のファイルを、`..`・絶対パス・外を指す symlink を拒否して解決する。
 * 共有前提のテンプレートへ外のファイルを写さないため、読み取りの入口をすべてここに通す。
 */
async function projectFilePath(project, relativePath) {
  const root = path.resolve(project);
  if (typeof relativePath !== 'string' || relativePath === '' || path.isAbsolute(relativePath)) {
    throw new Error(`プロジェクト外を指すため読み取りません: ${relativePath}`);
  }
  const absolute = path.resolve(root, relativePath);
  const relative = path.relative(root, absolute);
  if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`プロジェクト外を指すため読み取りません: ${relativePath}`);
  }
  const realRoot = await fs.realpath(root);
  const real = await realpathAllowMissing(absolute);
  if (real === null || (real !== realRoot && !real.startsWith(`${realRoot}${path.sep}`))) {
    throw new Error(`プロジェクト外を指すため読み取りません: ${relativePath}`);
  }
  return absolute;
}

/** 参照台帳と assets の meta.json から、素材の出どころとライセンスを引く（template-v0 §6 と同じ）。 */
async function rightsFromProject(project, edit) {
  const ledger = await readOptional(path.join(project, '.akari', 'asset-references.json'), {});
  const result = {};
  const locations = new Set(asArray(edit.sources).map(source => source.path).filter(value => typeof value === 'string'));
  eachItem(edit, item => {
    for (const key of ['path', 'baked', 'derivedFrom', 'standin']) {
      if (typeof item.source?.[key] === 'string') locations.add(item.source[key]);
    }
  });
  for (const location of locations) {
    const library = /^assets\/([^/]+)\/([^/]+)\//u.exec(String(location));
    const record = library && asArray(ledger.references).find(entry => entry.category === library[1] && entry.id === library[2]);
    const meta = library ? await readOptional(path.join(project, 'assets', library[1], library[2], 'meta.json'), null)
      .catch(error => { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error; }) : null;
    result[location] = { source: record?.sourceKind ?? record?.source ?? meta?.source,
      license: record?.license ?? meta?.license };
  }
  return result;
}

function timelineEnd(tracks) {
  let end = 0;
  const walk = (items, offset) => asArray(items).forEach(item => {
    end = Math.max(end, offset + (item.at ?? 0) + (item.duration ?? 0));
    walk(item.items, offset + (item.at ?? 0));
  });
  for (const track of asArray(tracks)) walk(track.items, 0);
  return end;
}

function templateSettings(edit, document) {
  const settings = {};
  const output = {};
  if (edit.output?.background !== undefined) output.background = structuredClone(edit.output.background);
  if (edit.output?.look !== undefined && edit.output.look !== null) output.look = structuredClone(edit.output.look);
  if (Object.keys(output).length) settings.output = output;
  const looks = new Map();
  let bgm;
  eachItem(document, item => {
    const look = item.slot?.look;
    if (typeof look === 'string') looks.set(look, (looks.get(look) ?? 0) + 1);
    const defaults = item.slot?.audio_defaults;
    if (bgm === undefined && defaults && (defaults.ducking !== undefined || defaults.duck_db !== undefined)) {
      bgm = {};
      for (const key of ['ducking', 'duck_db', 'duck_attack', 'duck_release']) if (defaults[key] !== undefined) bgm[key] = defaults[key];
    }
  });
  if (bgm) settings.audio = { bgm };
  const lut = [...looks].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
  if (lut) settings.lut = lut;
  return settings;
}

/** 書き出したテンプレートを丸ごと検査する（同梱版 CLI では基本検査だけに落ちる）。 */
async function validateTemplateOutput(dir) {
  const modulePath = path.join(repoRoot, 'packages', 'schemas', 'validate-playbook.mjs');
  try {
    await fs.access(modulePath);
    const { validatePlaybookFiles } = await import(pathToFileURL(modulePath).href);
    return validatePlaybookFiles(path.join(dir, 'playbook.json'));
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    const book = JSON.parse(await fs.readFile(path.join(dir, 'playbook.json'), 'utf8'));
    const errors = [];
    if (book.version !== 0 || book.kind !== 'akari-playbook' || !book.name || !categories.has(book.category)) errors.push('必須項目または category が不正です');
    if (book.depth !== 3 || !book.template || !Array.isArray(book.template.tracks)) errors.push('depth 3 の template.tracks が必要です');
    const ids = new Set();
    for (const track of asArray(book.template?.tracks)) {
      if (!['visual', 'audio'].includes(track.lane)) errors.push(`lane が不正です: ${track.id}`);
      const visit = items => asArray(items).forEach(item => {
        if (ids.has(item.id)) errors.push(`id が重複しています: ${item.id}`);
        ids.add(item.id);
        visit(item.items);
      });
      visit(track.items);
    }
    for (const slot of asArray(book.template?.slots)) if (!ids.has(slot.item)) errors.push(`slots[].item が見つかりません: ${slot.item}`);
    if (asArray(book.template?.media).some(media => media.source === 'site')) errors.push('site の素材はテンプレに入れられません');
    return { ok: errors.length === 0, errors, warnings: [] };
  }
}

function renderTemplateMarkdown(book, findings) {
  const rows = list => list.length ? list.map(item => `- ${item}`).join('\n') : '- なし';
  const placeholders = (book.placeholders ?? []).map(item =>
    `- ${item.role}（${item.kind}・${item.durationHintSec ?? '—'} 秒の目安）`);
  const reuse = (book.template.reuse_notes ?? []).map(note => `- ${note.text}`);
  const files = (book.template.media ?? []).map(media => `- ${media.path}（${media.source} / ${media.license}）`);
  const steps = book.steps.map((step, index) => `${index + 1}. **${step.title}** — ${step.what}`).join('\n');
  const findingsBlock = findings.length
    ? `\n## 抜き出しの記録\n\n${rows(findings.map(item => item.message))}\n` : '';
  return `# ${book.name}\n\n${book.category} のテンプレート。空いた仮枠を埋めて使います。\n\n## 目的とできあがり\n\n${book.category}、${book.settings.aspect}、${book.template.durationSec} 秒。仮枠 ${(book.placeholders ?? []).length} 個。\n\n## 流れ\n\n${steps}\n\n## 設定値\n\n${rows(Object.entries(book.settings).map(([key, value]) => `${key}: ${JSON.stringify(value)}`))}\n\n## 必要な素材（仮枠）\n\n${rows([...placeholders, ...reuse])}\n\n## 使った部品\n\n${rows(files)}\n\n## 要る道具\n\nAKARI Video（CLI ${book.requires.cli}）。\n\n## ライセンス\n\n${book.license}\n\n## 出どころ\n\n${book.provenance.fromProject} / ${book.provenance.recordedAt} / AKARI ${book.provenance.akariVersion}${findingsBlock}`;
}

/**
 * 終わったプロジェクトから中身だけを抜いた骨組み（depth 3・template.tracks）を書き出す。
 * 要素ごとに 保持 / 差し替え / パラメータ化 を決める（Astra §5 の 6 か条）。
 */
export async function recordTemplate(projectRoot, options = {}) {
  const { id, name, category, license, out, keepUserNotes = false, licenseOwn, now = new Date() } = options;
  if (!TEMPLATE_ID.test(id ?? '')) throw new Error('作り方の id は英小文字・数字・ハイフンで指定してください');
  if (!name || !categories.has(category)) throw new Error('name と category（定義済み語彙）が必要です');
  const project = path.resolve(projectRoot);
  const edit = await readOptional(path.join(project, 'edit.json'), null);
  if (!edit || edit.version !== 2 || !Array.isArray(edit.tracks)) throw new Error('テンプレの抜き出しには edit.json v2 が必要です');
  const packageJson = await readOptional(path.join(repoRoot, 'packages', 'akari-launcher', 'package.json'));
  const target = path.resolve(out ?? path.join(process.env.AKARI_HOME ?? path.join(os.homedir(), '.akari'), 'playbooks'), id);
  if (await fs.stat(target).catch(() => null)) throw new Error(`既存の作り方は上書きしません: ${target}`);
  const fps = edit.output?.fps || 30;
  const findings = [];
  const rights = await rightsFromProject(project, edit);
  const sourcePaths = new Map(asArray(edit.sources).map(source => [source.id, source.path]));
  const pathToItem = new Map();
  eachItem(edit, item => {
    const file = sourcePaths.get(item.source?.src);
    if (typeof file === 'string') pathToItem.set(file, item.id);
    if (typeof item.source?.path === 'string') pathToItem.set(item.source.path, item.id);
  });
  const unbind = await loadUnbindSlot();

  // 1. 差し替え対象 = media の item。source の束縛を外し、目的・frame / fit・設定・依存を残す。
  let document = structuredClone(edit);
  const entries = [];
  const collect = (items, lane, trackIndex) => asArray(items).forEach(item => {
    entries.push({ item, lane, trackIndex });
    collect(item.items, lane, trackIndex);
  });
  for (const track of document.tracks) collect(track.items, track.lane, document.tracks.indexOf(track));
  for (const entry of entries) {
    const original = entry.item;
    if (original.source?.kind !== 'media') continue;
    const originalPath = sourcePaths.get(original.source.src);
    const audioDefaults = {};
    for (const key of AUDIO_DEFAULT_FIELDS) if (original[key] !== undefined) audioDefaults[key] = original[key];
    // transition_out は unbind が仮枠の葉（source.kind: "slot"）へ戻す（template-v0 §2）。
    // 骨組みでも「次へのつなぎ」はそのまま残す。
    document = unbind(document, original.id);
    const item = findDocItem(document, original.id);
    if (!item) continue;
    const slot = item.slot && typeof item.slot === 'object' ? item.slot : (item.slot = {});
    if (!slot.expects || typeof slot.expects.kind !== 'string') {
      const named = NAME_KIND.exec(original.name ?? '')?.[1];
      slot.expects = { kind: named ?? kindOfPath(originalPath) ?? (entry.lane === 'audio' ? 'audio' : 'video') };
    }
    if (slot.intent === undefined) slot.intent = intentOf(original);
    if (Object.keys(audioDefaults).length) slot.audio_defaults = { ...(slot.audio_defaults ?? {}), ...audioDefaults };
  }

  // 2. コード部品は中身ごと残す（依存ファイルを同梱・site の参照は止める）。生成の出力は source を外した時点で抜ける。
  const usedMediaNames = new Set();
  const mediaFiles = new Map();
  const copyJobs = [];
  const draftJobs = [];
  const usedDraftNames = new Set();
  const convertToPartSlot = (item, projectPath) => {
    findings.push({ kind: 'site-reference', item: item.id,
      message: `site の素材参照を止め、仮枠にしました: ${item.id}（${projectPath}）` });
    const transitionOut = item.source?.kind === 'media' && Object.hasOwn(item.source, 'transition_out')
      ? structuredClone(item.source.transition_out) : undefined;
    item.source = { kind: 'slot', ...(transitionOut !== undefined ? { transition_out: transitionOut } : {}) };
    item.slot = { ...(item.slot ?? {}), intent: intentOf(item), expects: { kind: 'part' } };
  };
  const bundle = async (item, key, value) => {
    const projectPath = key === 'src' || key === 'mask' ? sourcePaths.get(value) : value;
    if (typeof projectPath !== 'string' || !projectPath) {
      findings.push({ kind: 'dangling-reference', item: item.id, message: `参照先が分からないため外しました: ${value}` });
      return undefined;
    }
    // 外を指す参照は写す前に拒否する（`..`・絶対パス・symlink）。
    const sourceFile = await projectFilePath(project, projectPath);
    if (mediaFiles.has(projectPath)) return mediaFiles.get(projectPath).output;
    const known = rights[projectPath];
    const allowed = known?.license && known?.source ? known : (licenseOwn ? { source: 'own', license: licenseOwn } : null);
    if (!allowed) throw new Error(`ライセンスまたは出どころが不明です: ${projectPath}`);
    if (allowed.source === 'site') { convertToPartSlot(item, projectPath); return undefined; }
    const base = path.basename(projectPath);
    let fileName = base;
    for (let number = 2; usedMediaNames.has(fileName); number++) {
      fileName = `${path.basename(base, path.extname(base))}-${number}${path.extname(base)}`;
    }
    usedMediaNames.add(fileName);
    const output = `template/media/${fileName}`;
    mediaFiles.set(projectPath, { output, input: projectPath, license: allowed.license, source: allowed.source });
    copyJobs.push({ from: sourceFile, to: path.join(target, output) });
    return output;
  };
  const finalItems = [];
  const walkFinal = items => asArray(items).forEach(item => { finalItems.push(item); walkFinal(item.items); });
  for (const track of document.tracks) walkFinal(track.items);
  const codePartFiles = new Map();
  for (const item of finalItems) {
    const source = item.source ?? {};
    if (CODE_PART_KINDS.has(source.kind) && typeof source.path === 'string') codePartFiles.set(item.id, source.path);
    if (CODE_PART_KINDS.has(source.kind)) {
      if (typeof source.text === 'string' && source.text.trim()) {
        findings.push({ kind: 'parameterize', item: item.id,
          message: `文字が直書きです（パラメータ化候補）: ${item.id} — ${source.text.trim().slice(0, 40)}` });
      }
    }
    if (source.kind === 'telop' && typeof source.text === 'string' && source.text.trim()) {
      findings.push({ kind: 'parameterize', item: item.id,
        message: `文字が直書きです（パラメータ化候補）: ${item.id} — ${source.text.trim().slice(0, 40)}` });
    }
    for (const key of ['src', 'path', 'baked', 'derivedFrom', 'mask', 'standin']) {
      if (typeof source[key] !== 'string' || !source[key]) continue;
      const bundled = await bundle(item, key, source[key]);
      if (bundled === undefined) { delete source[key]; continue; }
      source[key] = bundled;
    }
  }
  // 2'. コード部品の html の中の題材固有の文字（パラメータ化候補として列挙するだけ。自動では書き換えない）。
  for (const [itemId, projectPath] of codePartFiles) {
    const text = await fs.readFile(await projectFilePath(project, projectPath), 'utf8').catch(() => '');
    let count = 0;
    for (const match of text.matchAll(/>([^<>\s][^<>]{1,60})</gu)) {
      if (!/[ぁ-んァ-ヶ一-龠]/u.test(match[1])) continue;
      findings.push({ kind: 'parameterize', item: itemId,
        message: `部品の文字が直書きです（パラメータ化候補）: ${itemId} — ${match[1].trim()}` });
      if (++count >= 3) break;
    }
  }

  // 3. 生成のレシピはファイルごと同梱し、入力は依存として残す。ジョブ ID・失敗状態・採用済みは持ち越さない。
  for (const item of finalItems) {
    const drafts = item.slot?.drafts;
    if (!drafts || typeof drafts !== 'object') continue;
    for (const [route, draft] of Object.entries(drafts)) {
      if (typeof draft?.ref !== 'string') continue;
      let text;
      const draftFile = await projectFilePath(project, draft.ref);
      try { text = await fs.readFile(draftFile, 'utf8'); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        findings.push({ kind: 'draft-missing', item: item.id, message: `レシピのファイルがありません: ${draft.ref}` });
        delete drafts[route];
        continue;
      }
      let recipe = null;
      try { recipe = JSON.parse(text); } catch { /* JSON でないレシピはそのまま同梱する */ }
      if (recipe && typeof recipe === 'object' && !Array.isArray(recipe)) {
        const inputs = [];
        const collectInput = (value, as) => {
          if (typeof value === 'string') inputs.push({ ref: value, as });
          else if (value && typeof value === 'object') {
            const ref = value.path ?? value.src ?? value.id;
            if (typeof ref === 'string') inputs.push({ ref, as: value.as ?? value.role ?? as });
          }
        };
        for (const input of asArray(recipe.inputs)) collectInput(input, 'reference');
        collectInput(recipe.first_frame, 'first_frame');
        for (const key of DRAFT_UNINHERITED_FIELDS) delete recipe[key];
        text = `${JSON.stringify(recipe, null, 2)}\n`;
        for (const input of inputs) {
          const targetId = pathToItem.get(input.ref) ?? (findDocItem(document, input.ref) ? input.ref : undefined);
          const target_ = targetId ? findDocItem(document, targetId) : undefined;
          if (!target_ || target_.source?.kind !== 'slot' || target_.id === item.id) continue;
          const as = ['first_frame', 'last_frame', 'reference'].includes(input.as) ? input.as : 'reference';
          item.slot.depends ??= [];
          if (!item.slot.depends.some(dependency => dependency.slot === target_.id && dependency.as === as)) {
            item.slot.depends.push({ slot: target_.id, as });
          }
        }
      }
      const base = path.basename(draft.ref);
      let fileName = base;
      for (let number = 2; usedDraftNames.has(fileName); number++) {
        fileName = `${path.basename(base, path.extname(base))}-${number}${path.extname(base)}`;
      }
      usedDraftNames.add(fileName);
      draft.ref = `template/drafts/${fileName}`;
      draftJobs.push({ ref: draft.ref, text });
    }
  }

  // 4. メモは by: "plan" だけ残す（by: "user" は --keep-user-notes で明示）。locked は持ち越さない。
  const placeholders = [];
  const slots = [];
  const reuseNotes = [];
  const usedPlaceholders = new Set();
  const collectSlots = items => asArray(items).forEach(item => {
    delete item.locked;
    const slot = item.slot && typeof item.slot === 'object' ? item.slot : undefined;
    if (slot && Array.isArray(slot.notes)) {
      slot.notes = slot.notes.filter(note => note?.by === 'plan' || (keepUserNotes && note?.by === 'user'));
      for (const note of slot.notes) reuseNotes.push({ id: String(note.id), text: String(note.text), by: note.by, slot: item.id });
    }
    if (item.source?.kind === 'slot') {
      const expects = slot?.expects?.kind;
      const kind = expects === 'audio' ? 'audio' : expects === 'image' ? 'image' : 'video';
      const role = String(slot?.role ?? slot?.intent ?? intentOf(item));
      let placeholder = slug(role === item.id ? item.id : role);
      for (let number = 2; usedPlaceholders.has(placeholder); number++) placeholder = `${slug(role)}-${number}`;
      usedPlaceholders.add(placeholder);
      placeholders.push({ id: placeholder, role, kind,
        durationHintSec: Math.round((item.duration ?? 0) / fps * 100) / 100 });
      slots.push({ placeholder, item: item.id });
    }
    collectSlots(item.items);
  });
  for (const track of document.tracks) collectSlots(track.items);

  const durationSec = Math.round(timelineEnd(document.tracks) / fps * 100) / 100;
  if (!slots.length) throw new Error('仮枠が 1 つもありません（差し替える素材が無い骨組みは作れません）');
  const settings = templateSettings(edit, document);
  const templateSettingsSummary = { ...settings, aspect: edit.output.width < edit.output.height ? '9:16' : edit.output.width === edit.output.height ? '1:1' : '16:9', fps };
  const book = {
    version: 0, kind: 'akari-playbook', id, name, playbookVersion: 1, depth: 3, category,
    tags: { form: [], length: [], technique: [], tools: [], style: [], industry: [], materials: [], scale: [] },
    requires: { cli: `>=${packageJson.version ?? '0.0.0'}`, tools: [], skills: ['harvest-playbook'] },
    steps: [
      { id: 'slots', title: '仮枠を埋める', what: '仮枠の数と種類に合わせて素材を置く。frame / fit / look と依存はそのまま効く' },
      { id: 'export', title: '書き出す', what: '完成した映像を書き出す' }
    ],
    settings: templateSettingsSummary,
    placeholders,
    license: license ?? 'CC0-1.0',
    provenance: { fromProject: path.basename(project), recordedAt: now.toISOString(),
      akariVersion: packageJson.version ?? '0.0.0', recordedBy: 'record-playbook --template' },
    template: { fps: edit.output.fps, width: edit.output.width, height: edit.output.height, durationSec,
      slots, media: [], tracks: document.tracks, settings, reuse_notes: reuseNotes }
  };
  // 同梱する素材のライセンスが既定（CC0）より厳しければ、テンプレート側にも同じものを書く。
  const bundledLicenses = [...new Set([...mediaFiles.values()].map(media => media.license))];
  if (!license) book.license = bundledLicenses.find(value => value !== 'CC0-1.0') ?? 'CC0-1.0';
  else if (bundledLicenses.some(value => value !== 'CC0-1.0' && value !== license)) {
    throw new Error(`素材のライセンス（${bundledLicenses.join(' / ')}）がテンプレートのライセンス（${license}）より厳しいため書き出せません`);
  }
  for (const media of [...mediaFiles.values()]) {
    book.template.media.push({ path: media.output, sha256: await sha256Of(path.join(project, media.input)),
      license: media.license, source: media.source });
  }
  book.template.media.sort((a, b) => a.path.localeCompare(b.path));
  const markdown = renderTemplateMarkdown(book, findings);
  await fs.mkdir(path.join(target, 'template', 'media'), { recursive: true });
  try {
    for (const job of copyJobs) await fs.copyFile(job.from, job.to, fsConstants.COPYFILE_EXCL);
    if (draftJobs.length) {
      await fs.mkdir(path.join(target, 'template', 'drafts'), { recursive: true });
      for (const job of draftJobs) await writeAtomic(path.join(target, job.ref), job.text);
    }
    await writeAtomic(path.join(target, 'playbook.json'), `${JSON.stringify(book, null, 2)}\n`);
    await writeAtomic(path.join(target, 'playbook.md'), markdown);
    const files = await validateTemplateOutput(target);
    if (!files.ok) throw new Error(`抜き出したテンプレートが不正です: ${files.errors.join('; ')}`);
    return { dir: target, playbook: book, findings };
  } catch (error) { await fs.rm(target, { recursive: true, force: true }); throw error; }
}

if (process.argv[1] && await fs.realpath(path.resolve(process.argv[1])).catch(() => '') === await fs.realpath(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const project = args.shift();
  const options = {};
  for (let index = 0; index < args.length;) {
    if (args[index] === '--install') { options.install = true; index += 1; continue; }
    if (['--template', '--keep-user-notes'].includes(args[index])) { options[args[index].slice(2)] = true; index += 1; continue; }
    if (!['--name', '--category', '--license', '--id', '--out', '--license-own'].includes(args[index]) || !args[index + 1]) {
      console.error('使い方: record-playbook.mjs <project-root> --name <name> --category <category> [--license <license>] [--install]');
      console.error('        record-playbook.mjs <project-root> --template --id <playbook-id> --name <name> --category <category> [--license <license>] [--out <playbooks-dir>] [--keep-user-notes] [--license-own <license>]');
      process.exit(2);
    }
    options[args[index].slice(2)] = args[index + 1];
    index += 2;
  }
  if (!project) { console.error('プロジェクトの場所が必要です'); process.exit(2); }
  try {
    if (options.template) {
      const result = await recordTemplate(project, { id: options.id, name: options.name, category: options.category,
        license: options.license, out: options.out, keepUserNotes: options['keep-user-notes'] === true,
        licenseOwn: options['license-own'] });
      console.log(`テンプレート: ${path.join(result.dir, 'playbook.json')} / 仮枠 ${result.playbook.placeholders.length}、素材 ${result.playbook.template.media.length}、再利用メモ ${result.playbook.template.reuse_notes.length}`);
      for (const finding of result.findings) console.log(`FINDINGS: ${finding.message}`);
      process.exit(0);
    }
    if (options.install && !options.name && !options.category) {
      const installed = await installExistingPlaybook(project);
      console.log(installed ? '作り方を手元の棚へ写しました' : '手元の棚には同じ版か新しい版があります');
      process.exit(0);
    }
    const result = await recordPlaybook(project, options);
    console.log(`作り方: ${path.join(path.resolve(project), 'planning', 'playbook.md')} / 流れ ${result.steps.length}、仮枠 ${result.placeholders.length}、部品 ${result.parts.length}、要る道具 ${result.requires.tools.length}`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
