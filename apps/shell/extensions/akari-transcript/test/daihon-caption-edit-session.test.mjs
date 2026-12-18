import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectFileHash, writeProjectFilesGuarded } from '@akari-video/edit-store/lib/write-gate';
import { AkariAnnotationsServiceImpl } from '../../akari-annotations/lib/node/akari-annotations-service.js';
import { AkariEditHistoryService } from '../../akari-annotations/lib/browser/akari-edit-history-service.js';
import * as snapshots from '../../akari-annotations/lib/browser/caption-snapshot-write.js';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const { LiveCaptionEdit } = require('../../akari-preview/lib/common/live-caption-edit.js');
const { DaihonCaptionEditSession, seedDaihonCaptionEdit } = require('../lib/common/daihon-caption-edit-session.js');
const { decideDaihonCaptionEdit } = require('../lib/common/daihon-caption-edit-queue.js');
const { nextCaptionNotices } = require('../lib/common/caption-notice-state.js');
const { t: transcriptText } = require('../lib/browser/transcript-text.js');

test('選択中に打った種の 1 文字を 150ms で保存し、IME 開始は種にしない', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const writes = [];
    const live = new LiveCaptionEdit('元', async value => { writes.push(value); });
    seedDaihonCaptionEdit(live, 'S元', false);
    t.mock.timers.tick(149);
    assert.deepEqual(writes, []);
    t.mock.timers.tick(1);
    await Promise.resolve();
    assert.deepEqual(writes, ['S元']);
    seedDaihonCaptionEdit(live, 'Process元', true);
    t.mock.timers.tick(500);
    assert.deepEqual(writes, ['S元']);
});

test('閉じた欄の遅い input は無視し、同じ行の次の編集は途中保存できる', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const writes = [];
    const old = new DaihonCaptionEditSession();
    const first = new LiveCaptionEdit('元', async value => { writes.push(value); });
    if (old.isEditing) first.input('一元');
    t.mock.timers.tick(150);
    await Promise.resolve();
    assert.equal(old.beginClose(), true);
    old.finish();
    if (old.isEditing) first.input('取り消した文字');
    t.mock.timers.tick(500);
    assert.deepEqual(writes, ['一元']);
    const next = new DaihonCaptionEditSession();
    const second = new LiveCaptionEdit('一元', async value => { writes.push(value); });
    if (next.isEditing) second.input('二一元');
    t.mock.timers.tick(150);
    await Promise.resolve();
    assert.deepEqual(writes, ['一元', '二一元']);
});

let splitHistory;

