import titleFragment from '../../web-editor/templates/title.html';
import { language, t } from './i18n.mjs';
import { buildPrompt, readAnswer } from './ai.mjs';
import { boundsOf } from './draw.mjs';
import { exportMp4, joinParts } from './export.mjs';
import { Inspector } from './inspector.mjs';
import { Library } from './library.mjs';
import { TITLE_FRAGMENT_PATH, durationFrames, findItem, isTitle, mainTrack } from './operations.mjs';
import { Player } from './player.mjs';
import { buildScene, visibleAt } from './scene.mjs';
import { Session } from './session.mjs';
import { Timeline } from './timeline.mjs';
import { zip } from './zip.mjs';

const TITLE_SECONDS = 3;
const FIRST_PROJECT = 'p-main';
const text = (key, values) => t(`artifact-editor.ui.${key}`, values);
const $ = id => document.getElementById(id);

document.documentElement.lang = language;
for (const node of document.querySelectorAll('[data-text]')) node.textContent = text(node.dataset.text);
for (const node of document.querySelectorAll('[data-label]')) { node.setAttribute('aria-label', text(node.dataset.label)); node.title = text(node.dataset.label); }
$('ai-text').placeholder = text('ai.placeholder');

const clientId = `c-${Math.random().toString(36).slice(2, 10)}`;
const claude = {};
let projects = [];
let session = null;
let library = null;
let player = null;
let scene = null;
let selectedId = null;
let turns = [];
let asking = null;
let exporting = null;
let renderedEdit = null;
let fitted = false;

