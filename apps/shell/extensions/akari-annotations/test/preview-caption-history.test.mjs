import { t as annotationT, setLanguage as setAnnotationLanguage } from '@akari-video/i18n';
import * as annotationI18n from '@akari-video/i18n';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import * as editStore from '@akari-video/edit-store';
import * as editMutations from '../lib/common/edit-v2-mutations.js';
import { projectFileHash } from '@akari-video/edit-store/lib/write-gate';
import { AkariEditHistoryService } from '../lib/browser/akari-edit-history-service.js';
import * as captionSnapshotWrite from '../lib/browser/caption-snapshot-write.js';
import { AkariAnnotationsServiceImpl } from '../lib/node/akari-annotations-service.js';
import { updateCaptionTextSource, updateCaptionCuePositionsSource } from '../../akari-preview/lib/common/caption-zone-write.js';
import { previewCaptionWrite } from '../../akari-preview/lib/common/preview-caption-write.js';
import { readCompiledSource } from './helpers/widget-source.mjs';

setAnnotationLanguage('ja');
globalThis.t = annotationT;
globalThis.i18n_1 = annotationI18n;
test.beforeEach(() => { setAnnotationLanguage('ja'); globalThis.t = annotationT; globalThis.i18n_1 = annotationI18n; });
test.after(() => { setAnnotationLanguage(undefined); delete globalThis.t; delete globalThis.i18n_1; });

function fixture() {
    const before = '{"captions":[]}\r\n';
    const after = '{"captions":[{"id":"c1"}]}\n';
    const change = previewCaptionWrite('file:///project/edit.json', 'file:///project/captions.json', before, after, '字幕を移動');
    const history = new AkariEditHistoryService();
    let disk = after;
    const writes = [];
    const entry = history.pushPreviewCaptionWrite(change, {
        read: async () => disk,
        write: async (entry, content) => {
            assert.equal(entry, change);
            disk = content;
            writes.push(content);
        }
    });
    return { before, after, entry, history, writes, get disk() { return disk; }, set disk(value) { disk = value; } };
}

test('one preview operation is one history entry with byte-exact undo and redo', async () => {
    const f = fixture();
    assert.equal(f.history.canUndo, true);
    await f.history.undo();
    assert.equal(f.disk, f.before);
    await f.history.redo();
    assert.equal(f.disk, f.after);
    assert.deepEqual(f.writes, [f.before, f.after]);
});

test('an intervening write rejects undo, reports one failed execution, and keeps the entry available', async () => {
    const f = fixture();
    const executions = [];
    f.history.onDidExecute(execution => executions.push(execution));
    f.disk = 'external edit\n';
    await assert.rejects(f.history.undo(), /字幕ファイルが後から変更されています/);
    assert.equal(f.disk, 'external edit\n');
    assert.deepEqual(f.writes, []);
    assert.equal(f.history.canUndo, true);
    assert.equal(f.history.canRedo, false);
    assert.equal(executions.length, 1);
    assert.equal(executions[0].kind, 'undo');
    assert.equal(executions[0].entry, f.entry);
    assert.match(executions[0].error.message, /字幕ファイルが後から変更されています/);
});

test('an intervening write rejects redo, reports one failed execution, and keeps the entry available', async () => {
    const f = fixture();
    await f.history.undo();
    const executions = [];
    f.history.onDidExecute(execution => executions.push(execution));
    f.disk = 'external edit\n';
    await assert.rejects(f.history.redo(), /字幕ファイルが後から変更されています/);
    assert.equal(f.disk, 'external edit\n');
    assert.deepEqual(f.writes, [f.before]);
    assert.equal(f.history.canUndo, false);
    assert.equal(f.history.canRedo, true);
    assert.equal(executions.length, 1);
    assert.equal(executions[0].kind, 'redo');
    assert.equal(executions[0].entry, f.entry);
    assert.match(executions[0].error.message, /字幕ファイルが後から変更されています/);
});

test('a repeated preview caption conflict is reported as skipped and previous Undo becomes available', async () => {
    const f = fixture();
    await f.history.undo();
    let olderUndone = false;
    f.history.push({ label: 'older', undo: async () => { olderUndone = true; }, redo: async () => {} });
    f.history.push(f.entry);
    const executions = [];
    f.history.onDidExecute(execution => executions.push(execution));
    f.disk = 'external edit\n';
    await assert.rejects(f.history.undo(), /字幕ファイルが後から変更されています/);
    assert.equal(f.history.isTop(f.entry), true);
    await assert.rejects(f.history.undo(), /字幕ファイルが後から変更されています/);
    assert.equal(executions.at(-1).skipped, true);
    assert.equal(executions.at(-1).entry, f.entry);
    assert.equal(f.history.isTop(f.entry), false);
    assert.equal(f.history.canRedo, false);
    assert.equal(f.disk, 'external edit\n');
    await f.history.undo();
    assert.equal(olderUndone, true);
});

