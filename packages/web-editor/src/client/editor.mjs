import { AkariClient } from './api-client.mjs';
import { EditSession } from './edit-session.mjs';
import { Timeline } from './timeline.mjs';

const TEXT_SAVE_DELAY_MS = 600;
const NEW_TITLE_SECONDS = 3;
// プレビューは、自分の保存の直後 1 秒に起きたファイルの直接の変更を知らせてこない。
const PREVIEW_RELOAD_GRACE_MS = 1500;
const PREVIEW_STYLE = '.annotation-panel, #toolbar-recording, .toolbar-group:has(#annotation-pin-toggle) { display: none !important; }';

const messages = JSON.parse(document.getElementById('messages').textContent);
const $ = id => document.getElementById(id);
function t(key, values = {}) {
  return messages[`web-editor.ui.${key}`].replace(/\{(\w+)\}/gu, (_all, name) => String(values[name]));
}
for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
for (const node of document.querySelectorAll('[data-i18n-label]')) node.setAttribute('aria-label', t(node.dataset.i18nLabel));
for (const node of document.querySelectorAll('[data-i18n-title]')) node.title = t(node.dataset.i18nTitle);

const client = new AkariClient({ actor: { kind: 'human', name: '' } });
let selectedId = null;
let playhead = 0;
let changes = [];
let jobs = [];
let errorMessage = '';
let connected = false;
let inspected = '';

const session = new EditSession({ client, onChange: render, onError: message => { errorMessage = message; inspected = ''; } });
const fps = () => session.project?.view.fps ?? 30;
const allItems = () => session.project?.view.tracks.flatMap(track => track.items) ?? [];
const selected = () => allItems().find(item => item.id === selectedId) ?? null;
const seconds = frames => (frames / fps()).toFixed(2);
function formatTime(frames) {
  const total = frames / fps();
  const rest = (total % 60).toFixed(Number.isInteger(total) ? 0 : 2);
  return `${Math.floor(total / 60)}:${rest.padStart(rest.includes('.') ? 5 : 2, '0')}`;
}

const timeline = new Timeline($('timeline'), {
  t, formatTime,
  onSelect: id => { if (selectedId !== id) { selectedId = id; render(); } },
  onSeek: seekPreview,
  onTrim: (item, duration) => session.apply([{ type: 'trim', id: item.id, duration }]),
  onMove: (item, at) => session.apply([{ type: 'move', id: item.id, at }]),
});

// --- 表示 ---
function render() {
  if (!session.project) return;
  const { project, view } = session.project;
  if (selectedId && !selected()) selectedId = null;
  $('project-name').textContent = project.name;
  document.title = `${project.name} — ${t('page.title')}`;
  $('save-state').textContent = t({
    saved: 'save.saved', pending: 'save.pending', saving: 'save.saving', offline: 'save.failed', conflict: 'save.conflict',
  }[session.status]);
  $('save-state').dataset.status = session.status;
  timeline.update(view, selectedId);
  renderPlayhead();
  renderNotice();
  renderInspector();
  renderExport();
}

function renderPlayhead() {
  $('playhead-time').textContent = `${formatTime(playhead)} / ${formatTime(session.project.view.durationFrames)}`;
  const item = selected();
  $('split').disabled = !item?.canEdit || playhead <= item.at || playhead >= item.at + item.duration;
  $('remove').disabled = !item?.canEdit;
}

function renderNotice() {
  const conflict = session.status === 'conflict';
  const offline = !connected || session.status === 'offline';
  $('notice').hidden = !conflict && !errorMessage && !offline;
  $('notice').dataset.kind = conflict ? 'conflict' : 'error';
  $('notice-heading').textContent = conflict ? t('conflict.heading') : errorMessage ? t('save.failed') : '';
  $('notice-body').textContent = conflict ? t('conflict.body') : errorMessage || (offline ? t('error.connection') : '');
  $('conflict-actions').hidden = !conflict;
  $('notice-dismiss').hidden = conflict || !errorMessage;
}

function field(label, input) {
  const wrapper = document.createElement('label');
  wrapper.className = 'field';
  const caption = document.createElement('span');
  caption.textContent = label;
  wrapper.append(caption, input);
  return wrapper;
}

