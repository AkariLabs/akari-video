import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
const { migrateEditToV2 } = require('../../edit-store/lib/migrate/index.js');

const serverPath = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
const validateReviewPath = fileURLToPath(new URL('../../schemas/bin/validate-review.mjs', import.meta.url));
const srcProject = path.resolve(import.meta.dirname, '..', '..', '..', 'test-project');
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

before(async () => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akari-webui-annotations-browser-'));
  fs.cpSync(srcProject, projectDir, { recursive: true });
  fs.rmSync(path.join(projectDir, 'review.json'), { force: true });
  const editPath = path.join(projectDir, 'edit.json');
  const edit = JSON.parse(fs.readFileSync(editPath, 'utf8'));
  if (edit.version < 2) {
    const migrated = migrateEditToV2(edit);
    if (!migrated.ok) throw new Error(`v2 migration failed: ${migrated.blockers.join(' / ')}`);
    fs.writeFileSync(editPath, JSON.stringify(migrated.doc, null, 2));
  }
  fs.writeFileSync(path.join(projectDir, 'edit.output.json'), fs.readFileSync(editPath));

  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  serverProcess = spawn(process.execPath, [serverPath, projectDir, '--port', String(port)], {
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

test('実ブラウザ（headless Chrome）でピン・線・範囲の作成、review.json 保存、指示文コピー、一覧からの時刻移動と再表示、状態変更・削除、出力モード非表示が通る', async () => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));

  try {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.akari?.annotationController && Number(document.getElementById('seek')?.max) > 0));

    // 映像を覆っていないこと（#annotation-panel の上端が #preview-stage の下端以降にある）
    const nonOccluding = await page.evaluate(() => {
      const stageRect = document.getElementById('preview-stage').getBoundingClientRect();
      const panelRect = document.getElementById('annotation-panel').getBoundingClientRect();
      return panelRect.top >= stageRect.bottom - 0.5;
    });
    assert.equal(nonOccluding, true);

    // 1. 再生位置を 1.0s に止めてピンを置き、メモを入力中に Space を打っても再生が奪われず、Enter で確定できる
    await page.evaluate(() => {
      const seek = document.getElementById('seek');
      seek.value = '1';
      seek.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.click('#annotation-pin-toggle');
    assert.equal(await page.getAttribute('#annotation-pin-toggle', 'aria-pressed'), 'true');
    assert.equal(await page.getAttribute('#pen-toggle', 'aria-pressed'), 'false');

    const stageBox = await page.locator('#preview-stage').boundingBox();
    assert.ok(stageBox && stageBox.width > 50 && stageBox.height > 50);
    await page.mouse.click(stageBox.x + stageBox.width * 0.4, stageBox.y + stageBox.height * 0.3);
    await page.waitForSelector('#annotation-note:not([hidden])');
    await page.locator('#annotation-memo').pressSequentially('タイトル 文字サイズを大きく');
    const memoBeforeConfirm = await page.locator('#annotation-memo').inputValue();
    assert.equal(memoBeforeConfirm, 'タイトル 文字サイズを大きく');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-annotation-row="a-0001"]');

    // 2. ペン（線）へ切り替えて線を描き、一度 Escape で取り消してから（未確定の線が消える）、もう一度描いて確定
    await page.click('#pen-toggle');
    assert.equal(await page.getAttribute('#pen-toggle', 'aria-pressed'), 'true');
    assert.equal(await page.getAttribute('#annotation-pin-toggle', 'aria-pressed'), 'false');

    await page.mouse.move(stageBox.x + stageBox.width * 0.2, stageBox.y + stageBox.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(stageBox.x + stageBox.width * 0.7, stageBox.y + stageBox.height * 0.6, { steps: 5 });
    await page.mouse.up();
    await page.waitForSelector('#annotation-note:not([hidden])');
    await page.locator('#annotation-memo').fill('取り消すはずの下書き');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#annotation-note', { state: 'hidden' });
    assert.equal(await page.locator('[data-annotation-row]').count(), 1);

    await page.evaluate(() => {
      const seek = document.getElementById('seek');
      seek.value = '2.5';
      seek.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.mouse.move(stageBox.x + stageBox.width * 0.25, stageBox.y + stageBox.height * 0.35);
    await page.mouse.down();
    await page.mouse.move(stageBox.x + stageBox.width * 0.75, stageBox.y + stageBox.height * 0.65, { steps: 5 });
    await page.mouse.up();
    await page.waitForSelector('#annotation-note:not([hidden])');
    await page.locator('#annotation-memo').fill('この線の向きに揃える');
    await page.click('#annotation-confirm');
    await page.waitForSelector('[data-annotation-row="a-0002"]');

    // 3. 範囲ツールで 1.0s〜3.0s を指定して確定
    await page.evaluate(() => {
      const seek = document.getElementById('seek');
      seek.value = '1';
      seek.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.click('#annotation-range-toggle');
    assert.equal(await page.getAttribute('#annotation-range-toggle', 'aria-pressed'), 'true');
    await page.evaluate(() => {
      const seek = document.getElementById('seek');
      seek.value = '3';
      seek.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.click('#annotation-range-end');
    await page.waitForSelector('#annotation-note:not([hidden])');
    await page.locator('#annotation-memo').fill('この区間をテンポアップ');
    await page.click('#annotation-confirm');
    await page.waitForSelector('[data-annotation-row="a-0003"]');

    // 4. review.json に open 3 件が正規スキーマで保存されている
    const reviewPath = path.join(projectDir, 'review.json');
    const stored = JSON.parse(fs.readFileSync(reviewPath, 'utf8'));
    assert.deepEqual(stored.annotations.map(a => a.id), ['a-0001', 'a-0002', 'a-0003']);
    assert.ok(stored.annotations.every(a => a.status === 'open'));
    const schemaCheck = spawnSync(process.execPath, [validateReviewPath, reviewPath], { encoding: 'utf8' });
    assert.equal(schemaCheck.status, 0, schemaCheck.stderr || schemaCheck.stdout);

    // 5. 指示文をコピーできる
    await page.click('[data-annotation-copy="a-0001"]');
    const copiedSingle = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(copiedSingle, /【注釈】a-0001/);
    assert.match(copiedSingle, /タイトル 文字サイズを大きく/);

    await page.click('#annotation-copy-open');
    const copiedBatch = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(copiedBatch, /未対応の注釈 3 件にまとめて対応して/);
    assert.match(copiedBatch, /a-0001/);
    assert.match(copiedBatch, /a-0002/);
    assert.match(copiedBatch, /a-0003/);

    // 6. 一覧から a-0002（2.5s の線）を選ぶとその時刻へ移動して線が再表示される
    await page.evaluate(() => {
      const seek = document.getElementById('seek');
      seek.value = '0';
      seek.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.click('[data-annotation-select="a-0002"]');
    const seekAfterSelect = await page.evaluate(() => Number(document.getElementById('seek').value));
    assert.ok(Math.abs(seekAfterSelect - 2.5) < 0.15, `expected ~2.5s, got ${seekAfterSelect}`);
    const hasActivePolyline = await page.locator('polyline[data-annotation-mark="a-0002"].is-selected.is-active').count();
    assert.equal(hasActivePolyline, 1);

    // 7. 対応済みにする（open → addressed）と削除（DELETE）
    await page.click('[data-annotation-status="addressed"][data-annotation-target="a-0001"]');
    await page.waitForSelector('[data-annotation-row="a-0001"] .annotation-status-addressed');
    await page.click('[data-annotation-delete="a-0003"]');
    await page.waitForFunction(() => !document.querySelector('[data-annotation-row="a-0003"]'));
    const afterOps = JSON.parse(fs.readFileSync(reviewPath, 'utf8'));
    assert.deepEqual(afterOps.annotations.map(a => [a.id, a.status]), [
      ['a-0001', 'addressed'],
      ['a-0002', 'open'],
    ]);

    // 8. 出力プレビュー（/?mode=output）では注釈の道具・パネル・レイヤーが出ない
    await page.goto(`${baseUrl}/?mode=output`, { waitUntil: 'domcontentloaded' });
    const outputHidden = await page.evaluate(() => ({
      pen: document.getElementById('pen-toggle')?.hidden,
      pin: document.getElementById('annotation-pin-toggle')?.hidden,
      range: document.getElementById('annotation-range-toggle')?.hidden,
      panel: document.getElementById('annotation-panel')?.hidden,
      layer: document.getElementById('annotation-layer')?.hidden,
    }));
    assert.deepEqual(outputHidden, { pen: true, pin: true, range: true, panel: true, layer: true });
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});
