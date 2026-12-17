import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, symlink, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  LEDGER_RELATIVE,
  LocalizeLedgerError,
  appendLedgerItem,
  assignExternalPath,
  createLedger,
  findLedgerItem,
  normalizeExternalAssetPath,
  readLedger,
  resolveExternalAssetFile,
  writeLedger,
} from '../src/localize-external/ledger.mjs';

async function scratch(t) {
  const root = await mkdtemp(join(tmpdir(), 'akari-localize-ledger-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('a missing ledger reads as empty and stays absent', async (t) => {
  const root = await scratch(t);
  const state = await readLedger(root);
  assert.equal(state.exists, false);
  assert.deepEqual(state.ledger, createLedger());
});

test('entries are appended once per URL and the file round-trips', async (t) => {
  const root = await scratch(t);
  const { ledger } = await readLedger(root);
  const entry = {
    url: 'https://a.test/logo.png',
    path: 'assets/external/a.test/logo.png',
    sha256: 'ab'.repeat(32),
    bytes: 12,
    content_type: 'image/png',
    fetched_at: '2026-10-22T00:00:00.000Z',
    license: 'unknown',
    note: 'imported',
    origin: 'external-url',
  };
  assert.equal(appendLedgerItem(ledger, entry).added, true);
  assert.equal(appendLedgerItem(ledger, { ...entry, fetched_at: '2026-10-23T00:00:00.000Z' }).added, false);
  assert.equal(ledger.items.length, 1);
  await writeLedger(root, ledger);
  const text = await readFile(join(root, ...LEDGER_RELATIVE.split('/')), 'utf8');
  assert.ok(text.endsWith('\n'));
  const reloaded = await readLedger(root);
  assert.equal(reloaded.exists, true);
  assert.deepEqual(reloaded.ledger.items, [entry]);
  assert.equal(findLedgerItem(reloaded.ledger, entry.url).path, entry.path);
  const appended = appendLedgerItem(reloaded.ledger, { ...entry, url: 'https://b.test/logo.png', path: 'assets/external/b.test/logo.png' });
  assert.equal(appended.ledger.items.length, 2);
});

test('same-name URLs collide on the sha256 prefix and are recorded', async (t) => {
  const root = await scratch(t);
  const { ledger } = await readLedger(root);
  const first = assignExternalPath({ url: new URL('https://a.test/logo.png?v=1'), sha256: '11'.repeat(32), ledger });
  appendLedgerItem(ledger, { url: 'https://a.test/logo.png?v=1', path: first.path });
  const second = assignExternalPath({ url: new URL('https://a.test/logo.png?v=2'), sha256: '22'.repeat(32), ledger });
  assert.equal(first.path, 'assets/external/a.test/logo.png');
  assert.equal(second.path, 'assets/external/a.test/logo-22222222.png');
  assert.equal(second.collision, true);
  appendLedgerItem(ledger, { url: 'https://a.test/logo.png?v=2', path: second.path });
  await writeLedger(root, ledger);
  const reloaded = await readLedger(root);
  assert.deepEqual(reloaded.ledger.items.map((item) => item.path).sort(),
    ['assets/external/a.test/logo-22222222.png', 'assets/external/a.test/logo.png']);
});

test('a broken ledger is reported instead of silently replaced', async (t) => {
  const root = await scratch(t);
  await mkdir(join(root, 'assets', 'external'), { recursive: true });
  await writeFile(join(root, ...LEDGER_RELATIVE.split('/')), '{ not json');
  await assert.rejects(readLedger(root), (error) => error instanceof LocalizeLedgerError && error.code === 'ledger-invalid');
});

test('ledger paths accept only normalized relative paths under assets/external', () => {
  assert.equal(normalizeExternalAssetPath('assets/external/a.test/logo.png'), 'assets/external/a.test/logo.png');
  for (const value of ['../x.png', '../../x.png', 'edit.json', '/etc/passwd', 'C:/x.png',
    'assets/external/../x.png', 'assets/external/', 'assets/external/a/./b.png',
    'assets/external\\a.png', './assets/external/a.png', '', null, 42]) {
    assert.equal(normalizeExternalAssetPath(value), null, String(value));
  }
});

test('readLedger drops malformed paths so a crafted ledger cannot direct a write', async (t) => {
  const root = await scratch(t);
  await mkdir(join(root, 'assets', 'external'), { recursive: true });
  await writeFile(join(root, ...LEDGER_RELATIVE.split('/')), JSON.stringify({ version: 1, items: [
    { url: 'https://a.test/x.png', path: '../victim.txt' },
    { url: 'https://a.test/y.png', path: '/tmp/victim.txt' },
    { url: 'https://a.test/z.png', path: 'assets/external/a.test/z.png' },
  ] }));
  const state = await readLedger(root);
  assert.deepEqual(state.ledger.items.map((item) => item.url), ['https://a.test/z.png']);
});

test('resolveExternalAssetFile resolves missing tails under assets/external', async (t) => {
  const root = await scratch(t);
  const file = await resolveExternalAssetFile(root, 'assets/external/a.test/new/logo.png');
  assert.ok(file.startsWith(await realpath(root)));
  assert.match(file, /assets\/external\/a\.test\/new\/logo\.png$/u);
});

test('resolveExternalAssetFile rejects a symlinked parent that escapes the project', async (t) => {
  const root = await scratch(t);
  const outside = await mkdtemp(join(tmpdir(), 'akari-localize-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await mkdir(join(root, 'assets', 'external'), { recursive: true });
  await symlink(outside, join(root, 'assets', 'external', 'escape'));
  await assert.rejects(resolveExternalAssetFile(root, 'assets/external/escape/logo.png'),
    (error) => error instanceof LocalizeLedgerError && error.code === 'ledger-path-unsafe');
});

const unsafe = (error) => error instanceof LocalizeLedgerError && error.code === 'ledger-path-unsafe';

test('resolveExternalAssetFile rejects a child symlink that points at an ancestor', async (t) => {
  const base = await scratch(t);
  const root = join(base, 'project');
  await mkdir(join(root, 'assets', 'external'), { recursive: true });
  // external/sub -> ../../.. = project の祖先（base）。
  await symlink('../../..', join(root, 'assets', 'external', 'sub'));
  await assert.rejects(resolveExternalAssetFile(root, 'assets/external/sub/.zshenv'), unsafe);
  await assert.rejects(resolveExternalAssetFile(root, 'assets/external/sub/newdir/x.txt'), unsafe);
  await assert.rejects(resolveExternalAssetFile(root, 'assets/external/sub/project/edit.json'), unsafe);
});

test('resolveExternalAssetFile rejects assets/external itself being a symlink to the project', async (t) => {
  const root = await scratch(t);
  await mkdir(join(root, 'assets'), { recursive: true });
  // assets/external -> .. = project 直下（edit.json を指せる）。
  await symlink('..', join(root, 'assets', 'external'));
  await assert.rejects(resolveExternalAssetFile(root, 'assets/external/edit.json'), unsafe);
  await assert.rejects(resolveExternalAssetFile(root, 'assets/external/x.png'), unsafe);
});

test('resolveExternalAssetFile rejects an assets symlink even when external exists below its target', async (t) => {
  const root = await scratch(t);
  const elsewhere = await scratch(t);
  await mkdir(join(elsewhere, 'external'), { recursive: true });
  await symlink(elsewhere, join(root, 'assets'));
  await assert.rejects(resolveExternalAssetFile(root, 'assets/external/x.png'), unsafe);
});

test('resolveExternalAssetFile rejects a dangling symlink instead of writing through it', async (t) => {
  const root = await scratch(t);
  await mkdir(join(root, 'assets'), { recursive: true });
  await symlink(join(root, 'missing-target'), join(root, 'assets', 'external'));
  await assert.rejects(resolveExternalAssetFile(root, 'assets/external/x.png'), unsafe);
});

test('resolveExternalAssetFile accepts a real external directory and a missing one', async (t) => {
  const root = await scratch(t);
  // まだ無い external は字句上の project/assets/external の下に作る。
  const missing = await resolveExternalAssetFile(root, 'assets/external/a.test/new/logo.png');
  assert.equal(missing, join(await realpath(root), 'assets', 'external', 'a.test', 'new', 'logo.png'));
  await mkdir(join(root, 'assets', 'external'), { recursive: true });
  const existing = await resolveExternalAssetFile(root, 'assets/external/a.test/logo.png');
  assert.equal(existing, join(await realpath(root), 'assets', 'external', 'a.test', 'logo.png'));
});

test('resolveExternalAssetFile accepts an on-disk external whose casing differs from the ledger spelling', async (t) => {
  const root = await scratch(t);
  // macOS（大文字小文字を区別しない FS）では `Assets/External` が実在し、字句上の
  // `assets/external` の realpath は `.../Assets/External` を返す。文字列比較はこれを
  // 「外を指す symlink」と誤判定していた（台帳の取り込みが全部 ledger-path-unsafe になる）。
  await mkdir(join(root, 'assets', 'External'), { recursive: true });
  const realExternal = await realpath(join(root, 'assets', 'External'));
  const sameDirectory = await realpath(join(root, 'assets', 'external'))
    .then((value) => value === realExternal, () => false);
  if (!sameDirectory) {
    t.skip('case-sensitive filesystem: assets/external and Assets/External are different paths');
    return;
  }
  const resolved = await resolveExternalAssetFile(root, 'assets/external/a.test/logo.png');
  assert.equal(resolved, join(realExternal, 'a.test', 'logo.png'));
  // 台帳の書き込みも同じ解決を通る（実在する External の中に置く）。
  await writeLedger(root, { version: 1, items: [] });
  assert.equal(await readFile(join(realExternal, 'INDEX.json'), 'utf8').then(JSON.parse)
    .then((value) => value.version), 1);
});

test('assignExternalPath treats paths that differ only by letter case as a collision', async (t) => {
  const root = await scratch(t);
  const { ledger } = await readLedger(root);
  appendLedgerItem(ledger, {
    url: 'https://a.test/Logo.png',
    path: 'assets/external/a.test/Logo.png',
  });
  const assigned = assignExternalPath({
    url: new URL('https://a.test/logo.png'),
    sha256: 'ab'.repeat(32),
    ledger,
    contentType: 'image/png',
  });
  assert.equal(assigned.path, 'assets/external/a.test/logo-abababab.png');
  assert.equal(assigned.collision, true);
});
