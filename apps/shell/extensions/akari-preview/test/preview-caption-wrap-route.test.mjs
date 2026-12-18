import { setLanguage } from '@akari-video/i18n';
import { after } from 'node:test';
setLanguage('ja');
after(() => setLanguage(undefined));
import assert from 'node:assert/strict';
import { readFileSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectFileHash, writeProjectFilesGuarded } from '@akari-video/edit-store/lib/write-gate';
import { AkariEditHistoryService } from '../../akari-annotations/lib/browser/akari-edit-history-service.js';
import { AkariAnnotationsServiceImpl } from '../../akari-annotations/lib/node/akari-annotations-service.js';
import test from 'node:test';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { persistCaptionPlateTransform } from '../lib/common/caption-plate-handles.js';
import * as captions from '../lib/common/caption-zone-write.js';
import { duplicatePreviewCaptionSource } from '../lib/common/preview-duplicate-fallback.js';

const compiled = readFileSync(new URL('../lib/browser/akari-preview-open-handler.js', import.meta.url), 'utf8');
const require = createRequire(import.meta.url);
const start = compiled.indexOf('    async persistPreviewCaptionSnapshot(');
const end = compiled.indexOf('    async persistCaptionGroupZoneForWidget(', start);
assert.ok(start >= 0 && end > start);
const Host = vm.runInNewContext('(class {' + compiled.slice(start, end) + '})', {
  i18n_1: require('@akari-video/i18n'),
  preview_text_1: require('../lib/common/preview-text.js'),
  caption_plate_handles_1: { persistCaptionPlateTransform },
  preview_duplicate_fallback_1: { duplicatePreviewCaptionSource },
  preview_host_values_1: require('../lib/browser/preview-host-values.js'),
  edit_store_1: require('@akari-video/edit-store'),
  caption_zone_write_1: captions
});

async function captionTextSession(t, fields = {}) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'preview-caption-text-session-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'captions.json');
  const before = JSON.stringify({ captions: [
    { id: 'c-0001', start: 0, end: 1, text: '東京', edited: false, ...fields }
  ] }, null, 2) + '\n';
  await fs.writeFile(path, before);
  const read = () => fs.readFile(path, 'utf8');
  const service = new AkariAnnotationsServiceImpl();
  const host = new Host();
  const history = [];
  host.readText = read;
  host.commandRegistry = { executeCommand: async (id, editUri, request) => {
    assert.equal(id, 'akari.annotations.writePreviewCaptionSnapshot');
    return service.writeEditSnapshot({ ...request, editUri, projectRootUri: pathToFileURL(directory).toString() });
  } };
  host.captionTextSessions = new Map();
  host.markRecentWrite = () => {};
  host.refreshCaptionsAfterHistoryWrite = () => {};
  host.queueCaptionsUpdate = () => {};
  host.notifyCaptionWrite = (_widget, _uri, before, after) => history.push({ before, after });
  host.previewService = { lintEditCandidate: async () => ({ pass: true }) };
  let response;
  const widget = { akariPreviewEditUri: pathToFileURL(join(directory, 'edit.json')),
    akariPreviewCaptionsUri: pathToFileURL(path), sendMessage: value => { response = value; } };
  const write = async (patch, phase) => {
    await host.handleCaptionWrite(widget, { requestId: 'write', captionId: 'c-0001', patch, phase });
    return response;
  };
  const save = async (patch, phase) => {
    const result = await write(patch, phase);
    assert.equal(result.ok, true, result.error);
  };
  const bold = { kind: 'style', from: 2, to: 3, style: { font_weight: 900 } };
  const draftText = { before: '東京', current: '東京駅' };
  const cue = async () => JSON.parse(await read()).captions[0];
  return { directory, before, read, host, history, cue, write, save, bold, draftText };
}

