import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const serverPath = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
const sourceMedia = path.resolve(import.meta.dirname, '..', '..', '..', 'test-project', 'source.mp4');
const systemChrome = process.env.CHROME_PATH
  || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : null);
const commitKey = process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter';
const undoKey = process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z';

let projectDir;
let serverProcess;
let browser;
let baseUrl;

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`Server did not start within ${timeoutMs}ms`);
}

function captionsPath() {
  return path.join(projectDir, 'captions.json');
}
function outputCaptionsPath() {
  return path.join(projectDir, 'captions.output.json');
}
function readCaptions(file = captionsPath()) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function findCaption(id, file = captionsPath()) {
  const root = readCaptions(file);
  const list = Array.isArray(root) ? root : root.captions;
  return list.find(caption => caption.id === id);
}

async function waitForCheck(check, timeoutMs = 5000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
}

function editBase() {
  return {
    version: 2,
    output: { width: 1280, height: 720, fps: 30 },
    sources: [{ id: 'main', path: 'assets/source.mp4' }],
    tracks: [
      { id: 'v1', lane: 'visual', items: [
        { id: 'cut-1', at: 0, duration: 600, source: { kind: 'media', src: 'main', in: 0, out: 20 } },
      ] },
      { id: 'v2', lane: 'visual', items: [
        { id: 'captions', name: '字幕', at: 0, duration: 600, items: [],
          source: { kind: 'captions', path: 'captions.json' } },
      ] },
    ],
  };
}

function captionData() {
  return {
    default_text_style: { size_px: 40 },
    captions: [
      {
        id: 'c-0001', start: 0, end: 4, text: '最初の字幕', speaker: null, sourceRef: null, edited: false,
        text_style: { text_anchor: 'bc', position: { y: 0.9 } },
      },
      { id: 'c-0002', start: 5, end: 9, text: '二番目の字幕', speaker: null, sourceRef: null, edited: false },
      {
        id: 'c-0003', start: 10, end: 14, text: '装飾つき字幕', display_text: '装飾つき字幕',
        speaker: null, sourceRef: null, edited: false,
        runs: [{ from: 0, to: 2, role: 'emphasis' }],
      },
      {
        id: 'c-0004', start: 15, end: 19, text: '分割字幕です', display_fragments: ['分割', '字幕です'],
        speaker: null, sourceRef: null, edited: false,
      },
    ],
  };
}

before(async () => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akari-webui-caption-select-'));
  fs.mkdirSync(path.join(projectDir, 'assets'), { recursive: true });
  fs.copyFileSync(sourceMedia, path.join(projectDir, 'assets', 'source.mp4'));
  fs.mkdirSync(path.join(projectDir, 'overlays'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'overlays', 'plain.html'),
    '<div class="plain" style="position:absolute;left:900px;top:80px;width:200px;height:60px;background:#234;color:#fff;font:22px sans-serif">部品</div>');
  const edit = editBase();
  edit.tracks.push({ id: 'v3', lane: 'visual', items: [
    { id: 'overlay-plain', at: 0, duration: 300, source: { kind: 'html', path: 'overlays/plain.html' } },
  ] });
  fs.writeFileSync(path.join(projectDir, 'edit.json'), JSON.stringify(edit, null, 2));
  fs.writeFileSync(path.join(projectDir, 'captions.json'), JSON.stringify(captionData(), null, 2));
  fs.writeFileSync(path.join(projectDir, 'edit.output.json'), JSON.stringify({
    version: 1,
    output: { width: 1280, height: 720, fps: 30 },
    sources: [{ id: 'main', path: 'assets/source.mp4' }],
    cuts: [{ src: 'main', in: 0, out: 20, at: 0 }],
  }, null, 2));
  fs.writeFileSync(outputCaptionsPath(), JSON.stringify(captionData(), null, 2));
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  serverProcess = spawn(process.execPath, [serverPath, projectDir, '--port', String(port), '--no-lint'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, AKARI_LANG: 'ja' },
  });
  await waitForServer(`${baseUrl}/api/summary`);
  browser = await chromium.launch({
    headless: true,
    ...(systemChrome && fs.existsSync(systemChrome) ? { executablePath: systemChrome } : {}),
  });
});

after(async () => {
  if (browser) await browser.close();
  if (serverProcess) {
    const closed = new Promise(resolve => serverProcess.once('close', resolve));
    serverProcess.kill('SIGTERM');
    await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 3000))]);
  }
  if (projectDir) fs.rmSync(projectDir, { recursive: true, force: true });
});

