// Web UI プレビューの画面側の直し（元に戻す・やり直しの分岐、字幕の表示文字、ロック、編集 OFF、
// 部品袋、注釈の再表示、録音の終了、字幕と操作 UI の重なり）を headless Chrome の通しで固定する。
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
const redoKey = process.platform === 'darwin' ? 'Meta+Shift+Z' : 'Control+Shift+Z';

let browser;
const servers = [];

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

async function waitForCheck(check, timeoutMs = 5000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
}

function baseEdit() {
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

function baseCaptions() {
  return {
    default_text_style: { size_px: 40 },
    captions: [
      { id: 'c-0001', start: 0, end: 4, text: '最初の字幕', speaker: null, sourceRef: null, edited: false },
      { id: 'c-0002', start: 5, end: 9, text: '二番目の字幕', speaker: null, sourceRef: null, edited: false },
    ],
  };
}

/** 一時プロジェクトとサーバーを起こす。files は { 相対パス: 文字列 }。 */
async function startProject({ edit = baseEdit(), captions = baseCaptions(), files = {} } = {}) {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akari-webui-client-fix-'));
  fs.mkdirSync(path.join(projectDir, 'assets'), { recursive: true });
  fs.copyFileSync(sourceMedia, path.join(projectDir, 'assets', 'source.mp4'));
  for (const [relative, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(projectDir, relative)), { recursive: true });
    fs.writeFileSync(path.join(projectDir, relative), content);
  }
  fs.writeFileSync(path.join(projectDir, 'edit.json'), JSON.stringify(edit, null, 2));
  if (captions) fs.writeFileSync(path.join(projectDir, 'captions.json'), JSON.stringify(captions, null, 2));
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [serverPath, projectDir, '--port', String(port), '--no-lint'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, AKARI_LANG: 'ja' },
  });
  const entry = { projectDir, child, baseUrl };
  servers.push(entry);
  await waitForServer(`${baseUrl}/api/summary`);
  return {
    ...entry,
    file: relative => path.join(projectDir, relative),
    readJson: relative => JSON.parse(fs.readFileSync(path.join(projectDir, relative), 'utf8')),
  };
}

before(async () => {
  browser = await chromium.launch({
    headless: true,
    ...(systemChrome && fs.existsSync(systemChrome) ? { executablePath: systemChrome } : {}),
  });
});

