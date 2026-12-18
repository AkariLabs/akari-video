import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const projectFixture = fileURLToPath(new URL('../../../test-project/', import.meta.url));
const serverPath = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
const systemChrome = process.env.CHROME_PATH
  || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '');
const playback = ['skip-back', 'frame-back', 'play-toggle', 'frame-forward', 'skip-forward'];
const annotation = ['annotation-pin-toggle', 'pen-toggle', 'annotation-range-toggle'];
const wide = ['waveform-toggle', 'edit-toggle', 'output-preview-btn', ...playback,
  'zoom-toggle', 'fullscreen-toggle', ...annotation, 'review-record-btn', 'toolbar-more'];
const medium = ['edit-toggle', ...playback, 'zoom-toggle', 'fullscreen-toggle', ...annotation, 'toolbar-more'];
const compact = ['play-toggle', 'fullscreen-toggle', 'toolbar-more'];
const hiddenInOutput = ['edit-toggle', 'output-preview-btn', ...annotation, 'review-record-btn'];
const widths = [[1440, wide], [1000, wide], [700, medium], [420, compact]];

async function serverUrl(server) {
  const lines = createInterface({ input: server.stdout, signal: AbortSignal.timeout(15000) });
  for await (const line of lines) {
    const url = line.trim().match(/^http:\/\/127\.0\.0\.1:\d+$/u)?.[0];
    if (url) {
      lines.close();
      server.stdout.resume();
      return url;
    }
  }
  throw new Error('Preview server did not announce its port');
}

function visibleButtons(container) {
  return container.locator('.icon-button:visible').evaluateAll(buttons => buttons.map(button => button.id));
}

async function assertFits(locator) {
  const { boxes, viewport } = await locator.evaluateAll(elements => ({
    boxes: elements.map(element => {
      const { top, left, right, bottom, width, height } = element.getBoundingClientRect();
      return { id: element.id, top, left, right, bottom, width, height };
    }),
    viewport: { width: innerWidth, height: innerHeight },
  }));
  assert.ok(boxes.length > 0);
  for (const [index, box] of boxes.entries()) {
    assert.ok(box.width > 0 && box.height > 0, `${box.id} has no hit area`);
    assert.ok(box.left >= 0 && box.right <= viewport.width, `${box.id} exceeds viewport width ${viewport.width}`);
    assert.ok(box.top >= 0 && box.bottom <= viewport.height, `${box.id} exceeds viewport height ${viewport.height}`);
    for (const other of boxes.slice(index + 1)) {
      const overlaps = box.left < other.right && other.left < box.right && box.top < other.bottom && other.top < box.bottom;
      assert.ok(!overlaps, `${box.id} overlaps ${other.id} at ${viewport.width}px`);
    }
  }
}