test('preview text draft, run formatting and more typing commit as one history entry', async t => {
  const f = await captionTextSession(t);
  await f.save({ text: '東京駅' }, 'draft');
  await f.save({ run: f.bold, draftText: f.draftText }, 'draft');
  await f.save({ run: { ...f.bold, style: { color: '#ff0000', scale: 1.2 } }, draftText: f.draftText }, 'draft');
  await f.save({ text: '東京駅です' }, 'draft');
  await f.save({ text: '東京駅です' }, 'commit');

  assert.equal((await f.cue()).text, '東京駅です');
  assert.deepEqual((await f.cue()).runs, [{ from: 2, to: 3,
    style: { font_weight: 900, color: '#ff0000', scale: 1.2 } }]);
  assert.deepEqual(f.history, [{ before: f.before, after: await f.read() }]);
});

test('preview Esc restores the bytes before typing and formatting, including before the draft timer fires', async t => {
  const f = await captionTextSession(t);
  await f.save({ run: f.bold, draftText: f.draftText }, 'draft');
  assert.equal((await f.cue()).text, '東京駅');
  assert.deepEqual((await f.cue()).runs, [{ from: 2, to: 3, style: { font_weight: 900 } }]);
  await f.save({ text: '東京' }, 'cancel');
  assert.equal(await f.read(), f.before);
  assert.deepEqual(f.history, []);
});

test('returning to the original text restores original runs and replays explicit styling', async t => {
  const color = { from: 2, to: 3, style: { color: '#ff0000' } };
  const f = await captionTextSession(t, { text: '東京駅', runs: [color] });
  const bold = { ...f.bold, from: 0, to: 2 };
  await f.save({ run: bold, draftText: { before: '東京駅', current: '東京駅' } }, 'draft');
  await f.save({ text: '東京' }, 'draft');
  assert.equal((await f.cue()).runs.some(run => run.style.color), false);
  await f.save({ text: '東京駅' }, 'draft');
  await f.save({ text: '東京駅' }, 'commit');

  assert.equal((await f.cue()).text, '東京駅');
  assert.deepEqual((await f.cue()).runs, [color, { from: 0, to: 2, style: { font_weight: 900 } }]);
  assert.deepEqual(f.history, [{ before: f.before, after: await f.read() }]);
});

test('range styling a display override keeps both the original and displayed text', async t => {
  const f = await captionTextSession(t, { text: 'raw', display_text: '最高',
    runs: [{ from: 1, to: 2, style: { color: '#ff0000' } }] });
  const bold = { ...f.bold, from: 0, to: 1 };
  const draftText = { before: '最高', beforeRaw: 'raw', current: '最高' };
  await f.save({ run: bold, draftText }, 'draft');
  await f.save({ text: '最高' }, 'commit');

  const cue = await f.cue();
  assert.equal(cue.text, 'raw');
  assert.equal(cue.display_text, '最高');
  assert.deepEqual(cue.runs.map(run => run.style), [{ color: '#ff0000' }, { font_weight: 900 }]);
  assert.deepEqual(f.history, [{ before: f.before, after: await f.read() }]);
  const committed = await f.read();
  const changed = await f.write({ text: '最高です' }, 'draft');
  assert.equal(changed.ok, false);
  assert.equal(await f.read(), committed);

  const external = committed.replace('最高', '最良');
  await writeProjectFilesGuarded(f.directory, { 'captions.json': external },
    { expectedHashes: { 'captions.json': projectFileHash(committed) } });
  const stale = await f.write({ run: bold, draftText }, 'draft');
  assert.equal(stale.ok, false);
  assert.equal(await f.read(), external);
});

