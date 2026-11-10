import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import vm from 'node:vm';
import { isSlotSelectedRequest, isCutSelectedRequest } from '../lib/browser/preview-host-message-guards.js';
import { PREVIEW_SLOT_SELECTED_EVENT } from '../lib/browser/preview-host-constants.js';
import { readHandlerSource } from './helpers/handler-source.mjs';

const source = ts.createSourceFile('handler.ts', readHandlerSource(), ts.ScriptTarget.Latest, true);
const handlerClass = source.statements.filter(ts.isClassDeclaration)
  .find(node => node.name?.getText(source) === 'AkariPreviewOpenHandler');
assert.ok(handlerClass);
const methodText = name => {
  const member = handlerClass.members.find(node => node.name?.getText(source) === name);
  assert.ok(member, `${name} exists`);
  return member.getText(source);
};
const forward = { getText: () => ['forwardSlotSelection', 'forgetSlotSelectionOnOtherSelection', 'slotSelectionResendMessage']
  .map(methodText).join('\n') };

function host() {
  const code = ts.transpileModule(`class Host { ${forward.getText(source)} }`,
    { compilerOptions: { target: ts.ScriptTarget.ES2021 } }).outputText;
  const events = [];
  const instance = vm.runInNewContext(`${code}; new Host()`, {
    window: { dispatchEvent: event => events.push({ type: event.type, detail: event.detail }) },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    PREVIEW_SLOT_SELECTED_EVENT
  });
  instance.primaryTimelineSelections = new Map();
  instance.timelineOverlaySelections = new Map();
  instance.timelineLayerSelections = new Map();
  instance.timelineCaptionSelections = new Map();
  instance.timelineGroupSelections = new Map();
  instance.timelineSlotSelections = new Map();
  return { instance, events };
}
const editUri = 'file:///fixture/edit.json';
const widget = { akariPreviewEditUri: { normalizePath() { return this; }, toString: () => editUri } };

test('guard accepts a string id or null and nothing else', () => {
  assert.equal(isSlotSelectedRequest({ type: 'akari-preview-slot-selected', itemId: 'leaf' }), true);
  assert.equal(isSlotSelectedRequest({ type: 'akari-preview-slot-selected', itemId: null }), true);
  assert.equal(isSlotSelectedRequest({ type: 'akari-preview-slot-selected', itemId: 3 }), false);
  assert.equal(isSlotSelectedRequest({ type: 'akari-preview-slot-selected', itemId: '' }), false);
  assert.equal(isSlotSelectedRequest({ type: 'akari-preview-slot-selected' }), false);
  assert.equal(isSlotSelectedRequest({ type: 'akari-preview-cut-selected', cutId: 'c' }), false);
  assert.equal(isCutSelectedRequest({ type: 'akari-preview-slot-selected', itemId: 'leaf' }), false);
});

test('forwardSlotSelection dispatches akari.preview.slotSelected with editUri and itemId', () => {
  assert.equal(PREVIEW_SLOT_SELECTED_EVENT, 'akari.preview.slotSelected');
  const { instance, events } = host();
  instance.forwardSlotSelection(widget, { type: 'akari-preview-slot-selected', itemId: 'leaf-1' });
  instance.forwardSlotSelection(widget, { type: 'akari-preview-slot-selected', itemId: null });
  assert.deepEqual(JSON.parse(JSON.stringify(events)), [
    { type: 'akari.preview.slotSelected', detail: { editUri, itemId: 'leaf-1' } },
    { type: 'akari.preview.slotSelected', detail: { editUri, itemId: null } }
  ]);
});

test('selecting a card drops the remembered cut / layer / overlay selection; clearing keeps it', () => {
  const { instance } = host();
  instance.primaryTimelineSelections.set(editUri, { kind: 'cut', id: 'c1' });
  instance.timelineLayerSelections.set(editUri, 'layer-1');
  instance.timelineOverlaySelections.set(editUri, 'ov-1');
  instance.forwardSlotSelection(widget, { type: 'akari-preview-slot-selected', itemId: null });
  assert.equal(instance.primaryTimelineSelections.get(editUri).id, 'c1');
  instance.forwardSlotSelection(widget, { type: 'akari-preview-slot-selected', itemId: 'leaf-1' });
  assert.equal(instance.primaryTimelineSelections.get(editUri), null);
  assert.equal(instance.timelineLayerSelections.get(editUri), null);
  assert.equal(instance.timelineOverlaySelections.get(editUri), null);
});