function secondsInput(name, frames, minimum, onCommit) {
  const input = document.createElement('input');
  Object.assign(input, { type: 'number', name, min: String(minimum / fps()), step: 'any', value: Number(seconds(frames)) });
  input.dataset.frames = String(frames);
  input.addEventListener('change', () => {
    const next = Math.round(Number(input.value) * fps());
    if (input.value === '' || !Number.isFinite(next) || next < minimum) { input.value = Number(seconds(Number(input.dataset.frames))); return; }
    if (next !== Number(input.dataset.frames)) onCommit(next);
  });
  return input;
}

function renderInspector() {
  const item = selected();
  const root = $('inspector');
  const shape = item ? JSON.stringify([item.id, item.texts.map(text => text.slot)]) : 'empty';
  if (shape !== inspected) {
    inspected = shape;
    root.replaceChildren();
    if (!item) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = t('inspector.empty');
      root.append(empty);
      return;
    }
    const title = document.createElement('p');
    title.className = 'item-title';
    root.append(title);
    for (const { slot } of item.texts) {
      const area = document.createElement('textarea');
      area.name = `text-${slot}`;
      area.rows = 3;
      area.maxLength = 2000;
      area.addEventListener('input', () => {
        session.apply([{ type: 'set-text', id: item.id, slot, text: area.value }],
          { key: `text:${item.id}:${slot}`, delay: TEXT_SAVE_DELAY_MS });
      });
      area.addEventListener('blur', () => { void session.flush(); });
      root.append(field(item.texts.length > 1 ? `${t('inspector.text')} (${slot})` : t('inspector.text'), area));
    }
    if (item.canEdit && item.duration) {
      root.append(field(t('inspector.duration'), secondsInput('duration', item.duration, 1,
        duration => session.apply([{ type: 'trim', id: item.id, duration }]))));
    }
    if (item.canEdit && item.canMove) {
      root.append(field(t('inspector.start'), secondsInput('at', item.at, 0,
        at => session.apply([{ type: 'move', id: item.id, at }]))));
    }
    const limit = document.createElement('p');
    limit.className = 'muted limit';
    root.append(limit);
  }
  if (!item) return;
  root.querySelector('.item-title').textContent = item.label;
  for (const { slot, value } of item.texts) {
    const area = root.querySelector(`textarea[name="text-${CSS.escape(slot)}"]`);
    const next = session.draft(`text:${item.id}:${slot}`)?.[0].text ?? value;
    if (area.value !== next) area.value = next;
  }
  for (const [name, frames] of [['duration', item.duration], ['at', item.at]]) {
    const input = root.querySelector(`input[name="${name}"]`);
    if (!input) continue;
    // 入力の途中の数字は、ほかの更新で消さない。
    if (input.dataset.frames !== String(frames) || document.activeElement !== input) input.value = Number(seconds(frames));
    input.dataset.frames = String(frames);
  }
  const canExtend = item.duration && item.maxDuration !== null;
  root.querySelector('.limit').textContent = canExtend ? t('inspector.maxDuration', { seconds: seconds(item.maxDuration) }) : '';
}

function renderExport() {
  const job = jobs[0] ?? null;
  const running = Boolean(job && !job.finishedAt);
  $('export-start').disabled = running || session.status !== 'saved';
  $('export-cancel').hidden = !running;
  const percent = job?.progress?.total ? Math.floor(job.progress.frame / job.progress.total * 100) : 0;
  $('export-state').textContent = !job ? '' : {
    checking: () => t('export.checking'),
    rendering: () => t('export.rendering', { percent }),
    done: () => t('export.done', {
      seconds: job.measured ? Number(job.measured.duration_seconds.toFixed(2)) : '–', frames: job.measured?.frame_count ?? '–',
    }) + (session.currentBase(job.revision) !== session.project.revision ? ` ${t('export.stale')}` : ''),
    failed: () => `${t('export.failed')}: ${job.error}`,
    cancelled: () => t('export.cancelled'),
  }[job.status]();
  const result = $('export-result');
  result.hidden = job?.status !== 'done';
  if (result.hidden || result.dataset.job === job.id) return;
  result.dataset.job = job.id;
  const base = `/akari/v0/renders/${job.id}`;
  const video = Object.assign(document.createElement('video'), { controls: true, preload: 'metadata', src: `${base}/output` });
  const link = Object.assign(document.createElement('a'), { href: `${base}/output?download`, textContent: t('export.download') });
  const parts = [video, link];
  if (job.contactSheet) {
    const figure = document.createElement('figure');
    const caption = document.createElement('figcaption');
    caption.textContent = t('export.contactSheet');
    figure.append(caption, Object.assign(document.createElement('img'), { src: `${base}/contact-sheet`, alt: t('export.contactSheet') }));
    parts.push(figure);
  }
  result.replaceChildren(...parts);
}

