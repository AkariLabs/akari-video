import assert from 'node:assert/strict';
import test from 'node:test';

import {
  collectFragmentPaths,
  isExternalUrl,
  localStylesheetReferences,
  projectRelativePath,
  scanCssExternalReferences,
  scanHtmlExternalReferences,
} from '../src/localize-external/scan.mjs';

function urls(references) {
  return references.map((reference) => reference.raw);
}

test('scan finds the seven external reference kinds', () => {
  const html = [
    '<div style="position:absolute;inset:0;background-image:url(https://bg.test/bg.png)">',
    '<img src="https://img.test/logo.png">',
    '<img srcset="data:image/png;base64,eA== 1x, https://img.test/logo@2x.png 2x">',
    '<video src="//video.test/clip.mp4" poster="https://img.test/poster.jpg"></video>',
    '<source src="https://video.test/clip.webm">',
    '<link rel="stylesheet" href="https://css.test/theme.css">',
    '<style>@font-face{font-family:T;src:url("https://font.test/t.woff2") format("woff2")}</style>',
    '<script src="https://js.test/app.js"></script>',
    '</div>',
  ].join('');
  const references = scanHtmlExternalReferences(html);
  assert.deepEqual(urls(references), [
    'https://bg.test/bg.png',
    'https://img.test/logo.png',
    'https://img.test/logo@2x.png',
    '//video.test/clip.mp4',
    'https://img.test/poster.jpg',
    'https://video.test/clip.webm',
    'https://css.test/theme.css',
    'https://font.test/t.woff2',
    'https://js.test/app.js',
  ]);
  assert.deepEqual(references.map((reference) => `${reference.element}.${reference.attribute}`), [
    'css.url', 'img.src', 'img.srcset', 'video.src', 'video.poster', 'source.src', 'link.href', 'css.url', 'script.src',
  ]);
  // 書き換え用の範囲は元の HTML と一致する。
  for (const reference of references) assert.equal(html.slice(reference.start, reference.end), reference.raw);
});

test('scan ignores comments, script bodies, data: and relative paths', () => {
  const html = [
    '<!-- <img src="https://comment.test/a.png"> -->',
    '<img src="./local.png" srcset="data:image/png;base64,AAAA 1x">',
    '<script>document.write(\'<img src="https://fake.test/x.png">\')</script>',
    '<div style="background:url(data:image/png;base64,AAAA)"></div>',
    '<style>/* url(https://commented.test/x.png) */ .a{background:url(./ok.png)}</style>',
  ].join('');
  assert.deepEqual(scanHtmlExternalReferences(html), []);
  assert.equal(isExternalUrl('//cdn.test/x.png'), true);
  assert.equal(isExternalUrl('/media/clip.mp4'), false);
  assert.equal(isExternalUrl('media/clip.mp4'), false);
});

test('scan reads url() inside a project stylesheet (one level of recursion)', () => {
  const css = [
    '@font-face{font-family:T;src:url(https://font.test/t.woff2) format("woff2")}',
    '.bg{background-image:url("//img.test/bg.png")}',
    '.ok{background-image:url(./ok.png)}',
    '/* url(https://skip.test/x.png) */',
  ].join('\n');
  const references = scanCssExternalReferences(css);
  assert.deepEqual(urls(references), ['https://font.test/t.woff2', '//img.test/bg.png']);
  for (const reference of references) assert.equal(css.slice(reference.start, reference.end), reference.raw);
});

test('scan only follows stylesheet links that point inside the project', () => {
  const html = '<link rel="stylesheet" href="./theme.css"><link rel="stylesheet" href="https://css.test/theme.css"><link rel="preload" href="./font.woff2">';
  assert.deepEqual(localStylesheetReferences(html), ['./theme.css']);
});

test('scan collects fragment paths from overlays and html items', () => {
  const edit = {
    overlays: [{ id: 'a', html: 'overlays/a.html' }],
    tracks: [
      { id: 'visual', items: [{ id: 'b', source: { kind: 'html', path: 'overlays/b.html' }, items: [{ id: 'c', source: { kind: 'html', path: 'overlays/c.html' } }] }] },
      { id: 'audio', items: [{ id: 'd', source: { kind: 'media', src: 'assets/x.mp4' } }] },
    ],
  };
  assert.deepEqual(collectFragmentPaths(edit).sort(), ['overlays/a.html', 'overlays/b.html', 'overlays/c.html']);
  assert.equal(projectRelativePath('./overlays/a.html'), 'overlays/a.html');
  assert.equal(projectRelativePath('../outside.html'), null);
  assert.equal(projectRelativePath('/abs/a.html'), null);
});
