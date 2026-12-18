// Web UI プレビューの画面側の直しに要るサーバーの振る舞い（保存の応答が返す履歴の状態・通知の操作 ID、
// 字幕の表示文字と装飾を消す書き込みの拒否、ロック中の対象への書き込みの拒否、録音の終了）を、
// 実際のサーバーを起動して固定する。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applySelectionPayload, collapseLazyBags } from '../public/selection-data.js';

const packageRoot = path.resolve(import.meta.dirname, '..');
const fixtureRoot = path.join(packageRoot, 'fixtures', 'v2-object-tree-put');
const sourceMedia = path.resolve(packageRoot, '..', '..', 'test-project', 'source.mp4');

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch { /* retry */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`preview server did not start: ${url}`);
}

async function makeServer(t, { mutateEdit, captions, env } = {}) {
  const cleanupRoot = await mkdtemp(path.join(os.tmpdir(), 'akari-client-fix-'));
  const project = path.join(cleanupRoot, 'project');
  await mkdir(project);
  await cp(fixtureRoot, project, { recursive: true });
  await mkdir(path.join(project, 'assets'), { recursive: true });
  await copyFile(sourceMedia, path.join(project, 'assets', 'source.mp4'));
  if (mutateEdit) {
    const editPath = path.join(project, 'edit.json');
    const edit = JSON.parse(await readFile(editPath, 'utf8'));
    mutateEdit(edit);
    await writeFile(editPath, `${JSON.stringify(edit, null, 2)}\n`);
  }
  if (captions) await writeFile(path.join(project, 'captions.json'), `${JSON.stringify(captions, null, 2)}\n`);
  let port;
  try { port = await freePort(); }
  catch (error) {
    if (error?.code === 'EPERM') {
      t.skip('local TCP listener is unavailable in this sandbox');
      await rm(cleanupRoot, { recursive: true, force: true });
      return null;
    }
    throw error;
  }
  const child = spawn(process.execPath, [
    path.join(packageRoot, 'src', 'server.mjs'), project, '--port', String(port), '--no-lint',
  ], { cwd: packageRoot, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, AKARI_LANG: 'ja', ...(env ?? {}) } });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise(resolve => child.once('exit', resolve));
    }
    await rm(cleanupRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const base = `http://127.0.0.1:${port}`;
  await waitForServer(`${base}/api/summary`);
  return { base, port, project, stderr: () => stderr };
}

function post(base, route, body, headers = {}) {
  return fetch(`${base}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function historyCount(base) {
  const response = await fetch(`${base}/api/edit-history`);
  return (await response.json()).entries.length;
}

/** WebSocket で通知を受け、条件に合う最初の通知を返す。 */
async function openSocket(port) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/`);
  const messages = [];
  const waiters = [];
  socket.addEventListener('message', (event) => {
    let message;
    try { message = JSON.parse(String(event.data)); } catch { return; }
    messages.push(message);
    for (const waiter of [...waiters]) {
      if (waiter.match(message)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(message);
      }
    }
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  return {
    next(match, timeoutMs = 5000) {
      const found = messages.find(match);
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const waiter = { match, resolve };
        waiters.push(waiter);
        setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) {
            waiters.splice(index, 1);
            reject(new Error('timed out waiting for a broadcast'));
          }
        }, timeoutMs);
      });
    },
    close() { socket.close(); },
  };
}

// --- 元に戻す: 保存の応答と通知の操作 ID ---

