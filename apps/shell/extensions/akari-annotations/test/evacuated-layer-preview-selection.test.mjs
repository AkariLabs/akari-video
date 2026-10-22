import test from 'node:test';
import assert from 'node:assert/strict';
import { readCompiledSource, readSourceFile } from './helpers/widget-source.mjs';

const compiled = readCompiledSource('widget').text;
const rest = compiled.slice(compiled.indexOf('    publishPrimaryPreviewSelection('));
const method = rest.slice(0, rest.indexOf('\n    }') + 6);
function setup(cutItemIds = ['lower-cut']) {
    const events = [];
    const Widget = new Function('window', 'CustomEvent', 'timeline_selection_model_1',
        'TIMELINE_OVERLAY_SELECTED_EVENT', 'TIMELINE_LAYER_SELECTED_EVENT', `return class {${method}}`)(
        { dispatchEvent: event => events.push(event) },
        class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
        { captionIdForTreeSelection: (_, id) => id }, 'overlay', 'layer');
    const widget = Object.assign(new Widget(), { cutItemIds, layers: [{ id: 'upper-v2-id' }],
        location: { editUri: { toString: () => '/edit.json' } }, rawKeyframeItem: () => ({ source: { kind: 'video' } }),
        multiSelection: [], selectionModel: {}, applyCaptionStateClasses() {} });
    return { widget, events };
}

for (const selection of [{ kind: 'layer', id: 'upper-v2-id' }, { kind: 'item', id: 'upper-v2-id' }]) {
    test(`evacuated ${selection.kind} selection publishes layerId and clears the cut frame`, () => {
        const { widget, events } = setup();
        widget.publishPrimaryPreviewSelection(selection);
        assert.deepEqual(events.map(event => [event.type, event.detail]), [
            ['akari.timeline.primarySelected', { editUri: '/edit.json', selection: null }],
            ['akari.timeline.captionSelectionChanged', { editUri: '/edit.json', captionIds: [], primaryCaptionId: null }],
            ['overlay', { editUri: '/edit.json', overlayId: null }],
            ['layer', { editUri: '/edit.json', layerId: 'upper-v2-id' }]
        ]);
    });
}

test('layer projection remains authoritative even if a stale cut index includes the evacuated id', () => {
    for (const selection of [{ kind: 'cut', index: 1 }, { kind: 'item', id: 'upper-v2-id' }]) {
        const { widget, events } = setup(['lower-cut', 'upper-v2-id']);
        widget.publishPrimaryPreviewSelection(selection);
        assert.equal(events.find(e => e.type === 'akari.timeline.primarySelected').detail.selection, null);
        assert.equal(events.find(e => e.type === 'layer').detail.layerId, 'upper-v2-id');
    }
});

test('ordinary cut selection still publishes its stable cut identity', () => {
    const { widget, events } = setup();
    widget.publishPrimaryPreviewSelection({ kind: 'cut', index: 0 });
    assert.deepEqual(events[0].detail.selection, { kind: 'cut', id: 'lower-cut' });
    assert.equal(events.find(e => e.type === 'layer').detail.layerId, null);
});

test('cutItemIds construction only accepts the cuts projection, never evacuated layers', () => {
    const start = compiled.indexOf('    cutItemIdsFor(');
    assert.ok(start >= 0);
    const body = compiled.slice(start);
    const builder = new Function(`return class {${body.slice(0, body.indexOf('\n    }') + 6)}}`)();
    const media = { kind: 'media' };
    const internal = { tracks: [{ items: [
        { id: 'lower-cut', source: media, legacy: { collection: 'cuts', index: 0 } },
        { id: 'upper-v2-id', source: media, legacy: { collection: 'layers', index: 0 } }
    ] }] };
    assert.deepEqual(new builder().cutItemIdsFor(internal, { cuts: [{}] }), ['lower-cut']);
});
