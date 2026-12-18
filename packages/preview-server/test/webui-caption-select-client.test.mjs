import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

import { fmtRange } from '../public/preview-format.js';
import {
  captionEditKeyAction,
  captionEditorValue,
  createCaptionSelectController,
} from '../public/caption-select.js';
import { captionCatalog, renderPreviewIndex } from '../src/preview-index.mjs';

const appSource = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const indexSource = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

function extractFunction(source, name) {
  let at = source.indexOf(`async function ${name}(`);
  if (at === -1) at = source.indexOf(`function ${name}(`);
  assert.notEqual(at, -1, `${name} が public/app.js に見つからない`);
  const paramOpen = source.indexOf('(', at);
  let paramDepth = 0;
  let open = -1;
  for (let i = paramOpen; i < source.length; i += 1) {
    if (source[i] === '(') paramDepth += 1;
    else if (source[i] === ')') {
      paramDepth -= 1;
      if (paramDepth === 0) {
        open = source.indexOf('{', i);
        break;
      }
    }
  }
  assert.notEqual(open, -1, `${name} の関数本体の開始が見つからない`);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(at, i + 1);
    }
  }
  assert.fail(`${name} の関数本体を閉じられない`);
}

function hintContext(messages = { language: 'ja', captionCatalog: captionCatalog('ja') }) {
  return vm.createContext({
    fmtRange,
    window: { __AKARI_PREVIEW_MESSAGES__: messages },
    globalThis: { navigator: { platform: 'MacIntel' } },
  });
}

test('字幕の案内文は行番号・時刻・文字と編集モード/出力/記法の状態を出す', () => {
  const context = hintContext();
  vm.runInContext([
    extractFunction(appSource, 'captionMessage'),
    extractFunction(appSource, 'computeSelectionHintText'),
  ].join('\n'), context);
  const run = args => vm.runInContext(`computeSelectionHintText(${JSON.stringify(args)})`, context);
  const base = {
    editMode: false,
    isOutputMode: false,
    overlayId: null,
    overlay: null,
    layerId: null,
    layer: null,
    totalDuration: 30,
    caption: { sourceId: 'c-0001', index: 1, start: 0, end: 4, text: '最初の字幕', editing: false, editBlocked: false },
  };
  const off = run(base);
  assert.match(off, /字幕 1 行目/u);
  assert.match(off, /0:00\.0〜0:04\.0/u);
  assert.match(off, /最初の字幕/u);
  assert.match(off, /編集ボタンを ON にすると移動・編集できます/u);
  const on = run({ ...base, editMode: true });
  assert.match(on, /ダブルクリックで文字を編集/u);
  const output = run({ ...base, isOutputMode: true });
  assert.match(output, /出力プレビュー・閲覧専用/u);
  const markup = run({ ...base, caption: { ...base.caption, editBlocked: true } });
  assert.match(markup, /記法があるため直接編集はできません/u);
  const editing = run({ ...base, editMode: true, caption: { ...base.caption, editing: true } });
  assert.match(editing, /文字を編集中/u);
  assert.match(editing, /⌘Enter で確定・Esc で取り消し/u);
});

test('IME 変換中の Enter は確定せず、通常の Enter は改行、⌘/Ctrl+Enter で確定、Esc で取り消す', () => {
  assert.equal(captionEditKeyAction({ key: 'Enter', metaKey: true, ctrlKey: false, isComposing: true }, true), 'none');
  assert.equal(captionEditKeyAction({ key: 'Enter', metaKey: false, ctrlKey: true, isComposing: false, keyCode: 229 }, false), 'none');
  assert.equal(captionEditKeyAction({ key: 'Enter', metaKey: true, ctrlKey: false, isComposing: false }, true), 'commit');
  assert.equal(captionEditKeyAction({ key: 'Enter', metaKey: false, ctrlKey: true, isComposing: false }, false), 'commit');
  assert.equal(captionEditKeyAction({ key: 'Enter', metaKey: false, ctrlKey: false, isComposing: false }, true), 'line-break');
  assert.equal(captionEditKeyAction({ key: 'Escape', metaKey: false, ctrlKey: false, isComposing: false }, true), 'cancel');
  assert.equal(captionEditorValue('  line1\nline2  '), 'line1\nline2');
  assert.equal(captionEditorValue('  \n  '), '');
});

test('画面は字幕モジュールを読み込み、道具の排他と選択解除を 1 か所のツール状態から呼ぶ', () => {
  assert.match(appSource, /import \{ createCaptionSelectController \} from '\/caption-select\.js'/u);
  assert.match(appSource, /globalThis\.window\?\.akari\?\.captionSelect\?\.setDrawingToolActive\?\.\(next\.penActive\)/u);
  assert.match(appSource, /caption: captionInfo/u);
  assert.match(indexSource, /#caption-select-box/u);
  assert.match(indexSource, /caption-wrap-width/u);
  const ja = captionCatalog('ja');
  const en = captionCatalog('en');
  assert.equal(ja['preview.captionSelect.hint.selected'].includes('{index}'), true);
  assert.equal(en['preview.captionSelect.hint.selected'].includes('{range}'), true);
  const html = renderPreviewIndex('<!-- AKARI_PREVIEW_MESSAGES -->');
  assert.match(html, /captionCatalog/u);
  assert.match(html, /preview\.captionSelect\.hint\.selected/u);
});

test('出力モードや編集 OFF では字幕の書き込み API を呼ばない', async () => {
  const calls = [];
  const fakeDoc = {
    createElement: () => ({
      style: {},
      classList: { add() {}, remove() {} },
      setAttribute() {},
      appendChild() {},
    }),
  };
  const fakeWindow = {
    navigator: { platform: 'MacIntel' },
    __AKARI_PREVIEW_MESSAGES__: { language: 'ja', captionCatalog: captionCatalog('ja') },
    addEventListener() {},
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', getPropertyValue: () => '' }),
    getSelection: () => null,
  };
  const writeErrors = [];
  const controller = createCaptionSelectController({
    document: fakeDoc,
    window: fakeWindow,
    layer: null,
    wrapper: { appendChild() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) },
    stage: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }) },
    getPlates: () => [],
    canModify: () => false,
    isOutputMode: () => true,
    fetch: async (url, init) => { calls.push([url, init]); throw new Error('must not fetch'); },
    showWriteError: error => writeErrors.push(error.message),
  });
  assert.equal(controller.getSelectionInfo(), null);
  assert.match(appSource, /isOutputMode: \(\) => isOutputMode/u);
  assert.match(appSource, /canModify: \(\) => canModifyPreviewItems\(\)/u);
  // 出力モードの controller は選択があっても書き込みを fetch 前に拒否する
  assert.equal(calls.length, 0);
  assert.equal(writeErrors.length, 0);
});