for (const blockRollback of [false, true]) {
  test(`failed finalization restores a saved range or keeps its Undo (rollback blocked=${blockRollback})`, async t => {
    const f = await captionTextSession(t);
    const run = { ...f.bold, from: 0, to: 2 };
    await f.save({ run, draftText: { before: '東京', current: '東京' } }, 'draft');
    const styled = await f.read();
    assert.equal((await f.cue()).runs[0].style.font_weight, 900);
    let attemptedRollback = false;
    const save = f.host.commandRegistry.executeCommand;
    f.host.commandRegistry.executeCommand = async (id, uri, request) => {
      if (!request.captionDraft) throw new Error('commit lock timeout');
      attemptedRollback = true;
      if (blockRollback) throw new Error('rollback lock timeout');
      return save(id, uri, request);
    };

    const result = await f.write({ text: '東京' }, 'commit');
    assert.equal(result.ok, false);
    assert.match(result.error, /commit lock timeout/);
    assert.equal(attemptedRollback, true);
    if (blockRollback) {
      assert.match(result.error, /rollback lock timeout/);
      assert.equal(await f.read(), styled);
      assert.deepEqual(f.history, [{ before: f.before, after: styled }]);
      const history = new AkariEditHistoryService();
      history.pushPreviewCaptionWrite({ ...f.history[0], label: 'caption',
        captionsUri: pathToFileURL(join(f.directory, 'captions.json')).toString() }, {
        read: f.read,
        write: (change, next) => writeProjectFilesGuarded(f.directory, { 'captions.json': next },
          { expectedHashes: { 'captions.json': projectFileHash(change.after) } })
      });
      await history.undo();
    } else {
      assert.deepEqual(f.history, []);
    }
    assert.equal(await f.read(), f.before);
  });
}

test('the first range style write rejects text changed since the preview editor opened', async t => {
  const f = await captionTextSession(t);
  const externalSource = f.before.replace('東京', '大阪');
  await writeProjectFilesGuarded(f.directory, { 'captions.json': externalSource },
    { expectedHashes: { 'captions.json': projectFileHash(f.before) } });
  const bold = { ...f.bold, from: 0, to: 2 };
  const rejected = await f.write({ run: bold, draftText: { before: '東京', current: '東京' } }, 'draft');
  assert.equal(rejected.ok, false);
  assert.equal(await f.read(), externalSource);
  assert.deepEqual(f.history, []);
});

test('preview commit detects another writer’s runs and a reopened edit starts from the saved file', async t => {
  const f = await captionTextSession(t);
  await f.save({ text: '東京駅' }, 'draft');
  const current = await f.read();
  const external = { from: 0, to: 2, style: { color: '#00ff00' } };
  const next = JSON.parse(current);
  next.captions[0].runs = [external];
  const externalSource = JSON.stringify(next, null, 2) + '\n';
  await writeProjectFilesGuarded(f.directory, { 'captions.json': externalSource },
    { expectedHashes: { 'captions.json': projectFileHash(current) } });

  const rejected = await f.write({ text: '東京駅前' }, 'commit');
  assert.equal(rejected.ok, false);
  assert.equal(await f.read(), externalSource);
  assert.deepEqual(f.history, []);

  await f.save({ text: '東京駅です' }, 'commit');
  assert.deepEqual((await f.cue()).runs, [external]);
  assert.deepEqual(f.history, [{ before: externalSource, after: await f.read() }]);
});

test('caption edge width reaches the undo command and refreshes preview after success', async () => {
  const host = new Host();
  const commands = [], refreshes = [], responses = [];
  host.commandRegistry = { getCommand: () => ({}),
    executeCommand: async (...args) => { commands.push(args); return true; } };
  host.refreshCaptionsAfterHistoryWrite = uri => refreshes.push(uri);
  const widget = { akariPreviewCaptionsUri: { toString: () => 'file:///project/captions.json' },
    akariPreviewEditUri: { toString: () => 'file:///project/edit.json' },
    sendMessage: response => responses.push(response) };
  await host.handleCaptionWrite(widget, { requestId: 'r1', captionId: 'c-0001',
    patch: { plateTransform: { captionIds: ['c-0001'], wrapWidthPct: 32,
      cuePosition: { captionId: 'c-0001', value: { anchor: 'tl', position: { x: .2, y: .3 } } } } } });
  assert.deepEqual(JSON.parse(JSON.stringify(commands[0])), ['akari.annotations.commitPreviewTransform',
    'file:///project/edit.json', { kind: 'caption-wrap', captionId: 'c-0001',
      wrapWidthPct: 32, anchor: 'tl', position: { x: .2, y: .3 } }]);
  assert.deepEqual(refreshes, ['file:///project/captions.json']);
  assert.deepEqual(JSON.parse(JSON.stringify(responses)), [{ type: 'akari-preview-caption-write-response', requestId: 'r1', ok: true }]);
});

