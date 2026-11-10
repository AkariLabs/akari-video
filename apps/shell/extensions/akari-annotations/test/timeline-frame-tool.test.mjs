import { t as annotationT, setLanguage as setAnnotationLanguage } from '@akari-video/i18n';
import * as annotationI18n from '@akari-video/i18n';
import assert from 'node:assert/strict';
import { readCompiledSource } from './helpers/widget-source.mjs';
import test from 'node:test';
import { insertItem, indexEditV2Items } from '../lib/common/edit-v2-mutations.js';
import { initialTabFor, tabsForKind } from '../lib/browser/inspector/tab-model.js';
import { emptyFrameTransform } from '../lib/browser/inspector/frame-geometry.js';
import { buildSlotItem, nextSlotItemId } from '../lib/common/slot-creation.js';
import { captionEditFocusWithinMarkedWidget } from '../lib/common/caption-edit-focus.js';
import * as webviewKeydownSourceModule from '../lib/browser/webview-keydown-source.js';

setAnnotationLanguage('ja');
globalThis.t = annotationT;
globalThis.i18n_1 = annotationI18n;
test.beforeEach(() => { setAnnotationLanguage('ja'); globalThis.t = annotationT; globalThis.i18n_1 = annotationI18n; });
test.after(() => { setAnnotationLanguage(undefined); delete globalThis.t; delete globalThis.i18n_1; });

const source = readCompiledSource('widget').text;
function method(name, next) {
  return source.slice(source.indexOf(`    ${name}(`), source.indexOf(`    ${next}(`, source.indexOf(`    ${name}(`)));
}
// Actual window handler, including editable, IME and modifier guards.
const start = source.indexOf('const keydown = (event) => {');
const end = source.indexOf('\n        };', start) + '\n        };'.length;
const keydownCode = source.slice(start, end);
const createKeydown = new Function('document', 'review_tool_mode_1', 'caption_edit_focus_1', 'webview_keydown_source_1', `${keydownCode}; return keydown;`);
for (const [key, mode] of [['v', 'select'], ['V', 'select'], ['c', 'razor'], ['f', 'frame'], ['a', 'select'], ['b', 'razor']]) {
  test(`key ${key} switches to ${mode}`, () => {
    const widget = { isAttached: true, toolMode: 'other', flushStripRender() {}, isEditableTarget: t => !!t?.editable,
      setToolMode(value) { this.toolMode = value; } };
    const handler = createKeydown.call(widget, { activeElement: null }, { isImeCompositionKeydown: e => e.isComposing }, { captionEditFocusWithinMarkedWidget }, webviewKeydownSourceModule);
    handler({ key, preventDefault() {}, stopPropagation() {} });
    assert.equal(widget.toolMode, mode);
  });
}
for (const changes of [{ key: 'c', metaKey: true }, { key: 'v', ctrlKey: true }, { key: 'f', metaKey: true },
  { key: 'f', altKey: true }, { key: 'f', isComposing: true }, { key: 'f', target: { editable: true } },
  { key: 'c', active: { editable: true } }]) {
  test(`shortcut guard ${JSON.stringify(changes)}`, () => {
    const widget = { isAttached: true, toolMode: 'select', flushStripRender() {}, isEditableTarget: t => !!t?.editable,
      copySelectedItem() {}, pasteClipboard() {}, setToolMode() { assert.fail('mode changed'); } };
    const handler = createKeydown.call(widget, { activeElement: changes.active }, { isImeCompositionKeydown: e => e.isComposing }, { captionEditFocusWithinMarkedWidget }, webviewKeydownSourceModule);
    handler({ preventDefault() {}, stopPropagation() {}, ...changes });
    assert.equal(widget.toolMode, 'select');
  });
}
const commitStart = source.indexOf('    async commitEmptyFrame(');
const CommitWidget = new Function('edit_v2_mutations_1', 'akari_annotations_commands_2', 'frame_geometry_1', 'slot_creation_1', `return class { ${source.slice(commitStart, source.indexOf('    onStripPointerDown(', commitStart))} }`)
  ({ insertItem, indexEditV2Items }, { OPEN_AKARI_INSPECTOR_ID: 'akari.inspector.open' }, { emptyFrameTransform }, { buildSlotItem, nextSlotItemId });