test('保存の応答は履歴の状態を返し、通知には送った操作 ID が載る（断片 HTML だけの変更は履歴に積まない）', async (t) => {
  const env = await makeServer(t);
  if (!env) return;
  const socket = await openSocket(env.port);
  t.after(() => socket.close());

  const before = await historyCount(env.base);
  const move = await post(env.base, '/api/item-write', {
    kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 12, y: 3 } },
  }, { 'x-akari-op-id': 'op-move-1' });
  const moveBody = await move.json();
  assert.equal(move.status, 200, JSON.stringify(moveBody));
  assert.equal(moveBody.history, 'recorded');
  assert.equal(typeof moveBody.snapshot?.id, 'string');
  const moveBroadcast = await socket.next(message => message.type === 'reload' && message.opId === 'op-move-1');
  assert.equal(moveBroadcast.opId, 'op-move-1');
  assert.equal(await historyCount(env.base), before + 1);

  const text = await post(env.base, '/api/item-write', {
    kind: 'overlay', itemId: 'overlay-edit', patch: { html: '<div class="plain">直した文字</div>' },
  }, { 'x-akari-op-id': 'op-text-1' });
  const textBody = await text.json();
  assert.equal(text.status, 200, JSON.stringify(textBody));
  assert.equal(textBody.history, 'untracked', '断片 HTML だけの変更は履歴の対象外と返す');
  assert.equal(textBody.snapshot, null, '中身の同じ edit.json の世代を積まない');
  assert.equal(await historyCount(env.base), before + 1);
  assert.match(await readFile(path.join(env.project, 'overlays', 'plain.html'), 'utf8'), /直した文字/u);

  const caption = await post(env.base, '/api/caption-write', {
    captionId: 'c-0001', patch: { text: '変更後' },
  }, { 'x-akari-op-id': 'op-caption-1' });
  const captionBody = await caption.json();
  assert.equal(caption.status, 200, JSON.stringify(captionBody));
  assert.equal(captionBody.history, 'recorded');
  await socket.next(message => message.type === 'captions-reload' && message.opId === 'op-caption-1');

  const restore = await post(env.base, '/api/edit-history/restore', { id: captionBody.snapshot.id },
    { 'x-akari-op-id': 'op-restore-1' });
  assert.equal(restore.status, 200);
  await socket.next(message => message.type === 'reload' && message.opId === 'op-restore-1');

  // 形式の違う操作 ID は通知に載せない
  const bad = await post(env.base, '/api/item-write', {
    kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 20, y: 3 } },
  }, { 'x-akari-op-id': 'bad id with spaces' });
  assert.equal(bad.status, 200);
  const badBroadcast = await socket.next(message => message.type === 'reload' && !('opId' in message)
    && message.ts > moveBroadcast.ts);
  assert.equal('opId' in badBroadcast, false);
});

for (const { name, route, body, notification, change } of [
  {
    name: 'edit.json', route: '/api/item-write', notification: 'reload',
    body: { kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 12 } } },
    change: doc => { doc.output.width += 2; },
  },
  {
    name: 'captions.json', route: '/api/caption-write', notification: 'captions-reload',
    body: { captionId: 'c-0001', patch: { text: 'Web の保存' } },
    change: doc => { doc.captions[0].text = '外部の保存'; },
  },
]) {
  test(`${name} は外部変更の後に Web の直近の保存と同じ内容へ戻っても通知する`, async (t) => {
    const env = await makeServer(t);
    if (!env) return;
    const socket = await openSocket(env.port);
    t.after(() => socket.close());
    const file = path.join(env.project, name);
    const isWatchReload = message => message.type === 'reload' && message.changedPaths?.includes(name);

    const saved = await post(env.base, route, body, { 'x-akari-op-id': 'web-save' });
    assert.equal(saved.status, 200, await saved.text());
    await socket.next(message => message.type === notification && message.opId === 'web-save');
    const stateA = await readFile(file);

    // Give the watch events from the Web write time to arrive and check for a duplicate reload.
    await assert.rejects(socket.next(isWatchReload, 1250), /timed out waiting for a broadcast/u);
    const stateB = JSON.parse(stateA.toString('utf8'));
    change(stateB);
    await writeFile(file, JSON.stringify(stateB));
    const externalChange = await socket.next(isWatchReload).catch(error => {
      throw new Error('外部の状態 B の通知が届かない', { cause: error });
    });
    assert.equal(externalChange.opId, undefined);

    await writeFile(file, stateA);
    const externalUndo = await socket.next(message => isWatchReload(message) && message !== externalChange).catch(error => {
      throw new Error('外部で状態 A に戻した通知が届かない', { cause: error });
    });
    assert.equal(externalUndo.opId, undefined);
    assert.deepEqual(await readFile(file), stateA);
  });
}

