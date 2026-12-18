import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchBrowser } from './fixtures/browser.mjs';

const source = name => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');

async function createPage(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 800, height: 600 });
  await page.setContent(
    `<style>body{margin:0}#overlay-stage{position:relative;width:640px;height:360px}${source('interaction.css')}</style><div id="overlay-stage"></div>`,
  );
  await page.evaluate(() => {
    const overlays = [
      {
        id: 'card-a',
        start: 0,
        duration: 10,
        transform: { x: 0, y: 0, scale: 1, rotate: 0 },
        html: '<div style="position:absolute;left:80px;top:60px;width:200px;height:100px;background:#2255aa;color:#fff">Hello</div>',
      },
    ];
    window.writes = [];
    window.forwardedKeys = [];
    window.addEventListener('keydown', event => {
      if (!event.defaultPrevented) window.forwardedKeys.push(event.key);
    });
    window.akari = {
      stageScale: () => 1,
      state: {
        editPath: 'edit.json',
        summary: { output: { width: 640, height: 360 }, overlays },
      },
      engine: {
        overlayWrite: async (_path, id, patch) => {
          window.writes.push({ id, patch });
          return {};
        },
      },
    };
  });
  for (const name of ['overlay-runtime.js', 'interaction.js']) {
    await page.addScriptTag({ content: source(name) });
  }
  await page.evaluate(async () => {
    await window.akari.runtime.mount(window.akari.state.summary);
    window.akari.runtime.tick(1, false);
  });
  return page;
}

async function mouseClick(page, x, y, count = 1) {
  const cdp = await page.createCDPSession();
  try {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (let c = 1; c <= count; c += 1) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: c });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: c });
    }
  } finally {
    await cdp.detach();
  }
}

async function mouseDrag(page, x1, y1, x2, y2) {
  const cdp = await page.createCDPSession();
  try {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: (x1 + x2) / 2, y: (y1 + y2) / 2, buttons: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x2, y: y2, buttons: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 });
  } finally {
    await cdp.detach();
  }
}

test('setEnabled の既定（オプション省略 = アプリ版）では従来どおり選択・移動・文字編集・矢印微調整が動く', async t => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await createPage(browser);
  try {
    // 既定状態（setEnabled 未呼び出し）でクリック選択とドラッグ書き込みが動く
    await mouseDrag(page, 140, 100, 190, 130);
    await sleep(50);
    let state = await page.evaluate(() => ({
      selectedId: window.akari.interaction.selectedId,
      locked: document.querySelector('.akari-interaction-selection-frame')?.classList.contains('is-locked') ?? null,
      writes: window.writes,
    }));
    assert.equal(state.selectedId, 'card-a');
    assert.equal(state.locked, false);
    assert.equal(state.writes.length, 1);
    assert.equal(state.writes[0].patch.transform.x, 50);
    assert.equal(state.writes[0].patch.transform.y, 30);

    // setEnabled(true) を引数 1 つで呼んでも従来どおり編集可能
    await page.evaluate(() => window.akari.interaction.setEnabled(true));
    await page.keyboard.press('ArrowRight');
    await sleep(450);
    state = await page.evaluate(() => ({ writes: window.writes }));
    assert.equal(state.writes.length, 2);
  } finally {
    await page.close();
  }
});

