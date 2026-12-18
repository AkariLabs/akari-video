import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const packageRoot = path.resolve(import.meta.dirname, '..');
const fixtureRoot = path.join(packageRoot, 'fixtures', 'v2-object-tree-put');
const sourceMedia = path.resolve(packageRoot, '..', '..', 'test-project', 'source.mp4');

function findItem(edit, id) {
  const visit = (items) => {
    for (const item of items ?? []) {
      if (item?.id === id) return item;
      const nested = visit(item?.items) ?? visit(item?.children);
      if (nested) return nested;
    }
    return undefined;
  };
  for (const track of edit.tracks ?? []) {
    if (track?.lane !== 'visual') continue;
    const found = visit(track.items);
    if (found) return found;
  }
  return undefined;
}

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

async function waitForServer(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch { /* retry */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`preview server did not start: ${url}`);
}

async function startServer(t, project, { env, cleanupRoot = project } = {}) {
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
    path.join(packageRoot, 'src', 'server.mjs'), project, '--port', String(port),
  ], { cwd: packageRoot, stdio: ['ignore', 'pipe', 'pipe'], ...(env ? { env: { ...process.env, ...env } } : {}) });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => child.once('exit', resolve));
    }
    await rm(cleanupRoot, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  await waitForServer(`${base}/api/summary`);
  return { project, cleanupRoot, base, child, stderr: () => stderr };
}

async function makeServer(t, { mutateEdit, outside = false, env } = {}) {
  const cleanupRoot = await mkdtemp(path.join(os.tmpdir(), 'akari-item-write-test-'));
  const project = outside ? path.join(cleanupRoot, 'project') : cleanupRoot;
  if (outside) await mkdir(project);
  await cp(fixtureRoot, project, { recursive: true });
  await mkdir(path.join(project, 'assets'), { recursive: true });
  await copyFile(sourceMedia, path.join(project, 'assets', 'source.mp4'));
  if (mutateEdit) {
    const editPath = path.join(project, 'edit.json');
    const edit = JSON.parse(await readFile(editPath, 'utf8'));
    mutateEdit(edit);
    await writeFile(editPath, `${JSON.stringify(edit, null, 2)}\n`);
  }
  return await startServer(t, project, { env, cleanupRoot });
}

async function readEdit(project) {
  return JSON.parse(await readFile(path.join(project, 'edit.json'), 'utf8'));
}