test('caption edge writes linted width and placement with the timeline closed', async () => {
  const source = JSON.stringify({ captions: [{ id: 'c-0001', text: '長い文字列' }] });
  const host = new Host();
  const writes = [], linted = [], refreshed = [], responses = [], history = [];
  host.readText = async () => source;
  host.commandRegistry = { getCommand: () => ({}), executeCommand: async (id, _editUri, request) => {
    if (id !== 'akari.annotations.writePreviewCaptionSnapshot') return false;
    assert.equal(linted.length, 1, 'edit-lint must finish before the shared write');
    writes.push(request.captionsSource);
    assert.equal(request.captionsBaseSource, source);
    return { captionSnapshot: { before: request.captionsBaseSource, after: request.captionsSource } };
  } };
  host.previewService = { lintEditCandidate: async request => { linted.push(request); return { pass: true }; } };
  host.markRecentWrite = () => {};
  host.notifyCaptionWrite = (...args) => history.push(args);
  host.refreshCaptionsAfterHistoryWrite = uri => refreshed.push(uri);
  const widget = { akariPreviewCaptionsUri: { toString: () => 'file:///project/captions.json' },
    akariPreviewEditUri: { toString: () => 'file:///project/edit.json' },
    sendMessage: response => responses.push(response) };
  await host.handleCaptionWrite(widget, { requestId: 'closed', captionId: 'c-0001',
    patch: { plateTransform: { captionIds: ['c-0001'], wrapWidthPct: 21.56,
      cuePosition: { captionId: 'c-0001', value: { anchor: 'tl', position: { x: .2844, y: .6481 } } } } } });
  assert.equal(linted.length, 1, JSON.stringify(responses));
  assert.equal(linted[0].editUri, 'file:///project/captions.json');
  assert.equal(writes.length, 1);
  assert.equal(linted[0].candidateText, writes[0]);
  assert.deepEqual(JSON.parse(writes[0]).captions[0].text_style, {
    wrap_width_pct: 21.56, text_anchor: 'tl', position: { x: .2844, y: .6481 }
  });
  assert.equal(history.length, 1);
  assert.deepEqual(refreshed, ['file:///project/captions.json']);
  assert.equal(responses[0].ok, true);
});

test('caption width does not write a candidate rejected by edit-lint', async () => {
  const host = new Host();
  const writes = [], responses = [];
  host.readText = async () => JSON.stringify({ captions: [{ id: 'c-0001', text: '文字' }] });
  host.commandRegistry = { getCommand: () => undefined, executeCommand: async (...args) => { writes.push(args); } };
  host.previewService = { lintEditCandidate: async () => ({ pass: false, errors: ['invalid caption'] }) };
  await host.handleCaptionWrite({ akariPreviewCaptionsUri: { toString: () => 'file:///project/captions.json' },
    akariPreviewEditUri: { toString: () => 'file:///project/edit.json' },
    sendMessage: response => responses.push(response) },
  { requestId: 'bad', captionId: 'c-0001', patch: { plateTransform: {
    captionIds: ['c-0001'], wrapWidthPct: 25,
    cuePosition: { captionId: 'c-0001', value: { anchor: 'tl', position: { x: .2, y: .7 } } }
  } } });
  assert.equal(writes.length, 0);
  assert.equal(responses[0].ok, false);
  assert.equal(responses[0].error, 'invalid caption');
});