test('setEnabled(true, { readOnly: true }) はクリック選択だけを許し、ドラッグ・文字編集・矢印移動・書き込みを止める', async t => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await createPage(browser);
  try {
    await page.evaluate(() => window.akari.interaction.setEnabled(true, { readOnly: true }));

    // クリックで選択でき、枠はロック（ハンドル非表示の破線）として出る
    await mouseClick(page, 140, 100);
    let info = await page.evaluate(() => {
      const frame = document.querySelector('.akari-interaction-selection-frame');
      const handle = frame?.querySelector('.akari-interaction-handle.is-se');
      return {
        selectedId: window.akari.interaction.selectedId,
        hasAttr: document.querySelector('[data-overlay-id="card-a"]')?.hasAttribute('data-akari-interaction-selected'),
        locked: frame?.classList.contains('is-locked') ?? null,
        handleDisplay: handle ? getComputedStyle(handle).display : null,
      };
    });
    assert.equal(info.selectedId, 'card-a');
    assert.equal(info.hasAttr, true);
    assert.equal(info.locked, true);
    assert.equal(info.handleDisplay, 'none');

    // ドラッグしても動かず overlayWrite も呼ばれない
    await mouseDrag(page, 140, 100, 220, 160);
    await sleep(50);
    info = await page.evaluate(() => {
      const el = document.querySelector('[data-overlay-id="card-a"]');
      return {
        x: el.style.getPropertyValue('--x').trim(),
        y: el.style.getPropertyValue('--y').trim(),
        writes: window.writes.length,
      };
    });
    assert.equal(info.x, '0px');
    assert.equal(info.y, '0px');
    assert.equal(info.writes, 0);

    // ダブルクリックや Enter でも文字編集（contenteditable）に入らない
    await mouseClick(page, 140, 100, 2);
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => window.akari.interaction.activeEdit), false);

    // 矢印キーは微調整に奪われず（ホストのコマ送り等へ素通し）、書き込みも起きない
    await page.keyboard.press('ArrowRight');
    await sleep(450);
    info = await page.evaluate(() => ({
      writes: window.writes.length,
      forwardedKeys: window.forwardedKeys,
    }));
    assert.equal(info.writes, 0);
    assert.ok(info.forwardedKeys.includes('ArrowRight'));

    // Escape で選択解除できる
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.akari.interaction.selectedId), null);
  } finally {
    await page.close();
  }
});

test('共有ランタイムは表示されないロックを検出し、文字枠だけを保存して元を動かさず複製できる', async t => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await createPage(browser);
  try {
    await page.evaluate(() => {
      const { summary } = window.akari.state;
      const card = summary.overlays[0];
      card.html = card.html.replace('<div ', '<div data-akari-slot="label" ');
      summary.tree = [
        { id: 'group', kind: 'group', parentId: null },
        { id: 'card-a', kind: 'leaf', parentId: 'group' },
      ];
      summary.placeholderTracks = [{ lane: 'visual', items: [{ id: 'group', items: [
        { id: 'card-a' }, { id: 'hidden', name: 'Hidden', hidden: true },
      ] }] }];
      window.akari.lockedIds = new Set(['hidden']);
      return window.akari.runtime.mount(summary);
    });
    await page.evaluate(() => window.akari.runtime.tick(1, false));
    await mouseDrag(page, 140, 100, 200, 125);
    await page.waitForSelector('.akari-interaction-selection-frame.is-locked');
    await page.keyboard.press('ArrowRight');
    await sleep(450);
    assert.deepEqual(await page.evaluate(() => window.writes), []);
    assert.equal(await page.evaluate(() => window.akari.interaction.lockBlocker('group').name), 'Hidden');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.akari.interaction.selectedId === 'card-a');

    await page.evaluate(() => window.akari.lockedIds.add('card-a'));
    await mouseClick(page, 140, 100, 2);
    await page.waitForSelector('[contenteditable="true"]');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('Updated');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.writes.length === 1);
    const writes = await page.evaluate(() => window.writes);
    assert.equal(writes[0].id, 'card-a');
    assert.deepEqual(Object.keys(writes[0].patch), ['params']);
    assert.match(writes[0].patch.params.label, /Updated/u);

    await page.keyboard.down('Alt');
    try {
      await page.mouse.move(140, 100);
      await page.mouse.down();
      await page.mouse.move(200, 125, { steps: 5 });
      await page.mouse.up();
    } finally {
      await page.keyboard.up('Alt');
    }
    await page.waitForFunction(() => window.writes.length === 2);
    assert.equal(await page.evaluate(() => window.writes[1].patch.duplicate), true);
    assert.equal(await page.evaluate(() => document.querySelector('[data-overlay-id="card-a"]').style.getPropertyValue('--x')), '0px');
  } finally {
    await page.close();
  }
});