const OPERATION_KEYS = {
  trim: 'trim', move: 'move', split: 'split', remove: 'remove', 'set-text': 'setText', 'add-text': 'addText',
};
const actorLabel = actor => (actor.name ? `${t(`actor.${actor.kind}`)}: ${actor.name}` : t(`actor.${actor.kind}`));
const clock = value => new Date(value).toLocaleTimeString(document.documentElement.lang);

function renderChanges() {
  $('history-empty').hidden = changes.length > 0;
  $('history').replaceChildren(...changes.map(change => {
    const row = document.createElement('li');
    row.dataset.actor = change.actor.kind;
    const who = document.createElement('strong');
    who.textContent = actorLabel(change.actor);
    const what = document.createElement('span');
    what.textContent = [...new Set(change.operations.map(({ type, id }) =>
      `${t(`operation.${OPERATION_KEYS[type]}`)}${id ? ` (${id})` : ''}`))].join(' / ');
    const when = document.createElement('time');
    when.dateTime = change.at;
    when.textContent = clock(change.at);
    row.append(who, when, what);
    return row;
  }));
  const last = changes.find(change => change.actor.kind === 'ai');
  $('last-ai').textContent = last ? `${last.actor.name || t('actor.ai')}（${clock(last.at)}）` : t('ai.none');
}