function historyMethods() {
    const text = readFileSync(new URL('../src/browser/daihon/akari-daihon-widget.ts', import.meta.url), 'utf8');
    const start = text.indexOf('    protected finishEdit(');
    const end = text.indexOf('    protected replaceRenderedRow(', start);
    assert.ok(start >= 0 && end > start);
    const history = text.slice(text.indexOf('    protected async withHistory('),
        text.indexOf('    protected async readCutMotionSnapshots('));
    const compiled = ts.transpileModule(`class Harness { ${text.slice(start, end)} ${history} }`,
        { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    return new Function('decideDaihonCaptionEdit', 't', 'writeCaptionSnapshot', 'daihonHistoryService',
        `${compiled}\nreturn Harness;`)(decideDaihonCaptionEdit, transcriptText, snapshots.writeCaptionSnapshot,
        () => splitHistory).prototype;
}

test('見放した保存が後から返しても通知の副作用を出さない', async () => {
    const text = readFileSync(new URL('../src/browser/daihon/akari-daihon-widget.ts', import.meta.url), 'utf8');
    const start = text.indexOf('    protected async setCaptionFieldsWithNotice(');
    const end = text.indexOf('    @inject(AkariEditHistoryService)', start);
    assert.ok(start >= 0 && end > start);
    const history = text.slice(text.indexOf('    protected async withHistory('),
        text.indexOf('    protected async readCutMotionSnapshots('));
    const compiled = ts.transpileModule(`class Harness { ${text.slice(start, end)} ${history} }`,
        { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const Harness = new Function('nextCaptionNotices', `${compiled}\nreturn Harness;`)(nextCaptionNotices);
    const widget = new Harness();
    const messages = [];
    widget.annotationsService = { setCaptionFields: async () => ({ notices: ['文字範囲が外れました'] }) };
    widget.messages = { info: message => messages.push(message) };
    await widget.setCaptionFieldsWithNotice({}, () => false);
    assert.deepEqual(messages, []);
    assert.equal(widget.lastCaptionRunNotice, undefined);
    await widget.setCaptionFieldsWithNotice({}, () => true);
    assert.deepEqual(messages, ['文字範囲が外れました']);
});

for (const cancel of [false, true]) {
    test(`${cancel ? '取消' : '確定'}の直後に入力欄を外し、古い blur は二度目の保存をしない`, async () => {
        const { finishEdit } = historyMethods();
        let source = '元';
        let editorPresent = true;
        let writes = 0;
        let notices = 0;
        let histories = 0;
        let redraws = 0;
        let releaseFirst;
        let firstCall = true;
        const pending = [];
        const row = { id: 'c', text: '元' };
        const input = { value: 'S元' };
        const state = { id: 'c', original: '元', input, cancelled: cancel,
            lifecycle: new DaihonCaptionEditSession(),
            session: { close() {} } };
        const uri = { toString: () => 'file:///captions.json' };
        const widget = { editing: state, rows: [row], captionsUri: uri, rootUri: uri, editUri: uri,
            captionEditQueue: { write(id, value, operation, visible, afterWrite, beforeWrite) {
                pending.push(async attempt => {
                    await beforeWrite?.();
                    await operation(attempt);
                    if (!attempt.abandoned) await afterWrite?.();
                });
                return Promise.resolve();
            }, after(operation) { return operation(); }, get() { return undefined; },
            revisionFor() { return 1; }, clearSavedOverride() { return false; } },
            reloadQueue: { resume() {} }, async requestReload() { return true; },
            elements: new Map([['c', { root: { contains: candidate => candidate === input && editorPresent } }]]),
            annotationsService: { async writeEditSnapshot() { source = '元'; writes++; } },
            async readText() { return source; }, async reload() {},
            async setCaptionFieldsWithNotice({ text }, shouldNotify) {
                if (!cancel && firstCall) {
                    firstCall = false;
                    await new Promise(resolve => { releaseFirst = resolve; });
                }
                source = text; writes++;
                if (shouldNotify()) notices++;
                return { captionSnapshot: { before: '元', after: text } };
            },
            historyService: { push() { histories++; } },
            replaceRenderedRow() { editorPresent = false; redraws++; },
            restoreRowsFocusAfterEdit() {}, notify() {}, notifyError() {}, errorMessage: String };
        finishEdit.call(widget, state);
        assert.equal(editorPresent, false);
        assert.equal(widget.editing, undefined);
        assert.equal(row.text, cancel ? '元' : 'S元');
        assert.equal(state.lifecycle.isEditing, false);
        assert.equal(pending.length, 1);
        finishEdit.call(widget, state);
        assert.equal(pending.length, 1);
        assert.equal(redraws, 1);
        if (!cancel) {
            await pending[0]({ abandoned: true });
            assert.equal(writes, 0);
            const attempt = { abandoned: false };
            const stale = pending[0](attempt);
            await new Promise(resolve => setImmediate(resolve));
            attempt.abandoned = true;
            releaseFirst();
            await stale;
            assert.equal(histories, 0);
            assert.equal(notices, 0);
        }
        await pending[0]({ abandoned: false });
        assert.equal(source, cancel ? '元' : 'S元');
        assert.equal(writes, cancel ? 0 : 2);
        assert.equal(histories, cancel ? 0 : 1);
        assert.equal(notices, cancel ? 0 : 1);
    });
}

test('再読込が失敗しても確定した行の上書きを外さない', async () => {
    const { finishEdit } = historyMethods();
    const row = { id: 'c', text: '元' };
    const state = { id: 'c', original: '元', input: { value: '新' }, cancelled: false,
        lifecycle: new DaihonCaptionEditSession(),
        session: { close() {} } };
    const uri = { toString: () => 'file:///captions.json' };
    let clears = 0;
    const widget = { editing: state, rows: [row], captionsUri: uri, rootUri: uri, editUri: uri,
        captionEditQueue: { write() { return Promise.resolve(); }, revisionFor() { return 1; },
            clearSavedOverride() { clears++; return true; } },
        async requestReload() { return false; },
        replaceRenderedRow() {}, restoreRowsFocusAfterEdit() {}, notify() {}, notifyError() {} };
    finishEdit.call(widget, state);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(row.text, '新');
    assert.equal(clears, 0);
});

async function editingFixture(t, original) {
    const directory = await fs.mkdtemp(join(tmpdir(), 'daihon-caption-history-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const path = join(directory, 'captions.json');
    const edit = join(directory, 'edit.json');
    await fs.writeFile(path, original);
    await fs.writeFile(edit, '{"version":2,"tracks":[]}\n');
    const methods = historyMethods();
    const history = new AkariEditHistoryService();
    splitHistory = history;
    const service = new AkariAnnotationsServiceImpl();
    const captionsUri = pathToFileURL(path);
    const rootUri = pathToFileURL(directory);
    const editUri = pathToFileURL(edit);
    const request = { captionsUri: captionsUri.toString(), projectRootUri: rootUri.toString(), captionId: 'c-0001' };
    const widget = Object.assign(Object.create(methods), {
        annotationsService: service, captionsUri, rootUri, editUri, historyService: history,
        readText: uri => fs.readFile(uri, 'utf8'),
        setCaptionFieldsWithNotice: options => service.setCaptionFields(options),
        captionEditQueue: {
            read: operation => operation(),
            write(_id, _text, operation, _visible, afterWrite, beforeWrite) {
                return this.saved = Promise.resolve().then(beforeWrite)
                    .then(() => operation({ abandoned: false })).then(afterWrite);
            },
            revisionFor: () => 1, clearSavedOverride: () => false
        },
        async reload() {}, async requestReload() { return true; },
        replaceRenderedRow() {}, restoreRowsFocusAfterEdit() {}, notify() {}, notifyError() {}
    });
    return { directory, service, request, widget, history, read: () => widget.readText(captionsUri) };
}

test('分割と文字変更を Undo 2 回、Redo 2 回で元のバイト列まで復元できる', async t => {
    const original = '{\n  "captions": [\n    { "id": "c-0001", "start": 0, "end": 2, "text": "猫犬", "edited": false, "words": [{"text":"猫","start":0,"end":1},{"text":"犬","start":1,"end":2}] }\n  ]\n}\n';
    const { service, request, widget, history, read } = await editingFixture(t, original);
    await widget.withHistory('split', () => service.splitCaption({ ...request, wordIndex: 1, newCaptionId: 'c-0002' }));
    const split = await read();
    assert.equal(JSON.parse(split).captions.length, 2);
    widget.rows = [{ id: 'c-0001', text: '猫' }];
    widget.editing = { id: 'c-0001', original: '猫', input: { value: '鳥' },
        lifecycle: new DaihonCaptionEditSession() };
    widget.finishEdit(widget.editing);
    await widget.captionEditQueue.saved;
    const edited = await read();
    assert.equal(JSON.parse(edited).captions[0].text, '鳥');

    await history.undo();
    const undoText = await read();
    await history.undo();
    assert.equal(await read(), original);
    assert.equal(undoText, split);
    await history.redo();
    assert.equal(await read(), split);
    await history.redo();
    assert.equal(await read(), edited);
});

const emphasisSource = `{
  "captions": [
    { "id": "c-0001", "start": 0, "end": 2, "text": "猫犬", "edited": false, "words": [{"text":"猫","start":0,"end":1},{"text":"犬","start":1,"end":2}] },
    { "id": "c-0002", "start": 3, "end": 4, "text": "牛" }
  ],
  "emphasis_words": [
    {"id":"e1", "t_start":0, "t_end":1, "word":"猫", "style_preset":"neon"},
    {"id":"e2", "t_start":3, "t_end":4, "word":"牛", "style_preset":"neon"}
  ]
}
`;

for (const cancel of [true, false]) {
    for (const external of [false, true]) {
        test(`${cancel ? 'Esc' : 'Undo'} で消えた強調語を復元する${external ? ' (外部保存あり)' : ''}`, async t => {
            const f = await editingFixture(t, emphasisSource);
            f.widget.rows = [{ id: 'c-0001', text: '猫犬' }];
            const draft = await f.service.setCaptionFields({ ...f.request, text: '犬', draft: true, captionSnapshot: true });
            const draftSource = await f.read();
            assert.deepEqual(JSON.parse(draftSource).emphasis_words.map(item => item.id), ['e2']);
            const state = { id: 'c-0001', original: '猫犬', input: { value: '犬' }, cancelled: cancel,
                captionSnapshot: draft.captionSnapshot,
                lifecycle: new DaihonCaptionEditSession() };
            const externalSave = async () => {
                const current = await f.read();
                const next = current.replace('"text": "牛"', '"text": "馬"').replace('"word":"牛"', '"word":"馬"');
                await writeProjectFilesGuarded(f.directory, { 'captions.json': next },
                    { expectedHashes: { 'captions.json': projectFileHash(current) } });
            };
            if (external) await externalSave();
            f.widget.editing = state;
            f.widget.finishEdit(state);
            await f.widget.captionEditQueue.saved;
            if (!cancel) {
                if (external) {
                    const current = await f.read();
                    const next = current.replace('"style_preset":"neon"', '"style_preset":"glitch"');
                    await writeProjectFilesGuarded(f.directory, { 'captions.json': next },
                        { expectedHashes: { 'captions.json': projectFileHash(current) } });
                }
                await f.history.undo();
            }

            const restored = await f.read();
            assert.deepEqual(JSON.parse(restored).emphasis_words.map(item => [item.id, item.word]),
                [['e1', '猫'], ['e2', external ? '馬' : '牛']]);
            assert.equal(JSON.parse(restored).captions[1].text, external ? '馬' : '牛');
            if (external && !cancel) assert.equal(JSON.parse(restored).emphasis_words[1].style_preset, 'glitch');
            if (!external) assert.equal(restored, emphasisSource);
        });
    }
}
