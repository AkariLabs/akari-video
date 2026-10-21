import { after } from 'node:test';
import { setLanguage } from '../../i18n/index.mjs';

const previousAkariLang = process.env.AKARI_LANG;
process.env.AKARI_LANG = 'ja';
setLanguage('ja');
after(() => {
  setLanguage(undefined);
  if (previousAkariLang === undefined) delete process.env.AKARI_LANG;
  else process.env.AKARI_LANG = previousAkariLang;
});

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { lintProject } from '../src/edit-lint.mjs';
import {
  EXTERNAL_LEDGER_RELATIVE,
  EXTERNAL_LICENSE_UNKNOWN_CHECK,
  collectExternalLicenseFindings,
  readExternalLedger,
} from '../src/lint/external.mjs';

const PLAIN_HTML = '<div style="position:absolute;inset:0;background:#fff"></div>';

const EDIT = {
  version: 2,
  output: { width: 320, height: 180, fps: 30 },
  sources: [],
  tracks: [{
    id: 'visual',
    lane: 'visual',
    items: [{ id: 'part', at: 0, duration: 1, source: { kind: 'html', path: 'overlays/part.html' } }],
  }],
};

function item(overrides = {}) {
  return {
    url: 'https://img.test/logo.png',
    path: 'assets/external/img.test/logo.png',
    sha256: 'ab'.repeat(32),
    bytes: 12,
    content_type: 'image/png',
    fetched_at: '2026-10-22T00:00:00.000Z',
    license: 'unknown',
    note: 'imported',
    origin: 'external-url',
    ...overrides,
  };
}

async function createProject(t, ledger) {
  const root = await mkdtemp(join(tmpdir(), 'edit-lint-external-ledger-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.akari'), { recursive: true });
  await mkdir(join(root, 'overlays'), { recursive: true });
  await writeFile(join(root, 'edit.json'), `${JSON.stringify(EDIT, null, 2)}\n`);
  await writeFile(join(root, 'overlays', 'part.html'), PLAIN_HTML);
  if (ledger) {
    await mkdir(join(root, 'assets', 'external'), { recursive: true });
    await writeFile(join(root, ...EXTERNAL_LEDGER_RELATIVE.split('/')), `${JSON.stringify(ledger, null, 2)}\n`);
  }
  return root;
}

test('a project without an external ledger stays silent', async (t) => {
  const root = await createProject(t, null);
  assert.deepEqual(await readExternalLedger(root), { exists: false, items: [] });
  assert.deepEqual(await collectExternalLicenseFindings({ projectRoot: root }), []);
  const result = await lintProject(root, { writeReports: false });
  assert.equal(result.findings.filter((finding) => finding.check === EXTERNAL_LICENSE_UNKNOWN_CHECK).length, 0);
});

test('unknown licenses are one warning that does not change the verdict', async (t) => {
  const root = await createProject(t, { version: 1, items: [item(), item({ url: 'https://font.test/t.woff2', path: 'assets/external/font.test/t.woff2' })] });
  const findings = await collectExternalLicenseFindings({ projectRoot: root });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, 'warning');
  assert.equal(findings[0].check, EXTERNAL_LICENSE_UNKNOWN_CHECK);
  assert.equal(findings[0].path, EXTERNAL_LEDGER_RELATIVE);
  assert.equal(findings[0].details.count, 2);
  assert.deepEqual(findings[0].details.assets, ['assets/external/img.test/logo.png', 'assets/external/font.test/t.woff2']);
  assert.match(findings[0].message, /2 件/u);

  // 配布・出品の門では error に格上げする。
  const gate = await collectExternalLicenseFindings({ projectRoot: root, gate: 'distribution' });
  assert.equal(gate[0].severity, 'error');

  const result = await lintProject(root, { writeReports: false });
  assert.equal(result.verdict, 'pass');
  const found = result.findings.filter((finding) => finding.check === EXTERNAL_LICENSE_UNKNOWN_CHECK);
  assert.equal(found.length, 1);
  assert.equal(found[0].severity, 'warning');
});

test('a ledger whose licenses are known reports nothing', async (t) => {
  const root = await createProject(t, {
    version: 1,
    items: [item({ license: 'known' }), item({ url: 'https://b.test/x.png', path: 'assets/external/b.test/x.png', license: 'cleared' })],
  });
  assert.deepEqual(await collectExternalLicenseFindings({ projectRoot: root }), []);
  const result = await lintProject(root, { writeReports: false });
  assert.equal(result.findings.filter((finding) => finding.check === EXTERNAL_LICENSE_UNKNOWN_CHECK).length, 0);
});

test('the message follows the UI language while the check stays stable', async (t) => {
  const root = await createProject(t, { version: 1, items: [item()] });
  setLanguage('en');
  try {
    const findings = await collectExternalLicenseFindings({ projectRoot: root });
    assert.equal(findings[0].check, 'assets.external-license-unknown');
    assert.match(findings[0].message, /license of 1 imported external asset/u);
  } finally {
    setLanguage('ja');
  }
});

test('a broken ledger is ignored instead of failing the lint', async (t) => {
  const root = await createProject(t, null);
  await mkdir(join(root, 'assets', 'external'), { recursive: true });
  await writeFile(join(root, ...EXTERNAL_LEDGER_RELATIVE.split('/')), '{ not json');
  const state = await readExternalLedger(root);
  assert.equal(state.exists, true);
  assert.deepEqual(state.items, []);
  assert.deepEqual(await collectExternalLicenseFindings({ projectRoot: root }), []);
});