function postItem(base, body, route = '/api/item-write') {
  return fetch(`${base}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function editHistory(base) {
  const response = await fetch(`${base}/api/edit-history`);
  assert.equal(response.status, 200);
  return (await response.json()).entries;
}

test('params・keyframes・opacity・blend を持つ v2 で別の部品を項目 API で移動できる', async (t) => {
  const env = await makeServer(t, {
    mutateEdit(edit) {
      const overlay = findItem(edit, 'overlay-edit');
      overlay.source.params = { label: 'before' };
      overlay.opacity = 0.7;
      overlay.blend = 'screen';
      overlay.keyframes = [
        { t: 0, transform: { x: 0 } },
        { t: 30, transform: { x: 10 } },
      ];
      edit.tracks.push({
        id: 'v7', lane: 'visual', items: [{
          id: 'moving', at: 0, duration: 60, transform: { x: 0, y: 0 },
          source: { kind: 'html', path: 'overlays/plain.html' },
        }],
      });
    },
  });
  if (!env) return;
  const response = await postItem(env.base, {
    kind: 'overlay', itemId: 'moving', patch: { transform: { x: 12, y: 7 } }, playheadSeconds: 0.5,
  });
  assert.equal(response.status, 200, `${await response.text()}\n${env.stderr()}`);
  const saved = await readEdit(env.project);
  assert.deepEqual(findItem(saved, 'moving').transform, { x: 12, y: 7 });
  const other = findItem(saved, 'overlay-edit');
  assert.deepEqual(other.source.params, { label: 'before' });
  assert.equal(other.opacity, 0.7);
  assert.equal(other.blend, 'screen');
  assert.deepEqual(other.keyframes, [
    { t: 0, transform: { x: 0 } },
    { t: 30, transform: { x: 10 } },
  ]);
});

test('項目 API は移動・拡縮・位置リセットを保存し、履歴に 1 手として残す', async (t) => {
  const env = await makeServer(t);
  if (!env) return;
  const editPath = path.join(env.project, 'edit.json');
  const historyBefore = await editHistory(env.base);

  const moved = await postItem(env.base, {
    kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 32, y: -18, scale: 1.25, rotate: 4 } },
  });
  assert.equal(moved.status, 200, await moved.text());
  let saved = await readEdit(env.project);
  assert.deepEqual(findItem(saved, 'overlay-edit').transform, { x: 32, y: -18, scale: 1.25, rotate: 4 });

  const resized = await postItem(env.base, {
    kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { scale: 1.5 } },
  });
  assert.equal(resized.status, 200, await resized.text());
  saved = await readEdit(env.project);
  assert.equal(findItem(saved, 'overlay-edit').transform.scale, 1.5);
  assert.equal(findItem(saved, 'overlay-edit').transform.x, 32);

  const historyAfter = await editHistory(env.base);
  assert.equal(historyAfter.length, historyBefore.length + 2, '1 回の保存で 1 世代だけ残す');
  const snapshotEdit = await readFile(
    path.join(env.project, '.akari', 'history', historyAfter[0].id, 'edit.json'),
    'utf8',
  );
  assert.equal(snapshotEdit.includes('"scale": 1.25'), true, '直前の保存の状態が退避される');

  const reset = await postItem(env.base, {
    kind: 'overlay', itemId: 'overlay-edit', patch: { transform: null },
  });
  assert.equal(reset.status, 200, await reset.text());
  saved = await readEdit(env.project);
  assert.equal(Object.prototype.hasOwnProperty.call(findItem(saved, 'overlay-edit'), 'transform'), false);

  const latest = (await editHistory(env.base))[0];
  const restored = await fetch(`${env.base}/api/edit-history/restore`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: latest.id }),
  });
  assert.equal(restored.status, 200, await restored.text());
  saved = await readEdit(env.project);
  assert.equal(findItem(saved, 'overlay-edit').transform.scale, 1.5, '位置リセットの 1 手前へ戻る');
  assert.equal(findItem(saved, 'overlay-edit').transform.x, 32);
});

test('項目 API は params と分割部品の text を正本へ保存する', async (t) => {
  const env = await makeServer(t, {
    mutateEdit(edit) {
      findItem(edit, 'overlay-edit').source.params = { label: 'before', fixed: '維持' };
    },
  });
  if (!env) return;
  const params = await postItem(env.base, {
    kind: 'overlay', itemId: 'overlay-edit', patch: { params: { label: 'after' } },
  });
  assert.equal(params.status, 200, await params.text());
  let saved = await readEdit(env.project);
  assert.deepEqual(findItem(saved, 'overlay-edit').source.params, { label: 'after', fixed: '維持' });

  const text = await postItem(env.base, {
    kind: 'overlay', itemId: 'bag.B', patch: { text: '新しい本文' },
  });
  assert.equal(text.status, 200, await text.text());
  saved = await readEdit(env.project);
  assert.equal(findItem(saved, 'bag.B').source.text, '新しい本文');
});

test('項目 API は Alt ドラッグの複製を新しい track として保存する', async (t) => {
  const env = await makeServer(t);
  if (!env) return;
  const response = await postItem(env.base, {
    kind: 'overlay', itemId: 'overlay-edit',
    patch: { transform: { x: 120, y: 40 }, duplicate: true },
  });
  assert.equal(response.status, 200, await response.text());
  const saved = await readEdit(env.project);
  const original = findItem(saved, 'overlay-edit');
  assert.equal(original.transform, undefined);
  const copy = findItem(saved, 'overlay-edit-copy-1');
  assert.ok(copy, '複製された項目がある');
  assert.deepEqual(copy.transform, { x: 120, y: 40 });
  const copyTrack = saved.tracks.find((track) => track.items?.some((item) => item.id === 'overlay-edit-copy-1'));
  assert.ok(copyTrack, '複製は独立した track に置かれる');
  assert.notEqual(copyTrack.id, saved.tracks.find((track) => track.items?.some((item) => item.id === 'overlay-edit'))?.id);
});

test('項目 API は内部要素 element を正しく保存し、分割部品や未解決アドレスは拒否する', async (t) => {
  const env = await makeServer(t);
  if (!env) return;
  const response = await postItem(env.base, {
    kind: 'overlay', itemId: 'overlay-edit',
    patch: { element: { ref: '.plain[0]', tag: 'div', style: { translate: '4px 5px', display: 'inline-block' } } },
  });
  assert.equal(response.status, 200, await response.text());
  const saved = await readEdit(env.project);
  assert.deepEqual(findItem(saved, 'overlay-edit').source.elements['.plain[0]'].style, {
    translate: '4px 5px', display: 'inline-block',
  });

  const before = await readFile(path.join(env.project, 'edit.json'), 'utf8');
  for (const [body, pattern] of [
    [{ kind: 'overlay', itemId: 'bag', patch: { element: { ref: '.card[0]', tag: 'div', style: { display: 'inline-block' } } } }, /部品/u],
    [{ kind: 'overlay', itemId: 'overlay-edit', patch: { element: { ref: '.missing[0]', tag: 'div', style: { display: 'inline-block' } } } }, /位置を特定/u],
    [{ kind: 'overlay', itemId: 'overlay-edit', patch: { element: { ref: '.plain[0]', tag: 'span', style: { display: 'inline-block' } } } }, /種類が一致/u],
  ]) {
    const rejected = await postItem(env.base, body);
    const rejectedText = await rejected.text();
    assert.equal(rejected.status, 422, rejectedText);
    assert.match(JSON.parse(rejectedText).error, pattern);
  }
  assert.equal(await readFile(path.join(env.project, 'edit.json'), 'utf8'), before);
});

test('項目 API は一括の移動を 1 回の保存・1 手の履歴で反映する', async (t) => {
  const env = await makeServer(t, {
    mutateEdit(edit) {
      edit.tracks.push({
        id: 'v7', lane: 'visual', items: [{
          id: 'moving', at: 0, duration: 60,
          source: { kind: 'html', path: 'overlays/plain.html' },
        }],
      });
    },
  });
  if (!env) return;
  const historyBefore = await editHistory(env.base);
  const response = await postItem(env.base, {
    writes: [
      { kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 10, y: 20 } } },
      { kind: 'overlay', itemId: 'moving', patch: { transform: { x: 10, y: 20 } } },
    ],
  }, '/api/item-write-batch');
  assert.equal(response.status, 200, await response.text());
  const saved = await readEdit(env.project);
  assert.deepEqual(findItem(saved, 'overlay-edit').transform, { x: 10, y: 20 });
  assert.deepEqual(findItem(saved, 'moving').transform, { x: 10, y: 20 });
  assert.equal((await editHistory(env.base)).length, historyBefore.length + 1);

  const beforeText = await readFile(path.join(env.project, 'edit.json'), 'utf8');
  const partial = await postItem(env.base, {
    writes: [
      { kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 99, y: 99 } } },
      { kind: 'overlay', itemId: 'missing', patch: { transform: { x: 1, y: 2 } } },
    ],
  }, '/api/item-write-batch');
  const partialText = await partial.text();
  assert.equal(partial.status, 404, partialText);
  assert.match(JSON.parse(partialText).error, /見つかりません/u);
  assert.equal(await readFile(path.join(env.project, 'edit.json'), 'utf8'), beforeText);
});

test('項目 API は存在しない ID と lint 違反を黙って捨てず拒否する', async (t) => {
  const env = await makeServer(t);
  if (!env) return;
  const before = await readFile(path.join(env.project, 'edit.json'), 'utf8');
  const missingMove = await postItem(env.base, {
    kind: 'overlay', itemId: 'missing', patch: { transform: { x: 1, y: 2 } },
  });
  const missingMoveText = await missingMove.text();
  assert.equal(missingMove.status, 404, missingMoveText);
  assert.match(JSON.parse(missingMoveText).error, /見つかりません/u);
  const missingDelete = await postItem(env.base, { kind: 'overlay', itemId: 'missing', delete: true });
  assert.equal(missingDelete.status, 404, await missingDelete.text());

  const lint = await postItem(env.base, {
    kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { scale: -1 } },
  });
  const lintText = await lint.text();
  assert.equal(lint.status, 422, lintText);
  const lintBody = JSON.parse(lintText);
  assert.equal(lintBody.error, 'Lint failed');
  assert.ok(Array.isArray(lintBody.findings) && lintBody.findings.length > 0);
  assert.equal(await readFile(path.join(env.project, 'edit.json'), 'utf8'), before);
});

test('項目 API は削除を保存し、派生部品の削除は袋の除外指定へ書く', async (t) => {
  const env = await makeServer(t);
  if (!env) return;
  const removed = await postItem(env.base, { kind: 'overlay', itemId: 'overlay-edit', delete: true });
  assert.equal(removed.status, 200, await removed.text());
  let saved = await readEdit(env.project);
  assert.equal(findItem(saved, 'overlay-edit'), undefined);

  const part = await postItem(env.base, { kind: 'overlay', itemId: 'bag#A', delete: true });
  assert.equal(part.status, 200, await part.text());
  saved = await readEdit(env.project);
  assert.deepEqual(new Set(findItem(saved, 'bag').source.exclude), new Set(['C', 'A']));
});

test('項目 API の HTML 書き戻しは断片ファイルへ書き、構造変更とプロジェクト外参照を拒否する', async (t) => {
  const env = await makeServer(t, { outside: true });
  if (!env) return;
  const outsidePath = path.join(env.cleanupRoot, 'outside.html');
  const outsideSource = '<div class="plain">outside</div>\n';
  await writeFile(outsidePath, outsideSource);

  const fragmentPath = path.join(env.project, 'overlays', 'plain.html');
  const originalFragment = await readFile(fragmentPath, 'utf8');
  const editBefore = await readFile(path.join(env.project, 'edit.json'), 'utf8');
  const written = await postItem(env.base, {
    kind: 'overlay', itemId: 'overlay-edit', patch: { html: '<div class="plain">変更後</div>' },
  });
  assert.equal(written.status, 200, await written.text());
  assert.match(await readFile(fragmentPath, 'utf8'), /変更後/u);
  const saved = await readEdit(env.project);
  assert.equal(findItem(saved, 'overlay-edit').source.path, 'overlays/plain.html');
  assert.equal(await readFile(path.join(env.project, 'edit.json'), 'utf8'), editBefore);

  const afterFirst = await readFile(fragmentPath, 'utf8');
  const structural = await postItem(env.base, {
    kind: 'overlay', itemId: 'overlay-edit', patch: { html: '<section class="plain">構造変更</section>' },
  });
  assert.equal(structural.status, 422, await structural.text());
  assert.equal(await readFile(fragmentPath, 'utf8'), afterFirst);

  const temporaryUrl = await postItem(env.base, {
    kind: 'overlay', itemId: 'overlay-edit',
    patch: { html: '<div class="plain">http://127.0.0.1:48785/overlays/icon.png</div>' },
  });
  assert.equal(temporaryUrl.status, 422, await temporaryUrl.text());
  assert.equal(await readFile(fragmentPath, 'utf8'), afterFirst);

  const editPath = path.join(env.project, 'edit.json');
  const evil = await readEdit(env.project);
  findItem(evil, 'overlay-edit').source.path = '../outside.html';
  await writeFile(editPath, `${JSON.stringify(evil, null, 2)}\n`);
  const evilBefore = await readFile(editPath, 'utf8');
  for (const patch of [
    { html: '<div class="plain">攻撃</div>' },
    { element: { ref: '.plain[0]', tag: 'div', style: { display: 'inline-block' } } },
  ]) {
    const rejected = await postItem(env.base, { kind: 'overlay', itemId: 'overlay-edit', patch });
    const rejectedText = await rejected.text();
    assert.equal(rejected.status, 422, rejectedText);
    assert.match(JSON.parse(rejectedText).error, /プロジェクト外|escapes the project root/u);
  }
  assert.equal(await readFile(outsidePath, 'utf8'), outsideSource);
  assert.equal(await readFile(editPath, 'utf8'), evilBefore);
  assert.equal(await readFile(fragmentPath, 'utf8'), afterFirst);
  assert.notEqual(originalFragment, '');
});


test('項目 API の HTML 書き戻しはライブラリ断片を item ごとに実体化する', async (t) => {
  const cleanupRoot = await mkdtemp(path.join(os.tmpdir(), 'akari-item-write-lib-'));
  const project = path.join(cleanupRoot, 'project');
  await mkdir(project);
  await cp(fixtureRoot, project, { recursive: true });
  await mkdir(path.join(project, 'assets'), { recursive: true });
  await copyFile(sourceMedia, path.join(project, 'assets', 'source.mp4'));
  const assetId = `telop-${path.basename(project).replace(/[^a-z0-9-]/gi, '-')}`;
  const libraryHome = path.join(cleanupRoot, 'library');
  const libraryDir = path.join(libraryHome, 'assets', 'overlay', assetId);
  await mkdir(libraryDir, { recursive: true });
  const libraryFile = path.join(libraryDir, 'fragment.html');
  const libraryText = '<div data-start="0" data-duration="6">ライブラリの文字</div>';
  await writeFile(libraryFile, libraryText);
  const libPath = `assets/overlay/${assetId}/fragment.html`;
  const editPath = path.join(project, 'edit.json');
  const edit = JSON.parse(await readFile(editPath, 'utf8'));
  findItem(edit, 'overlay-edit').source.path = libPath;
  await writeFile(editPath, `${JSON.stringify(edit, null, 2)}\n`);
  await rm(path.join(project, 'overlays', 'plain.html'));
  await mkdir(path.join(project, '.akari'), { recursive: true });
  await writeFile(path.join(project, '.akari', 'asset-references.json'),
    JSON.stringify({ version: 0, references: [{ category: 'overlay', id: assetId }] }));
  const env = await startServer(t, project, {
    env: { AKARI_HOME: libraryHome },
    cleanupRoot,
  });
  if (!env) return;
  const response = await postItem(env.base, {
    kind: 'overlay', itemId: 'overlay-edit',
    patch: { html: '<div data-start="0" data-duration="6">変更後</div>' },
  });
  assert.equal(response.status, 200, await response.text());
  const saved = await readEdit(project);
  const copied = findItem(saved, 'overlay-edit').source.path;
  assert.match(copied, new RegExp(`^assets/overlay/${assetId}-edit-overlay-edit-[a-z0-9]+/fragment\\.html$`, 'u'));
  const copiedText = await readFile(path.join(project, copied), 'utf8');
  assert.match(copiedText, /変更後/u);
  assert.doesNotMatch(copiedText, /data-(?:start|duration)=/u);
  assert.equal(await readFile(libraryFile, 'utf8'), libraryText);

  const again = await postItem(env.base, {
    kind: 'overlay', itemId: 'overlay-edit', patch: { html: '<div>もう一度変更</div>' },
  });
  assert.equal(again.status, 200, await again.text());
  assert.equal(await readFile(path.join(project, copied), 'utf8'), '<div>もう一度変更</div>');
});