// --- 字幕の表示用の文字と部分装飾 ---

test('字幕の文字の変更で表示用の文字と部分装飾が消える書き込みは拒否し、原文＝表示文字の行は装飾を保って通す', async (t) => {
  const env = await makeServer(t, {
    captions: {
      captions: [
        { id: 'c-0001', start: 0, end: 1, text: 'えーと今日は晴れ', display_text: '今日は晴れ！',
          runs: [{ from: 0, to: 2, role: 'emphasis' }], speaker: null, sourceRef: null, edited: false },
        { id: 'c-0002', start: 1, end: 2, text: '装飾つき字幕', display_text: '装飾つき字幕',
          runs: [{ from: 0, to: 2, role: 'emphasis' }], speaker: null, sourceRef: null, edited: false },
        { id: 'c-0003', start: 2, end: 3, text: 'えーと表示だけ', display_text: '表示だけ', speaker: null, sourceRef: null, edited: false },
      ],
    },
  });
  if (!env) return;
  const captionsPath = path.join(env.project, 'captions.json');
  const before = await readFile(captionsPath, 'utf8');
  // 画面が表示文字（display_text）をそのまま原文として送る形
  const lossy = await post(env.base, '/api/caption-write', { captionId: 'c-0001', patch: { text: '今日は晴れ！！' } });
  const lossyBody = await lossy.json();
  assert.equal(lossy.status, 422, JSON.stringify(lossyBody));
  assert.match(lossyBody.error, /表示用の文字/u);
  const noRuns = await post(env.base, '/api/caption-write', { captionId: 'c-0003', patch: { text: '表示だけです' } });
  assert.equal(noRuns.status, 422);
  assert.equal(await readFile(captionsPath, 'utf8'), before, '拒否した書き込みは何も書かない');

  const decorated = await post(env.base, '/api/caption-write', { captionId: 'c-0002', patch: { text: '装飾つき字幕です' } });
  assert.equal(decorated.status, 200, await decorated.text());
  const saved = JSON.parse(await readFile(captionsPath, 'utf8')).captions.find(caption => caption.id === 'c-0002');
  assert.equal(saved.text, '装飾つき字幕です');
  assert.equal(saved.display_text, '装飾つき字幕です');
  assert.deepEqual(saved.runs, [{ from: 0, to: 2, role: 'emphasis' }], '原文＝表示文字の行は装飾が残る');

  // 行の削除（空文字）は従来どおり通す
  const removed = await post(env.base, '/api/caption-write', { captionId: 'c-0001', patch: { text: '' } });
  assert.equal(removed.status, 200);
});

// --- ロック中の対象 ---

