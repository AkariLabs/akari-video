import { t as annotationT, setLanguage as setAnnotationLanguage } from '@akari-video/i18n';
import * as annotationI18n from '@akari-video/i18n';
import assert from 'node:assert/strict';
import { readCompiledSource } from './helpers/widget-source.mjs';
import test from 'node:test';
import { insertTrack, insertItem, indexEditV2Items } from '../lib/common/edit-v2-mutations.js';
import { emptyFrameTransform } from '../lib/browser/inspector/frame-geometry.js';
import { buildSlotItem, nextSlotItemId } from '../lib/common/slot-creation.js';

setAnnotationLanguage('ja');
globalThis.t = annotationT;
globalThis.i18n_1 = annotationI18n;
test.beforeEach(() => { setAnnotationLanguage('ja'); globalThis.t = annotationT; globalThis.i18n_1 = annotationI18n; });
test.after(() => { setAnnotationLanguage(undefined); delete globalThis.t; delete globalThis.i18n_1; });

const source = readCompiledSource('widget').text;
const start = source.indexOf('    async commitEmptyFrame(');
const end = source.indexOf('    onStripPointerDown(', start);
const Widget = new Function('edit_v2_mutations_1', 'akari_annotations_commands_2', 'frame_geometry_1', 'slot_creation_1',
  `return class { ${source.slice(start, end)} }`)(
  { insertTrack, insertItem, indexEditV2Items }, { OPEN_AKARI_INSPECTOR_ID: 'akari.inspector.open' }, { emptyFrameTransform }, { buildSlotItem, nextSlotItemId });

function fixture(service) {
  let doc = { version: 2, output: { fps: 30 }, sources: [], tracks: [
    { id: 'a1', lane: 'audio', items: [] }, { id: 'v1', lane: 'visual', items: [] }
  ] };
  const before = JSON.stringify(doc), history = [];
  const uri = { toString: () => 'file:///frame-anywhere' };
  const widget = Object.assign(new Widget(), {
    location: { root: uri, editUri: uri }, editDocument: doc, annotationsService: service,
    isTrackLocked: () => false, showNotice() {}, errorMessage: e => e.message,
    focusTimelineItem: async function (id, options) { (this.focused ??= []).push({ id, options }); return true; },
    commands: { async executeCommand() {} }, cutItemIds: [], timelineTreeRows: [],
    applySelection(value) { this.selection = value; },
    async generationLeftoverIds() { return new Set(); },
    async commitEditMutation(label, mutate) {
      const old = doc; doc = mutate(doc); history.push({ label, undo: () => { doc = old; } });
      this.cutItemIds = doc.tracks.flatMap(track => track.lane === 'visual' ? track.items.map(item => item.id) : []);
    }
  });
  return { widget, before, history, get doc() { return doc; } };
}

for (const [lane, index] of [['visual', 2], ['audio', 0]]) test(`${lane} new track and slot leaf disappear with one undo`, async () => {
  const f = fixture({});
  await f.widget.commitEmptyFrame({ lane, insertIndex: index }, { at: 60, duration: 75 }, 30);
  assert.equal(f.history.length, 1); assert.equal(f.doc.tracks.length, 3);
  assert.equal(f.doc.tracks[index].lane, lane); assert.equal(f.doc.tracks[index].items.length, 1);
  assert.equal(f.doc.sources.length, 0);
  const item = f.doc.tracks[index].items[0];
  assert.deepEqual(item.source, { kind: 'slot' });
  assert.deepEqual([item.at, item.duration], [60, 75]);
  assert.deepEqual(item.slot, lane === 'audio' ? { route: 'undecided', expects: { kind: 'audio' } } : { route: 'undecided' });
  assert.deepEqual(f.widget.focused, [{ id: item.id, options: { seek: true, reveal: true, pulse: true } }]);
  f.history[0].undo(); assert.equal(JSON.stringify(f.doc), f.before);
});