function commitFixture(service, tracks = [{ id: 'v', lane: 'visual', items: [] }]) {
  let doc = { version: 2, output: { fps: 30 }, sources: [], tracks };
  const before = JSON.stringify(doc), history = [], notices = [], commands = [];
  const uri = { toString: () => 'file:///fixture' };
  const widget = Object.assign(new CommitWidget(), {
    location: { root: uri, editUri: uri }, annotationsService: service,
    showNotice(message) { notices.push(message); },
    commands: { async executeCommand(id, options) { commands.push({ id, options, selection: widget.selection }); } },
    focusCalls: [], async focusTimelineItem(id, options) { this.focusCalls.push({ id, options }); return true; },
    cutItemIds: [], timelineTreeRows: [], errorMessage: e => e.message,
    playhead: { style: {} }, percent: seconds => seconds * 10, requestSeek: async () => {},
    applySelection(selection) { this.selection = selection; },
    trackDisplayNameForItem() { return '映像1'; },
    async generationLeftoverIds() { return new Set(); },
    async commitEditMutation(label, mutate) {
      const old = doc; doc = mutate(doc); history.push({ label, undo: () => { doc = old; } });
      this.cutItemIds = doc.tracks[0].items.map(item => item.id);
    }
  });
  return { widget, before, history, notices, commands, get doc() { return doc; } };
}
test('drawn range and track become a slot leaf with no PNG source or RPC', async () => {
  const service = new Proxy({}, { get(_t, name) { throw new Error(`unexpected service call: ${String(name)}`); } });
  const f = commitFixture(service);
  await f.widget.commitEmptyFrame('v', { at: 30, duration: 75 }, 30);
  assert.equal(f.history.length, 1);
  assert.equal(f.history[0].label, '仮枠を置く');
  assert.deepEqual(f.doc.sources, []);
  assert.deepEqual(f.doc.tracks[0].items, [{ id: 'slot-1', name: '仮枠', at: 30, duration: 75,
    source: { kind: 'slot' }, slot: { route: 'undecided' } }]);
  assert.equal(f.doc.tracks[0].items[0].slot.expects, undefined);
  f.history[0].undo(); assert.equal(JSON.stringify(f.doc), f.before);
});
test('placed slot is selected like the plus menu and the playhead seeks to its start', async () => {
  const f = commitFixture({});
  await f.widget.commitEmptyFrame('v', { at: 37, duration: 30 }, 30);
  assert.deepEqual(f.widget.focusCalls, [{ id: 'slot-1', options: { seek: true, reveal: true, pulse: true } }]);
  assert.deepEqual(f.notices, ['仮枠を置きました（映像1）']);
});
test('frame placed above occupied video maps the half-size centered box to slot.frame', async () => {
  const f = commitFixture({}, [
    { id: 'v', lane: 'visual', items: [{ id: 'base', at: 0, duration: 90 }] },
    { id: 'v2', lane: 'visual', items: [] }
  ]);
  await f.widget.commitEmptyFrame('v2', { at: 30, duration: 30 }, 30);
  const item = f.doc.tracks[1].items[0];
  assert.deepEqual(item.slot.frame, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
  assert.equal(item.transform, undefined);
  assert.equal(f.history.length, 1);
});
test('audio track gets an audio placeholder (expects.kind audio) at the drawn range', async () => {
  const f = commitFixture({}, [{ id: 'a1', lane: 'audio', items: [] }]);
  f.widget.editDocument = f.doc;
  await f.widget.commitEmptyFrame('a1', { at: 60, duration: 45 }, 30);
  const item = f.doc.tracks[0].items[0];
  assert.deepEqual(item.slot, { route: 'undecided', expects: { kind: 'audio' } });
  assert.deepEqual([item.at, item.duration, item.source], [60, 45, { kind: 'slot' }]);
  assert.equal(item.slot.frame, undefined);
});
test('guards still reject: overlap, locked track, changed fps, and changed project', async () => {
  const overlap = commitFixture({}, [{ id: 'v', lane: 'visual', items: [{ id: 'c', at: 0, duration: 60 }] }]);
  await overlap.widget.commitEmptyFrame('v', { at: 30, duration: 75 }, 30);
  assert.equal(overlap.doc.tracks[0].items.length, 1);
  assert.match(overlap.notices[0], /仮枠を置けませんでした/);
  const locked = commitFixture({}, [{ id: 'v', lane: 'visual', locked: true, items: [] }]);
  await locked.widget.commitEmptyFrame('v', { at: 30, duration: 75 }, 30);
  assert.equal(locked.doc.tracks[0].items.length, 0);
  assert.match(locked.notices[0], /仮枠を置けませんでした/);
  const fps = commitFixture({});
  await fps.widget.commitEmptyFrame('v', { at: 30, duration: 75 }, 24);
  assert.equal(fps.doc.tracks[0].items.length, 0);
  const moved = commitFixture({});
  const mutate = moved.widget.commitEditMutation;
  moved.widget.commitEditMutation = function (label, fn) {
    this.location = { ...this.location, editUri: { toString: () => 'file:///other' } };
    return mutate.call(this, label, fn);
  };
  await moved.widget.commitEmptyFrame('v', { at: 30, duration: 75 }, 30);
  assert.equal(moved.doc.tracks[0].items.length, 0);
  assert.equal(moved.widget.focusCalls.length, 0);
});
test('a new track that no longer matches the arrangement is rejected', async () => {
  const f = commitFixture({}, [{ id: 'v', lane: 'visual', items: [] }]);
  f.widget.editDocument = f.doc;
  await f.widget.commitEmptyFrame({ lane: 'visual', insertIndex: 5 }, { at: 0, duration: 30 }, 30);
  assert.equal(JSON.stringify(f.doc), f.before);
  assert.match(f.notices[0], /仮枠を置けませんでした/);
});
test('planned empty frame opens home ahead of a saved video tab', () => {
  assert.equal(initialTabFor({ kind: 'cut', tabs: tabsForKind('cut', { src: 'frame.png', generationAvailable: true }),
    generationTodo: true, persisted: 'video', clipKey: 'new', previousClipKey: 'old' }), 'edit');
});
test('frame capture intercepts empty space and leaves clip listeners active', () => {
  assert.match(source, /if \(this.toolMode === 'frame' && !this.frameToolSelectionTarget\(event\)\)\s*this.onStripPointerDown\(event\);\s*}, true\)/);
  assert.match(method('onStripPointerDown', 'timelineSelectionFromElement'), /stopImmediatePropagation\(\)/);
  assert.match(source, /cancelFrameDraw\(\);\s*return;/);
});

