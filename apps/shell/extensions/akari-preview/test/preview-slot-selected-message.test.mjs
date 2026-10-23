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
const forward = handlerClass.members.find(node => node.name?.getText(source) === 'forwardSlotSelection');
assert.ok(forward, 'forwardSlotSelection exists');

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
  return { instance, events };
}
const editUri = 'file:///fixture/edit.json';
const widget = { akariPreviewEditUri: { normalizePath() { return this; }, toString: () => editUri } };

test('guard accepts a string id or null and nothing else', () => {
  assert.equal(isSlotSelectedRequest({ type: 'akari-preview-slot-selected', itemId: 'leaf' }), true);
  assert.equal(isSlotSelectedRequest({ type: 'akari-preview-slot-selected', itemId: null }), true);
  assert.equal(isSlotSelectedRequest({ type: 'akari-preview-slot-selected', itemId: 3 }), false);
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
