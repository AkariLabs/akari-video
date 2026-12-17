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

function readEdit() {
  return JSON.parse(fs.readFileSync(path.join(projectDir, 'edit.json'), 'utf8'));
}

function findItem(edit, id) {
  const visit = items => {
    for (const item of items ?? []) {
      if (item?.id === id) return item;
      const nested = visit(item?.items);
      if (nested) return nested;
    }
    return undefined;
  };
  for (const track of edit.tracks ?? []) {
    const found = visit(track.items);
    if (found) return found;
  }
  return undefined;
}

async function waitForCheck(check, timeoutMs = 5000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
}

before(async () => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akari-webui-element-select-'));
  fs.mkdirSync(path.join(projectDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'overlays'), { recursive: true });
  fs.copyFileSync(sourceMedia, path.join(projectDir, 'assets', 'source.mp4'));
  fs.writeFileSync(path.join(projectDir, 'overlays', 'plain.html'),
    '<div class="wrap"><div class="plain" style="position:absolute;left:80px;top:80px;width:220px;height:70px;background:#234;color:#fff;font:24px sans-serif">要素テキスト</div></div>');
  fs.writeFileSync(path.join(projectDir, 'overlays', 'card.html'),
    '<div class="card" style="position:absolute;inset:0">'
    + '<style>.card .heading,.card .body,.card .logo{position:absolute;color:#fff;font:24px sans-serif}</style>'
    + '<h1 class="heading" data-akari-part="A" style="left:80px;top:80px">見出し</h1>'
    + '<p class="body" data-akari-part="B" style="left:80px;top:160px">本文</p>'
    + '<div class="logo" data-akari-part="C" style="left:300px;top:80px">ロゴ</div>'
    + '</div>');
  fs.writeFileSync(path.join(projectDir, 'overlays', 'group-a.html'),
    '<div class="ga" style="position:absolute;left:700px;top:60px;width:220px;height:70px;background:#345;color:#fff;font:24px sans-serif">グループA</div>');
  fs.writeFileSync(path.join(projectDir, 'overlays', 'group-b.html'),
    '<div class="gb" style="position:absolute;left:700px;top:160px;width:220px;height:70px;background:#456;color:#fff;font:24px sans-serif">グループB</div>');
  fs.writeFileSync(path.join(projectDir, 'overlays', 'locked.html'),
    '<div class="locked" style="position:absolute;left:80px;top:300px;width:220px;height:70px;background:#543;color:#fff;font:24px sans-serif">ロック</div>');
  fs.writeFileSync(path.join(projectDir, 'edit.json'), JSON.stringify({
    version: 2,
    output: { width: 1280, height: 720, fps: 30 },
    sources: [{ id: 'main', path: 'assets/source.mp4' }],
    tracks: [
      { id: 'v1', lane: 'visual', items: [
        { id: 'cut-1', at: 0, duration: 300, source: { kind: 'media', src: 'main', in: 0, out: 10 } },
      ] },
      { id: 'v2', lane: 'visual', items: [
        { id: 'overlay-edit', at: 0, duration: 300, source: { kind: 'html', path: 'overlays/plain.html' } },
      ] },
      { id: 'v3', lane: 'visual', items: [
        {
          id: 'bag', name: '部品袋', at: 0, duration: 300, transform: { x: 800, y: 450 },
          source: { kind: 'html', path: 'overlays/card.html', exclude: ['C'] },
          items: [{
            id: 'bag.B', at: 0, duration: 300,
            source: { kind: 'html', path: 'overlays/card.html', part: 'B' },
          }],
        },
      ] },
      { id: 'v4', lane: 'visual', items: [
        {
          id: 'group-main', name: 'メイングループ', at: 0, duration: 300,
          transform: { x: 0, y: 0 }, source: { kind: 'group' },
          items: [
            { id: 'group-a', at: 0, duration: 300, source: { kind: 'html', path: 'overlays/group-a.html' } },
            { id: 'group-b', at: 0, duration: 300, source: { kind: 'html', path: 'overlays/group-b.html' } },
          ],
        },
      ] },
      { id: 'v5', lane: 'visual', items: [
        {
          id: 'overlay-locked', at: 0, duration: 300, locked: true, transform: { x: 20, y: 20 },
          source: { kind: 'html', path: 'overlays/locked.html' },
        },
      ] },
    ],
  }, null, 2));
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

async function openPreview(page, query = '') {
  await page.goto(`${baseUrl}/${query ? `?${query}` : ''}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => {
    const state = window.akari?.state?.summary;
    return Boolean(window.akari?.interaction && window.akari?.editMode !== undefined
      && state?.tree?.length > 0 && document.querySelector('[data-overlay-id="overlay-edit"] .plain'));
  });
}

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
  await page.keyboard.down('Meta');
  await page.mouse.move(point.x + dx, point.y + dy, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Meta');
}

test('Web UI の内部要素選択・グループ・ロック・編集 OFF・出力プレビューが通る', { timeout: 120_000 }, async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const pageErrors = [];
  const writes = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/api/item-write')) {
      writes.push({ url: request.url(), body: request.postDataJSON() });
    }
  });

  try {
    await openPreview(page, 'frameEngine=0');

    const initial = await page.evaluate(() => {
      const summary = window.akari.state.summary;
      const byId = id => summary.overlays.find(overlay => overlay.id === id);
      return {
        capability: window.akari.capabilities?.elementSelection,
        locked: [...window.akari.lockedIds],
        handleGeometry: typeof globalThis.akariHandleGeometry?.snapBounds,
        overlayEdit: byId('overlay-edit'),
        bag: byId('bag.B'),
        tree: summary.tree.map(node => [node.id, node.parentId, node.kind, node.label]),
      };
    });
    assert.equal(initial.capability, true);
    assert.deepEqual(initial.locked, ['overlay-locked']);
    assert.equal(initial.handleGeometry, 'function');
    assert.equal(initial.overlayEdit.elementSelection, true);
    assert.deepEqual(initial.overlayEdit.elements, {});
    assert.equal(initial.bag?.elementSelection, undefined);
    assert.equal(initial.bag?.elements, undefined);
    assert.ok(initial.tree.some(node => node[0] === 'group-main' && node[2] === 'group'));
    assert.ok(initial.tree.some(node => node[0] === 'overlay-edit' && node[2] === 'leaf'));

    // 編集 OFF（選択だけ）: 要素は選べるが動かせない
    const elementPoint = await centerOf(page, '[data-overlay-id="overlay-edit"] .plain');
    await page.mouse.click(elementPoint.x, elementPoint.y);
    await page.waitForFunction(() => window.akari.interaction?.elementFocus?.ref === '.plain[0]');
    const offState = await page.evaluate(() => ({
      editMode: window.akari.editMode,
      selectedId: window.akari.interaction.selectedId,
      focus: window.akari.interaction.elementFocus,
      hint: document.getElementById('edit-hint')?.textContent ?? '',
    }));
    assert.equal(offState.editMode, false);
    assert.equal(offState.selectedId, 'overlay-edit');
    assert.equal(offState.focus.ref, '.plain[0]');
    assert.match(offState.hint, /overlay-edit/u);
    assert.match(offState.hint, /\.plain\[0\]/u);
    assert.match(offState.hint, /親: overlay-edit/u);
    const editBeforeReadOnlyDrag = fs.readFileSync(path.join(projectDir, 'edit.json'), 'utf8');
    await dragAt(page, elementPoint, 30, 20);
    await page.waitForTimeout(250);
    assert.equal(fs.readFileSync(path.join(projectDir, 'edit.json'), 'utf8'), editBeforeReadOnlyDrag);
    assert.equal(writes.length, 0, '編集 OFF のドラッグは書き込まない');

    // 編集 ON: 要素を動かして /api/item-write（element）で保存し、再読み込みでも残る
    await page.click('#edit-toggle');
    assert.equal(await page.getAttribute('#edit-toggle', 'aria-pressed'), 'true');
    await page.mouse.click(elementPoint.x, elementPoint.y);
    await page.waitForFunction(() => window.akari.interaction?.elementFocus?.ref === '.plain[0]');
    const elementWrite = page.waitForResponse(response => response.url().endsWith('/api/item-write'));
    await dragAt(page, elementPoint, 30, 20);
    const elementResponse = await elementWrite;
    assert.equal(elementResponse.status(), 200);
    await waitForCheck(() => Boolean(findItem(readEdit(), 'overlay-edit')?.source?.elements?.['.plain[0]']?.style?.translate),
      5000, 'element write persisted');
    assert.ok(writes.some(entry => entry.url.endsWith('/api/item-write')
      && entry.body?.patch?.element?.ref === '.plain[0]'));
    const savedTranslate = findItem(readEdit(), 'overlay-edit').source.elements['.plain[0]'].style.translate;
    assert.match(savedTranslate, /px/u);

    await openPreview(page, 'frameEngine=0');
    const persisted = await page.evaluate(() => ({
      overlay: window.akari.state.summary.overlays.find(overlay => overlay.id === 'overlay-edit'),
      translate: document.querySelector('[data-overlay-id="overlay-edit"] .plain')?.style.translate ?? '',
    }));
    assert.equal(persisted.overlay.elements['.plain[0]'].style.translate, savedTranslate);
    assert.notEqual(persisted.translate, '');
    assert.match(persisted.translate, /px/u);

    // 共通ランタイムのキー操作: Esc で部品へ、Enter で中の要素へ
    const reloadedPoint = await centerOf(page, '[data-overlay-id="overlay-edit"] .plain');
    await page.mouse.click(reloadedPoint.x, reloadedPoint.y);
    await page.waitForFunction(() => window.akari.interaction?.elementFocus?.ref === '.plain[0]');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.akari.interaction.elementFocus), null);
    assert.equal(await page.evaluate(() => window.akari.interaction.selectedId), 'overlay-edit');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => window.akari.interaction.elementFocus?.ref), '.plain[0]');

    // グループ選択: クリックでグループ、Enter で中の部品、Shift で複数選択、ドラッグで一括保存
    await page.goto(`${baseUrl}/?frameEngine=0`, { waitUntil: 'domcontentloaded' });
    await openPreview(page, 'frameEngine=0');
    await page.click('#edit-toggle');
    const groupPoint = await centerOf(page, '[data-overlay-id="group-a"] .ga');
    await page.mouse.click(groupPoint.x, groupPoint.y);
    await page.waitForFunction(() => window.akari.interaction?.selectedId === 'group-main');
    const groupHint = await page.locator('#edit-hint').textContent();
    assert.match(groupHint, /メイングループ/u);
    assert.match(groupHint, /group-main/u);
    assert.match(groupHint, /親: なし/u);
    const groupWrite = page.waitForResponse(response => response.url().endsWith('/api/item-write'));
    await dragAt(page, groupPoint, 25, 15);
    assert.equal((await groupWrite).status(), 200);
    await waitForCheck(() => {
      const transform = findItem(readEdit(), 'group-main')?.transform;
      return Number(transform?.x) > 0 && Number(transform?.y) > 0;
    }, 5000, 'group move persisted');

    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.akari.interaction?.selectedId === 'group-a'
      && window.akari.interaction?.scopeId === 'group-main');
    const groupBPoint = await centerOf(page, '[data-overlay-id="group-b"] .gb');
    await page.keyboard.down('Shift');
    await page.mouse.click(groupBPoint.x, groupBPoint.y);
    await page.keyboard.up('Shift');
    await page.waitForFunction(() => window.akari.interaction?.selectedIds?.length === 2);
    const groupAPoint = await centerOf(page, '[data-overlay-id="group-a"] .ga');
    const batchWrite = page.waitForResponse(response => response.url().endsWith('/api/item-write-batch'));
    await dragAt(page, groupAPoint, 20, 10);
    const batchResponse = await batchWrite;
    assert.equal(batchResponse.status(), 200);
    await waitForCheck(() => {
      const edit = readEdit();
      return Boolean(findItem(edit, 'group-a')?.transform && findItem(edit, 'group-b')?.transform);
    }, 5000, 'group member batch persisted');
    assert.ok(writes.some(entry => entry.url.endsWith('/api/item-write-batch')
      && entry.body?.writes?.length === 2));

    // ロック中: 選べるが動かせない
    await page.goto(`${baseUrl}/?frameEngine=0`, { waitUntil: 'domcontentloaded' });
    await openPreview(page, 'frameEngine=0');
    await page.click('#edit-toggle');
    const lockedPoint = await centerOf(page, '[data-overlay-id="overlay-locked"] .locked');
    await page.mouse.click(lockedPoint.x, lockedPoint.y);
    await page.waitForFunction(() => window.akari.interaction?.selectedId === 'overlay-locked');
    const lockedHint = await page.locator('#edit-hint').textContent();
    assert.match(lockedHint, /overlay-locked/u);
    assert.match(lockedHint, /ロック中/u);
    const writesBeforeLockedDrag = writes.length;
    const editBeforeLockedDrag = fs.readFileSync(path.join(projectDir, 'edit.json'), 'utf8');
    await dragAt(page, lockedPoint, 40, 30);
    await page.waitForTimeout(300);
    assert.equal(writes.length, writesBeforeLockedDrag);
    assert.equal(fs.readFileSync(path.join(projectDir, 'edit.json'), 'utf8'), editBeforeLockedDrag);

    // 分割部品（data-akari-part を含む断片）では要素を選べない
    const partPoint = await centerOf(page, '[data-overlay-id="bag.B"] [data-akari-part="B"]');
    await page.keyboard.down('Meta');
    await page.mouse.click(partPoint.x, partPoint.y);
    await page.keyboard.up('Meta');
    await page.waitForFunction(() => window.akari.interaction?.selectedId === 'bag.B');
    assert.equal(await page.evaluate(() => window.akari.interaction.elementFocus), null);

    // 出力プレビュー（閲覧専用）: 書き込まない
    fs.writeFileSync(path.join(projectDir, 'edit.output.json'), fs.readFileSync(path.join(projectDir, 'edit.json')));
    const outputBefore = fs.readFileSync(path.join(projectDir, 'edit.output.json'), 'utf8');
    const editBeforeOutput = fs.readFileSync(path.join(projectDir, 'edit.json'), 'utf8');
    const outputPage = await context.newPage();
    const outputErrors = [];
    const outputWrites = [];
    outputPage.on('pageerror', error => outputErrors.push(error.message));
    outputPage.on('request', request => {
      if (request.method() === 'POST' && request.url().includes('/api/item-write')) {
        outputWrites.push(request.url());
      }
    });
    await outputPage.goto(`${baseUrl}/?mode=output&frameEngine=0`, { waitUntil: 'domcontentloaded' });
    await outputPage.waitForFunction(() => Boolean(window.akari?.interaction
      && window.akari?.editMode !== undefined && window.akari?.state?.summary));
    const outputState = await outputPage.evaluate(() => ({
      editHidden: document.getElementById('edit-toggle')?.hidden,
      penHidden: document.getElementById('pen-toggle')?.hidden,
      editMode: window.akari.editMode,
      capability: window.akari.capabilities?.elementSelection,
    }));
    assert.equal(outputState.editHidden, true);
    assert.equal(outputState.penHidden, true);
    assert.equal(outputState.editMode, false);
    assert.equal(outputState.capability, true);
    await outputPage.mouse.click(200, 200);
    await outputPage.mouse.move(200, 200);
    await outputPage.mouse.down();
    await outputPage.mouse.move(260, 240, { steps: 4 });
    await outputPage.mouse.up();
    await outputPage.waitForTimeout(300);
    assert.equal(outputWrites.length, 0);
    assert.equal(fs.readFileSync(path.join(projectDir, 'edit.output.json'), 'utf8'), outputBefore);
    assert.equal(fs.readFileSync(path.join(projectDir, 'edit.json'), 'utf8'), editBeforeOutput);
    assert.deepEqual(outputErrors, []);
    await outputPage.close();

    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});