test('selecting a card also drops the remembered caption and group selections', () => {
  const { instance } = host();
  instance.timelineCaptionSelections.set(editUri, { captionIds: ['c1'], primaryCaptionId: 'c1' });
  instance.timelineGroupSelections.set(editUri, [{ kind: 'caption', id: 'c1' }]);
  instance.forwardSlotSelection(widget, { type: 'akari-preview-slot-selected', itemId: null });
  assert.equal(instance.timelineCaptionSelections.has(editUri), true);
  assert.equal(instance.timelineGroupSelections.has(editUri), true);
  instance.forwardSlotSelection(widget, { type: 'akari-preview-slot-selected', itemId: 'leaf-1' });
  assert.equal(instance.timelineCaptionSelections.has(editUri), false);
  assert.equal(instance.timelineGroupSelections.has(editUri), false);
});

test('the host remembers the card and resends it after the webview is rebuilt (ready), until another target is selected', () => {
  const { instance } = host();
  assert.equal(instance.slotSelectionResendMessage(editUri), undefined);
  instance.forwardSlotSelection(widget, { type: 'akari-preview-slot-selected', itemId: 'leaf-1' });
  assert.deepEqual({ ...instance.slotSelectionResendMessage(editUri) }, { type: 'akari-preview-select-slot', itemId: 'leaf-1' });
  // 選び直し（null の報告）と、別の対象を選ぶ報告で忘れる。null や空の報告では忘れない対象もある。
  instance.forgetSlotSelectionOnOtherSelection(editUri, { type: 'akari-preview-layer-selected', layerId: null });
  assert.notEqual(instance.slotSelectionResendMessage(editUri), undefined);
  for (const message of [{ type: 'akari-preview-layer-selected', layerId: 'l1' },
    { type: 'akari-preview-cut-selected', cutId: 'c1' }, { type: 'akari-preview-caption-selected', captionId: 'cap' },
    { type: 'akari-preview-overlay-selected', overlayId: 'o1' }]) {
    instance.forwardSlotSelection(widget, { type: 'akari-preview-slot-selected', itemId: 'leaf-1' });
    instance.forgetSlotSelectionOnOtherSelection(editUri, message);
    assert.equal(instance.slotSelectionResendMessage(editUri), undefined, message.type);
  }
  instance.forwardSlotSelection(widget, { type: 'akari-preview-slot-selected', itemId: 'leaf-1' });
  instance.forwardSlotSelection(widget, { type: 'akari-preview-slot-selected', itemId: null });
  assert.equal(instance.slotSelectionResendMessage(editUri), undefined);
});

test('the ready handler resends the remembered card and the receiver forgets it on another selection', () => {
  const find = (node, predicate) => predicate(node) ? node : ts.forEachChild(node, child => find(child, predicate));
  const configure = find(source, node => ts.isMethodDeclaration(node) && node.name.getText(source) === 'doConfigurePreview');
  const text = configure.getText(source);
  assert.match(text, /this\.forgetSlotSelectionOnOtherSelection\(selectionKey, message\)/u);
  assert.match(text, /this\.slotSelectionResendMessage\(key\)/u);
});

test('a widget without an edit uri forwards nothing', () => {
  const { instance, events } = host();
  instance.forwardSlotSelection({}, { type: 'akari-preview-slot-selected', itemId: 'leaf-1' });
  assert.equal(events.length, 0);
});

test('the receiver routes slot-selected messages to forwardSlotSelection', () => {
  const find = (node, predicate) => predicate(node) ? node : ts.forEachChild(node, child => find(child, predicate));
  const configure = find(source, node => ts.isMethodDeclaration(node) && node.name.getText(source) === 'doConfigurePreview');
  assert.ok(configure);
  const callback = find(configure, node => ts.isArrowFunction(node) && ts.isCallExpression(node.parent)
    && node.parent.expression.getText(source) === 'widget.onMessage');
  assert.ok(callback);
  const branch = find(callback, node => ts.isIfStatement(node)
    && node.expression.getText(source) === 'isSlotSelectedRequest(message)');
  assert.ok(branch, 'receiver branch');
  assert.match(branch.thenStatement.getText(source), /this\.forwardSlotSelection\(widget, message\)/u);
});