after(async () => {
  if (browser) await browser.close();
  for (const { child, projectDir } of servers) {
    if (child.exitCode === null) {
      const closed = new Promise(resolve => child.once('close', resolve));
      child.kill('SIGTERM');
      await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 3000))]);
    }
    fs.rmSync(projectDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

async function openPreview(page, baseUrl, query = 'frameEngine=0') {
  await page.goto(`${baseUrl}/${query ? `?${query}` : ''}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.akari?.captionSelect)
    && typeof window.akari?.editMode !== 'undefined'
    && Number(document.getElementById('seek')?.max) > 0);
}

async function seekTo(page, seconds, expectedText = '') {
  await page.waitForFunction(({ value, text }) => {
    const seek = document.getElementById('seek');
    const plate = document.getElementById('caption-plate');
    if (!seek) return false;
    seek.value = String(value);
    seek.dispatchEvent(new Event('input', { bubbles: true }));
    return !text || Boolean(plate?.textContent.includes(text));
  }, { value: seconds, text: expectedText }, { timeout: 10000 });
}

async function captionPoint(page, expectedText) {
  const point = await page.evaluate((text) => {
    const plates = [...document.querySelectorAll('.caption-row-plate')];
    const plate = plates.find(row => row.textContent.includes(text));
    if (!plate) return null;
    const elements = [...plate.querySelectorAll('.akari-caption__line, .akari-caption__resolved-line, .akari-caption__block')];
    const target = elements[0] || plate.querySelector('.akari-caption__plate') || plate;
    const rect = target.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }, expectedText);
  assert.ok(point, `caption ${expectedText} not found`);
  return point;
}

async function setEditMode(page, on) {
  const current = await page.evaluate(() => Boolean(window.akari.editMode));
  if (current !== on) await page.click('#edit-toggle');
  await page.waitForFunction(value => Boolean(window.akari.editMode) === value, on);
}

async function editCaptionText(page, fromText, toText) {
  const point = await captionPoint(page, fromText);
  await page.mouse.dblclick(point.x, point.y);
  await page.waitForSelector('[data-akari-caption-editing="true"]');
  await page.evaluate(() => {
    const editor = document.querySelector('[data-akari-caption-editing="true"]');
    const range = document.createRange();
    range.selectNodeContents(editor);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.type(toText);
  const response = page.waitForResponse(r => r.url().endsWith('/api/caption-write'));
  await page.keyboard.press(commitKey);
  return response;
}

function captionText(project, id) {
  const root = project.readJson('captions.json');
  const list = Array.isArray(root) ? root : root.captions;
  return list.find(caption => caption.id === id)?.text;
}

test('字幕 A→B → 元に戻す → C → やり直し で C のまま（新しい編集でやり直し側を捨てる）', { timeout: 120_000 }, async () => {
  const project = await startProject();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  try {
    await openPreview(page, project.baseUrl);
    await seekTo(page, 1, '最初の字幕');
    await setEditMode(page, true);

    assert.equal((await editCaptionText(page, '最初の字幕', '二度目の字幕')).status(), 200);
    await waitForCheck(() => captionText(project, 'c-0001') === '二度目の字幕', 5000, 'B saved');
    await seekTo(page, 1, '二度目の字幕');

    const undo = page.waitForResponse(r => r.url().endsWith('/api/edit-history/restore'));
    await page.keyboard.press(undoKey);
    assert.equal((await undo).status(), 200);
    await waitForCheck(() => captionText(project, 'c-0001') === '最初の字幕', 5000, 'undo to A');
    await seekTo(page, 1, '最初の字幕');

    let markResponseHeld;
    let releaseResponse;
    const responseHeld = new Promise(resolve => { markResponseHeld = resolve; });
    const responseReleased = new Promise(resolve => { releaseResponse = resolve; });
    await page.route('**/api/caption-write', async route => {
      const response = await route.fetch();
      markResponseHeld();
      await responseReleased;
      await route.fulfill({ response });
    }, { times: 1 });
    const saving = editCaptionText(page, '最初の字幕', '三度目の字幕');
    const earlyRestores = watchWrites(page);
    try {
      assert.equal(await Promise.race([responseHeld.then(() => true), saving.then(() => false)]), true);
      await page.keyboard.press(redoKey);
      await page.waitForTimeout(300);
      assert.ok(!earlyRestores.includes('/api/edit-history/restore'), '保存の応答を待つ間は復元しない');
    } finally {
      releaseResponse();
    }
    assert.equal((await saving).status(), 200);
    await waitForCheck(() => captionText(project, 'c-0001') === '三度目の字幕', 5000, 'C saved');
    await seekTo(page, 1, '三度目の字幕');

    const restores = [];
    page.on('request', request => { if (request.url().endsWith('/api/edit-history/restore')) restores.push(request.url()); });
    await page.keyboard.press(redoKey);
    await page.waitForTimeout(800);
    assert.equal(restores.length, 0, 'やり直し側は新しい編集で捨てられている');
    assert.equal(captionText(project, 'c-0001'), '三度目の字幕', 'やり直しで新しい編集が消えない');

    // 元に戻すは新しい編集（C）を 1 手戻して A に戻り、やり直しで C に進める
    const undo2 = page.waitForResponse(r => r.url().endsWith('/api/edit-history/restore'));
    await page.keyboard.press(undoKey);
    assert.equal((await undo2).status(), 200);
    await waitForCheck(() => captionText(project, 'c-0001') === '最初の字幕', 5000, 'undo C to A');
    await seekTo(page, 1, '最初の字幕');
    const redo2 = page.waitForResponse(r => r.url().endsWith('/api/edit-history/restore'));
    await page.keyboard.press(redoKey);
    assert.equal((await redo2).status(), 200);
    await waitForCheck(() => captionText(project, 'c-0001') === '三度目の字幕', 5000, 'redo to C');
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test('注釈は元に戻すの対象外: 注釈を作った直後の元に戻すは履歴に載った字幕の保存を戻し、注釈は残し、範囲を案内する', { timeout: 120_000 }, async () => {
  const project = await startProject();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  try {
    await openPreview(page, project.baseUrl);
    await seekTo(page, 1, '最初の字幕');
    await setEditMode(page, true);
    assert.equal((await editCaptionText(page, '最初の字幕', '直した字幕')).status(), 200);
    await waitForCheck(() => captionText(project, 'c-0001') === '直した字幕', 5000, 'caption saved');
    const created = await page.evaluate(async () => {
      const response = await fetch('/api/annotations', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sourceT: 1, text: '注釈メモ' }),
      });
      return response.status;
    });
    assert.equal(created, 200);
    await page.waitForTimeout(300);
    const undo = page.waitForResponse(r => r.url().endsWith('/api/edit-history/restore'));
    await page.keyboard.press(undoKey);
    assert.equal((await undo).status(), 200);
    await waitForCheck(() => captionText(project, 'c-0001') === '最初の字幕', 5000, 'caption undone');
    const review = project.readJson('review.json');
    assert.equal(review.annotations.length, 1, '注釈は元に戻すで消えない');
    await page.waitForFunction(() => /注釈/u.test(document.getElementById('edit-hint')?.textContent ?? ''));
  } finally {
    await context.close();
  }
});

test('原文と表示用の文字が違う字幕は選べて動かせるが文字は直接直せず、原文＝表示文字の装飾つき字幕は装飾を保って直せる', { timeout: 120_000 }, async () => {
  // display_policy があると、画面の字幕の text は表示用の文字（display_text）になる
  const captions = {
    default_text_style: { size_px: 40 },
    display_policy: {
      mode: 'single_line_sequential',
      algorithm: 'a4-ja-two-fragment-v1',
      unit_metric: 'ascii-half-other-one-v1',
      max_line_units: 40,
      minimum_fragment_duration_seconds: 0.72,
      locale: 'ja',
    },
    captions: [
      { id: 'c-0001', start: 0, end: 4, text: 'えーと今日は晴れ', display_text: '今日は晴れ！',
        runs: [{ from: 0, to: 2, role: 'emphasis' }], speaker: null, sourceRef: null, edited: false },
      { id: 'c-0002', start: 5, end: 9, text: '装飾つき字幕', display_text: '装飾つき字幕',
        runs: [{ from: 0, to: 2, role: 'emphasis' }], speaker: null, sourceRef: null, edited: false },
    ],
  };
  const project = await startProject({ captions });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const writes = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/api/caption-write')) writes.push(request.postDataJSON());
  });
  try {
    await openPreview(page, project.baseUrl);
    await seekTo(page, 1, '今日は晴れ！');
    await setEditMode(page, true);
    const before = fs.readFileSync(project.file('captions.json'), 'utf8');
    const point = await captionPoint(page, '今日は晴れ！');
    await page.mouse.dblclick(point.x, point.y);
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('[data-akari-caption-editing="true"]'))), false,
      '文字の編集に入らない');
    assert.match(await page.textContent('#edit-hint'), /直接編集はできません/u);
    assert.equal(writes.filter(write => 'text' in (write.patch ?? {})).length, 0);
    assert.equal(fs.readFileSync(project.file('captions.json'), 'utf8'), before);

    // 動かすことはできる
    const movePoint = await captionPoint(page, '今日は晴れ！');
    const move = page.waitForResponse(r => r.url().endsWith('/api/caption-write'));
    await page.mouse.move(movePoint.x, movePoint.y);
    await page.mouse.down();
    await page.mouse.move(movePoint.x + 50, movePoint.y - 30, { steps: 8 });
    await page.mouse.up();
    assert.equal((await move).status(), 200);
    await waitForCheck(() => Boolean(project.readJson('captions.json').captions[0].text_style?.position), 5000, 'moved');
    const moved = project.readJson('captions.json').captions[0];
    assert.equal(moved.text, 'えーと今日は晴れ');
    assert.equal(moved.display_text, '今日は晴れ！');
    assert.deepEqual(moved.runs, [{ from: 0, to: 2, role: 'emphasis' }]);

    // 原文＝表示文字の装飾つき字幕は今までどおり直せて装飾が残る
    await seekTo(page, 6, '装飾つき字幕');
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
    await page.keyboard.type('です');
    const save = page.waitForResponse(r => r.url().endsWith('/api/caption-write'));
    await page.keyboard.press(commitKey);
    assert.equal((await save).status(), 200);
    await waitForCheck(() => captionText(project, 'c-0002') === '装飾つき字幕です', 5000, 'decorated saved');
    const decorated = project.readJson('captions.json').captions[1];
    assert.equal(decorated.display_text, '装飾つき字幕です');
    assert.deepEqual(decorated.runs, [{ from: 0, to: 2, role: 'emphasis' }]);
  } finally {
    await context.close();
  }
});

function lockEdit() {
  const edit = baseEdit();
  edit.tracks.push(
    { id: 'v3', lane: 'visual', items: [
      { id: 'overlay-locked', at: 0, duration: 300, locked: true,
        source: { kind: 'html', path: 'overlays/locked.html' } },
    ] },
    { id: 'v4', lane: 'visual', items: [
      { id: 'group-locked', name: 'ロックしたグループ', at: 0, duration: 300, locked: true,
        transform: { x: 0, y: 0 }, source: { kind: 'group' },
        items: [
          { id: 'group-a', at: 0, duration: 300, source: { kind: 'html', path: 'overlays/group-a.html' } },
          { id: 'group-b', at: 0, duration: 300, source: { kind: 'html', path: 'overlays/group-b.html' } },
        ] },
    ] },
    { id: 'v5', lane: 'visual', items: [
      { id: 'layer-locked', at: 0, duration: 300, locked: true, transform: { x: 0, y: 0, scale: 0.3 },
        source: { kind: 'media', src: 'main', in: 0, out: 10 } },
    ] },
  );
  return edit;
}

const LOCK_FILES = {
  'overlays/locked.html': '<div class="locked-root" style="position:absolute;inset:0">'
    + '<div class="locked" style="position:absolute;left:80px;top:300px;width:260px;height:70px;background:#543;color:#fff;font:24px sans-serif">ロック中の文字</div>'
    + '<div class="locked-2" style="position:absolute;left:80px;top:420px;width:260px;height:70px;background:#654;color:#fff;font:24px sans-serif">二つ目</div>'
    + '</div>',
  'overlays/group-a.html': '<div class="ga" style="position:absolute;left:700px;top:60px;width:220px;height:70px;background:#345;color:#fff;font:24px sans-serif">グループA</div>',
  'overlays/group-b.html': '<div class="gb" style="position:absolute;left:700px;top:160px;width:220px;height:70px;background:#456;color:#fff;font:24px sans-serif">グループB</div>',
};

async function centerOf(page, selector) {
  const point = await page.evaluate(selector => {
    const element = document.querySelector(selector);
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }, selector);
  assert.ok(point, `missing ${selector}`);
  return point;
}

async function dragAt(page, point, dx, dy) {
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + dx, point.y + dy, { steps: 6 });
  await page.mouse.up();
}

async function openOverlayPreview(page, baseUrl) {
  await page.goto(`${baseUrl}/?frameEngine=0`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.akari?.interaction && window.akari?.editMode !== undefined
    && window.akari?.state?.summary?.tree?.length > 0
    && document.querySelector('[data-overlay-id="overlay-locked"] .locked')
    && window.akari?.lockedIds?.size > 0));
}

async function withLockPage(run) {
  const project = await startProject({ edit: lockEdit(), files: LOCK_FILES });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const writes = [];
  page.on('request', request => {
    if (['POST', 'PUT'].includes(request.method()) && /\/api\/(item-write|item-write-batch|edit\.json|overlay-html)$/u.test(request.url())) {
      writes.push(request.url());
    }
  });
  try {
    await openOverlayPreview(page, project.baseUrl);
    await setEditMode(page, true);
    const before = fs.readFileSync(project.file('edit.json'), 'utf8');
    await run({ page, project, writes });
    assert.equal(fs.readFileSync(project.file('edit.json'), 'utf8'), before, 'edit.json は変わらない');
  } finally {
    await context.close();
  }
}

test('ロック: 1 つのロックしたグループとその中の部品は選べるがドラッグで動かない', { timeout: 120_000 }, async () => {
  await withLockPage(async ({ page, writes }) => {
    const groupPoint = await centerOf(page, '[data-overlay-id="group-a"] .ga');
    await page.mouse.click(groupPoint.x, groupPoint.y);
    await page.waitForFunction(() => window.akari.interaction?.selectedId === 'group-locked');
    assert.match(await page.textContent('#edit-hint'), /ロック中/u);
    await dragAt(page, groupPoint, 40, 25);
    await page.waitForTimeout(700);
    assert.deepEqual(writes, [], 'ロックしたグループのドラッグは書き込まない');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.akari.interaction?.selectedId === 'group-a');
    await dragAt(page, groupPoint, 40, 25);
    await page.waitForFunction(() => document.querySelector('#edit-hint')?.textContent.includes('親「ロックしたグループ」'));
    assert.match(await page.textContent('#edit-hint'), /ロック中/u);
    await page.waitForTimeout(700);
    assert.deepEqual(writes, [], 'ロックしたグループの中の部品も書き込まない');
  });
});

test('ロック: ロックした部品の内部要素は矢印で動かない', { timeout: 120_000 }, async () => {
  await withLockPage(async ({ page, writes }) => {
    const lockedPoint = await centerOf(page, '[data-overlay-id="overlay-locked"] .locked');
    await page.mouse.click(lockedPoint.x, lockedPoint.y);
    await page.waitForFunction(() => window.akari.interaction?.selectedId === 'overlay-locked');
    if (!(await page.evaluate(() => window.akari.interaction?.elementFocus))) await page.keyboard.press('Enter');
    await page.waitForFunction(() => Boolean(window.akari.interaction?.elementFocus));
    for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(900);
    assert.deepEqual(writes, [], 'ロックした部品の内部要素は矢印で書き込まない');
  });
});

test('ロック: ロックした部品の文字はダブルクリックで編集に入らない', { timeout: 120_000 }, async () => {
  await withLockPage(async ({ page, writes }) => {
    const lockedPoint = await centerOf(page, '[data-overlay-id="overlay-locked"] .locked');
    await page.mouse.click(lockedPoint.x, lockedPoint.y);
    await page.waitForFunction(() => window.akari.interaction?.selectedId === 'overlay-locked');
    await page.mouse.dblclick(lockedPoint.x, lockedPoint.y);
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('[data-overlay-id="overlay-locked"] [contenteditable="true"]'))), false,
      'ロックした部品の文字は編集に入らない');
    assert.deepEqual(writes, []);
  });
});

test('ロック: ロックした追加映像は選べるがドラッグで動かず、クロップ・パースのボタンも出ない', { timeout: 120_000 }, async () => {
  await withLockPage(async ({ page, writes }) => {
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-layer-id="layer-locked"]');
      return el && el.getBoundingClientRect().width > 10;
    }, null, { timeout: 15000 });
    const layerPoint = await centerOf(page, '[data-layer-id="layer-locked"]');
    await page.mouse.click(layerPoint.x, layerPoint.y);
    await page.waitForFunction(() => document.getElementById('layer-select-box')?.style.display === 'block'
      || document.getElementById('layer-select-box')?.style.display === '', null, { timeout: 5000 });
    assert.match(await page.textContent('#edit-hint'), /layer-locked/u, '選ぶことはできる');
    await dragAt(page, layerPoint, 50, 30);
    await page.waitForTimeout(700);
    assert.deepEqual(writes, [], 'ロックした追加映像のドラッグは書き込まない');
    const toggles = await page.evaluate(() => ({
      crop: document.getElementById('layer-crop-toggle')?.style.display ?? 'none',
      perspective: document.getElementById('layer-perspective-toggle')?.style.display ?? 'none',
    }));
    assert.equal(toggles.crop, 'none', 'ロックした追加映像にはクロップのボタンを出さない');
    assert.equal(toggles.perspective, 'none', 'ロックした追加映像にはパースのボタンを出さない');
  });
});

function twoCutEdit() {
  const edit = baseEdit();
  edit.tracks[0].items = [
    { id: 'cut-1', at: 0, duration: 150, source: { kind: 'media', src: 'main', in: 0, out: 5 } },
    { id: 'cut-2', at: 150, duration: 150, source: { kind: 'media', src: 'main', in: 5, out: 10 } },
  ];
  return edit;
}

function watchWrites(page) {
  const writes = [];
  page.on('request', request => {
    if (['POST', 'PUT'].includes(request.method()) && /\/api\/(edit\.json|item-write(?:-batch)?|edit-history\/restore|caption-write)$/u.test(request.url())) {
      writes.push(new URL(request.url()).pathname);
    }
  });
  return writes;
}

test('編集 OFF では元に戻す・やり直しが効かず、編集 ON にすれば効く', { timeout: 120_000 }, async () => {
  const project = await startProject();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const writes = watchWrites(page);
  try {
    await openPreview(page, project.baseUrl);
    await seekTo(page, 1, '最初の字幕');
    await setEditMode(page, true);
    assert.equal((await editCaptionText(page, '最初の字幕', '直した字幕')).status(), 200);
    await waitForCheck(() => captionText(project, 'c-0001') === '直した字幕', 5000, 'caption saved');
    await setEditMode(page, false);
    writes.length = 0;
    await page.keyboard.press(undoKey);
    await page.waitForTimeout(700);
    assert.deepEqual(writes, [], '編集 OFF の元に戻すは復元しない');
    assert.equal(captionText(project, 'c-0001'), '直した字幕');
    assert.match(await page.textContent('#edit-hint'), /編集ボタンを ON/u);

    await setEditMode(page, true);
    const undo = page.waitForResponse(r => r.url().endsWith('/api/edit-history/restore'));
    await page.keyboard.press(undoKey);
    assert.equal((await undo).status(), 200);
    await waitForCheck(() => captionText(project, 'c-0001') === '最初の字幕', 5000, 'undo with edit on');
  } finally {
    await context.close();
  }
});

test('編集 OFF ではカットの変更・追加・移動・削除ができない（カットの情報は見られる）', { timeout: 120_000 }, async () => {
  const project = await startProject({ edit: twoCutEdit() });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const writes = watchWrites(page);
  try {
    await openPreview(page, project.baseUrl);
    const before = fs.readFileSync(project.file('edit.json'), 'utf8');
    const seekBox = await page.locator('#seek').boundingBox();
    await page.mouse.dblclick(seekBox.x + seekBox.width * 0.2, seekBox.y + seekBox.height / 2);
    await page.waitForFunction(() => document.getElementById('cut-info-popup')?.hidden === false);
    assert.match(await page.textContent('#cut-info-content'), /カット #1/u, 'カットの情報は見られる');
    // ボタンを押しても（disabled を外して押しても）書き込まない
    await page.evaluate(() => {
      for (const id of ['cut-apply-btn', 'cut-add-after-btn', 'cut-move-down-btn', 'cut-delete-btn']) {
        const button = document.getElementById(id);
        button.disabled = false;
        button.click();
      }
    });
    await page.waitForTimeout(800);
    assert.deepEqual(writes, [], '編集 OFF ではカットを書き込まない');
    assert.equal(fs.readFileSync(project.file('edit.json'), 'utf8'), before);

    // 開き直すと入力とボタンは止まっていて、編集 ON にすると使える
    await page.keyboard.press('Escape');
    await page.mouse.dblclick(seekBox.x + seekBox.width * 0.2, seekBox.y + seekBox.height / 2);
    await page.waitForFunction(() => document.getElementById('cut-info-popup')?.hidden === false);
    const off = await page.evaluate(() => ({
      apply: document.getElementById('cut-apply-btn')?.disabled,
      remove: document.getElementById('cut-delete-btn')?.disabled,
      input: document.getElementById('cut-inp-in')?.readOnly,
    }));
    assert.deepEqual(off, { apply: true, remove: true, input: true });
    await page.evaluate(() => document.getElementById('edit-toggle').click());
    await page.waitForFunction(() => window.akari.editMode === true);
    assert.equal(await page.evaluate(() => document.getElementById('cut-delete-btn')?.disabled), false);
    const put = page.waitForResponse(r => r.url().endsWith('/api/edit.json') && r.request().method() === 'PUT');
    await page.evaluate(() => document.getElementById('cut-delete-btn').click());
    assert.equal((await put).status(), 200);
  } finally {
    await context.close();
  }
});

test('未展開の部品袋は Web UI では 1 つの部品として選べて枠が出て動かせ、子だけが選ばれて枠も移動先も無い状態を作らない', { timeout: 120_000 }, async () => {
  const edit = baseEdit();
  edit.tracks.push({ id: 'v3', lane: 'visual', items: [
    { id: 'bag', name: '部品袋', at: 0, duration: 300, source: { kind: 'html', path: 'overlays/card.html' } },
  ] }, { id: 'v4', lane: 'visual', items: [
    { id: 'group-main', name: 'グループ', at: 0, duration: 300, transform: { x: 0, y: 0 }, source: { kind: 'group' },
      items: [{ id: 'group-a', at: 0, duration: 300, source: { kind: 'html', path: 'overlays/group-a.html' } }] },
  ] });
  const project = await startProject({ edit, files: {
    'overlays/card.html': '<div class="card" style="position:absolute;inset:0">'
      + '<style>.card .heading,.card .body{position:absolute;color:#fff;background:#235;font:28px sans-serif;padding:8px}</style>'
      + '<h1 class="heading" data-akari-part="A" style="left:80px;top:80px;margin:0">見出し</h1>'
      + '<p class="body" data-akari-part="B" style="left:80px;top:200px;margin:0">本文</p>'
      + '</div>',
    'overlays/group-a.html': LOCK_FILES['overlays/group-a.html'],
  } });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  try {
    await page.goto(`${project.baseUrl}/?frameEngine=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.akari?.interaction && window.akari?.state?.summary?.tree?.length > 0
      && document.querySelector('[data-overlay-id="bag"] [data-akari-part="A"]')));
    await setEditMode(page, true);
    await page.waitForFunction(() => {
      const part = document.querySelector('[data-overlay-id="bag"] [data-akari-part="A"]');
      if (!part) return false;
      const box = part.getBoundingClientRect();
      return document.elementsFromPoint(box.x + box.width / 2, box.y + box.height / 2).includes(part);
    });
    const partPoint = await centerOf(page, '[data-overlay-id="bag"] [data-akari-part="A"]');
    await page.mouse.click(partPoint.x, partPoint.y);
    await page.waitForFunction(() => Boolean(window.akari.interaction?.selectedId));
    // 中へ入る操作（Enter）でも、描画先の無い子だけが選ばれた状態にならない
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    const state = await page.evaluate(() => {
      const id = window.akari.interaction.selectedId;
      const frame = document.querySelector('.akari-interaction-selection-frame');
      return {
        id,
        container: Boolean(document.querySelector(`[data-overlay-id="${CSS.escape(String(id))}"]`)),
        frameVisible: Boolean(frame && !frame.hidden && frame.getBoundingClientRect().width > 4),
      };
    });
    assert.equal(state.container, true, `選んだ対象 ${state.id} の描画先がある`);
    assert.equal(state.frameVisible, true, `選んだ対象 ${state.id} に枠が出る`);
    assert.equal(state.id, 'bag', '未展開の部品袋は 1 つの部品として選ぶ');
    // 1 つの部品なので Enter は文字の編集に入る。抜けてから動かす
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-akari-interaction-editing="true"]'));
    await page.mouse.click(partPoint.x, partPoint.y);
    await page.waitForFunction(() => window.akari.interaction?.selectedId === 'bag');
    const write = page.waitForResponse(r => r.url().endsWith('/api/item-write'));
    await dragAt(page, partPoint, 30, 20);
    assert.equal((await write).status(), 200);
    await waitForCheck(() => {
      const bag = project.readJson('edit.json').tracks.find(track => track.id === 'v3').items[0];
      return Number(bag.transform?.x) !== 0 && bag.transform?.x !== undefined;
    }, 5000, 'bag moved');
    // グループは従来どおりグループとして選べる
    const groupPoint = await centerOf(page, '[data-overlay-id="group-a"] .ga');
    await page.mouse.click(groupPoint.x, groupPoint.y);
    await page.waitForFunction(() => window.akari.interaction?.selectedId === 'group-main');
  } finally {
    await context.close();
  }
});