test('ロック中の対象（とロックしたグループ・部品袋の中）への変更・削除は項目 API で拒否し、複製は通す', async (t) => {
  const env = await makeServer(t, {
    mutateEdit: (edit) => {
      // 部品袋 bag をロックする（中の bag.B と未分離の bag#A も対象）。layer-edit は固定例でロック済み
      edit.tracks.find(track => track.id === 'v3').items[0].locked = true;
    },
  });
  if (!env) return;
  const editPath = path.join(env.project, 'edit.json');
  const before = await readFile(editPath, 'utf8');
  for (const body of [
    { kind: 'layer', itemId: 'layer-edit', patch: { transform: { x: 40, y: 4 } } },
    { kind: 'layer', itemId: 'layer-edit', patch: { crop: { x: 0.1, y: 0, w: 0.8, h: 1 } } },
    { kind: 'layer', itemId: 'layer-edit', delete: true },
    { kind: 'overlay', itemId: 'bag', patch: { transform: { x: 5, y: 5 } } },
    { kind: 'overlay', itemId: 'bag.B', patch: { transform: { x: 5, y: 5 } } },
    { kind: 'overlay', itemId: 'bag#A', delete: true },
  ]) {
    const response = await post(env.base, '/api/item-write', body);
    const text = await response.text();
    assert.equal(response.status, 422, `${JSON.stringify(body)}: ${text}`);
    assert.match(JSON.parse(text).error, /ロック中/u);
  }
  const batch = await post(env.base, '/api/item-write-batch', { writes: [
    { kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 1, y: 1 } } },
    { kind: 'overlay', itemId: 'bag.B', patch: { transform: { x: 1, y: 1 } } },
  ] });
  assert.equal(batch.status, 422, await batch.text());
  assert.equal(await readFile(editPath, 'utf8'), before, 'ロック中の対象への書き込みは何も書かない');

  // ロックを外す書き込み口は無い
  const unlock = await post(env.base, '/api/item-write', { kind: 'layer', itemId: 'layer-edit', patch: { locked: false } });
  assert.notEqual(unlock.status, 200);
  assert.equal(await readFile(editPath, 'utf8'), before);

  // 複製は元を変えない（新しい部品はロックなし）
  const duplicate = await post(env.base, '/api/item-write', {
    kind: 'overlay', itemId: 'bag', patch: { duplicate: true, transform: { x: 30 } },
  });
  assert.equal(duplicate.status, 200, await duplicate.text());
  // ロックしていない部品は従来どおり動かせる
  const move = await post(env.base, '/api/item-write', { kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 9, y: 9 } } });
  assert.equal(move.status, 200, await move.text());
});

// --- 未展開の部品袋 ---

test('Web UI の選択の木では未展開の部品袋を 1 つの部品にし、その子を外す（グループと展開済みの袋はそのまま）', () => {
  const tree = [
    { id: 'bag', parentId: null, kind: 'bag', lazy: true, label: '部品袋', transform: { x: 1 } },
    { id: 'bag#A', parentId: 'bag', kind: 'leaf', lazy: true, label: 'A', transform: { x: 1 } },
    { id: 'bag#B', parentId: 'bag', kind: 'leaf', lazy: true, label: 'B', transform: { x: 1 } },
    { id: 'open', parentId: null, kind: 'bag', label: '展開済み', transform: {} },
    { id: 'open.B', parentId: 'open', kind: 'leaf', label: 'B', transform: {} },
    { id: 'g', parentId: null, kind: 'group', label: 'グループ', transform: {} },
    { id: 'g-a', parentId: 'g', kind: 'leaf', label: 'a', transform: {} },
  ];
  assert.deepEqual(collapseLazyBags(tree).map(node => [node.id, node.kind, node.lazy ?? null]), [
    ['bag', 'leaf', null], ['open', 'bag', null], ['open.B', 'leaf', null], ['g', 'group', null], ['g-a', 'leaf', null],
  ]);
  // 葉しか残らなければ木は空（従来の単純な選択）
  assert.deepEqual(collapseLazyBags(tree.slice(0, 3)), []);
  const summary = { overlays: [] };
  applySelectionPayload(summary, { tree });
  assert.equal(summary.tree.find(node => node.id === 'bag').kind, 'leaf');
  assert.equal(summary.tree.some(node => node.id === 'bag#A'), false);
});

// --- 注釈の時刻（カットの無い動画・素材をまたぐ範囲） ---

test('カットの無い動画では注釈の素材秒＝出力秒で作り、一覧からの移動と再表示もできる', async () => {
  const { annotationFrameAt, annotationOutputTime, annotationOutputRange } = await import('../public/annotations.js');
  for (const segments of [[], [{ kind: 'gap', outStart: 0, outEnd: 10 }]]) {
    const frame = annotationFrameAt(segments, 3.5);
    assert.equal(frame.sourceT, 3.5);
    assert.equal(annotationOutputTime(segments, { sourceT: 3.5 }), 3.5);
    assert.deepEqual(annotationOutputRange(segments, { sourceT: 2, sourceRange: [2, 4] }).start, 2);
    assert.ok(Math.abs(annotationOutputRange(segments, { sourceT: 2, sourceRange: [2, 4] }).end - 4) < 1e-5);
  }
});