async function openPreview(page, query = 'frameEngine=0') {
  await page.goto(`${baseUrl}/${query ? `?${query}` : ''}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.akari?.captionSelect)
    && typeof window.akari?.editMode !== 'undefined'
    && Number(document.getElementById('seek')?.max) > 0);
}

async function seekCaption(page, seconds, expectedText) {
  await page.waitForFunction(({ value, text }) => {
    const seek = document.getElementById('seek');
    const plate = document.getElementById('caption-plate');
    if (!seek || !plate) return false;
    seek.value = String(value);
    seek.dispatchEvent(new Event('input', { bubbles: true }));
    return plate.textContent.includes(text);
  }, { value: seconds, text: expectedText }, { timeout: 10000 });
}

async function captionPoint(page, expectedText, index = 0) {
  const point = await page.evaluate(({ text, index }) => {
    const plates = [...document.querySelectorAll('.caption-row-plate')];
    const plate = plates.find(row => row.textContent.includes(text));
    if (!plate) return null;
    const elements = [...plate.querySelectorAll('.akari-caption__line, .akari-caption__resolved-line, .akari-caption__block')];
    const target = elements[index] || elements[0] || plate.querySelector('.akari-caption__plate') || plate;
    const rect = target.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, rect: {
      left: rect.left, top: rect.top, width: rect.width, height: rect.height,
    } };
  }, { text: expectedText, index });
  assert.ok(point, `caption ${expectedText} not found`);
  return point;
}

async function captionInkRect(page, expectedText) {
  return page.evaluate(text => {
    const plates = [...document.querySelectorAll('.caption-row-plate')];
    const plate = plates.find(row => row.textContent.includes(text));
    if (!plate) return null;
    const elements = [...plate.querySelectorAll('.akari-caption__line, .akari-caption__resolved-line, .akari-caption__block')];
    const rects = elements.map(element => element.getBoundingClientRect())
      .filter(rect => rect.width >= 1 && rect.height >= 1);
    if (!rects.length) return null;
    const left = Math.min(...rects.map(rect => rect.left));
    const right = Math.max(...rects.map(rect => rect.right));
    const top = Math.min(...rects.map(rect => rect.top));
    const bottom = Math.max(...rects.map(rect => rect.bottom));
    return { left, right, top, bottom, width: right - left, height: bottom - top };
  }, expectedText);
}

async function dragFrom(page, point, dx, dy) {
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + dx, point.y + dy, { steps: 8 });
  await page.mouse.up();
}

async function selectAllInEditor(page) {
  await page.evaluate(() => {
    const editor = document.querySelector('[data-akari-caption-editing="true"]');
    if (!editor) throw new Error('caption editor is missing');
    const range = document.createRange();
    range.selectNodeContents(editor);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
}

test('Web UI で字幕行を選び、文字・位置・大きさ・折り返し幅を保存し、Undo と出力プレビューを扱える', {
  timeout: 180_000,
}, async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const pageErrors = [];
  const writes = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/api/caption-write')) {
      writes.push(request.postDataJSON());
    }
  });
  try {
    await openPreview(page);
    await seekCaption(page, 1, '最初の字幕');
    const initialFile = fs.readFileSync(captionsPath(), 'utf8');
    const initialPoint = await captionPoint(page, '最初の字幕');
    const initialRect = await captionInkRect(page, '最初の字幕');
    const stageScale = await page.evaluate(() => {
      const stage = document.getElementById('overlay-stage').getBoundingClientRect();
      return stage.width / window.akari.outputSize().width;
    });

    // 編集 OFF: クリックで選べるが書き込まない
    await page.mouse.click(initialPoint.x, initialPoint.y);
    await page.waitForFunction(() => document.getElementById('caption-select-box')?.classList.contains('is-active'));
    const offState = await page.evaluate(() => ({
      hint: document.getElementById('edit-hint')?.textContent ?? '',
      readonly: document.getElementById('caption-select-box')?.dataset.readonly,
      editMode: window.akari.editMode,
    }));
    assert.equal(offState.editMode, false);
    assert.match(offState.hint, /字幕 1 行目/u);
    assert.match(offState.hint, /0:00\.0〜0:04\.0/u);
    assert.match(offState.hint, /最初の字幕/u);
    assert.equal(offState.readonly, 'true');
    await dragFrom(page, initialPoint, 70, -40);
    await page.waitForTimeout(300);
    assert.equal(fs.readFileSync(captionsPath(), 'utf8'), initialFile);
    assert.equal(writes.length, 0, '編集 OFF のドラッグは書き込まない');

    // 二番目の字幕は「字幕 2 行目」として案内する
    await seekCaption(page, 6, '二番目の字幕');
    const secondPoint = await captionPoint(page, '二番目の字幕');
    await page.mouse.click(secondPoint.x, secondPoint.y);
    await page.waitForFunction(() => (document.getElementById('edit-hint')?.textContent ?? '').includes('字幕 2 行目'));
    assert.match(await page.textContent('#edit-hint'), /二番目の字幕/u);
    await seekCaption(page, 1, '最初の字幕');

    // 編集 ON: 移動して保存し、再読み込み後も残る
    await page.click('#edit-toggle');
    assert.equal(await page.getAttribute('#edit-toggle', 'aria-pressed'), 'true');
    const movePoint = await captionPoint(page, '最初の字幕');
    const moveResponse = page.waitForResponse(response => response.url().endsWith('/api/caption-write'));
    await dragFrom(page, movePoint, 60, -30);
    assert.equal((await moveResponse).status(), 200);
    await waitForCheck(() => Boolean(findCaption('c-0001')?.text_style?.position?.x), 5000, 'caption move saved');
    const movedStyle = findCaption('c-0001').text_style;
    assert.ok(movedStyle.position.x > 0.2 && movedStyle.position.y < 0.95);
    assert.equal(movedStyle.text_anchor, 'bc');

    await openPreview(page);
    await seekCaption(page, 1, '最初の字幕');
    const movedRect = await captionInkRect(page, '最初の字幕');
    assert.ok(Math.abs((movedRect.left - initialRect.left) - 60) < 6, `move dx ${movedRect.left - initialRect.left}`);
    assert.ok(Math.abs((movedRect.top - initialRect.top) - (-30)) < 6, `move dy ${movedRect.top - initialRect.top}`);

    // 拡縮（隅ハンドル）→ 保存 → 再読み込み
    await page.click('#edit-toggle');
    const resizePoint = await captionPoint(page, '最初の字幕');
    await page.mouse.click(resizePoint.x, resizePoint.y);
    await page.waitForFunction(() => document.getElementById('caption-select-box')?.classList.contains('is-active'));
    const seHandle = page.locator('#caption-select-box .akari-caption-handle[data-h="se"]');
    const seBox = await seHandle.boundingBox();
    assert.ok(seBox, 'se handle is visible in edit mode');
    const resizeResponse = page.waitForResponse(response => response.url().endsWith('/api/caption-write'));
    await dragFrom(page, { x: seBox.x + seBox.width / 2, y: seBox.y + seBox.height / 2 }, 60, 25);
    assert.equal((await resizeResponse).status(), 200);
    await waitForCheck(() => (findCaption('c-0001')?.text_style?.scale ?? 1) > 1, 5000, 'caption scale saved');
    const scaledStyle = findCaption('c-0001').text_style;
    assert.ok(scaledStyle.scale > 1);
    assert.equal(scaledStyle.text_anchor, 'tl');
    assert.ok(Number.isFinite(scaledStyle.position.x) && Number.isFinite(scaledStyle.position.y));
    const scaledBeforeReload = await captionInkRect(page, '最初の字幕');
    await openPreview(page);
    await seekCaption(page, 1, '最初の字幕');
    const scaledRect = await captionInkRect(page, '最初の字幕');
    assert.ok(scaledRect.width > scaledBeforeReload.width * 0.85, 'scale persists across reload');
    const scaleVariable = await page.evaluate(() => document.querySelector('.caption-row-plate')?.style.getPropertyValue('--caption-scale'));
    assert.ok(Number(scaleVariable) > 1, `persisted scale variable ${scaleVariable}`);

    // 折り返し幅（左右ハンドル）→ 保存 → 再読み込み
    await page.click('#edit-toggle');
    const wrapPoint = await captionPoint(page, '最初の字幕');
    await page.mouse.click(wrapPoint.x, wrapPoint.y);
    await page.waitForFunction(() => document.getElementById('caption-select-box')?.classList.contains('is-active'));
    const edgeHandle = page.locator('#caption-select-box .akari-caption-handle[data-h="w"]');
    const edgeBox = await edgeHandle.boundingBox();
    assert.ok(edgeBox, 'width handle is visible in edit mode');
    const wrapResponse = page.waitForResponse(response => response.url().endsWith('/api/caption-write'));
    await dragFrom(page, { x: edgeBox.x + edgeBox.width / 2, y: edgeBox.y + edgeBox.height / 2 }, 70, 0);
    assert.equal((await wrapResponse).status(), 200);
    await waitForCheck(() => Number.isFinite(findCaption('c-0001')?.text_style?.wrap_width_pct), 5000, 'wrap width saved');
    const wrapWidth = findCaption('c-0001').text_style.wrap_width_pct;
    assert.ok(wrapWidth > 0 && wrapWidth <= 100);
    await openPreview(page);
    await seekCaption(page, 1, '最初の字幕');
    const wrapVariable = await page.evaluate(() => document.querySelector('.caption-row-plate')?.style.getPropertyValue('--caption-wrap-width'));
    assert.equal(wrapVariable, `${wrapWidth}%`);

    // ダブルクリックで文字を直して確定 → 保存 → 再読み込みで残る
    await page.click('#edit-toggle');
    const editPoint = await captionPoint(page, '最初の字幕');
    await page.mouse.dblclick(editPoint.x, editPoint.y);
    await page.waitForSelector('[data-akari-caption-editing="true"]');
    assert.match(await page.textContent('#edit-hint'), /文字を編集中/u);
    await selectAllInEditor(page);
    await page.keyboard.type('直した字幕');
    const textResponse = page.waitForResponse(response => response.url().endsWith('/api/caption-write'));
    await page.keyboard.press(commitKey);
    assert.equal((await textResponse).status(), 200);
    await waitForCheck(() => findCaption('c-0001')?.text === '直した字幕', 5000, 'caption text saved');
    const readback = await context.newPage();
    try {
      await openPreview(readback);
      await seekCaption(readback, 1, '直した字幕');
      assert.ok((await readback.textContent('#caption-plate')).includes('直した字幕'));
      await readback.click('#edit-toggle');
      const foreignRestores = [];
      readback.on('request', request => {
        if (request.url().endsWith('/api/edit-history/restore')) foreignRestores.push(request.url());
      });
      await readback.keyboard.press(undoKey);
      await readback.waitForTimeout(300);
      assert.deepEqual(foreignRestores, [], '新しく開いたタブは共有の履歴を自分の Undo に入れない');
      assert.equal(findCaption('c-0001')?.text, '直した字幕');
    } finally {
      await readback.close();
    }

    // 編集を保存したタブでは自分の文字変更を 1 手戻せる。
    await page.bringToFront();
    const undoResponse = page.waitForResponse(response => response.url().endsWith('/api/edit-history/restore'));
    await page.keyboard.press(undoKey);
    assert.equal((await undoResponse).status(), 200);
    await waitForCheck(() => findCaption('c-0001')?.text === '最初の字幕', 5000, 'undo restores caption text');
    await seekCaption(page, 1, '最初の字幕');
    await page.click('#edit-toggle');
    await page.click('#edit-toggle');

    // Esc で取り消すとファイルは変わらない
    const beforeCancelFile = fs.readFileSync(captionsPath(), 'utf8');
    const cancelPoint = await captionPoint(page, '最初の字幕');
    await page.mouse.dblclick(cancelPoint.x, cancelPoint.y);
    await page.waitForSelector('[data-akari-caption-editing="true"]');
    await selectAllInEditor(page);
    await page.keyboard.type('取り消す文字');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-akari-caption-editing="true"]'), null, { timeout: 3000 });
    await page.waitForTimeout(200);
    assert.equal(fs.readFileSync(captionsPath(), 'utf8'), beforeCancelFile);
    assert.ok((await page.textContent('#caption-plate')).includes('最初の字幕'));

    // 記法（runs）のある行は記法を壊さず編集できる
    await seekCaption(page, 11, '装飾つき字幕');
    const decoratedPoint = await captionPoint(page, '装飾つき字幕');
    await page.mouse.dblclick(decoratedPoint.x, decoratedPoint.y);
    await page.waitForSelector('[data-akari-caption-editing="true"]');
    await page.evaluate(() => {
      const editor = document.querySelector('[data-akari-caption-editing="true"]');
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page.keyboard.type('!');
    const markUpResponse = page.waitForResponse(response => response.url().endsWith('/api/caption-write'));
    await page.keyboard.press(commitKey);
    assert.equal((await markUpResponse).status(), 200);
    await waitForCheck(() => findCaption('c-0003')?.text === '装飾つき字幕!', 5000, 'markup caption text saved');
    const marked = findCaption('c-0003');
    assert.equal(marked.runs?.length, 1);
    assert.equal(marked.runs[0].from, 0);
    assert.equal(marked.runs[0].to, 2);
    assert.equal(marked.runs[0].role, 'emphasis');

    // 分割（display_fragments）のある行は選べるが直接編集を拒否する
    await seekCaption(page, 16, '分割');
    const splitPoint = await captionPoint(page, '分割');
    const beforeSplitFile = fs.readFileSync(captionsPath(), 'utf8');
    await page.mouse.click(splitPoint.x, splitPoint.y);
    await page.waitForFunction(() => (document.getElementById('edit-hint')?.textContent ?? '').includes('記法があるため直接編集はできません'));
    const writesBeforeSplit = writes.length;
    await page.mouse.dblclick(splitPoint.x, splitPoint.y);
    await page.waitForFunction(() => (document.getElementById('edit-hint')?.textContent ?? '').includes('分割されている'));
    assert.equal(await page.locator('[data-akari-caption-editing="true"]').count(), 0);
    await page.waitForTimeout(200);
    assert.equal(fs.readFileSync(captionsPath(), 'utf8'), beforeSplitFile);
    assert.equal(writes.length, writesBeforeSplit);

    // 保存失敗は通知帯に出て、入力前の表示に戻る
    await page.route('**/api/caption-write', route => route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Lint failed', findings: [{ severity: 'error', message: 'テスト用の保存拒否' }] }),
    }));
    await seekCaption(page, 1, '最初の字幕');
    const failurePoint = await captionPoint(page, '最初の字幕');
    await page.mouse.dblclick(failurePoint.x, failurePoint.y);
    await page.waitForSelector('[data-akari-caption-editing="true"]');
    await selectAllInEditor(page);
    await page.keyboard.type('保存できない文字');
    await page.keyboard.press(commitKey);
    await page.waitForFunction(() => !document.getElementById('write-error-banner')?.hidden);
    assert.match(await page.textContent('#write-error-message'), /テスト用の保存拒否/u);
    assert.ok((await page.textContent('#caption-plate')).includes('最初の字幕'));
    assert.equal(findCaption('c-0001').text, '最初の字幕');
    await page.unroute('**/api/caption-write');

    // 出力プレビューは選べるが一切書き込まない
    const outputBefore = {
      captions: fs.readFileSync(captionsPath(), 'utf8'),
      output: fs.readFileSync(outputCaptionsPath(), 'utf8'),
    };
    const outputPage = await context.newPage();
    const outputWrites = [];
    outputPage.on('request', request => {
      if (request.url().includes('/api/caption-write') && request.method() !== 'GET') outputWrites.push(request.url());
    });
    await outputPage.goto(`${baseUrl}/?mode=output&frameEngine=0`, { waitUntil: 'domcontentloaded' });
    await outputPage.waitForFunction(() => Boolean(window.akari?.captionSelect)
      && Number(document.getElementById('seek')?.max) > 0);
    await outputPage.evaluate(() => {
      const seek = document.getElementById('seek');
      seek.value = '1';
      seek.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await outputPage.waitForFunction(() => document.getElementById('caption-plate')?.textContent.includes('最初の字幕'));
    const outputPoint = await outputPage.evaluate(() => {
      const plate = document.querySelector('.caption-row-plate');
      const target = plate.querySelector('.akari-caption__line, .akari-caption__resolved-line, .akari-caption__block')
        || plate.querySelector('.akari-caption__plate') || plate;
      const rect = target.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    await outputPage.mouse.click(outputPoint.x, outputPoint.y);
    await outputPage.waitForFunction(() => document.getElementById('caption-select-box')?.classList.contains('is-active'));
    assert.match(await outputPage.textContent('#edit-hint'), /出力プレビュー・閲覧専用/u);
    await dragFrom(outputPage, outputPoint, 50, 20);
    await outputPage.mouse.dblclick(outputPoint.x, outputPoint.y);
    await outputPage.waitForTimeout(400);
    assert.equal(outputWrites.length, 0, '出力プレビューは字幕を書き込まない');
    assert.equal(fs.readFileSync(captionsPath(), 'utf8'), outputBefore.captions);
    assert.equal(fs.readFileSync(outputCaptionsPath(), 'utf8'), outputBefore.output);
    await outputPage.close();

    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test('既定の frameEngine でも字幕行をクリックで選べる', { timeout: 60_000 }, async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  try {
    await openPreview(page, '');
    await seekCaption(page, 1, '最初の字幕');
    const point = await captionPoint(page, '最初の字幕');
    await page.mouse.click(point.x, point.y);
    await page.waitForFunction(() => document.getElementById('caption-select-box')?.classList.contains('is-active'));
    const hint = await page.textContent('#edit-hint');
    assert.match(hint, /字幕 1 行目/u);
    assert.match(hint, /最初の字幕/u);
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});
