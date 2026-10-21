import assert from 'node:assert/strict';
import test from 'node:test';

import { assignExternalPath, externalAssetPath } from '../src/localize-external/ledger.mjs';
import { applyReferenceRewrites, relativeAssetReference } from '../src/localize-external/rewrite.mjs';
import { scanHtmlExternalReferences } from '../src/localize-external/scan.mjs';

test('rewrite turns external references into relative paths and keeps the URL as a comment', () => {
  const html = '<div style="background-image:url(https://bg.test/bg.png)"><img src="https://img.test/logo.png"></div>';
  const references = scanHtmlExternalReferences(html);
  const result = applyReferenceRewrites(html, references, (reference) => ({
    replacement: relativeAssetReference('overlays/part.html', `assets/external/${new URL(reference.raw).host}/file.bin`),
    url: reference.raw,
  }));
  // コメントの URL は `\/` で書く（生の `https://` を残すと gpu の適格性が外部参照と読む）。
  assert.equal(result.text, '<div style="background-image:/* akari external: https:\\/\\/bg.test/bg.png */ url(../assets/external/bg.test/file.bin)">'
    + '<!-- akari external: https:\\/\\/img.test/logo.png --><img src="../assets/external/img.test/file.bin"></div>');
  assert.doesNotMatch(result.text, /https?:\/\//u);
  assert.deepEqual(result.rewritten, ['https://bg.test/bg.png', 'https://img.test/logo.png']);
  assert.deepEqual(scanHtmlExternalReferences(result.text), []);
});

test('rewrite is idempotent (the comments are not references)', () => {
  const html = '<img src="https://img.test/logo.png"><img src="https://img.test/logo.png">';
  const rewrite = (text) => applyReferenceRewrites(text, scanHtmlExternalReferences(text), () => ({
    replacement: 'assets/external/img.test/logo.png',
    url: 'https://img.test/logo.png',
  })).text;
  const once = rewrite(html);
  assert.equal((once.match(/akari external/gu) ?? []).length, 2);
  assert.equal(rewrite(once), once);
});

test('rewrite keeps unreplaced references untouched and groups one comment per position', () => {
  const html = '<img src="https://ok.test/a.png"><img src="https://fail.test/b.png">';
  const references = scanHtmlExternalReferences(html);
  const failed = references[1];
  const result = applyReferenceRewrites(html, references, (reference) => (reference === failed ? null : {
    replacement: '../assets/external/ok.test/a.png',
    url: reference.raw,
  }));
  assert.equal(result.text, '<!-- akari external: https:\\/\\/ok.test/a.png --><img src="../assets/external/ok.test/a.png"><img src="https://fail.test/b.png">');
  assert.deepEqual(result.rewritten, ['https://ok.test/a.png']);
});

test('relative references come from the fragment directory', () => {
  assert.equal(relativeAssetReference('overlays/part.html', 'assets/external/a.test/x.png'), '../assets/external/a.test/x.png');
  assert.equal(relativeAssetReference('part.html', 'assets/external/a.test/x.png'), 'assets/external/a.test/x.png');
});

test('ledger paths mirror the host and path and avoid collisions with the sha256 prefix', () => {
  assert.equal(externalAssetPath(new URL('https://a.test/dir/logo.png?v=1')), 'assets/external/a.test/dir/logo.png');
  assert.equal(externalAssetPath(new URL('https://a.test:8443/logo')), 'assets/external/a.test_8443/logo',
    'the port joins the host');
  assert.equal(externalAssetPath(new URL('https://a.test:8443/logo'), { contentType: 'image/png' }),
    'assets/external/a.test_8443/logo.png');
  assert.equal(externalAssetPath(new URL('https://a.test/')), 'assets/external/a.test/index');

  const first = assignExternalPath({ url: new URL('https://a.test/logo.png?v=1'), sha256: 'aa'.repeat(32), ledger: { items: [] } });
  assert.deepEqual(first, { path: 'assets/external/a.test/logo.png', collision: false });
  const ledger = { items: [{ url: 'https://a.test/logo.png?v=1', path: first.path }] };
  const same = assignExternalPath({ url: new URL('https://a.test/logo.png?v=1'), sha256: 'aa'.repeat(32), ledger });
  assert.deepEqual(same, { path: 'assets/external/a.test/logo.png', collision: false });
  const other = assignExternalPath({ url: new URL('https://a.test/logo.png?v=2'), sha256: 'bb'.repeat(32), ledger });
  assert.deepEqual(other, { path: 'assets/external/a.test/logo-bbbbbbbb.png', collision: true });
  const unrecorded = assignExternalPath({
    url: new URL('https://a.test/logo.png?v=3'),
    sha256: 'cc'.repeat(32),
    ledger: { items: [] },
    exists: (candidate) => candidate === 'assets/external/a.test/logo.png',
  });
  assert.equal(unrecorded.path, 'assets/external/a.test/logo-cccccccc.png');
});