test('transport toolbar groups and overflow stay usable when resized, including in output mode', async t => {
  const project = mkdtempSync(path.join(os.tmpdir(), 'akari-toolbar-browser-'));
  let server;
  let stopped;
  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      if (server) {
        server.kill('SIGTERM');
        await stopped;
      }
      rmSync(project, { recursive: true, force: true });
    }
  });
  cpSync(projectFixture, project, { recursive: true });
  cpSync(path.join(project, 'edit.json'), path.join(project, 'edit.output.json'));
  server = spawn(process.execPath, [serverPath, project, '--port', '0', '--host', '127.0.0.1'], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, AKARI_LANG: 'ja' },
  });
  stopped = once(server, 'close');
  const base = await serverUrl(server);
  browser = await chromium.launch({
    headless: true,
    ...(existsSync(systemChrome) ? { executablePath: systemChrome } : {}),
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => Boolean(window.akari?.annotationController && Number(document.querySelector('#seek').max) > 0),
    null, { timeout: 30000 },
  );
  const bar = page.locator('.transport-controls');
  const more = page.getByRole('button', { name: 'その他' });
  const overflow = page.locator('#toolbar-overflow');
  const timeline = page.locator('#waveform-toggle');
  const edit = page.locator('#edit-toggle');
  const pen = page.locator('#pen-toggle');
  const originalEdit = await edit.elementHandle();
  assert.equal(await timeline.getAttribute('aria-label'), 'タイムライン');
  assert.equal(await timeline.getAttribute('title'), 'タイムライン');
  assert.notEqual(await edit.locator('svg').innerHTML(), await pen.locator('svg').innerHTML());
  assert.equal(await more.getAttribute('aria-controls'), 'toolbar-overflow');

  for (const [width, row] of widths) {
    await page.setViewportSize({ width, height: 800 });
    await more.click();
    assert.equal(await more.getAttribute('aria-expanded'), 'true');
    const folded = [...wide.filter(id => !row.includes(id)), 'indicator-toggle'];
    assert.deepEqual(await visibleButtons(overflow), folded, `${width}px overflow`);
    await assertFits(overflow.locator('.icon-button:visible'));
    for (const id of folded) await overflow.locator(`#${id}`).click({ trial: true });
    await page.keyboard.press('Escape');
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
    assert.equal(await more.evaluate(element => element === document.activeElement), true);
    assert.deepEqual(await visibleButtons(bar), row, `${width}px toolbar`);
    await assertFits(bar.locator('#time-label:visible, .icon-button:visible'));
    assert.ok(await page.locator('#annotation-panel').isVisible());
  }

  // The same buttons still handle clicks, even when reached from the keyboard in the overflow.
  assert.equal(await originalEdit.evaluate(element => element.closest('#toolbar-overflow') !== null
    && element === document.getElementById('edit-toggle')), true);
  await more.press('Space');
  assert.equal(await timeline.evaluate(element => element === document.activeElement), true);
  await page.keyboard.press('Tab');
  assert.equal(await edit.evaluate(element => element === document.activeElement), true);
  await page.keyboard.press('Enter');
  const modes = ['edit-toggle', ...annotation];
  async function assertMode(active) {
    for (const id of modes) {
      assert.equal(await page.locator(`#${id}`).getAttribute('aria-pressed'), String(id === active), id);
    }
    assert.equal(await overflow.isVisible(), false);
  }
  await assertMode('edit-toggle');
  for (const [id, active] of [...annotation.map(id => [id, id]), ['edit-toggle', 'edit-toggle'], ['edit-toggle', null]]) {
    await more.click();
    await overflow.locator(`#${id}`).click();
    await assertMode(active);
  }

  await more.click();
  await page.locator('#time-label').click();
  assert.equal(await more.getAttribute('aria-expanded'), 'false');
  await more.click();
  await timeline.press('Space');
  assert.equal(await timeline.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.transport-waveform').isVisible(), true);
  await more.click();
  await timeline.click();
  assert.equal(await page.locator('.transport-waveform').isVisible(), false);

  await more.click();
  await overflow.locator('#zoom-toggle').click();
  assert.equal(await page.locator('#zoom-popup').isVisible(), true);
  await page.locator('#zoom-popup [data-zoom="2"]').click();
  assert.equal(await page.locator('#zoom-value').textContent(), '200%');
  await overflow.locator('#indicator-toggle').click();
  assert.equal(await page.locator('#indicator-popup').isVisible(), true);
  assert.match(await page.locator('#indicator-popup').textContent(), /プレビューは近似/u);
  await page.keyboard.press('Escape');

  const seekTime = async () => Number(await page.locator('#seek').inputValue());
  await more.click();
  await overflow.locator('#skip-forward').click();
  const end = await seekTime();
  assert.ok(end > 9, 'skip forward seeks to the end of the fixture');
  await more.click();
  await overflow.locator('#frame-back').click();
  assert.ok(await seekTime() < end);
  await more.click();
  await overflow.locator('#frame-forward').click();
  assert.equal(await seekTime(), end);
  await more.click();
  await overflow.locator('#skip-back').click();
  assert.equal(await seekTime(), 0);

  await page.setViewportSize({ width: 420, height: 360 });
  await more.click();
  await overflow.locator('#indicator-toggle').click({ trial: true });
  const [output] = await Promise.all([
    page.waitForEvent('popup'),
    overflow.locator('#output-preview-btn').click(),
  ]);
  assert.equal(new URL(output.url()).search, '?mode=output');
  const outputMore = output.getByRole('button', { name: 'その他' });
  for (const [width, row] of widths) {
    await output.setViewportSize({ width, height: 800 });
    await outputMore.click();
    for (const id of hiddenInOutput) {
      assert.equal(await output.locator(`#${id}`).isVisible(), false, `${id} at ${width}px in output mode`);
    }
    assert.equal(await output.locator('#annotation-panel').isVisible(), false);
    assert.ok(await output.locator('#toolbar-overflow #indicator-toggle').isVisible());
    await output.keyboard.press('Escape');
    assert.deepEqual(await visibleButtons(output.locator('.transport-controls')),
      row.filter(id => !hiddenInOutput.includes(id)));
  }
  await output.close();
  assert.deepEqual(errors, []);
});