test('カットの無い（HTML だけの）動画でも保存済みの注釈を一覧から選んで移動し、映像上に再表示できる', { timeout: 120_000 }, async () => {
  const edit = {
    version: 2,
    output: { width: 1280, height: 720, fps: 30 },
    sources: [],
    tracks: [
      { id: 'v1', lane: 'visual', items: [
        { id: 'card', at: 0, duration: 300, source: { kind: 'html', path: 'overlays/card.html' } },
      ] },
    ],
  };
  const project = await startProject({ edit, captions: null, files: {
    'overlays/card.html': '<div style="position:absolute;inset:0;background:#123;color:#fff;font:48px sans-serif">HTML だけの動画</div>',
  } });
  const created = await fetch(`${project.baseUrl}/api/annotations`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sourceT: 4, point: [0.5, 0.5], text: '4 秒の注釈' }),
  });
  assert.equal(created.status, 200, await created.text());
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  try {
    await page.goto(`${project.baseUrl}/?frameEngine=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Number(document.getElementById('seek')?.max) > 5);
    await page.waitForSelector('[data-annotation-row="a-0001"]', { state: 'attached' });
    await page.evaluate(() => {
      const panel = document.getElementById('annotation-panel');
      if (panel) panel.hidden = false;
    });
    await page.evaluate(() => document.querySelector('[data-annotation-select="a-0001"]').click());
    await page.waitForFunction(() => Math.abs(Number(document.getElementById('seek').value) - 4) < 0.1, null, { timeout: 5000 });
    // 4 秒の位置で注釈の印が映像上に出る（作成時と同じ時刻の持ち方で逆変換できる）
    await page.waitForFunction(() => Boolean(document.querySelector('#annotation-marks [data-annotation-mark="a-0001"]')), null, { timeout: 5000 });
  } finally {
    await context.close();
  }
});

test('字幕と重なる追加映像のクロップのハンドルは、字幕の選択に横取りされない', { timeout: 120_000 }, async () => {
  const edit = baseEdit();
  edit.tracks.push({ id: 'v3', lane: 'visual', items: [
    { id: 'layer-crop', at: 0, duration: 300, transform: { x: 0, y: 0, scale: 0.5 },
      source: { kind: 'media', src: 'main', in: 0, out: 10 } },
  ] });
  const captions = {
    default_text_style: { size_px: 56 },
    captions: [
      { id: 'c-0001', start: 0, end: 9, text: '重なる位置の長い字幕です重なる位置の長い字幕です', speaker: null, sourceRef: null, edited: false,
        text_style: { text_anchor: 'mc', position: { x: 0.5, y: 0.75 } } },
    ],
  };
  const project = await startProject({ edit, captions });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const captionWrites = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/api/caption-write')) captionWrites.push(request.postDataJSON());
  });
  try {
    await openPreview(page, project.baseUrl);
    await seekTo(page, 1, '重なる位置');
    await setEditMode(page, true);
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-layer-id="layer-crop"]');
      return el && el.getBoundingClientRect().width > 10;
    }, null, { timeout: 15000 });
    // 字幕と重ならない上の方で追加映像を選び、クロップのモードへ
    const layerRect = await page.evaluate(() => {
      const r = document.querySelector('[data-layer-id="layer-crop"]').getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    });
    await page.mouse.click(layerRect.left + layerRect.width / 2, layerRect.top + layerRect.height * 0.2);
    await page.waitForFunction(() => document.getElementById('layer-crop-toggle')?.style.display !== 'none');
    // （クロップの切り替えボタンは字幕と重ならない位置にあるので、ここではボタンの押下を直接送る）
    await page.evaluate(() => {
      const toggle = document.getElementById('layer-crop-toggle');
      toggle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1 }));
      toggle.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
    });
    await page.waitForFunction(() => document.getElementById('layer-crop-box')?.style.display !== 'none');
    // 下のハンドルは下半分がクロップ枠の外で切れているので、見えている上半分を押す
    const handle = await page.evaluate(() => {
      const r = document.querySelector('[data-akari-crop-handle="s"]').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height * 0.25 };
    });
    const overlap = await page.evaluate(({ x, y }) => [...document.querySelectorAll('.caption-row-plate')].some(plate => {
      const r = plate.getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    }), handle);
    assert.equal(overlap, true, '前提: クロップの下のハンドルが字幕と重なっている');
    const write = page.waitForResponse(r => r.url().endsWith('/api/item-write'), { timeout: 8000 });
    await page.mouse.move(handle.x, handle.y);
    await page.mouse.down();
    await page.mouse.move(handle.x, handle.y - 40, { steps: 6 });
    await page.mouse.up();
    assert.equal((await write).status(), 200, 'クロップのハンドルの操作が保存される');
    assert.deepEqual(captionWrites, [], '字幕は選ばれず動かない');
    await waitForCheck(() => {
      const item = project.readJson('edit.json').tracks.find(track => track.id === 'v3').items[0];
      return Boolean(item.crop) || Boolean(item.source?.crop);
    }, 5000, 'crop saved');
  } finally {
    await context.close();
  }
});

function findVisualItem(edit, id) {
  const visit = items => {
    for (const item of items) {
      if (item.id === id) return item;
      const found = visit(item.items ?? []);
      if (found) return found;
    }
  };
  return visit(edit.tracks.flatMap(track => track.items ?? []));
}

async function saveOverlayText(page, text) {
  const editor = page.locator('[data-akari-interaction-editing="true"]');
  await editor.fill(text);
  const response = page.waitForResponse(r => r.url().endsWith('/api/item-write'));
  await editor.press('Enter');
  return response;
}

test('ロック中の文字枠はダブルクリックと Enter で保存でき、HTML 経路はどちらでも開かない', { timeout: 60000 }, async () => {
  const files = { ...LOCK_FILES, 'overlays/locked.html': LOCK_FILES['overlays/locked.html']
    .replace('class="locked"', 'class="locked" data-akari-slot="label"')
    .replace('>ロック中の文字</div>', '><strong>ロック中の文字</strong></div>') };
  const project = await startProject({ edit: lockEdit(), files });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    await openOverlayPreview(page, project.baseUrl);
    await setEditMode(page, true);
    const point = await centerOf(page, '[data-overlay-id="overlay-locked"] .locked strong');
    const before = findVisualItem(project.readJson('edit.json'), 'overlay-locked');
    await page.mouse.dblclick(point.x, point.y);
    assert.equal((await saveOverlayText(page, 'ダブルクリック')).status(), 200);
    await page.waitForFunction(() => document.querySelector('[data-akari-slot="label"]')?.textContent === 'ダブルクリック');
    await page.mouse.click(point.x, point.y);
    await page.keyboard.press('Enter');
    assert.equal((await saveOverlayText(page, 'Enter')).status(), 200);
    const after = findVisualItem(project.readJson('edit.json'), 'overlay-locked');
    assert.deepEqual(after, { ...before, source: { ...before.source, params: { label: 'Enter' } } });
    assert.equal(fs.readFileSync(project.file('overlays/locked.html'), 'utf8'), files['overlays/locked.html']);

    const plain = await centerOf(page, '[data-overlay-id="overlay-locked"] .locked-2');
    await page.mouse.dblclick(plain.x, plain.y);
    assert.equal(await page.locator('[data-akari-interaction-editing="true"]').count(), 0);
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('[data-akari-interaction-editing="true"]').count(), 0);
  } finally {
    await context.close();
  }
});

test('時間外のロック済みの子もグループの移動を止め、Alt ドラッグは部品とグループを複製する', { timeout: 60000 }, async () => {
  const edit = lockEdit();
  const group = findVisualItem(edit, 'group-locked');
  delete group.locked;
  Object.assign(group.items[1], { at: 150, duration: 100, locked: true, hidden: true, opacity: 0 });
  const project = await startProject({ edit, files: LOCK_FILES });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    await openOverlayPreview(page, project.baseUrl);
    await setEditMode(page, true);
    const point = await centerOf(page, '[data-overlay-id="group-a"] .ga');
    const writes = watchWrites(page);
    await dragAt(page, point, 45, 15);
    await page.waitForTimeout(250);
    assert.deepEqual(writes, [], '非表示のロック済みの子がいるグループは書き込まない');
    await page.waitForFunction(() => document.querySelector('#edit-hint')?.textContent.includes('中の'));
    assert.equal(await page.locator('.akari-interaction-selection-frame.is-locked').count(), 1);
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(450);
    assert.deepEqual(findVisualItem(project.readJson('edit.json'), 'group-locked'), group);
    for (const [id, hit] of [
      ['group-locked', point],
      ['overlay-locked', await centerOf(page, '[data-overlay-id="overlay-locked"] .locked')],
    ]) {
      const response = page.waitForResponse(r => r.url().endsWith('/api/item-write'));
      await page.keyboard.down('Alt');
      try { await dragAt(page, hit, 55, 25); } finally { await page.keyboard.up('Alt'); }
      const saved = await response;
      assert.equal(saved.status(), 200, await saved.text());
      const doc = project.readJson('edit.json');
      assert.deepEqual(findVisualItem(doc, id), findVisualItem(edit, id));
      assert.equal(findVisualItem(doc, `${id}-copy-1`)?.locked, false);
      assert.notEqual(findVisualItem(doc, `${id}-copy-1`)?.transform?.x, 0);
    }
  } finally {
    await context.close();
  }
});

test('断片内の要素を移動して再読み込みした後も、名前のない文字を編集できる', { timeout: 60000 }, async () => {
  const edit = lockEdit();
  delete findVisualItem(edit, 'overlay-locked').locked;
  const project = await startProject({ edit, files: LOCK_FILES });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    const element = '[data-overlay-id="overlay-locked"] .locked';
    await openOverlayPreview(page, project.baseUrl);
    await setEditMode(page, true);
    const point = await centerOf(page, element);
    await page.mouse.click(point.x, point.y);
    const move = page.waitForResponse(r => r.url().endsWith('/api/item-write'));
    await dragAt(page, point, 45, 15);
    const moved = await move;
    assert.equal(moved.status(), 200, await moved.text());
    const elements = findVisualItem(project.readJson('edit.json'), 'overlay-locked').source.elements;
    assert.notEqual(elements?.['.locked[0]']?.style?.translate, undefined);
    assert.equal(fs.readFileSync(project.file('overlays/locked.html'), 'utf8'), LOCK_FILES['overlays/locked.html']);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(selector => {
      const el = document.querySelector(selector);
      return Boolean(window.akari?.interaction && el?.style.translate);
    }, element);
    await setEditMode(page, true);
    const movedPoint = await centerOf(page, element);
    await page.mouse.dblclick(movedPoint.x, movedPoint.y);
    await page.waitForSelector('[data-akari-interaction-editing="true"]', { timeout: 3000 });
    const saved = await saveOverlayText(page, '移動後の文字');
    assert.equal(saved.status(), 200, await saved.text());
    assert.match(await saved.request().headerValue('x-akari-expected-fragment-hash'), /^sha256:[a-f0-9]{64}$/u);
    assert.match(fs.readFileSync(project.file('overlays/locked.html'), 'utf8'), />移動後の文字<\/div>/u);
    assert.deepEqual(findVisualItem(project.readJson('edit.json'), 'overlay-locked').source.elements, elements);
  } finally {
    await context.close();
  }
});

test('同じ断片の別の文字を二つのタブで編集すると後の保存は 409 になり、先の変更を読み直す', { timeout: 60000 }, async () => {
  const edit = lockEdit();
  delete findVisualItem(edit, 'overlay-locked').locked;
  const project = await startProject({ edit, files: LOCK_FILES });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const first = await context.newPage();
    const second = await context.newPage();
    for (const [page, selector] of [[first, '.locked'], [second, '.locked-2']]) {
      await openOverlayPreview(page, project.baseUrl);
      await setEditMode(page, true);
      const point = await centerOf(page, `[data-overlay-id="overlay-locked"] ${selector}`);
      await page.mouse.dblclick(point.x, point.y);
      await page.waitForSelector('[data-akari-interaction-editing="true"]');
    }
    const writes = watchWrites(second);
    const saved = await saveOverlayText(first, 'First');
    assert.equal(saved.status(), 200, await saved.text());
    const rejected = await saveOverlayText(second, 'Second');
    assert.equal(rejected.status(), 409);
    assert.match(await saved.request().headerValue('x-akari-expected-fragment-hash'), /^sha256:[a-f0-9]{64}$/u);
    await second.waitForFunction(() => document.querySelector('#write-error-message')?.textContent.includes('ほかで変更されました'));
    await second.waitForFunction(() => document.querySelector('[data-overlay-id="overlay-locked"] .locked')?.textContent === 'First');
    assert.deepEqual(writes, ['/api/item-write']);
    const html = fs.readFileSync(project.file('overlays/locked.html'), 'utf8');
    assert.match(html, /First/u);
    assert.match(html, /二つ目/u);
    assert.doesNotMatch(html, /Second/u);
  } finally {
    await context.close();
  }
});

for (const [count, endpoint] of [[1, '/api/item-write'], [2, '/api/item-write-batch']]) {
  test(`字幕の保存待ち中に動かした部品 ${count} 件は、ドラッグ確定時の位置キーを保存する`, { timeout: 60000 }, async () => {
    const edit = lockEdit();
    const files = { ...LOCK_FILES };
    const ids = ['a', 'b'].slice(0, count).map(letter => {
      const id = `motion-${letter}`;
      const fragment = `overlays/${id}.html`;
      files[fragment] = LOCK_FILES[`overlays/group-${letter}.html`].replace('700px', '400px');
      edit.tracks[2].items.push({
        id, at: 0, duration: 300, source: { kind: 'html', path: fragment },
        keyframes: [{ t: 0, transform: { x: 0 } }, { t: 240, transform: { x: 0 } }],
      });
      return id;
    });
    const project = await startProject({ edit, files });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const page = await context.newPage();
      await openOverlayPreview(page, project.baseUrl);
      await seekTo(page, 1, '最初の字幕');
      await setEditMode(page, true);
      const { promise: held, resolve: markHeld } = Promise.withResolvers();
      const { promise: released, resolve: release } = Promise.withResolvers();
      await page.route('**/api/caption-write', async route => {
        const response = await route.fetch();
        markHeld();
        await released;
        await route.fulfill({ response });
      }, { times: 1 });
      const saving = editCaptionText(page, '最初の字幕', '保存待ちの字幕');
      try {
        assert.equal(await Promise.race([held.then(() => true), saving.then(() => false)]), true);
        const first = await centerOf(page, '[data-overlay-id="motion-a"] .ga');
        if (count === 2) {
          await page.mouse.click(first.x, first.y);
          const second = await centerOf(page, '[data-overlay-id="motion-b"] .gb');
          await page.keyboard.down('Shift');
          try { await page.mouse.click(second.x, second.y); } finally { await page.keyboard.up('Shift'); }
          assert.deepEqual(await page.evaluate(() => window.akari.interaction.selectedIds), ids);
        }
        const writes = watchWrites(page);
        await dragAt(page, first, 45, 15);
        await seekTo(page, 5, '二番目の字幕');
        assert.deepEqual(writes, [], '字幕の保存が応答するまで部品を送信しない');
      } finally {
        release();
      }
      const saved = await page.waitForResponse(r => r.url().endsWith(endpoint));
      assert.equal((await saving).status(), 200);
      assert.equal(saved.status(), 200, await saved.text());
      const body = saved.request().postDataJSON();
      const commands = count === 1 ? [body] : body.writes;
      assert.deepEqual(commands.map(command => [command.itemId, command.playheadSeconds]),
        ids.map(id => [id, 1]));
      const persisted = project.readJson('edit.json');
      for (const id of ids) {
        const keys = findVisualItem(persisted, id).keyframes;
        assert.deepEqual(keys.map(key => key.t), [0, 30, 240]);
        assert.ok(keys[1].transform.x > 0);
      }
    } finally {
      await context.close();
    }
  });
}

test('他タブの変更は履歴の境界になり、通知が届かなくても期待ハッシュで復元を止める', { timeout: 60000 }, async () => {
  const project = await startProject();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const first = await context.newPage();
    const second = await context.newPage();
    for (const page of [first, second]) {
      await openPreview(page, project.baseUrl);
      await seekTo(page, 1, '最初の字幕');
      await setEditMode(page, true);
    }
    await second.bringToFront();
    assert.equal((await editCaptionText(second, '最初の字幕', '他タブ')).status(), 200);
    await seekTo(first, 1, '他タブ');
    const writes = watchWrites(first);
    await first.bringToFront();
    await first.keyboard.press(undoKey);
    await first.waitForTimeout(400);
    assert.deepEqual(writes, []);
    assert.equal(captionText(project, 'c-0001'), '他タブ');

    // Simulate a suppressed watch notification deterministically, independent of file watcher timing.
    await first.routeWebSocket(/.*/, () => {});
    await first.reload();
    await openPreview(first, project.baseUrl);
    await seekTo(first, 1, '他タブ');
    await setEditMode(first, true);
    assert.equal((await editCaptionText(first, '他タブ', '自分の変更')).status(), 200);
    const captions = project.readJson('captions.json');
    captions.captions[1].text = '通知のない変更';
    fs.writeFileSync(project.file('captions.json'), JSON.stringify(captions));
    const undo = first.waitForResponse(r => r.url().endsWith('/api/edit-history/restore'));
    await first.keyboard.press(undoKey);
    const rejected = await undo;
    assert.equal(rejected.status(), 409);
    const expected = rejected.request().postDataJSON().expectedHashes;
    for (const name of ['edit.json', 'captions.json']) assert.match(expected[name], /^sha256:[a-f0-9]{64}$/u);
    assert.equal(captionText(project, 'c-0001'), '自分の変更');
    assert.equal(captionText(project, 'c-0002'), '通知のない変更');
  } finally {
    await context.close();
  }
});

test('カットの射影を読み取った後に正本が変わると PUT を 409 で止める', { timeout: 60000 }, async () => {
  const project = await startProject({ edit: twoCutEdit() });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    await page.routeWebSocket(/.*/, () => {});
    await openPreview(page, project.baseUrl);
    await setEditMode(page, true);
    await seekTo(page, 1);
    await page.locator('#seek').dispatchEvent('dblclick');
    await page.locator('#cut-inp-speed').fill('1.2');
    await page.route('**/api/edit.json', async route => {
      const edit = project.readJson('edit.json');
      findVisualItem(edit, 'cut-1').source.speed = 1.5;
      fs.writeFileSync(project.file('edit.json'), JSON.stringify(edit));
      await route.continue();
    }, { times: 1 });
    const response = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().endsWith('/api/edit.json'));
    await page.click('#cut-apply-btn');
    const rejected = await response;
    assert.equal(rejected.status(), 409);
    assert.match(await rejected.request().headerValue('x-akari-expected-edit-hash'), /^sha256:[a-f0-9]{64}$/u);
    await page.waitForFunction(() => document.querySelector('#write-error-message')?.textContent.includes('ほかで変更されました'));
    await page.waitForFunction(() => window.akari.state.summary.cuts[0].speed === 1.5);
    assert.equal(await page.locator('#cut-inp-speed').inputValue(), '1.2');
    assert.equal(findVisualItem(project.readJson('edit.json'), 'cut-1').source.speed, 1.5);
  } finally {
    await context.close();
  }
});

test('字幕原文の取得に失敗したときは選べるが文字編集を開かない', { timeout: 60000 }, async () => {
  const project = await startProject();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    await page.route(url => url.pathname === '/captions.json', route => route.fulfill({ status: 503 }));
    await openPreview(page, project.baseUrl);
    await seekTo(page, 1, '最初の字幕');
    await setEditMode(page, true);
    const point = await captionPoint(page, '最初の字幕');
    await page.mouse.dblclick(point.x, point.y);
    await page.waitForFunction(() => window.akari.captionSelect.getSelectionInfo()?.editBlockMessageKey
      || document.querySelector('[data-akari-caption-editing="true"]'));
    assert.equal(await page.locator('[data-akari-caption-editing="true"]').count(), 0);
    assert.equal(await page.evaluate(() => window.akari.captionSelect.getSelectionInfo()?.editBlockMessageKey),
      'preview.captionSelect.error.sourceUnavailable');
    const response = page.waitForResponse(r => r.url().endsWith('/api/caption-write'));
    await dragAt(page, point, -40, -35);
    assert.equal((await response).status(), 200);
  } finally {
    await context.close();
  }
});

test('字幕と重なる追加映像のパース角度と解除は実際の入力を受け取る', { timeout: 60000 }, async () => {
  const edit = baseEdit();
  edit.tracks.push({ id: 'v3', lane: 'visual', items: [
    { id: 'layer-persp', at: 0, duration: 300, transform: { x: -125, y: 0, scale: 0.4 },
      source: { kind: 'media', src: 'main', in: 0, out: 10 } },
  ] });
  const project = await startProject({ edit });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    await page.routeWebSocket(/.*/, () => {});
    await openPreview(page, project.baseUrl);
    await seekTo(page, 1, '最初の字幕');
    await setEditMode(page, true);
    const point = await centerOf(page, '[data-layer-id="layer-persp"]');
    await page.mouse.click(point.x, point.y);
    await page.locator('#layer-perspective-toggle').waitFor();
    const toggle = await centerOf(page, '#layer-perspective-toggle');
    await page.mouse.click(toggle.x, toggle.y);
    const presetButton = '[data-akari-perspective-preset="right"]';
    await page.locator(presetButton).waitFor();
    const preset = await centerOf(page, presetButton);
    const [presetWrite] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/item-write')),
      page.mouse.click(preset.x, preset.y),
    ]);
    assert.equal(presetWrite.status(), 200);
    const perspective = () => findVisualItem(project.readJson('edit.json'), 'layer-persp').perspective;
    const old = perspective();
    assert.ok(old);
    // Place the caption ink under the actual control so the coordinate-based caption hit test competes for the event.
    async function overlapCaption(selector) {
      return page.evaluate(selector => {
        const element = document.querySelector(selector);
        const ink = document.querySelector('.caption-row-plate .akari-caption__line, .caption-row-plate .akari-caption__block');
        const stage = document.getElementById('preview-stage');
        ink.style.translate = 'none';
        const from = ink.getBoundingClientRect();
        const to = element.getBoundingClientRect();
        const scale = stage.getBoundingClientRect().width / stage.offsetWidth;
        const x = to.left + to.width * 0.8;
        const y = to.top + to.height / 2;
        ink.style.translate = `${(x - from.left - from.width / 2) / scale}px ${(y - from.top - from.height / 2) / scale}px`;
        const moved = ink.getBoundingClientRect();
        return { x, y, overlap: x >= moved.left && x <= moved.right && y >= moved.top && y <= moved.bottom,
          reachesControl: document.elementFromPoint(x, y) === element };
      }, selector);
    }
    const angle = '#layer-perspective-panel input[type="range"]';
    const clear = '#layer-perspective-panel > button';
    for (const control of [angle, clear]) {
      await page.locator(control).waitFor();
      const hit = await overlapCaption(control);
      assert.equal(hit.overlap, true);
      assert.equal(hit.reachesControl, true);
      const response = page.waitForResponse(r => r.url().endsWith('/api/item-write'), { timeout: 5000 });
      if (control === angle) await page.mouse.dblclick(hit.x, hit.y);
      else await page.mouse.click(hit.x, hit.y);
      assert.equal((await response).status(), 200);
      assert.equal(await page.evaluate(() => window.akari.captionSelect.getSelectionInfo()), null);
      if (control === angle) assert.notDeepEqual(perspective(), old);
      else assert.equal(perspective(), undefined);
    }
    assert.equal(await page.locator('[data-akari-caption-editing="true"]').count(), 0);
  } finally {
    await context.close();
  }
});

test('FX の射影保存も読み取った正本のハッシュを送り、競合は再送しない', { timeout: 60000 }, async () => {
  const project = await startProject();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    await page.routeWebSocket(/.*/, () => {});
    // Production currently registers no FX. Add one fixture entry so the browser runs the FX save path.
    await page.route('**/api/summary', async route => {
      const response = await route.fetch();
      const summary = await response.json();
      summary.cuts[0].fx = [{ id: 'fixture-fx', intensity: 0.4 }];
      await route.fulfill({ response, json: summary });
    });
    await openPreview(page, project.baseUrl);
    await page.evaluate(async () => (await import('/cut-fx.js')).FX_IDS.push('fixture-fx'));
    await setEditMode(page, true);
    await seekTo(page, 1);
    const writes = watchWrites(page);
    await page.route('**/api/edit.json', async route => {
      const edit = project.readJson('edit.json');
      findVisualItem(edit, 'cut-1').source.speed = 1.5;
      fs.writeFileSync(project.file('edit.json'), JSON.stringify(edit));
      await route.continue();
    }, { times: 1 });
    const response = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().endsWith('/api/edit.json'));
    await page.locator('#cut-fx-controls input').fill('0.7');
    const rejected = await response;
    assert.equal(rejected.status(), 409);
    assert.match(await rejected.request().headerValue('x-akari-expected-edit-hash'), /^sha256:[a-f0-9]{64}$/u);
    await page.waitForFunction(() => document.querySelector('#write-error-message')?.textContent.includes('ほかで変更されました'));
    await page.waitForFunction(() => window.akari.state.summary.cuts[0].speed === 1.5);
    assert.deepEqual(writes, ['/api/edit.json']);
    assert.equal(findVisualItem(project.readJson('edit.json'), 'cut-1').source.speed, 1.5);
  } finally {
    await context.close();
  }
});