const fps = () => session.edit.output.fps;
const playheadFrame = () => Math.round(player.time * fps());
const formatTime = seconds => { const cents = Math.round(Math.max(0, seconds) * 100); return `${Math.floor(cents / 6000)}:${String((cents % 6000 / 100).toFixed(2)).padStart(5, '0')}`; };
const megabytes = bytes => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`);

function toast(message, kind = 'info') {
  $('toast').textContent = message;
  $('toast').dataset.kind = kind;
  $('toast').classList.add('on');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => $('toast').classList.remove('on'), kind === 'error' ? 6000 : 3200);
}

/** ページ内の確認・入力（アーティファクトでは confirm / prompt が使えない）。 */
function ask(message, { value = null, ok = 'dialog.ok' } = {}) {
  $('ask-text').textContent = message;
  $('ask-input').hidden = value === null;
  $('ask-input').value = value ?? '';
  $('ask-ok').textContent = text(ok);
  $('ask').returnValue = '';
  $('ask').showModal();
  return new Promise(resolve => $('ask').addEventListener('close', () => {
    const accepted = $('ask').returnValue === 'ok';
    resolve(value === null ? accepted : accepted ? $('ask-input').value.trim() : null);
  }, { once: true }));
}

const timeline = new Timeline($('timeline'), {
  labelOf: item => text('timeline.item', { name: item.source.params?.title ?? item.name ?? item.id, start: (item.at / fps()).toFixed(2), length: (item.duration / fps()).toFixed(2) }),
  onSelect: (id, time) => { select(id); if (id && time !== undefined) player.seek(time); },
  onSeek: time => player.seek(time),
  onEdit: operation => commit([operation], { note: text({ trim: 'note.trim', 'trim-start': 'note.trim', reorder: 'note.reorder', move: 'note.move' }[operation.type]) }),
});
const inspector = new Inspector($('panel-edit'), {
  onEdit: (operations, options) => commit(operations, options),
  onAddTitle: () => addTitle(),
  onOutput: (width, height) => commit([{ type: 'set-output', width, height }], { note: text('note.output') }),
});

function commit(operations, options) { return session.commit(operations, options); }

function select(id, { open = true } = {}) {
  selectedId = id;
  if (id && open) showTab('edit');
  renderAll(true);
}

function showTab(name) {
  document.body.dataset.tab = name;
  for (const tab of document.querySelectorAll('#tabs [data-tab]')) tab.setAttribute('aria-selected', String(tab.dataset.tab === name || (name === 'media' && tab.dataset.tab === 'edit' && innerWidth > 860)));
}
for (const tab of document.querySelectorAll('#tabs [data-tab]')) tab.addEventListener('click', () => showTab(tab.dataset.tab));

// ---------- 描画 ----------

function renderAll(force = false) {
  if (!session || !player) return;
  const { edit } = session;
  if (selectedId && !findItem(edit, selectedId)) selectedId = null;
  scene = buildScene(edit, library.media);
  const signature = JSON.stringify([scene, Object.keys(library.media).map(id => library.parts(id).map(part => part.url))]);
  if (signature !== renderAll.signature) { renderAll.signature = signature; player.setScene(scene); }
  if (force || edit !== renderedEdit || library.dirty) {
    renderedEdit = edit;
    library.dirty = false;
    if (!fitted && scene.duration) { fitted = true; timeline.fit(scene.duration); }
    timeline.lastDuration = scene.duration;
    timeline.render(edit, library.media, selectedId, scene.duration);
    timeline.setTime(player.time);
  }
  inspector.render(edit, library.media, selectedId);
  $('empty').hidden = scene.visual.length > 0 || session.status === 'loading';
  $('canvas').hidden = !scene.visual.length;
  $('save').textContent = text(`save.${session.status}`);
  $('save').dataset.status = session.status;
  $('undo').disabled = !session.undoStack.length;
  $('redo').disabled = !session.redoStack.length;
  $('split').disabled = !scene.duration;
  $('remove').disabled = !selectedId;
  $('export-open').disabled = !scene.duration;
  renderMedia();
  renderLog();
  renderProjects();
  showTime(player.time);
  layoutViewer();
}

function showTime(time) {
  $('clock').textContent = `${formatTime(time)} / ${formatTime(scene?.duration ?? 0)}`;
  timeline.setTime(time, player?.playing);
  placeBox();
}

function element(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

function renderMedia() {
  const entries = Object.entries(library.media).sort((a, b) => (a[1].createdAt ?? 0) - (b[1].createdAt ?? 0));
  const signature = JSON.stringify([entries.map(([id, info]) => [id, info.name, info.status, library.isMissing(id), library.failed.has(id)]), [...library.progress]]);
  if (signature === renderMedia.signature) return;
  renderMedia.signature = signature;
  $('media-list').replaceChildren(...entries.map(([id, info]) => {
    const thumb = element('div', { className: 'thumb' });
    if (/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/u.test(info.thumb ?? '')) thumb.style.backgroundImage = `url("${info.thumb}")`;
    else thumb.textContent = info.kind === 'audio' ? '♪' : '';
    const progress = library.progress.get(id);
    const state = progress ? text(library.isMissing(id) ? `media.${progress.stage}` : 'media.saving', { percent: Math.round(progress.value * 100) })
      : library.isMissing(id) ? text('media.incomplete')
        : library.failed.has(id) ? text('media.unsaved')
          : info.kind === 'image' ? text('media.image') : formatTime(info.duration);
    const button = (label, action, disabled = false) => {
      const node = element('button', { type: 'button', textContent: text(label), disabled });
      node.addEventListener('click', action);
      return node;
    };
    const actions = element('div', { className: 'actions' });
    if ((library.isMissing(id) || library.failed.has(id)) && !progress) actions.append(button('media.choose', () => { relinking = id; $('files').click(); }));
    else {
      const place = where => { const result = commit([{ type: 'add-media', src: id, place: where, at: playheadFrame() }], { note: text('note.addMedia') }); if (result) select(result.createdIds[0]); };
      if (info.kind === 'audio') actions.append(button('media.toAudio', () => place('audio')));
      else actions.append(button('media.toMain', () => place('main')), button('media.toAbove', () => place('above')));
    }
    actions.append(button('media.remove', () => removeMedia(id), Boolean(progress)));
    const row = element('div', { className: 'media' }, thumb, element('b', { textContent: info.name, title: info.name }), element('small', { textContent: state }), actions);
    if (progress) row.append(Object.assign(element('progress', { max: 1, value: progress.value }), { style: 'grid-column:1/-1' }));
    return row;
  }));
}

function renderLog() {
  if (renderLog.log === session.log) return;
  renderLog.log = session.log;
  $('log').replaceChildren(...(session.log.length ? session.log.map(({ at, by, note }) => {
    const row = element('li', {}, element('span', { textContent: `${text(by === 'ai' ? 'log.ai' : 'log.you')}: ${note}` }), element('time', { textContent: new Date(at).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' }) }));
    row.dataset.by = by;
    return row;
  }) : [element('li', { className: 'muted', textContent: text('log.empty') })]));
}

function renderProjects() {
  const list = projects.some(project => project.id === session.id) ? projects : [...projects, { id: session.id }];
  const entries = list.map(project => [project.id, (project.id === session.id ? session.name : project.name) || text('project.untitled')]);
  const signature = JSON.stringify([entries, session.id]);
  if (signature === renderProjects.signature) return;
  renderProjects.signature = signature;
  $('project').replaceChildren(...entries.map(([id, name]) => new Option(name, id, false, id === session.id)));
}

// ---------- プレビューの上での操作 ----------

function layoutViewer() {
  const viewer = $('viewer');
  const canvas = $('canvas');
  const ratio = Math.min(viewer.clientWidth / canvas.width, viewer.clientHeight / canvas.height);
  Object.assign(canvas.style, { width: `${canvas.width * ratio}px`, height: `${canvas.height * ratio}px`, left: `${(viewer.clientWidth - canvas.width * ratio) / 2}px`, top: `${(viewer.clientHeight - canvas.height * ratio) / 2}px` });
  placeBox();
}
const resize = new ResizeObserver(layoutViewer);
resize.observe($('viewer'));

const boundsAt = item => boundsOf(player.ctx, item, scene.width, scene.height, player.pictureOf(item, player.frameTime()));

function placeBox() {
  const item = selectedId && scene && player && !player.playing ? visibleAt(scene, player.frameTime()).find(candidate => candidate.id === selectedId) : null;
  const bounds = item ? boundsAt(item) : null;
  $('box').hidden = !bounds;
  if (!bounds) return;
  const canvas = $('canvas');
  const ratio = canvas.offsetWidth / canvas.width;
  Object.assign($('box').style, { left: `${canvas.offsetLeft + bounds.x * ratio}px`, top: `${canvas.offsetTop + bounds.y * ratio}px`, width: `${bounds.w * ratio}px`, height: `${bounds.h * ratio}px`, transform: `rotate(${item.transform.rotate ?? 0}deg)` });
}

function drag(target, event, onMove) {
  event.preventDefault();
  target.setPointerCapture(event.pointerId);
  const ratio = $('canvas').width / $('canvas').offsetWidth;
  const move = pointer => {
    const [dx, dy] = [(pointer.clientX - event.clientX) * ratio, (pointer.clientY - event.clientY) * ratio];
    if (Math.hypot(dx, dy) > 2) onMove(dx, dy);
  };
  target.addEventListener('pointermove', move);
  const end = () => target.removeEventListener('pointermove', move);
  target.addEventListener('pointerup', end, { once: true });
  target.addEventListener('pointercancel', end, { once: true });
}

$('canvas').addEventListener('pointerdown', event => {
  if (player.playing) { player.pause(); return; }
  const canvas = $('canvas');
  const x = event.offsetX * canvas.width / canvas.offsetWidth;
  const y = event.offsetY * canvas.height / canvas.offsetHeight;
  const hit = visibleAt(scene, player.frameTime()).reverse().find(item => {
    const box = boundsAt(item);
    return box && x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h;
  });
  // 指で触っただけでタブが切り替わると作業が途切れるので、選ぶだけにする。
  select(hit?.id ?? null, { open: innerWidth > 860 });
  if (!hit) return;
  const { x: startX = 0, y: startY = 0 } = hit.transform;
  drag(canvas, event, (dx, dy) => {
    // 中央の近くでは中央に吸い付ける。
    const near = value => (Math.abs(value) < canvas.width / 100 ? 0 : Math.round(value));
    commit([{ type: 'set', id: hit.id, transform: { x: near(startX + dx), y: hit.kind === 'title' ? Math.round(startY + dy) : near(startY + dy) } }], { note: text('note.position'), key: `drag:${hit.id}` });
  });
});

$('box').querySelector('i').addEventListener('pointerdown', event => {
  const item = scene.visual.find(candidate => candidate.id === selectedId);
  const bounds = boundsAt(item);
  const size = item.kind === 'title' ? parseFloat(item.vars['--font-size']) || scene.height * 0.064 : item.transform.scale ?? 1;
  drag(event.target, event, (dx, dy) => {
    const factor = Math.max(0.05, 1 + (dx / bounds.w + dy / bounds.h));
    const patch = item.kind === 'title' ? { vars: { '--font-size': `${Math.max(12, Math.min(600, Math.round(size * factor)))}px` } } : { transform: { scale: Math.max(0.05, Math.min(10, Math.round(size * factor * 100) / 100)) } };
    commit([{ type: 'set', id: item.id, ...patch }], { note: text('note.size'), key: `size:${item.id}` });
  });
});

// ---------- 素材 ----------

let relinking = null;

async function addFiles(files) {
  const target = { session, library };
  const id = relinking ?? undefined;
  relinking = null;
  for (const file of files) {
    toast(text('media.reading', { name: file.name }));
    try {
      const { id: added, done } = await target.library.add(file, { id });
      done.then(() => { void showQuota(); }, error => toast(text('media.failed', { name: file.name, reason: error.message ?? error.code }), 'error'));
      if (session !== target.session) return;
      $('toast').classList.remove('on');
      if (id) continue;
      const { kind, width, height } = target.library.media[added];
      const { output } = session.edit;
      // 最初の映像が縦長なら、画面も縦長で始める。
      const portrait = !mainTrack(session.edit) && kind !== 'audio' && height > width && output.width > output.height;
      const operations = portrait ? [{ type: 'set-output', width: output.height, height: output.width }] : [];
      const first = !mainTrack(session.edit) && kind !== 'audio';
      const result = commit([...operations, { type: 'add-media', src: added, at: kind === 'audio' ? playheadFrame() : 0 }], { note: text('note.addMedia') });
      if (result) { timeline.fit(durationFrames(session.edit) / fps()); if (first) { select(null); showTab('edit'); } else select(result.createdIds[0], { open: false }); }
    } catch (error) { toast(text('media.failed', { name: file.name, reason: error.message ?? error.code }), 'error'); }
  }
}

async function removeMedia(id) {
  const used = session.edit.tracks.some(track => track.items?.some(item => item.source.src === id));
  if (!(await ask(text(used ? 'media.confirmUsed' : 'media.confirm', { name: library.media[id].name }), { ok: 'media.remove' }))) return;
  commit([{ type: 'remove-source', src: id }], { note: text('note.removeMedia') });
  await library.remove(id).catch(error => toast(error.message ?? error.code, 'error'));
  void showQuota();
}

async function showQuota() {
  if (!claude.assets) return;
  try {
    const { usage } = await claude.assets.list();
    $('quota').textContent = text('media.quota', { used: megabytes(usage.bytes), max: megabytes(usage.maxBytes) });
  } catch { $('quota').textContent = ''; }
}

for (const button of document.querySelectorAll('[data-pick]')) button.addEventListener('click', () => { relinking = null; $('files').click(); });
$('files').addEventListener('change', () => { const files = [...$('files').files]; $('files').value = ''; void addFiles(files); });
addEventListener('dragover', event => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); });
addEventListener('drop', event => { if (event.dataTransfer?.files.length) { event.preventDefault(); void addFiles([...event.dataTransfer.files]); } });

// ---------- 編集のボタン ----------

function split() {
  const frame = playheadFrame();
  const inside = item => item && frame > item.at && frame < item.at + item.duration;
  const chosen = selectedId ? findItem(session.edit, selectedId)?.item : null;
  const target = inside(chosen) ? chosen : mainTrack(session.edit)?.items.find(inside);
  if (!target) { toast(text('tool.nothingToSplit')); return; }
  const result = commit([{ type: 'split', id: target.id, frame }], { note: text('note.split') });
  if (result) select(result.createdIds[0] ?? target.id, { open: false });
}

function removeSelected() {
  if (!selectedId) return;
  const id = selectedId;
  selectedId = null;
  commit([{ type: 'remove', id }], { note: text('note.remove') });
}

function addTitle() {
  const result = commit([{ type: 'add-text', at: playheadFrame() >= durationFrames(session.edit) ? 0 : playheadFrame(), duration: TITLE_SECONDS * fps(), text: text('tool.newTitle') }], { note: text('note.addTitle') });
  if (!result) return;
  select(result.createdIds[0]);
  const { item } = findItem(session.edit, result.createdIds[0]);
  if (player.time < item.at / fps()) player.seek(item.at / fps());
  $('f-text')?.focus();
  $('f-text')?.select();
}

const toggle = () => (player.playing ? player.pause() : void player.play());
$('play').addEventListener('click', toggle);
$('undo').addEventListener('click', () => session.undo());
$('redo').addEventListener('click', () => session.redo());
$('split').addEventListener('click', split);
$('remove').addEventListener('click', removeSelected);
$('add-title').addEventListener('click', addTitle);
$('zoom-in').addEventListener('click', () => { timeline.zoom(1.5); renderAll(true); });
$('zoom-out').addEventListener('click', () => { timeline.zoom(1 / 1.5); renderAll(true); });
$('zoom-fit').addEventListener('click', () => { timeline.fit(scene.duration); renderAll(true); });

addEventListener('keydown', event => {
  if (event.target.closest('input:not([type=range]), textarea, select, dialog') || event.isComposing) return;
  const command = event.metaKey || event.ctrlKey;
  const key = event.key.toLowerCase();
  const actions = {
    ' ': toggle, s: split, t: addTitle, delete: removeSelected, backspace: removeSelected,
    arrowleft: () => player.seek((playheadFrame() - (event.shiftKey ? 10 : 1)) / fps()),
    arrowright: () => player.seek((playheadFrame() + (event.shiftKey ? 10 : 1)) / fps()),
    home: () => player.seek(0), end: () => player.seek(scene.duration),
  };
  const action = command ? { z: () => (event.shiftKey ? session.redo() : session.undo()), y: () => session.redo() }[key] : event.altKey || (event.target.type === 'range' && key.startsWith('arrow')) ? null : actions[key];
  if (!action) return;
  event.preventDefault();
  action();
});

// ---------- 画面の中の AI ----------

function addTurn(role, content) {
  turns.push({ role, content });
  const bubble = element('p', { textContent: content });
  bubble.dataset.role = role;
  $('ai-turns').append(bubble);
  return bubble;
}

$('ai-form').addEventListener('submit', async event => {
  event.preventDefault();
  const request = $('ai-text').value.trim();
  if (!request || asking || !claude.sample) return;
  const before = { session, edit: session.edit };
  const prompt = buildPrompt({ edit: session.edit, media: library.media, request, selected: selectedId, playhead: playheadFrame(), turns });
  $('ai-text').value = '';
  addTurn('user', request);
  const bubble = element('p', { textContent: text('ai.thinking') });
  $('ai-turns').append(bubble);
  asking = new AbortController();
  $('ai-send').disabled = true;
  $('ai-stop').hidden = false;
  try {
    const { reply, operations } = readAnswer(await claude.sample.json(prompt, { signal: asking.signal, cache: false }));
    bubble.remove();
    if (session !== before.session) return;
    let applied = true;
    if (operations.length) applied = Boolean(session.commit(operations, { note: request.slice(0, 60), by: 'ai' }));
    addTurn('assistant', applied ? reply || text('ai.done') : text('ai.notApplied'));
  } catch (error) {
    bubble.remove();
    if (error.code !== 'cancelled') addTurn('assistant', text(['not_granted', 'sampling_disabled'].includes(error.code) ? 'ai.denied' : error.code === 'rate_limited' ? 'ai.limited' : 'ai.failed'));
    else $('ai-text').value ||= request;
  } finally {
    asking = null;
    $('ai-send').disabled = false;
    $('ai-stop').hidden = true;
  }
});
$('ai-stop').addEventListener('click', () => asking?.abort());
$('ai-text').addEventListener('keydown', event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) $('ai-form').requestSubmit(); });

// ---------- 書き出し ----------

const fileName = extension => `${(session.name || text('project.untitled')).replace(/[\\/:*?"<>|]/gu, '_')}.${extension}`;

async function saveFile(name, blob) {
  if (claude.downloads) {
    try { await claude.downloads.save({ filename: name, data: blob }); toast(text('export.saved')); }
    catch (error) { if (error.code !== 'declined') toast(text('export.saveFailed', { reason: error.message ?? error.code }), 'error'); }
    return;
  }
  const link = element('a', { href: URL.createObjectURL(blob), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

function resetExport() {
  if ($('export-video').src) URL.revokeObjectURL($('export-video').src);
  $('export-video').removeAttribute('src');
  $('export-video').hidden = true;
  $('export-save').hidden = true;
  $('export-start').hidden = false;
  $('export-status').textContent = '';
}

$('export-open').addEventListener('click', () => {
  player.pause();
  if (!exporting) resetExport();
  $('export-info').textContent = text('export.info', { width: scene.width, height: scene.height, fps: scene.fps, time: formatTime(scene.duration) });
  $('export-dialog').showModal();
});
$('export-close').addEventListener('click', () => $('export-dialog').close());
$('export-cancel').addEventListener('click', () => exporting?.abort());
$('export-start').addEventListener('click', async () => {
  if (scene.unsupported.length) { $('export-status').textContent = text('export.unsupportedItems', { count: scene.unsupported.length }); return; }
  exporting = new AbortController();
  const name = fileName('mp4');
  const started = performance.now();
  for (const [id, hidden] of [['export-start', true], ['export-cancel', false], ['export-progress', false]]) $(id).hidden = hidden;
  $('package').disabled = true;
  try {
    const { blob, codec, frames, seconds } = await exportMp4({
      scene, library, quality: $('export-quality').value, signal: exporting.signal,
      onProgress: value => { $('export-progress').value = value; $('export-status').textContent = text('export.running', { percent: Math.round(value * 100) }); },
    });
    $('export-video').src = URL.createObjectURL(blob);
    $('export-video').hidden = false;
    $('export-status').textContent = text('export.done', { time: formatTime(seconds), frames, size: megabytes(blob.size), codec: { avc: 'H.264', vp9: 'VP9', av1: 'AV1' }[codec], elapsed: Math.round((performance.now() - started) / 1000) });
    $('export-save').hidden = false;
    $('export-save').onclick = () => saveFile(name, blob);
  } catch (error) {
    $('export-status').textContent = error.name === 'AbortError' ? text('export.cancelled') : text('export.failed', { reason: error.message });
    $('export-start').hidden = false;
    if (error.name !== 'AbortError') console.error(error);
  } finally {
    exporting = null;
    $('export-cancel').hidden = true;
    $('export-progress').hidden = true;
    $('package').disabled = false;
  }
});

/** デスクトップ版で開ける形（edit.json + 素材 + テロップの断片）にまとめる。 */
$('package').addEventListener('click', async () => {
  $('package').disabled = true;
  try {
    const files = [{ name: 'edit.json', data: `${JSON.stringify(session.edit, null, 2)}\n` }];
    if (session.edit.tracks.some(track => track.items?.some(isTitle))) files.push({ name: TITLE_FRAGMENT_PATH, data: titleFragment });
    for (const { id, path } of session.edit.sources) {
      $('export-status').textContent = text('package.running', { name: library.media[id]?.name ?? id });
      files.push({ name: path, data: await joinParts(library, id) });
    }
    const archive = await zip(files);
    $('export-status').textContent = '';
    await saveFile(fileName('zip'), archive);
  } catch (error) { $('export-status').textContent = text('export.failed', { reason: error.message }); }
  $('package').disabled = false;
});

// ---------- プロジェクト ----------

function openProject(id, { name = '', time = 0 } = {}) {
  session?.stop();
  void session?.flush();
  player?.destroy();
  library?.stop();
  asking?.abort();
  exporting?.abort();
  selectedId = null;
  fitted = false;
  renderedEdit = null;
  turns = [];
  $('ai-turns').replaceChildren();
  for (const render of [renderAll, renderMedia, renderProjects]) render.signature = null;
  renderLog.log = null;
  if (location.hash !== `#${id}`) history.replaceState(null, '', `#${id}`);
  library = new Library({ db: claude.db, assets: claude.assets, projectId: id, onChange: () => { library.dirty = true; renderAll(); } });
  session = new Session({ id, name, db: claude.db, clientId, media: library.media, onChange: () => renderAll(), onNotice: toast });
  player = new Player($('canvas'), {
    library, onTime: showTime,
    onState: playing => { $('play').classList.toggle('playing', playing); $('play').setAttribute('aria-label', text(playing ? 'play.stop' : 'play.start')); if (!playing) placeBox(); },
  });
  const opened = session;
  // 素材の長さが分からないと編集を当てられないので、素材を読んでから編集を読む。
  library.start(() => { if (session === opened && !opened.started) { opened.started = true; opened.start(); if (time) setTimeout(() => player.seek(time), 500); renderAll(true); } });
  renderAll(true);
  void showQuota();
}

$('project').addEventListener('change', () => openProject($('project').value));
$('project-new').addEventListener('click', async () => {
  const name = await ask(text('project.askName'), { value: text('project.untitled'), ok: 'project.create' });
  if (!name) return;
  openProject(`p-${Date.now().toString(36)}`, { name });
  session.rename(name);
});
$('project-rename').addEventListener('click', async () => {
  const name = await ask(text('project.askName'), { value: session.name || text('project.untitled') });
  if (name) session.rename(name);
});
addEventListener('hashchange', () => { const id = location.hash.slice(1); if (/^p-[a-z0-9-]+$/u.test(id) && id !== session.id) openProject(id); });
addEventListener('beforeunload', event => { if (session.pending.length || library.progress.size) event.preventDefault(); });

async function start(restored = {}) {
  showTab('media');
  const use = name => Promise.resolve(globalThis.claude?.use?.(name)).then(value => value ?? null, () => null);
  const [db, assets, downloads, sample] = await Promise.all(['db', 'assets', 'downloads', 'sample'].map(use));
  Object.assign(claude, { db, assets, downloads, sample });
  $('ai-form').hidden = !sample;
  const hash = location.hash.slice(1);
  openProject(/^p-[a-z0-9-]+$/u.test(hash) ? hash : restored.project ?? FIRST_PROJECT, { time: restored.time });
  if (restored.request) $('ai-text').value = restored.request;
  db?.collection('projects').onSnapshot(snapshot => {
    projects = snapshot.docs.map(entry => ({ id: entry.id, name: entry.data().name }));
    renderAll();
  }, () => {});
  if (!db || !assets) toast(text('save.unavailable'), 'error');
}

const hot = globalThis.claude?.hot;
hot?.snapshot?.(() => { void session?.flush(); return { project: session?.id, time: player?.time ?? 0, request: $('ai-text').value }; });
if (hot?.ready) hot.ready(start);
else void start(hot?.data ?? {});
