import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import vm from 'node:vm';
import { isSlotFrameWriteRequest } from '../lib/browser/preview-host-message-guards.js';
import { PREVIEW_SLOT_FRAME_WRITE_EVENT } from '../lib/browser/preview-host-constants.js';
import { readHandlerSource } from './helpers/handler-source.mjs';

const source = ts.createSourceFile('handler.ts', readHandlerSource(), ts.ScriptTarget.Latest, true);
const handlerClass = source.statements.filter(ts.isClassDeclaration)
  .find(node => node.name?.getText(source) === 'AkariPreviewOpenHandler');
assert.ok(handlerClass);
const forward = handlerClass.members.find(node => node.name?.getText(source) === 'forwardSlotFrameWrite');
assert.ok(forward, 'forwardSlotFrameWrite exists');

function host() {
  const code = ts.transpileModule(`class Host { ${forward.getText(source)} }`,
    { compilerOptions: { target: ts.ScriptTarget.ES2021 } }).outputText;
  const events = [];
  const instance = vm.runInNewContext(`${code}; new Host()`, {
    window: { dispatchEvent: event => events.push({ type: event.type, detail: event.detail }) },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    PREVIEW_SLOT_FRAME_WRITE_EVENT
  });
  return { instance, events };
}
const editUri = 'file:///fixture/edit.json';
const widget = { akariPreviewEditUri: { normalizePath() { return this; }, toString: () => editUri } };
const frame = { x: 0.1, y: 0.2, w: 0.5, h: 0.4 };
const message = { type: 'akari-preview-slot-frame-write', itemId: 'leaf-1', frame };

test('guard accepts an item id with a finite positive-size frame', () => {
  assert.equal(isSlotFrameWriteRequest(message), true);
  assert.equal(isSlotFrameWriteRequest({ ...message, frame: { x: 0, y: 0, w: 1, h: 1 } }), true);
  assert.equal(isSlotFrameWriteRequest({ ...message, frame: { x: 0.3333, y: 0.1, w: 0.6667, h: 0.9 } }), true);
});

test('guard rejects a frame outside 0..1 or with a non-positive size', () => {
  for (const frame of [{ x: -0.1, y: 0, w: 0.5, h: 0.5 }, { x: 0, y: -0.01, w: 0.5, h: 0.5 },
    { x: 0.6, y: 0, w: 0.5, h: 0.5 }, { x: 0, y: 0.6, w: 0.5, h: 0.5 }, { x: 0, y: 0, w: 1.2, h: 1 },
    { x: 0, y: 0, w: -0.1, h: 0.5 }, { x: 0, y: 0, w: 0.5, h: 0 }]) {
    assert.equal(isSlotFrameWriteRequest({ ...message, frame }), false, JSON.stringify(frame));
  }
});

test('guard rejects a missing id, a bad frame, and other message types', () => {
  assert.equal(isSlotFrameWriteRequest({ ...message, itemId: '' }), false);
  assert.equal(isSlotFrameWriteRequest({ ...message, itemId: null }), false);
  assert.equal(isSlotFrameWriteRequest({ ...message, frame: undefined }), false);
  assert.equal(isSlotFrameWriteRequest({ ...message, frame: { x: 0, y: 0, w: 0, h: 0.5 } }), false);
  assert.equal(isSlotFrameWriteRequest({ ...message, frame: { x: 0, y: 0, w: 0.5 } }), false);
  assert.equal(isSlotFrameWriteRequest({ ...message, frame: { x: '0', y: 0, w: 0.5, h: 0.5 } }), false);
  assert.equal(isSlotFrameWriteRequest({ ...message, frame: { x: NaN, y: 0, w: 0.5, h: 0.5 } }), false);
  assert.equal(isSlotFrameWriteRequest({ type: 'akari-preview-slot-selected', itemId: 'leaf-1' }), false);
});

test('forwardSlotFrameWrite dispatches akari.preview.slotFrameWrite with editUri, itemId and frame', () => {
  assert.equal(PREVIEW_SLOT_FRAME_WRITE_EVENT, 'akari.preview.slotFrameWrite');
  const { instance, events } = host();
  instance.forwardSlotFrameWrite(widget, { ...message, extra: 'dropped' });
  assert.deepEqual(JSON.parse(JSON.stringify(events)),
    [{ type: 'akari.preview.slotFrameWrite', detail: { editUri, itemId: 'leaf-1', frame } }]);
});

test('a widget without an edit uri forwards nothing', () => {
  const { instance, events } = host();
  instance.forwardSlotFrameWrite({}, message);
  assert.equal(events.length, 0);
});

test('the receiver routes slot-frame-write messages to forwardSlotFrameWrite', () => {
  const find = (node, predicate) => predicate(node) ? node : ts.forEachChild(node, child => find(child, predicate));
  const configure = find(source, node => ts.isMethodDeclaration(node) && node.name.getText(source) === 'doConfigurePreview');
  assert.ok(configure);
  const callback = find(configure, node => ts.isArrowFunction(node) && ts.isCallExpression(node.parent)
    && node.parent.expression.getText(source) === 'widget.onMessage');
  assert.ok(callback);
  const branch = find(callback, node => ts.isIfStatement(node)
    && node.expression.getText(source) === 'isSlotFrameWriteRequest(message)');
  assert.ok(branch, 'receiver branch');
  assert.match(branch.thenStatement.getText(source), /this\.forwardSlotFrameWrite\(widget, message\)/u);
});