// --- プレビューとの同期（preview-server の既存の seek / tick を使う） ---
let previewSocket = null;
let previewReloadedAt = 0;
function connectPreview() {
  previewSocket = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/`);
  previewSocket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.type === 'reload') { previewReloadedAt = Date.now(); restorePreviewPosition(); }
    if (message.type === 'tick') tickedAt = Date.now();
    if (message.type === 'tick' || message.type === 'seek') setPlayhead(Math.round(message.time * fps()));
  });
  previewSocket.addEventListener('close', () => setTimeout(connectPreview, 2000));
}
function setPlayhead(frame) {
  playhead = frame;
  timeline.setFrame(frame);
  if (session.project) renderPlayhead();
}
function seekPreview(frame) {
  setPlayhead(frame);
  if (previewSocket?.readyState === WebSocket.OPEN) previewSocket.send(JSON.stringify({ type: 'seek', time: frame / fps() }));
}
function previewFrame() {
  const value = $('preview').contentDocument?.getElementById('seek')?.value;
  return value === undefined ? null : Math.round(Number(value) * fps());
}
// プレビューは読み直しの間に受けた seek を、読み直す前の位置へ戻してしまう。落ち着いてから合わせ直す。
let tickedAt = 0;
function restorePreviewPosition() {
  for (const delay of [1200, 3000]) setTimeout(() => {
    const frame = previewFrame();
    const stopped = Date.now() - tickedAt > 600;
    if (stopped && frame !== null && session.project && playhead < session.project.view.durationFrames
      && Math.abs(frame - playhead) > 1) seekPreview(playhead);
  }, delay);
}
function reloadStalePreview() {
  const noticedAt = Date.now();
  setTimeout(() => {
    if (previewReloadedAt < noticedAt - 1000) $('preview').contentWindow.location.reload();
  }, PREVIEW_RELOAD_GRACE_MS);
}
function stylePreview() {
  const inner = $('preview').contentDocument;
  if (!inner?.head || inner.getElementById('akari-web-editor-style')) return;
  inner.head.append(Object.assign(inner.createElement('style'), { id: 'akari-web-editor-style', textContent: PREVIEW_STYLE }));
  // 停止中にプレビュー側で動かした位置は tick では届かないので、操作のあとに読み取る。
  for (const type of ['pointerup', 'keyup', 'input']) {
    inner.addEventListener(type, () => setTimeout(() => { if (previewFrame() !== null) setPlayhead(previewFrame()); }, 80), true);
  }
}
$('preview').addEventListener('load', stylePreview);
stylePreview();

// --- サーバーからの知らせ ---
function connectEvents() {
  const events = new EventSource('/akari/v0/events');
  events.addEventListener('hello', async event => {
    setConnected(true);
    const { revision } = JSON.parse(event.data);
    [{ changes }, { jobs }] = await Promise.all([client.changes(), client.renders()]);
    for (const change of changes) {
      if (change.actor.kind === 'export') session.noticeSameContent(change.previousRevision, change.revision);
    }
    renderChanges();
    if (session.project) await session.noticeRemote(revision);
    else await session.load();
    render();
  });
  events.addEventListener('project', event => {
    const { revision, change } = JSON.parse(event.data);
    changes.unshift(change);
    renderChanges();
    if (change.actor.kind === 'file') reloadStalePreview();
    if (change.actor.kind === 'export') session.noticeSameContent(change.previousRevision, revision);
    void session.noticeRemote(revision).catch(() => {});
  });
  events.addEventListener('render', event => {
    const { job } = JSON.parse(event.data);
    jobs = [job, ...jobs.filter(other => other.id !== job.id)];
    if (session.project) renderExport();
  });
  events.addEventListener('error', () => {
    setConnected(false);
    // 鍵の期限切れなどで閉じられた接続は、ブラウザがつなぎ直さない。
    if (events.readyState === EventSource.CLOSED) setTimeout(connectEvents, 3000);
  });
}
function setConnected(value) {
  connected = value;
  $('connection').textContent = t(value ? 'ai.connected' : 'ai.disconnected');
  $('connection').dataset.connected = String(value);
  if (session.project) renderNotice();
}

// --- 操作 ---
$('split').addEventListener('click', () => session.apply([{ type: 'split', id: selectedId, frame: playhead }]));
$('remove').addEventListener('click', () => session.apply([{ type: 'remove', id: selectedId }]));
$('add-title').addEventListener('click', () => {
  const total = session.project.view.durationFrames;
  const at = Math.min(playhead, Math.max(0, total - 1));
  session.apply([{
    type: 'add-text', at, duration: Math.max(1, Math.min(NEW_TITLE_SECONDS * fps(), total - at)), text: t('timeline.newTitle'),
  }]);
});
$('zoom').addEventListener('input', event => timeline.setZoom(Number(event.target.value)));
$('use-latest').addEventListener('click', () => { void session.resolveConflict('latest'); });
$('reapply').addEventListener('click', () => { void session.resolveConflict('reapply'); });
$('notice-dismiss').addEventListener('click', () => { errorMessage = ''; renderNotice(); });
async function exportAction(action) {
  try { await action(); } catch (error) { errorMessage = error.message; renderNotice(); }
}
$('export-start').addEventListener('click', () => exportAction(() => client.render(session.project.revision)));
$('export-cancel').addEventListener('click', () => exportAction(() => client.cancelRender(jobs[0].id)));
$('endpoint').textContent = `${location.origin}/akari/v0`;
$('copy-endpoint').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('endpoint').textContent);
  $('copy-endpoint').textContent = t('ai.copied');
  setTimeout(() => { $('copy-endpoint').textContent = t('ai.copy'); }, 1500);
});

const tabs = [...document.querySelectorAll('.tabs button')];
function showTab(name) {
  document.body.dataset.tab = name;
  for (const tab of tabs) {
    tab.setAttribute('aria-selected', String(tab.dataset.tab === name));
    tab.tabIndex = tab.dataset.tab === name ? 0 : -1;
  }
  timeline.render();
}
for (const [index, tab] of tabs.entries()) {
  tab.addEventListener('click', () => showTab(tab.dataset.tab));
  tab.addEventListener('keydown', event => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step) return;
    const next = tabs[(index + step + tabs.length) % tabs.length];
    showTab(next.dataset.tab);
    next.focus();
  });
}
showTab('timeline');

document.addEventListener('visibilitychange', () => { if (document.hidden) void session.flush(); });
window.addEventListener('beforeunload', event => { if (session.pending.length) event.preventDefault(); });

setConnected(false);
renderChanges();
connectPreview();
connectEvents();
