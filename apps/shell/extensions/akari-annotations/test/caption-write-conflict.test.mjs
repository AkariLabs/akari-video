import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { promisify } from 'node:util';
import { projectFileHash, writeProjectFilesGuarded } from '@akari-video/edit-store/lib/write-gate';
import { AkariAnnotationsServiceImpl } from '../lib/node/akari-annotations-service.js';

const run = promisify(execFile);
const gatePath = createRequire(import.meta.url).resolve('@akari-video/edit-store/lib/write-gate');

async function fixture(t) {
    const root = await fs.mkdtemp(join(tmpdir(), 'caption-write-conflict-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const path = join(root, 'captions.json');
    const original = JSON.stringify({ captions: [
        { id: 'c-0001', start: 0, end: 1, text: 'A', edited: false },
        { id: 'c-0002', start: 1, end: 2, text: 'B', edited: false }
    ] });
    await fs.writeFile(path, original);
    const service = new AkariAnnotationsServiceImpl();
    const request = { captionsUri: pathToFileURL(path).toString(),
        projectRootUri: pathToFileURL(root).toString(), captionId: 'c-0001', text: 'app' };
    const external = async (index, patch, sameProcess = false) => {
        const document = JSON.parse(original);
        Object.assign(document.captions[index], patch);
        const next = JSON.stringify(document);
        const expectedHash = projectFileHash(original);
        if (sameProcess) {
            await writeProjectFilesGuarded(root, { 'captions.json': next },
                { expectedHashes: { 'captions.json': expectedHash } });
        } else {
            await run(process.execPath, ['-e', `
                const [gate, root, next, hash] = process.argv.slice(1);
                require(gate).writeProjectFilesGuarded(root, { 'captions.json': next },
                    { expectedHashes: { 'captions.json': hash } }).catch(error => {
                        console.error(error);
                        process.exitCode = 1;
                    });
            `, gatePath, root, next, expectedHash]);
        }
        return next;
    };
    const read = fs.readFile.bind(fs);
    const appWithInterveningWrite = async (write, app = () => service.setCaptionFields(request)) => {
        let intercepted = false;
        t.mock.method(fs, 'readFile', async (file, options) => {
            const result = await read(file, options);
            if (file === path && !intercepted) {
                intercepted = true;
                await write();
            }
            return result;
        });
        return app();
    };
    const saved = () => read(path, 'utf8');
    const texts = async () => JSON.parse(await saved()).captions.map(row => row.text);
    return { root, path, original, service, request, external, appWithInterveningWrite, saved, texts };
}

test('アプリの読み取り後に確定した別の字幕を保つ', async t => {
    const f = await fixture(t);
    await f.appWithInterveningWrite(() => f.external(1, { text: 'web' }));
    assert.deepEqual(await f.texts(), ['app', 'web']);
});

test('共有書き込みのハッシュ照合後から rename までアプリは割り込まない', async t => {
    const f = await fixture(t);
    const reachedRename = Promise.withResolvers();
    const releaseRename = Promise.withResolvers();
    const rename = fs.rename.bind(fs);
    let intercepted = false;
    t.mock.method(fs, 'rename', async (source, target) => {
        if (target === f.path && !intercepted) {
            intercepted = true;
            reachedRename.resolve();
            await releaseRename.promise;
        }
        return rename(source, target);
    });
    const external = f.external(1, { text: 'web' }, true);
    await Promise.race([reachedRename.promise, external]);
    const app = f.service.setCaptionFields(f.request);
    try {
        await Promise.race([app, delay(250)]);
    } finally {
        releaseRename.resolve();
        await Promise.all([external, app]);
    }
    assert.deepEqual(await f.texts(), ['app', 'web']);
});

test('同じ字幕の同じ項目はエラーになり相手の保存をバイト単位で保つ', async t => {
    const f = await fixture(t);
    let externalSource;
    await assert.rejects(f.appWithInterveningWrite(async () => {
        externalSource = await f.external(0, { text: 'web' });
    }), { code: 'AKARI_WRITE_CONFLICT' });
    assert.equal(await f.saved(), externalSource);
});

test('同じ行でも別の項目ならドラフトと他の書き手の変更を保つ', async t => {
    const f = await fixture(t);
    await f.appWithInterveningWrite(() => f.external(0, { speaker: 'web' }),
        () => f.service.setCaptionFields({ ...f.request, draft: true }));
    const saved = JSON.parse(await f.saved());
    assert.equal(saved.captions[0].text, 'app');
    assert.equal(saved.captions[0].speaker, 'web');
});

test('保存前に消えた対象行を復活させない', async t => {
    const f = await fixture(t);
    const remaining = JSON.parse(f.original);
    remaining.captions.shift();
    const afterRemoval = JSON.stringify(remaining);
    await assert.rejects(f.appWithInterveningWrite(() => writeProjectFilesGuarded(f.root,
        { 'captions.json': afterRemoval }, { expectedHashes: { 'captions.json': projectFileHash(f.original) } })),
    { code: 'AKARI_WRITE_CONFLICT' });
    assert.equal(await f.saved(), afterRemoval);
});

test('字幕だけの差分付きスナップショットは別の行の保存を保つ', async t => {
    const f = await fixture(t);
    const next = JSON.parse(f.original);
    next.captions[0].text = 'app';
    await f.external(1, { text: 'web' });
    const result = await f.service.writeEditSnapshot({
        editUri: pathToFileURL(join(f.root, 'edit.json')).toString(),
        projectRootUri: f.request.projectRootUri, captionsUri: f.request.captionsUri,
        captionsBaseSource: f.original, captionsSource: JSON.stringify(next)
    });
    assert.equal(result.conflict, undefined);
    assert.deepEqual(await f.texts(), ['app', 'web']);
});

test('字幕が競合した同時保存では edit.json も書き換えない', async t => {
    const f = await fixture(t);
    const edit = join(f.root, 'edit.json');
    const editBefore = '{"version":2}';
    await fs.writeFile(edit, editBefore);
    const external = await f.external(0, { text: 'web' });
    const result = await f.service.writeEditSnapshot({
        editUri: pathToFileURL(edit).toString(), projectRootUri: f.request.projectRootUri,
        captionsUri: f.request.captionsUri, captionsSource: '{"captions":[]}',
        editSource: '{"version":2,"tracks":[]}',
        expectedHashes: { captions: projectFileHash(f.original), edit: projectFileHash(editBefore) }
    });
    assert.equal(result.conflict, true);
    assert.equal(await f.saved(), external);
    assert.equal(await fs.readFile(edit, 'utf8'), editBefore);
});

test('共有ロックの待ち時間に上限があり、失敗後も次の保存を処理できる', { timeout: 8000 }, async t => {
    const f = await fixture(t);
    const lock = join(f.root, '.akari', 'write.lock');
    await fs.mkdir(join(f.root, '.akari'));
    await fs.writeFile(lock, JSON.stringify({
        pid: process.pid, host: hostname(), created_at: new Date().toISOString(), nonce: 'held-by-other-writer'
    }));
    await assert.rejects(f.service.setCaptionFields(f.request), /書き込みの待ち時間/u);
    assert.equal(await f.saved(), f.original);
    await fs.unlink(lock);
    await f.service.setCaptionFields(f.request);
    assert.deepEqual(await f.texts(), ['app', 'B']);
});

test('当て直しは他の行、ファイルの改行、1 行 1 字幕の書式を保つ', async t => {
    const f = await fixture(t);
    const base = '\uFEFF{\r\n  "captions": [\r\n    { "id": "c-0001", "text": "A" },\r\n    {"id":"c-0002","text":"B"}\r\n  ],\r\n  "note": { "by": "user" }\r\n}\r\n';
    const latest = base.replace('"B"', '"web"');
    await fs.writeFile(f.path, latest);
    const result = await f.service.writeEditSnapshot({
        editUri: pathToFileURL(join(f.root, 'edit.json')).toString(),
        projectRootUri: f.request.projectRootUri, captionsUri: f.request.captionsUri,
        captionsBaseSource: base, captionsSource: base.replace('"A"', '"app"')
    });
    assert.equal(result.conflict, undefined);
    assert.equal(await f.saved(), latest.replace('"A"', '"app"'));
});

test('同じ強調語の変更は組み合わせず、外部の保存を保つ', async t => {
    const f = await fixture(t);
    const emphasis = { id: 'w1', word: 'A', t_start: 1, t_end: 3 };
    const source = value => JSON.stringify({ ...JSON.parse(f.original), emphasis_words: [value] });
    const base = source(emphasis);
    const latest = source({ ...emphasis, t_end: 1.5 });
    await fs.writeFile(f.path, latest);
    const result = await f.service.writeEditSnapshot({
        editUri: pathToFileURL(join(f.root, 'edit.json')).toString(),
        projectRootUri: f.request.projectRootUri, captionsUri: f.request.captionsUri,
        captionsBaseSource: base, captionsSource: source({ ...emphasis, t_start: 2 })
    });
    assert.equal(result.conflict, true);
    assert.equal(await f.saved(), latest);
});