test('素材をまたぐ範囲の注釈は開始側の素材の終わりで切り、同じ素材なら従来どおり', async () => {
  const { annotationSourceRange, annotationFrameAt } = await import('../public/annotations.js');
  const segments = [
    { outStart: 0, outEnd: 5, in: 10, out: 15, speed: 1, src: 'a', index: 0 },
    { outStart: 5, outEnd: 10, in: 100, out: 105, speed: 1, src: 'b', index: 1 },
    { outStart: 10, outEnd: 12, in: 20, out: 22, speed: 1, src: 'a', index: 2 },
  ];
  const at = time => annotationFrameAt(segments, time);
  // a(12s) → b(102s): 開始側 a の区間の終わり（15s）で切る
  const crossed = annotationSourceRange(segments, at(2), at(7));
  assert.deepEqual(crossed.sourceRange, [12, 15]);
  assert.equal(crossed.clipped, true);
  assert.equal(crossed.outputEnd, 5);
  // 終点を先に置いても、出力時刻の早い方が開始側
  assert.deepEqual(annotationSourceRange(segments, at(7), at(2)).sourceRange, [12, 15]);
  // 同じ素材 a のカット 1 と 3 は従来どおり [小, 大]（アプリ版と同じ）
  const same = annotationSourceRange(segments, at(2), at(11));
  assert.deepEqual(same.sourceRange, [12, 21]);
  assert.equal(same.clipped, false);
  // 同じ点は作らない
  assert.equal(annotationSourceRange(segments, at(2), at(2)), null);
});

test('ロックした子を持つ袋の移動・削除と両方の HTML 保存口を止め、子の文字と複製は通す', async t => {
  const env = await makeServer(t, {
    mutateEdit: edit => {
      const bag = edit.tracks.find(track => track.id === 'v3').items[0];
      bag.items[0].locked = true;
      bag.items[0].hidden = true;
      bag.items[0].transform = { x: 2, y: 3 };
    },
  });
  if (!env) return;
  const editPath = path.join(env.project, 'edit.json');
  const html = await readFile(path.join(env.project, 'overlays/card.html'), 'utf8');
  const before = await readFile(editPath, 'utf8');
  for (const command of [
    { itemId: 'bag', delete: true },
    { itemId: 'bag', patch: { transform: { x: 20 } } },
    { itemId: 'bag', patch: { html } },
    { itemId: 'bag.B', patch: { text: '変更', transform: { x: 50 } } },
  ]) {
    const response = await post(env.base, '/api/item-write', { kind: 'overlay', ...command });
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, /ロック中/u);
  }
  const legacy = await fetch(`${env.base}/api/overlay-html`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'bag', html }),
  });
  assert.equal(legacy.status, 422);
  assert.match((await legacy.json()).error, /ロック中/u);
  assert.equal(await readFile(editPath, 'utf8'), before);

  const saved = await post(env.base, '/api/item-write', { kind: 'overlay', itemId: 'bag.B', patch: { text: '変更' } });
  assert.equal(saved.status, 200, await saved.text());
  const child = JSON.parse(await readFile(editPath, 'utf8')).tracks.find(track => track.id === 'v3').items[0].items[0];
  const original = JSON.parse(before).tracks.find(track => track.id === 'v3').items[0].items[0];
  assert.deepEqual(child, { ...original, source: { ...original.source, text: '変更' } });

  const duplicate = await post(env.base, '/api/item-write', {
    kind: 'overlay', itemId: 'bag', patch: { duplicate: true, transform: { x: 50 } },
  });
  assert.equal(duplicate.status, 200, await duplicate.text());
});
