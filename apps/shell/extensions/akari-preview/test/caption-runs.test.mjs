import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { harness } from './caption-animator-webview-harness.mjs';
import { readHandlerSource } from './helpers/handler-source.mjs';

const require = createRequire(import.meta.url);
const { parsePreviewCaptions, parseResolvedPreviewCaptions } = require('../lib/browser/akari-preview-captions.js');

test('legacy and resolved preview payloads retain run ranges', () => {
  const run = { from: 1, to: 2, role: 'emphasis', style: { color: '#f00' } };
  const caption = { id: 'c-0001', start: 0, end: 2, text: 'raw', display_text: '最高',
    speaker: null, sourceRef: null, edited: false, runs: [run] };
  const legacy = parsePreviewCaptions(JSON.stringify([caption]));
  assert.equal(legacy[0].text, '最高');
  assert.equal(legacy[0].rawText, 'raw');
  assert.deepEqual(legacy[0].runs, [run]);
  const resolved = parseResolvedPreviewCaptions({ schema: 'caption-layout/v1', captions: [{
    id: 'c-0001', source_cue_id: 'c-0001', start: 0, end: 2, text: '最高', runs: [run]
  }] });
  assert.deepEqual(resolved[0].runs, [run]);
});

test('webview injects the self-contained run HTML renderer at both layout sites', async () => {
  const source = readHandlerSource();
  assert.match(source, /applyCaptionRunsToHtml\.toString\(\)/);
  assert.match(source, /measuringPlate\.innerHTML = candidate\.runs\?\.length/);
  assert.match(source, /captionHtml = caption\.runs\?\.length/);
  assert.match(source, /captionPlate\.innerHTML = captionHtml/);
});

test('webview DOM marks only run graphemes and preserves plain captions', () => {
  const cue = { id: 'c-0001', start: 0, end: 2, text: '最高です',
    runs: [{ from: 0, to: 2, role: 'emphasis', style: { color: '#ff5a5f', scale: 1.3 } }] };
  const styled = harness({ cues: [cue] });
  styled.tick(1);
  assert.equal((styled.plate.innerHTML.match(/data-role="emphasis"/g) ?? []).length, 2);
  assert.match(styled.plate.innerHTML, /color:#ff5a5f/);
  const plain = harness({ cues: [{ ...cue, runs: undefined }] });
  plain.tick(1);
  assert.doesNotMatch(plain.plate.innerHTML, /akari-caption__run/);
});

test('台本から当てた run はプレビューで字幕の 56px を継ぐ', () => {
  const cue = { id: 'c-0004', start: 0, end: 2, text: '動画編集を学ぶ',
    textStyleVars: { '--caption-font-size': '56px' },
    runs: [{ id: 'r-0001', from: 2, to: 4,
      look: { color: '#aefcff', shadow: { color: '#00e5ff', blur_px: 11.2 } } }] };
  const view = harness({ cues: [cue] });
  view.tick(1);
  assert.match(view.plate.innerHTML, /font-size:var\(--caption-font-size,38px\)/u);
  assert.match(view.plate.innerHTML, /akari-caption__run/u);
  assert.doesNotMatch(view.plate.innerHTML, /(?:font-size|--caption-tok-font-size):120px/u);
});