test('frame mode click on an existing clip reaches its selection handler', () => {
  const start = source.indexOf('    installDragListeners(');
  const end = source.indexOf('    updateDragPreview(', start);
  assert.ok(start >= 0 && end > start);
  const Widget = new Function(`return class { ${source.slice(start, end)} }`)();
  const listeners = new Map();
  const clip = { style: {}, dataset: {}, addEventListener(type, listener) { listeners.set(type, listener); },
    setPointerCapture() {} };
  const widget = Object.assign(new Widget(), {
    toolMode: 'frame', dragListenerConfigs: new Map(), dragListenerInstalled: new Set(),
    expandedChipHitRect: () => ({}), trackIdOfDrag: () => 'v', isTrackLocked: () => false,
    createDragGhost: () => ({ remove() {} }), strip: { appendChild() {} },
    updateTrimAffordance() {}, cancelDrag() { this.dragState = undefined; },
    detectCutDoubleClick: () => false, selectionFromDragState: () => ({ kind: 'cut', index: 1 }),
    shouldToggleMultiSelection: () => false, applySelection(selection) { this.selection = selection; }
  });
  widget.installDragListeners(clip, () => ({ kind: 'cut-move', index: 1 }));
  const event = { button: 0, pointerId: 1, clientX: 20, clientY: 20,
    preventDefault() {}, stopPropagation() {} };
  listeners.get('pointerdown')(event);
  listeners.get('pointerup')(event);
  assert.deepEqual(widget.selection, { kind: 'cut', index: 1 });
  assert.equal(widget.toolMode, 'frame');
});

test('frame mode lets occupied targets select and starts drawing on empty space', () => {
  const begin = source.indexOf('    frameToolSelectionTarget(');
  const end = source.indexOf('    timelineSelectionFromElement(', begin);
  assert.ok(begin >= 0 && end > begin);
  class Target {
    constructor(occupied) { this.occupied = occupied; }
    closest() { return this.occupied ? {} : null; }
  }
  const Widget = new Function('Element', `return class { ${source.slice(begin, end)} }`)(Target);
  const widget = new Widget();
  widget.toolMode = 'frame';
  let selected = null, drawn = 0, stopped = 0;
  widget.beginFrameDraw = () => { drawn++; };
  const dispatch = target => {
    stopped = 0;
    const event = { target, button: 0, preventDefault() {}, stopImmediatePropagation() { stopped++; } };
    if (!widget.frameToolSelectionTarget(event)) widget.onStripPointerDown(event);
    if (!stopped && target.occupied) selected = 'clip';
    if (!stopped) widget.onStripPointerDown(event);
  };
  dispatch(new Target(true));
  assert.equal(selected, 'clip');
  assert.equal(drawn, 0);
  assert.equal(widget.toolMode, 'frame');
  dispatch(new Target(false));
  assert.ok(drawn > 0);
  assert.equal(widget.toolMode, 'frame');
});