test('a repeated preview caption conflict is reported as skipped and the next Redo becomes available', async () => {
    const f = fixture();
    let newerRedone = false;
    f.history.push({ label: 'newer', undo: async () => {}, redo: async () => { newerRedone = true; } });
    await f.history.undo();
    await f.history.undo();
    const executions = [];
    f.history.onDidExecute(execution => executions.push(execution));
    f.disk = 'external edit\n';
    await assert.rejects(f.history.redo(), /字幕ファイルが後から変更されています/);
    assert.equal(f.history.canRedo, true);
    await assert.rejects(f.history.redo(), /字幕ファイルが後から変更されています/);
    assert.equal(executions.at(-1).skipped, true);
    assert.equal(executions.at(-1).entry, f.entry);
    assert.equal(f.history.canUndo, false);
    assert.equal(f.disk, 'external edit\n');
    await f.history.redo();
    assert.equal(newerRedone, true);
});

test('speaker, preview text, and another speaker change round-trip through three Undo and Redo operations', async t => {
    const root = await fs.mkdtemp(join(tmpdir(), 'caption-speaker-history-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const path = join(root, 'captions.json');
    const location = { captionsUri: pathToFileURL(path), editUri: pathToFileURL(join(root, 'edit.json')),
        root: pathToFileURL(root) };
    const destination = { captionsUri: location.captionsUri.toString(), editUri: location.editUri.toString(),
        projectRootUri: location.root.toString() };
    const before = '{\r\n  "captions": [\r\n'
        + '    {"id":"c-0001", "start":0, "end":1, "text":"東京", "speaker":"A", "edited":false},\r\n'
        + '    {"id":"c-0002", "start":1, "end":2, "text":"大阪", "speaker":"B", "edited":false}\r\n'
        + '  ]\r\n}\r\n';
    await fs.writeFile(path, before);
    const read = () => fs.readFile(path, 'utf8');
    const service = new AkariAnnotationsServiceImpl();
    const history = new AkariEditHistoryService();
    const context = { annotationsService: service, captions: JSON.parse(before).captions,
        pushHistory: entry => history.push(entry),
        reloadCaptions: async () => { context.captions = JSON.parse(await read()).captions; },
        hideNotice: () => {}, footer: {} };
    const source = readCompiledSource('widget').text;
    const start = source.indexOf("                case 'caption-text':\n                case 'caption-speaker':");
    const end = source.indexOf("                case 'caption-run-remove':", start);
    assert.ok(start >= 0 && end > start);
    const run = new Function('request', 'location', 'caption_snapshot_write_1', `return (async function () {
        switch (request.kind) { ${source.slice(start, end)} }
    }).call(this);`);
    const speaker = (id, value) => run.call(context, { kind: 'caption-speaker', id, value },
        location, captionSnapshotWrite);
    const save = request => captionSnapshotWrite.writeCaptionSnapshot(service, { ...destination, ...request });

    assert.deepEqual(await speaker('c-0001', 'ナレーター'), { ok: true });
    const afterSpeakerA = await read();
    const afterText = updateCaptionTextSource(afterSpeakerA, 'c-0001', '東京駅');
    await save({ captionsBaseSource: afterSpeakerA, captionsSource: afterText });
    history.pushPreviewCaptionWrite(previewCaptionWrite(destination.editUri, destination.captionsUri,
        afterSpeakerA, afterText, '字幕の文字を変更'), {
        read,
        write: (change, content) => save({ captionsSource: content,
            expectedHashes: { captions: projectFileHash(content === change.before ? change.after : change.before) } })
    });
    assert.deepEqual(await speaker('c-0002', 'ゲスト'), { ok: true });
    const afterSpeakerB = await read();

    await history.undo();
    assert.equal(JSON.parse(await read()).captions[1].edited, false);
    assert.equal(await read(), afterText);
    await history.undo();
    assert.equal(await read(), afterSpeakerA);
    await history.undo();
    assert.equal(await read(), before);
    for (const expected of [afterSpeakerA, afterText, afterSpeakerB]) {
        await history.redo();
        assert.equal(await read(), expected);
    }
});

function snapshotWidget() {
    const source = readCompiledSource('widget').text;
    const method = name => {
        const start = source.indexOf(`    async ${name}(`);
        assert.ok(start >= 0, name);
        return source.slice(start, source.indexOf('\n    }', start) + 6);
    };
    return new Function('edit_store_3', 'edit_store_7', 'edit_v2_mutations_1', 'caption_snapshot_write_1',
        `return class { ${method('performEditMutation')} ${method('writeEditSnapshotGuarded')} }`)(
        editStore, editStore, editMutations, captionSnapshotWrite);
}

async function snapshotFixture(t) {
    const root = await fs.mkdtemp(join(tmpdir(), 'timeline-snapshot-history-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const location = { editUri: pathToFileURL(join(root, 'edit.json')),
        captionsUri: pathToFileURL(join(root, 'captions.json')), root: pathToFileURL(root) };
    const edit = JSON.stringify({ version: 2, output: { width: 1280, height: 720, fps: 30 },
        sources: [], tracks: [{ id: 'visual', lane: 'visual', items: [
            { id: 'overlay-1', at: 0, duration: 90, source: { kind: 'html', path: 'overlays/title.html' } }
        ] }] });
    const captions = JSON.stringify({ captions: [{ id: 'c1', text: 'one', start: 0, end: 1 },
        { id: 'c2', text: 'two', start: 1, end: 2 }] });
    await fs.writeFile(location.editUri, edit);
    await fs.writeFile(location.captionsUri, captions);
    const history = new AkariEditHistoryService();
    const widget = Object.assign(new (snapshotWidget())(), { location,
        annotationsService: new AkariAnnotationsServiceImpl(),
        fileService: { readFile: async uri => ({ value: await fs.readFile(uri, 'utf8') }) },
        frameAt: seconds => seconds * 30, contentEndDuration: () => 3,
        prepareMotionChanges: async () => [], writeMotionChanges: async () => {},
        reloadEdit: async () => {}, reloadCaptions: async () => {}, pushHistory: entry => history.push(entry)
    });
    const rename = () => widget.performEditMutation('rename', doc =>
        editMutations.renameTrack(doc, { trackId: 'visual', name: 'new name' }));
    return { location, edit, captions, history, widget, rename };
}

test('skipping a conflicting mixed move keeps its overlay and caption positions through the next Undo', async t => {
    const f = await snapshotFixture(t);
    await f.rename();
    await f.widget.performEditMutation('mixed move', doc => JSON.parse(editStore.resolvePreviewItemWriteBatch(
        JSON.stringify(doc), [{ kind: 'overlay', itemId: 'overlay-1', patch: { transform: { x: 40, y: 50 } } }]
    ).candidateText), { captions: { before: f.captions, after: updateCaptionCuePositionsSource(
        f.captions, [{ captionId: 'c1', value: { anchor: 'mc', position: { y: 0.6 } } }]
    ) } });
    const movedEdit = await fs.readFile(f.location.editUri, 'utf8');
    const movedCaptions = await fs.readFile(f.location.captionsUri, 'utf8');
    const externalCaptions = updateCaptionTextSource(movedCaptions, 'c2', 'externally changed');
    await fs.writeFile(f.location.captionsUri, externalCaptions);
    const executions = [];
    f.history.onDidExecute(event => executions.push(event));

    const results = [];
    for (let i = 0; i < 3; i++) results.push(await f.history.undo().then(() => 'written', () => 'rejected'));

    assert.equal(await fs.readFile(f.location.editUri, 'utf8'), movedEdit);
    assert.equal(await fs.readFile(f.location.captionsUri, 'utf8'), externalCaptions);
    assert.deepEqual(results, ['rejected', 'rejected', 'rejected']);
    assert.equal(executions[1].skipped, true);
});

test('edit-only Redo leaves a later edit untouched', async t => {
    const f = await snapshotFixture(t);
    await f.rename();
    await f.history.undo();
    const externalEdit = JSON.stringify({ ...JSON.parse(f.edit), externallyChanged: true });
    await fs.writeFile(f.location.editUri, externalEdit);

    const result = await f.history.redo().then(() => 'written', () => 'rejected');
    assert.equal(await fs.readFile(f.location.editUri, 'utf8'), externalEdit);
    assert.equal(result, 'rejected');
});