test('Alt drag of placed text duplicates one cue through lint when the timeline is closed', async () => {
  const source = JSON.stringify({ captions: [{ id: 'c-0001', text: '元の文字' }] });
  const host = new Host();
  const writes = [], linted = [], responses = [], refreshed = [];
  host.readText = async () => source;
  host.commandRegistry = { getCommand: () => ({}), executeCommand: async (id, _editUri, request) => {
    if (id !== 'akari.annotations.writePreviewCaptionSnapshot') return false;
    assert.equal(linted.length, 1);
    writes.push(request.captionsSource);
    return { captionSnapshot: { before: request.captionsBaseSource, after: request.captionsSource } };
  } };
  host.previewService = { lintEditCandidate: async candidate => { linted.push(candidate); return { pass: true }; } };
  host.markRecentWrite = () => {};
  host.notifyCaptionWrite = () => {};
  host.refreshCaptionsAfterHistoryWrite = uri => refreshed.push(uri);
  await host.handleCaptionWrite({ akariPreviewCaptionsUri: { toString: () => 'file:///project/captions.json' },
    akariPreviewEditUri: { toString: () => 'file:///project/edit.json' },
    sendMessage: response => responses.push(response) },
  { requestId: 'copy', captionId: 'c-0001', patch: { duplicate: {
    anchor: 'tl', position: { x: .3, y: .7 }
  } } });
  assert.equal(writes.length, 1);
  assert.equal(linted[0].candidateText, writes[0]);
  const cues = JSON.parse(writes[0]).captions;
  assert.equal(cues.length, 2);
  assert.equal(cues[0].id, 'c-0001');
  assert.equal(cues[0].text_style, undefined);
  assert.equal(cues[1].id, 'c-0002');
  assert.deepEqual(cues[1].text_style, { text_anchor: 'tl', position: { x: .3, y: .7 } });
  assert.deepEqual(refreshed, ['file:///project/captions.json']);
  assert.equal(responses[0].ok, true);
});

for (const phase of ['cancel', 'commit']) {
  test(`preview ${phase} keeps another writer's caption B`, async t => {
    const directory = await fs.mkdtemp(join(tmpdir(), 'preview-caption-save-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const path = join(directory, 'captions.json');
    const original = JSON.stringify({ captions: [
      { id: 'c-0001', start: 0, end: 1, text: 'A', edited: false },
      { id: 'c-0002', start: 1, end: 2, text: 'B', edited: false }
    ] });
    await fs.writeFile(path, original);
    const read = () => fs.readFile(path, 'utf8');
    const editUri = pathToFileURL(join(directory, 'edit.json'));
    const rootUri = pathToFileURL(directory);
    const captionsUri = pathToFileURL(path);
    const service = new AkariAnnotationsServiceImpl();
    const responses = [], history = [];
    const host = new Host();
    const saveOther = async () => {
      const current = await read();
      const next = current.replace('"B"', '"web"');
      await writeProjectFilesGuarded(directory, { 'captions.json': next },
        { expectedHashes: { 'captions.json': projectFileHash(current) } });
    };
    host.readText = read;
    host.commandRegistry = { getCommand: () => ({}), executeCommand: async (id, uri, request) => {
      assert.equal(id, 'akari.annotations.writePreviewCaptionSnapshot');
      return service.writeEditSnapshot({ ...request, editUri: uri, projectRootUri: rootUri.toString() });
    } };
    host.captionTextSessions = new Map();
    host.markRecentWrite = () => {};
    host.refreshCaptionsAfterHistoryWrite = () => {};
    host.notifyCaptionWrite = (_widget, _uri, before, after) => history.push({ before, after });
    host.previewService = { lintEditCandidate: async () => {
      if (phase === 'commit') await saveOther();
      return { pass: true };
    } };
    const widget = { akariPreviewEditUri: editUri, akariPreviewCaptionsUri: captionsUri,
      sendMessage: response => responses.push(response) };
    const write = (phase, text) => host.handleCaptionWrite(widget, {
      phase, requestId: phase, captionId: 'c-0001', patch: { text }
    });
    await write('draft', 'draft');
    assert.equal(responses[0].ok, true, responses[0].error);
    assert.equal(JSON.parse(await read()).captions[0].text, 'draft');
    if (phase === 'cancel') await saveOther();
    await write(phase, 'final');
    assert.equal(responses[1].ok, true, responses[1].error);
    assert.deepEqual(JSON.parse(await read()).captions.map(cue => cue.text), [phase === 'cancel' ? 'A' : 'final', 'web']);
    if (phase === 'commit') {
      assert.equal(history.length, 1);
      assert.deepEqual(JSON.parse(history[0].before).captions.map(cue => cue.text), ['A', 'web']);
      assert.equal(history[0].after, await read());
    } else assert.equal(history.length, 0);
  });
}
