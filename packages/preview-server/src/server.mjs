#!/usr/bin/env node

import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { runtimes, runtimeRoot, registryPath, browserManifest, extractRuntimeAssetReferences } from '../../overlay-runtime/runtimes.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { MiniWSServer } from './mini-ws.mjs';
import { editToTimeline } from './edit-to-timeline.mjs';
import { applyPreviewColorIntake, applyPreviewProjection, previewReadError, projectPreviewEdit } from './preview-edit.mjs';
// 書き込み前の lint ゲートと atomic 書き込みは shell と同じ共有カーネル（packages/edit-store）。
// lint 実行系が見つからない場合は fail-open（オーナー裁定 2026-08-02 — shell と同一挙動に統一）。
import {
  ConflictError,
  lintProjectCandidates,
  projectFileHash,
  recoverInterruptedProjectWriteDetailed,
  setDefaultSavedByAppVersion,
  validateWritePaths,
  writeProjectFilesGuarded,
} from '../../edit-store/lib/write-gate.js';
import { serializeCaptions, serializeEdit } from '../../edit-store/lib/canonical.js';
import { openProject } from '../../edit-store/lib/project.js';
import { list as listHistory, restore as restoreHistory, captureSnapshot } from '../../edit-store/lib/history-store.js';
import {
  applyCaptionStylePresets,
  toAnchorCaptions,
} from '../../edit-store/lib/index.js';
import { loadTextstyleCatalogSync } from '../../edit-store/lib/textstyle-library-node.js';
import { resolveFfmpeg, resolveFfprobe } from '../../media-bin/src/index.mjs';
import { prepareAlphaLayers } from '../../media-bin/src/alpha-intake.mjs';
import { createDeclaredMediaResolver, enumerateDeclaredRenderInputs } from '../../render-cut/src/render-inputs.mjs';
import {
  requestPreviewAudioSidecar,
  promotePreviewAudioSidecars,
  subscribePreviewAudioSidecarEvents,
  sweepPreviewAudioSidecars,
} from '../../media-bin/src/preview-audio-sidecar.mjs';
import {
  parseFrameRate,
  previewProxyVideoArgs,
  PROXY_RECIPE_VERSION,
} from '../../media-bin/src/proxy-recipe.mjs';
import { resolveCaptionApiPayload } from './caption-api.mjs';
import { prepareFrameEngineAudioSummary, promotePreviewAudioSummaryAt } from './preview-audio-summary.mjs';
import { protectedTermsFrom, resolveWordBookSync } from '../../word-book/src/index.mjs';
import { replaceFragmentReference } from '../../overlay-runtime/src/fragment-source-write.mjs';
import {
  copyMaterializedFragmentDirectory,
  fragmentWriteText,
  prepareOverlayFragmentWrite,
  projectedFragmentHash,
} from './fragment-write.mjs';
import {
  assertNotLocked,
  normalizeItemWriteBatchRequest,
  normalizeItemWriteCommand,
  planPreviewItemWrite,
  planPreviewItemWriteBatch,
  previewLockTree,
} from './item-write.mjs';
import {
  createAnnotation,
  deleteAnnotation,
  listAnnotations,
  updateAnnotation,
} from './annotations.mjs';
import { renderPreviewIndex } from './preview-index.mjs';
import { applyCaptionWrite, captionWriteLabel } from './caption-write.mjs';
import { t as i18nT } from '../../i18n/index.mjs';
import { readPreviewSelection } from './selection-data.mjs';
import { resolveProjectRealPath } from './project-real-path.mjs';

// The companion CLI carries the product version in both source and packaged layouts.
const writerVersion = (() => {
  try { return JSON.parse(fs.readFileSync(new URL('../../akari-launcher/package.json', import.meta.url), 'utf8')).version; }
  catch { return undefined; }
})();
setDefaultSavedByAppVersion(writerVersion);

const args = process.argv.slice(2);
let port = 3000;
let projectRoot = process.cwd();
let noLint = false;
let host = '127.0.0.1';
// 中継（Tailscale Serve などの HTTPS → localhost）越しに開くときの外部 origin。
// `--allow-origin <origin>`（繰り返し・カンマ区切り可）と環境変数 AKARI_PREVIEW_ALLOWED_ORIGINS で渡す。
const allowOriginArgs = [];
if (process.env.AKARI_PREVIEW_ALLOWED_ORIGINS) allowOriginArgs.push(process.env.AKARI_PREVIEW_ALLOWED_ORIGINS);

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--port' && args[i + 1]) {
    port = Number(args[++i]);
  } else if (args[i] === '--host' && args[i + 1]) {
    host = args[++i];
  } else if (args[i] === '--allow-origin') {
    const value = args[i + 1];
    if (value === undefined || value.startsWith('-')) {
      console.error('--allow-origin には origin（例: https://machine.tailnet.ts.net）を続けてください');
      process.exit(2);
    }
    allowOriginArgs.push(args[++i]);
  } else if (args[i].startsWith('--allow-origin=')) {
    allowOriginArgs.push(args[i].slice('--allow-origin='.length));
  } else if (args[i] === '--no-lint') {
    noLint = true;
  } else if (!args[i].startsWith('-')) {
    projectRoot = path.resolve(args[i]);
  }
}

const MIME = {
  '.pcm': 'application/octet-stream',
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  // shell 側（akari-preview-service）の表と揃える。ここに無いと application/octet-stream で
  // 配られ、<audio> / <video> 経路がデコードを断る（実機 2026-09-05: BGM の .m4a）。
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.opus': 'audio/ogg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const CAPTION_FONT_PATH = fileURLToPath(new URL('../../../assets/font/noto-sans-jp/NotoSansJP-Variable.ttf', import.meta.url));
const CAPTION_FONT_ROUTE = '/assets/fonts/akari-noto-sans-jp.ttf';
const LATIN_CAPTION_FONT_PATH = fileURLToPath(new URL('../../../assets/font/noto-sans/NotoSans-Variable.ttf', import.meta.url));
const LATIN_CAPTION_FONT_ROUTE = '/assets/fonts/akari-noto-sans.ttf';
const DEFAULT_THREE_FONT_PATH = fileURLToPath(new URL('../../overlay-runtime/test-harness/fonts/ZenKakuGothicNew-Black.ttf', import.meta.url));
const DEFAULT_THREE_FONT_ROUTE = '/__akari/fonts/zen-kaku-gothic-new-black.ttf';
// 3D オーバーレイのランタイム。どちらも素の IIFE（vendor は window.AkariThree、
// runtime は window.akari.threeRuntime を立てる）なのでバンドルは要らず、
// 字幕フォントと同じ「リポ所有の固定ルート」で配る（776KB を public/ へ複製しない）。
// projectRoot もユーザー入力も経由しないため traversal で別ファイルを選べない。
const THREE_ROUTES = {
  '/three-bundle.js': fileURLToPath(new URL('../../overlay-runtime/src/vendor/three-bundle.js', import.meta.url)),
  '/vendor-3d-text-bundle.js': fileURLToPath(new URL('../../overlay-runtime/src/vendor/vendor-3d-text-bundle.js', import.meta.url)),
  '/three-runtime.js': fileURLToPath(new URL('../../overlay-runtime/src/three-runtime.js', import.meta.url)),
  '/video-fx.js': fileURLToPath(new URL('../../overlay-runtime/src/video-fx.js', import.meta.url)),
  // ビューポート単位（vw/vh 系）のステージ基準化。プレビューはステージを scale() で縮めるので
  // 素の vw はウィンドウ幅基準になり書き出しとずれる。app.js が mount 時に断片へ適用し、
  // updateStageScale がステージ変数（--akari-vw 等）を定義する。shell も同じ物をインライン注入する。
  '/viewport-units.js': fileURLToPath(new URL('../../overlay-runtime/src/viewport-units.js', import.meta.url)),
  // params + data-akari-slot の差し込み（shell の runtimeJavaScript と render-cut rasterize が使う
  // 唯一の注入実装）。Web UI だけ未配信で placeholder 文字がそのまま出ていた
  // （task/2026-09-02-preview-perf: パリティ）。app.js が mount 時に window.akari.slotParams を通す。
  '/slot-params.js': fileURLToPath(new URL('../../overlay-runtime/src/slot-params.js', import.meta.url)),
  '/keyframes.mjs': fileURLToPath(new URL('../../overlay-runtime/src/keyframes.mjs', import.meta.url)),
  // 断片 CSS の衝突名を後の断片だけ接尾辞で退避する純関数。preview-server の Web UI と
  // 書き出し（render-cut / gpu-export）が同じ実装を読む（2 実装にしない）。
  '/fragment-css-scope.mjs': fileURLToPath(new URL('../../overlay-runtime/src/fragment-css-scope.mjs', import.meta.url)),
  '/item-motion.js': fileURLToPath(new URL('../../overlay-runtime/src/item-motion.js', import.meta.url)),
  // テキスト分割（data-akari-split）。断片は分割済みで出荷する規約なので
  // 書き出し（rasterize）は無改造で通るが、プレビューは打ち替え編集をするため
  // 再分割の実装が要る。three と同じ「リポ所有の固定ルート」で配る。
  // budoux は Apache-2.0（vendor/budoux-LICENSE.txt）。
  '/budoux-ja-bundle.js': fileURLToPath(new URL('../../overlay-runtime/src/vendor/budoux-ja-bundle.js', import.meta.url)),
  '/text-split.js': fileURLToPath(new URL('../../overlay-runtime/src/text-split.js', import.meta.url)),
};
const PROXY_DIR = path.join(projectRoot, '.proxy');

// --- ffmpeg/ffprobe detection ---
function toolCommand(binPath, args) {
  // Windows は非実行形式ファイルの spawn に EFTYPE を同期 throw するため、スクリプトは Node で起動する。
  if (['.mjs', '.js', '.cjs'].includes(path.extname(binPath).toLowerCase())) {
    return { command: process.execPath, args: [binPath, ...args] };
  }
  return { command: binPath, args };
}

function tryResolve(resolver) {
  try {
    return resolver();
  } catch {
    return null;
  }
}
const ffprobePath = tryResolve(resolveFfprobe);
const ffmpegPath = tryResolve(resolveFfmpeg);
const hasFfprobe = ffprobePath !== null;
const hasFfmpeg = ffmpegPath !== null;
const frameRateCache = new Map();
const autoProxyJobs = new Map();

function detectFrameRate(filePath) {
  if (!hasFfprobe || frameRateCache.has(filePath)) return frameRateCache.get(filePath);
  try {
    const tool = toolCommand(ffprobePath, [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=r_frame_rate',
      '-of', 'csv=p=0', filePath,
    ]);
    const r = spawnSync(tool.command, tool.args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000 });
    const frameRate = r.status === 0 ? parseFrameRate(r.stdout.toString().trim()) : undefined;
    frameRateCache.set(filePath, frameRate);
    return frameRate;
  } catch { frameRateCache.set(filePath, undefined); return undefined; }
}

function proxyPathFor(filePath) {
  const rel = path.relative(projectRoot, filePath);
  return path.join(PROXY_DIR, rel + `.h264-${PROXY_RECIPE_VERSION}.mp4`);
}

// HEVC の Range 要求で proxy が無いときに、その場で ffmpeg を同期実行してはいけない。
// このサーバは単スレッドなので、生成中は API も素材配信も一切返らない（実機 2026-09-05:
// 9〜10GB の HEVC 4 本の案件で 1 本あたり数分の全停止。frame-engine の音声先読みは
// 同時 2 本 = 巨大な sidecar 2 件を掴んだまま固まり、予定表が組めず全編無音になった）。
// 生成は startAutoProxy のバックグラウンド job に任せ、出来上がるまでは原本をそのまま返す
// （ffmpeg 不在時と同じ退避）。同期版にあった 300 秒 timeout も外れるため、
// 10GB 級で毎回 timeout → 失敗 → 次の再生でまた数分停止、という詰みも解ける。
// 旧同期経路は ffmpeg の出力を最終パスへ直接書いていたため、timeout / プロセス kill の残骸が
// 「ftyp + free + サイズ 0 の mdat・moov 無し」の mp4 として最終パスに残り、以後ずっと配られていた
// （実機 2026-09-05: 885 / 886 の proxy がこれで、frame-engine が該当カットを 1 フレームも描けず
//  "moov box not found while scanning top-level MP4 boxes" を出し、再生が冒頭で止まっていた）。
// startAutoProxy は tmp + rename なので新規には出ないが、既に disk にある残骸は掃除しないと直らない。
// 初回参照のときだけ moov の有無を見て、無ければ捨てて作り直しへ回す。
const MAX_PROXY_BOX_SCAN = 64;
function hasMoovBox(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const total = fs.fstatSync(fd).size;
    const head = Buffer.alloc(16);
    let cursor = 0;
    for (let box = 0; box < MAX_PROXY_BOX_SCAN && cursor < total; box += 1) {
      if (fs.readSync(fd, head, 0, 16, cursor) < 8) return false;
      const type = head.toString('latin1', 4, 8);
      if (type === 'moov') return true;
      let size = head.readUInt32BE(0);
      if (size === 1) {
        const large = head.readBigUInt64BE(8);
        if (large > BigInt(Number.MAX_SAFE_INTEGER)) return false;
        size = Number(large);
      } else if (size === 0) {
        // 「ファイル末尾まで」= この後ろに moov は無い。書きかけの mdat がこの形。
        return false;
      }
      if (size <= 0) return false;
      cursor += size;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
  }
}

const proxyHealth = new Map();
function usableProxy(sourcePath, proxyPath) {
  const known = proxyHealth.get(proxyPath);
  if (known !== undefined) return known;
  const ok = hasMoovBox(proxyPath);
  proxyHealth.set(proxyPath, ok);
  if (!ok) {
    console.warn(`[proxy] discarding unusable proxy ${path.basename(proxyPath)} (no moov box); rebuilding`);
    try { fs.unlinkSync(proxyPath); } catch {}
    autoProxyJobs.delete(sourcePath);
    proxyHealth.delete(proxyPath);
  }
  return ok;
}

function proxyUrlFor(proxyPath) {
  const relative = path.relative(projectRoot, proxyPath);
  return `/${relative.split(path.sep).map(encodeURIComponent).join('/')}`;
}

function autoProxyStatus(filePath) {
  const job = autoProxyJobs.get(filePath);
  if (job) return job;
  const proxy = proxyPathFor(filePath);
  if (fs.existsSync(proxy)) return { status: 'ready', url: proxyUrlFor(proxy) };
  return null;
}

function startAutoProxy(filePath) {
  const current = autoProxyStatus(filePath);
  if (current) return current;
  if (!hasFfmpeg) return { status: 'unavailable', reason: 'ffmpeg-missing' };
  const proxy = proxyPathFor(filePath);
  const temporaryProxy = `${proxy}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}.mp4`;
  fs.mkdirSync(path.dirname(proxy), { recursive: true });
  const fps = detectFrameRate(filePath);
  const pending = { status: 'pending' };
  autoProxyJobs.set(filePath, pending);
  let child;
  try {
    const tool = toolCommand(ffmpegPath, [
      '-i', filePath,
      ...previewProxyVideoArgs({ fps, pixFmt: 'yuv420p', preset: 'fast', crf: 23 }),
      '-c:a', 'aac',
      '-movflags', '+faststart',
      '-y', temporaryProxy,
    ]);
    child = spawn(tool.command, tool.args, { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (error) {
    // Windows は spawn 不能な実行ファイル（拡張子が実行形式でない等）で EFTYPE を
    // 同期 throw する。'error' イベントは届かないので、ここで受けないとルート越しに
    // 抜けてサーバごと落ちる（実機 2026-09-05 に踏んだ）。
    const reason = error instanceof Error ? error.message : String(error);
    const failed = { status: 'failed', reason };
    autoProxyJobs.set(filePath, failed);
    console.error(`[proxy] could not start ffmpeg for ${path.basename(filePath)}: ${reason}`);
    return failed;
  }
  let stderr = '';
  let settled = false;
  const fail = reason => {
    if (settled) return;
    settled = true;
    try { fs.unlinkSync(temporaryProxy); } catch {}
    autoProxyJobs.set(filePath, { status: 'failed', reason });
  };
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', chunk => {
    if (stderr.length < 4096) stderr += chunk;
  });
  child.once('error', error => {
    fail(error.message);
  });
  child.once('close', code => {
    if (settled) return;
    if (code === 0 && fs.existsSync(temporaryProxy)) {
      try {
        fs.renameSync(temporaryProxy, proxy);
        settled = true;
        autoProxyJobs.set(filePath, { status: 'ready', url: proxyUrlFor(proxy) });
        return;
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
        return;
      }
    }
    const reason = stderr.trim().split(/\r?\n/u).at(-1) || `ffmpeg-exit-${code}`;
    fail(reason);
  });
  return pending;
}

function resolveAutoProxySource(userPath) {
  if (typeof userPath !== 'string' || !userPath) return null;
  const source = resolveSafe(projectRoot, userPath);
  if (!source || !fs.existsSync(source) || !fs.statSync(source).isFile()) return null;
  return source;
}

function resolveSafe(base, userPath) {
  const resolved = path.resolve(base, userPath.replace(/^\/+/, ''));
  if (!resolved.startsWith(base)) return null;
  return resolved;
}

// API の応答とプロジェクトの中身には Access-Control-Allow-Origin を付けない（別 origin のページから
// 読ませない）。Web UI は同じ origin から読むので CORS は要らない。`*` を付けるのはリポ所有の
// 固定ルート（字幕フォント・3D ランタイムなど、プロジェクトに依存しない配布物）だけ。
const REPO_ASSET_CORS = { 'access-control-allow-origin': '*' };

function respond(res, status, data, contentType = 'application/json; charset=utf-8', extraHeaders = {}) {
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  res.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-cache', ...extraHeaders });
  res.end(body);
}

// --- 正本のハッシュ（読んだ時点の edit.json / captions.json）と、書き込み時の期待ハッシュ ---
// 読み取りの応答（summary・raw-edit.json・captions.json）は、応答を組み立てるのに使ったバイト列の
// ハッシュを x-akari-edit-hash / x-akari-captions-hash で返す（無いファイルは none）。
// 全体の PUT と履歴の復元は、その値を期待ハッシュ（x-akari-expected-edit-hash /
// x-akari-expected-captions-hash。復元は本文の expectedHashes でも可）として受け取り、
// 確定時に照合して違えば 409 で何も書かない。送ってこないクライアントは従来どおり照合しない。
const HASH_HEADER = { 'edit.json': 'x-akari-edit-hash', 'captions.json': 'x-akari-captions-hash' };
const EXPECTED_HASH_HEADER = {
  'edit.json': 'x-akari-expected-edit-hash', 'captions.json': 'x-akari-expected-captions-hash',
};
const HASH_VALUE_PATTERN = /^sha256:[0-9a-f]{64}$/u;

function readBytesOrNull(filePath) {
  try {
    return fs.readFileSync(filePath);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function hashOrNull(bytes) {
  return bytes ? projectFileHash(bytes) : null;
}

function sourceHashHeaders(hashes) {
  const headers = {};
  for (const [name, header] of Object.entries(HASH_HEADER)) {
    if (hashes && Object.prototype.hasOwnProperty.call(hashes, name)) headers[header] = hashes[name] ?? 'none';
  }
  return headers;
}

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function parseExpectedHashValue(value, name) {
  if (value === null || value === 'none') return null;
  if (typeof value === 'string' && HASH_VALUE_PATTERN.test(value.trim().toLowerCase())) return value.trim().toLowerCase();
  throw badRequest(`${name} の期待ハッシュの形式が違います（sha256:<64 桁の16進> か none）`);
}

function expectedFragmentHashFromRequest(req, html) {
  const value = req.headers['x-akari-expected-fragment-hash'];
  if (value === undefined) return undefined;
  if (typeof html !== 'string') throw badRequest('断片の期待ハッシュは HTML と一緒に指定してください');
  const hash = parseExpectedHashValue(value, 'HTML');
  if (hash === null) throw badRequest('断片の期待ハッシュには現在の SHA-256 を指定してください');
  return hash;
}

/** 要求の見出し（と復元の本文）から期待ハッシュを取り出す。無ければ {}（従来どおり照合しない）。 */
function expectedHashesFromRequest(req, body = undefined) {
  const expected = {};
  for (const [name, header] of Object.entries(EXPECTED_HASH_HEADER)) {
    const value = req.headers[header];
    if (value !== undefined) expected[name] = parseExpectedHashValue(String(value), name);
  }
  const fromBody = body?.expectedHashes;
  if (fromBody !== undefined) {
    if (!fromBody || typeof fromBody !== 'object' || Array.isArray(fromBody)) {
      throw badRequest('expectedHashes は { "edit.json": …, "captions.json": … } で送ってください');
    }
    for (const [name, value] of Object.entries(fromBody)) {
      if (!Object.prototype.hasOwnProperty.call(EXPECTED_HASH_HEADER, name)) {
        throw badRequest(`expectedHashes で照合できるのは edit.json と captions.json だけです: ${name}`);
      }
      const parsed = parseExpectedHashValue(value, name);
      if (Object.prototype.hasOwnProperty.call(expected, name) && expected[name] !== parsed) {
        throw badRequest(`${name} の期待ハッシュが見出しと本文で食い違っています`);
      }
      expected[name] = parsed;
    }
  }
  return expected;
}

/** 期待ハッシュを今のファイルと照合する（排他の中で呼ぶ）。違えば ConflictError。 */
function assertExpectedHashes(expected) {
  const conflicts = Object.entries(expected)
    .filter(([name, hash]) => hashOrNull(readBytesOrNull(path.join(projectRoot, name))) !== hash)
    .map(([name]) => name);
  if (conflicts.length) throw new ConflictError(conflicts);
}

function respondConflict(res, error) {
  return respond(res, 409, {
    error: error instanceof Error ? error.message : String(error),
    conflict: true,
    files: Array.isArray(error?.files) ? error.files : [],
  });
}

// --- 別サイトからの書き込みと DNS rebinding への備え ---
// Host はサーバーが待ち受けている名前（loopback と --host で指定された名前）に限る。
// --host がワイルドカード（0.0.0.0 / ::）のときは LAN 越しに開く使い方なので、IP アドレスの直書きと
// このマシンのホスト名も通す（DNS rebinding はドメイン名を使うので IP 直書きでは成立しない）。
// 書き込み（PUT・POST・PATCH・DELETE）は Origin が無い（CLI・テスト・エージェント）か、
// Host と同じ origin（Web UI 自身）のときだけ通す。JSON を受ける API は Content-Type: application/json 必須。
const WRITE_METHODS = new Set(['PUT', 'POST', 'PATCH', 'DELETE']);
const WILDCARD_BIND_HOSTS = new Set(['0.0.0.0', '::', '[::]', '']);
const AUDIO_MEDIA_TYPE = /^audio\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u;

function normalizeHostname(value) {
  const lowered = String(value ?? '').trim().toLowerCase().replace(/\.$/u, '');
  if (!lowered) return '';
  if (!lowered.startsWith('[') && net.isIPv6(lowered)) return `[${lowered}]`;
  return lowered;
}

function hostnameOfHostHeader(hostHeader) {
  const value = String(hostHeader).trim().toLowerCase();
  if (!value) return null;
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end < 0) return null;
    const rest = value.slice(end + 1);
    if (rest && !/^:\d+$/u.test(rest)) return null;
    return value.slice(0, end + 1);
  }
  const match = /^([^:]+)(?::\d+)?$/u.exec(value);
  return match ? match[1].replace(/\.$/u, '') : null;
}

/**
 * 起動時に明示した外部 origin（`--allow-origin` / AKARI_PREVIEW_ALLOWED_ORIGINS）を正規化する。
 * scheme（http / https）と host（と port）だけを持つ origin に限る。パス・資格情報・`*` は受けない。
 */
function parseAllowedOrigins(values) {
  const origins = new Set();
  for (const value of values) {
    for (const part of String(value).split(',')) {
      const raw = part.trim();
      const origin = originOf(raw);
      if (!origin) {
        throw new Error(`許可する origin の形式が違います（scheme://host[:port] で指定してください）: ${raw}`);
      }
      origins.add(origin);
    }
  }
  return origins;
}

function allowedHostPolicy(bindHost, allowedOrigins = new Set()) {
  const names = new Set(['localhost', '127.0.0.1', '[::1]']);
  const wildcard = WILDCARD_BIND_HOSTS.has(String(bindHost ?? '').trim());
  if (!wildcard) names.add(normalizeHostname(bindHost));
  else {
    const machine = normalizeHostname(os.hostname());
    if (machine) {
      names.add(machine);
      if (!machine.includes('.')) names.add(`${machine}.local`);
    }
  }
  // 中継が元の Host（例: machine.tailnet.ts.net）をそのまま渡す構成でも通るよう、
  // 明示した origin のホスト名も Host として受ける。
  const direct = { names: new Set(names), wildcard };
  for (const origin of allowedOrigins) names.add(normalizeHostname(new URL(origin).hostname));
  return { names, wildcard, origins: allowedOrigins, direct };
}

function isAllowedHostHeader(hostHeader, policy) {
  if (hostHeader === undefined) return true; // HTTP/1.0 の非ブラウザ。ブラウザは必ず Host を送る。
  const name = hostnameOfHostHeader(hostHeader);
  if (!name) return false;
  if (policy.names.has(name)) return true;
  return policy.wildcard && net.isIP(name.replace(/^\[|\]$/gu, '')) !== 0;
}

function originOf(value) {
  if (!/^https?:\/\/(?:\[[0-9a-f:.]+\]|[^\s/:?#@*\\]+)(?::[0-9]+)?\/?$/iu.test(value)) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/** 明示した外部 origin と、HTTP で直接開くプレビュー自身の origin を通す。 */
function isAllowedOrigin(headers, policy) {
  const origin = headers.origin;
  if (origin === undefined) return true;
  if (typeof origin !== 'string') return false;
  const requested = originOf(origin.trim());
  if (!requested) return false;
  if (policy.origins.has(requested)) return true;
  const host = headers.host;
  return typeof host === 'string' && isAllowedHostHeader(host, policy.direct)
    && originOf(`http://${host.trim()}`) === requested;
}

function requestMediaType(headers) {
  return String(headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
}

function writeContentTypeError(method, pathname, headers) {
  if (method === 'DELETE') return null;
  // 本文を持たない書き込み（開始時スナップショット）。Origin の検査だけで守る。
  if (/^\/api\/review\/s-\d{4}\/snapshot$/u.test(pathname)) return null;
  if (/^\/api\/review\/s-\d{4}\/audio$/u.test(pathname)) {
    const type = requestMediaType(headers);
    return !AUDIO_MEDIA_TYPE.test(type)
      ? '録音音声は音声の Content-Type（audio/webm など）で送ってください'
      : null;
  }
  return requestMediaType(headers) === 'application/json'
    ? null
    : 'Content-Type: application/json が必要です';
}

/** 共通ルーターの手前の検査。拒否するときは { status, error } を返す。 */
function rejectRequest(method, pathname, headers, policy) {
  if (!isAllowedHostHeader(headers.host, policy)) {
    return { status: 403, error: 'このホスト名からの要求は受け付けません' };
  }
  if (!WRITE_METHODS.has(method)) return null;
  if (!isAllowedOrigin(headers, policy)) {
    return { status: 403, error: '別のサイトからの書き込みは受け付けません' };
  }
  if (!pathname.startsWith('/api/')) return null;
  const typeError = writeContentTypeError(method, pathname, headers);
  return typeError ? { status: 415, error: typeError } : null;
}
let allowedOrigins;
try {
  allowedOrigins = parseAllowedOrigins(allowOriginArgs);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(2);
}
const hostPolicy = allowedHostPolicy(host, allowedOrigins);

// mtime + サイズの検証子。中身のハッシュではないので編集は必ず検知でき、
// かつ stat 1 回で済む（効果音のような多数の小ファイルでも安い）。
function fileEtag(stat) {
  return `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
}

// readFileSync はシングルスレッドのイベントループを丸ごと止める。効果音の多い
// プロジェクトでは音声取得が数十本走るため、その間 <video> のレンジ要求が返せず
// 再生が stall する（= 読み込み中スピナー）。ストリームで返して塞がないようにする。
// あわせて条件付き GET に対応する。cache-control: no-cache は維持（毎回検証するので
// 編集のホットリロードは従来どおり効く）が、変わっていなければ 304 で本文を送らない。
function serveFile(res, filePath, contentType, extraHeaders = {}, reqHeaders = null) {
  let stat;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new Error('not a file');
  } catch {
    respond(res, 404, { error: 'File not found' });
    return true;
  }
  const etag = fileEtag(stat);
  const headers = {
    'content-type': contentType,
    'cache-control': 'no-cache',
    etag,
    'last-modified': new Date(stat.mtimeMs).toUTCString(),
    ...extraHeaders,
  };
  if (reqHeaders && reqHeaders['if-none-match'] === etag) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }
  res.writeHead(200, { ...headers, 'content-length': stat.size });
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
  return true;
}

function serveRange(res, filePath, contentType, rangeHeader) {
  try {
    const stat = fs.statSync(filePath);
    const total = stat.size;
    const parts = rangeHeader.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : Math.min(start + 1024 * 1024 - 1, total - 1);
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'content-type': contentType,
      'content-range': `bytes ${start}-${end}/${total}`,
      'access-control-expose-headers': 'Content-Range, Accept-Ranges, Content-Length',
      'accept-ranges': 'bytes',
      'content-length': chunkSize,
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } catch {
    respond(res, 404, { error: 'Not found' });
  }
}

function readJson(filePath) {
  try {
    return { data: JSON.parse(fs.readFileSync(filePath, 'utf-8')) };
  } catch (e) {
    return { error: e.message };
  }
}

// preview / render が異なる edit.json を読む状態を作らない。版判定と v2 tracks-first の
// 正規化は edit-store、既存プレーヤー向け互換ビューへの射影は render-cut の純関数をそのまま使う。
// raw JSON が必要な編集 UI には /api/raw-edit.json があるため、この入口では返さない。
function readPreviewEdit(filePath, providedEditBytes, includeLockTree = false) {
  try {
    const editBytes = providedEditBytes ?? fs.readFileSync(filePath);
    const text = editBytes.toString('utf-8');
    const captionsPath = path.join(projectRoot, 'captions.json');
    let captions;
    let captionsBytes = null;
    try {
      captionsBytes = readBytesOrNull(captionsPath);
      captions = captionsBytes ? toAnchorCaptions(JSON.parse(captionsBytes.toString('utf-8'))) : undefined;
    } catch {
      captions = undefined;
    }
    const data = projectPreviewEdit(text, path.join(projectRoot, '.akari', 'preview-projection'), projectRoot, captions);
    if (includeLockTree) data.lockTree = previewLockTree(JSON.parse(text));
    return {
      data,
      // 射影を組み立てたバイト列のハッシュ。全体の PUT の期待ハッシュとして画面へ返す。
      hashes: { 'edit.json': projectFileHash(editBytes), 'captions.json': hashOrNull(captionsBytes) },
    };
  } catch (error) {
    return { error };
  }
}

const previewAudioCacheDir = path.join(projectRoot, '.akari', 'cache');
let latestPreviewAudioSummary = null;

async function readFrameEnginePreviewEdit(filePath) {
  const read = readPreviewEdit(filePath, undefined, true);
  if (read.error) return read;
  const fragmentHashes = (read.data.overlays ?? []).flatMap(overlay => {
    const hash = projectedFragmentHash(projectRoot, overlay);
    return hash ? [[String(overlay.id), hash]] : [];
  });
  if (fragmentHashes.length) read.data.fragmentHashes = Object.fromEntries(fragmentHashes);
  // 取り込み時の色の揃え方（media-bin `color-intake`）。タグなし H.264 は BT.709 limited の
  // サイドカーへ、ブラウザが復号できない形式は H.264 proxy へ `sources[].path` を差し替える。
  // 元の edit.json / 元ファイルは書き換えない。失敗しても元のパスで続ける（warning のみ）。
  const colorIntake = await applyPreviewColorIntake(read.data, {
    projectRoot,
    ...(ffmpegPath ? { ffmpeg: ffmpegPath } : {}),
    ...(ffprobePath ? { ffprobe: ffprobePath } : {}),
  });
  for (const warning of colorIntake.warnings) console.warn('[preview] ' + warning);
  const colorEdit = colorIntake.edit;
  // アルファ取り込みも色取り込みと同じ宣言済み入力の resolver を通す（拒否は probe も変換もしない）。
  const hasAlphaCandidate = Array.isArray(colorEdit?.layers)
    && colorEdit.layers.some(layer => typeof layer?.src === 'string' && /\.(?:webm|mov)$/iu.test(layer.src));
  const declaredInputs = hasAlphaCandidate
    ? await enumerateDeclaredRenderInputs({
        projectRoot,
        edit: read.data,
        env: process.env,
      }).catch(() => null)
    : null;
  const prepared = await prepareAlphaLayers(colorEdit, {
    projectRoot,
    declaredInputs,
    resolveInput: createDeclaredMediaResolver(projectRoot, { env: process.env }),
  });
  const audioSummary = prepareFrameEngineAudioSummary(read.data, {
    projectRoot, cacheDir: previewAudioCacheDir, ffmpeg: ffmpegPath,
    requestSidecar: requestPreviewAudioSidecar,
    warn: warning => console.warn('[preview] ' + warning),
  });
  latestPreviewAudioSummary = audioSummary;
  const speechWarnings = [
    ...audioSummary.warnings,
    ...(read.data.frameEngine?.warnings ?? []),
    ...colorIntake.warnings,
  ];
  prepared.warnings.push(...speechWarnings);
  const intake = {};
  const skipped = [];
  prepared.layerResults.forEach((result, index) => {
    const layer = read.data.layers?.[index];
    const key = String(layer?.id ?? layer?.src ?? index);
    if (!result?.candidate) return;
    if (!result.ok) {
      skipped.push(key);
      return;
    }
    if (!result.intake?.alpha) return;
    intake[key] = { src: result.layer.src, mask: result.layer.mask };
  });
  const hasFrameEngineIntake = prepared.layerResults.some(result => result?.candidate);
  return {
    hashes: read.hashes,
    data: {
      ...colorEdit,
      audio: audioSummary.audio,
      ...(hasFrameEngineIntake ? {
        frameEngine: { intake, skipped, warnings: prepared.warnings },
      } : speechWarnings.length > 0 ? {
        frameEngine: { intake, skipped, warnings: speechWarnings },
      } : {}),
    },
  };
}

function respondPreviewReadError(res, error) {
  const failure = previewReadError(error);
  respond(res, failure.status, failure.body);
}

function writeJson(filePath, obj) {
  const tmp = filePath + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf-8');
    fs.renameSync(tmp, filePath);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 保存時のエラーを先に伝える。 */ }
    throw error;
  }
}

// --- レビュー録音セッション（Web UI） ---
// アプリ版 review-session-writer と同じファイル契約（session.json / edit.snapshot.json /
// events.jsonl / audio.*）を書く。Web の録音を後段の review-from-recording へそのまま渡せるようにする。
const REVIEW_SESSION_ID_PATTERN = /^s-\d{4}$/;
function reviewSessionDir(rootDir, sessionId) {
  return path.join(rootDir, 'review', 'sessions', sessionId);
}
function reviewSessionPath(rootDir, sessionId) {
  return path.join(reviewSessionDir(rootDir, sessionId), 'session.json');
}
function reviewSnapshotPath(rootDir, sessionId) {
  return path.join(reviewSessionDir(rootDir, sessionId), 'edit.snapshot.json');
}
function reviewEventsPath(rootDir, sessionId) {
  return path.join(reviewSessionDir(rootDir, sessionId), 'events.jsonl');
}
function reviewAudioPath(rootDir, sessionId, name) {
  return path.join(reviewSessionDir(rootDir, sessionId), name);
}
function reviewHash(buffer) {
  return `sha256:${crypto.createHash('sha256').update(buffer).digest('hex')}`;
}
function emptyWavHeader() {
  const buffer = Buffer.alloc(44);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(16000, 24);
  buffer.writeUInt32LE(32000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(0, 40);
  return buffer;
}
function isWavBuffer(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 12
    && buffer.toString('ascii', 0, 4) === 'RIFF'
    && buffer.toString('ascii', 8, 12) === 'WAVE';
}
const REVIEW_SESSION_FILES = [
  'session.json', 'session.json.tmp', 'edit.snapshot.json', 'events.jsonl', 'audio.wav', 'audio.webm',
];
// 録音セッションの置き場（review/sessions/<id>）とその中のファイルが、プロジェクト外を指すリンクを
// 経由していないことを確かめる。fs の書き込み・追記・rename はリンクを辿るため。
function assertReviewSessionInsideProject(rootDir, sessionId) {
  resolveProjectRealPath(rootDir, `review/sessions/${sessionId}`, { expect: 'directory' });
  for (const name of REVIEW_SESSION_FILES) {
    resolveProjectRealPath(rootDir, `review/sessions/${sessionId}/${name}`, { expect: 'file' });
  }
}
function reviewFailure(error) {
  return {
    status: Number.isInteger(error?.status) ? error.status : 500,
    body: { error: error instanceof Error ? error.message : String(error) },
  };
}
function readReviewSessionState(rootDir, sessionId) {
  const r = readJson(reviewSessionPath(rootDir, sessionId));
  return r.error ? null : r.data;
}
function writeReviewSessionState(rootDir, sessionId, state) {
  writeJson(reviewSessionPath(rootDir, sessionId), state);
}
function startReviewSession({ rootDir, startedAt, timelineT, playing }) {
  if (!rootDir || typeof rootDir !== 'string') {
    const error = new Error('Invalid review session start request');
    error.status = 400;
    throw error;
  }
  if (!Number.isFinite(timelineT) || typeof playing !== 'boolean') {
    const error = new Error('Invalid review session start request: timelineT and playing are required');
    error.status = 400;
    throw error;
  }
  const sessionsRoot = path.join(rootDir, 'review', 'sessions');
  resolveProjectRealPath(rootDir, 'review/sessions', { expect: 'directory' });
  ensureDir(sessionsRoot);
  const dirs = fs.readdirSync(sessionsRoot).filter(d => REVIEW_SESSION_ID_PATTERN.test(d));
  const maxNum = dirs.reduce((m, d) => Math.max(m, parseInt(d.slice(2), 10)), 0);
  const id = `s-${String(maxNum + 1).padStart(4, '0')}`;
  const sessionDir = reviewSessionDir(rootDir, id);
  const snapshot = fs.readFileSync(path.join(rootDir, 'edit.json'));
  const editHash = reviewHash(snapshot);
  const started = typeof startedAt === 'string' && !Number.isNaN(Date.parse(startedAt))
    ? startedAt
    : new Date().toISOString();
  fs.mkdirSync(sessionDir, { recursive: true });
  assertReviewSessionInsideProject(rootDir, id);
  fs.writeFileSync(reviewSnapshotPath(rootDir, id), snapshot);
  fs.writeFileSync(reviewAudioPath(rootDir, id, 'audio.wav'), emptyWavHeader());
  fs.writeFileSync(reviewEventsPath(rootDir, id), `${JSON.stringify({
    recT: 0,
    type: 'start',
    timelineT,
    playing,
  })}\n`, 'utf8');
  writeReviewSessionState(rootDir, id, {
    version: 1,
    id,
    startedAt: started,
    editHash,
    audio: 'audio.wav',
    editSnapshot: 'edit.snapshot.json',
    status: 'recorded',
  });
  return { id, startedAt: started, editHash };
}
function snapshotReviewSession({ rootDir, sessionId }) {
  try {
    const sessionDir = reviewSessionDir(rootDir, sessionId);
    if (!fs.existsSync(sessionDir)) return { status: 404, body: { error: 'Session not found' } };
    assertReviewSessionInsideProject(rootDir, sessionId);
    const snapshotPath = reviewSnapshotPath(rootDir, sessionId);
    if (!fs.existsSync(snapshotPath)) {
      const raw = fs.readFileSync(path.join(rootDir, 'edit.json'));
      fs.writeFileSync(snapshotPath, raw);
      const state = readReviewSessionState(rootDir, sessionId) || { version: 1, id: sessionId };
      state.editHash = reviewHash(raw);
      if (state.audio === undefined) state.audio = 'audio.wav';
      writeReviewSessionState(rootDir, sessionId, state);
    }
    const state = readReviewSessionState(rootDir, sessionId);
    const stored = fs.readFileSync(snapshotPath);
    return { status: 200, body: { ok: true, editHash: state?.editHash || reviewHash(stored) } };
  } catch (e) {
    return reviewFailure(e);
  }
}
function appendReviewSessionEvents({ rootDir, sessionId, events }) {
  try {
    const sessionDir = reviewSessionDir(rootDir, sessionId);
    if (!fs.existsSync(sessionDir)) return { status: 404, body: { error: 'Session not found' } };
    if (!Array.isArray(events)) return { status: 400, body: { error: 'Invalid review session events' } };
    assertReviewSessionInsideProject(rootDir, sessionId);
    const lines = events.map(e => JSON.stringify(e)).join('\n') + (events.length ? '\n' : '');
    fs.appendFileSync(reviewEventsPath(rootDir, sessionId), lines, 'utf8');
    return { status: 200, body: { ok: true } };
  } catch (e) {
    return reviewFailure(e);
  }
}
function saveReviewSessionAudio({ rootDir, sessionId, buffer, ffmpegAvailable = false, ffmpegPath: binaryPath = null }) {
  try {
    const sessionDir = reviewSessionDir(rootDir, sessionId);
    if (!fs.existsSync(sessionDir)) return { status: 404, body: { error: 'Session not found' } };
    assertReviewSessionInsideProject(rootDir, sessionId);
    const data = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
    const state = readReviewSessionState(rootDir, sessionId) || { version: 1, id: sessionId };
    const wavPath = reviewAudioPath(rootDir, sessionId, 'audio.wav');
    const webmPath = reviewAudioPath(rootDir, sessionId, 'audio.webm');
    if (isWavBuffer(data)) {
      fs.writeFileSync(wavPath, data);
      state.audio = 'audio.wav';
      writeReviewSessionState(rootDir, sessionId, state);
      fs.rmSync(webmPath, { force: true });
      return { status: 200, body: { ok: true, audio: 'audio.wav' } };
    }
    fs.writeFileSync(webmPath, data);
    if (!ffmpegAvailable || !binaryPath) {
      state.audio = 'audio.webm';
      writeReviewSessionState(rootDir, sessionId, state);
      fs.rmSync(wavPath, { force: true });
      return {
        status: 422,
        body: {
          error: 'ffmpeg が見つからないため、録音音声（WebM）を WAV に変換できません。録音は audio.webm として保存しました。',
        },
      };
    }
    const tool = toolCommand(binaryPath, [
      '-y', '-i', webmPath, '-acodec', 'pcm_s16le', '-ar', '16000', '-ac', '1', wavPath,
    ]);
    let converted = null;
    try {
      converted = spawnSync(tool.command, tool.args, { stdio: 'ignore', timeout: 30000 });
    } catch (error) {
      converted = { status: 1, error };
    }
    if (!converted || converted.status !== 0 || !fs.existsSync(wavPath)) {
      state.audio = 'audio.webm';
      writeReviewSessionState(rootDir, sessionId, state);
      fs.rmSync(wavPath, { force: true });
      return {
        status: 422,
        body: {
          error: 'ffmpeg による録音音声の WAV 変換に失敗しました。録音は audio.webm として保存しました。',
        },
      };
    }
    state.audio = 'audio.wav';
    writeReviewSessionState(rootDir, sessionId, state);
    fs.rmSync(webmPath, { force: true });
    return { status: 200, body: { ok: true, audio: 'audio.wav' } };
  } catch (e) {
    return reviewFailure(e);
  }
}
function endReviewSession({ rootDir, sessionId, endedAt, recT, timelineT, editHash }) {
  try {
    const sessionPath = reviewSessionPath(rootDir, sessionId);
    if (!fs.existsSync(sessionPath)) return { status: 404, body: { error: 'Session not found' } };
    if (!Number.isFinite(recT) || recT < 0 || !Number.isFinite(timelineT)) {
      return { status: 400, body: { error: 'Invalid review session end request' } };
    }
    assertReviewSessionInsideProject(rootDir, sessionId);
    const existing = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
    if (typeof existing.endedAt === 'string') return { status: 200, body: { ok: true } };
    const ended = typeof endedAt === 'string' && !Number.isNaN(Date.parse(endedAt))
      ? endedAt
      : new Date().toISOString();
    const eventsPath = reviewEventsPath(rootDir, sessionId);
    const lines = readBytesOrNull(eventsPath)?.toString('utf8').split('\n') ?? [];
    // session.json の更新だけ失敗した再送では、記録済みの終点を使う。
    const endAlreadyRecorded = lines.some(line => {
      try { return JSON.parse(line)?.type === 'end'; } catch { return false; }
    });
    if (!endAlreadyRecorded) {
      fs.appendFileSync(eventsPath, `${JSON.stringify({ recT, type: 'end', timelineT })}\n`, 'utf8');
    }
    let hash = existing.editHash;
    if (typeof hash !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(hash)) {
      const snapshotPath = reviewSnapshotPath(rootDir, sessionId);
      if (fs.existsSync(snapshotPath)) hash = reviewHash(fs.readFileSync(snapshotPath));
      else if (typeof editHash === 'string') hash = editHash;
    }
    let audio = existing.audio;
    if (typeof audio !== 'string' || !audio) {
      audio = fs.existsSync(reviewAudioPath(rootDir, sessionId, 'audio.wav'))
        ? 'audio.wav'
        : fs.existsSync(reviewAudioPath(rootDir, sessionId, 'audio.webm')) ? 'audio.webm' : 'audio.wav';
    }
    const manifest = {
      version: 1,
      id: sessionId,
      startedAt: existing.startedAt || new Date().toISOString(),
      endedAt: ended,
      audio,
      editSnapshot: 'edit.snapshot.json',
      editHash: hash,
      status: 'recorded',
      compiledAnnotations: null,
    };
    writeJson(sessionPath, manifest);
    return { status: 200, body: { ok: true } };
  } catch (e) {
    return reviewFailure(e);
  }
}

function addOutputRoutes(routes) {
  const editFile = () => path.join(projectRoot, 'edit.output.json');
  const captionsFile = () => path.join(projectRoot, 'captions.output.json');

  function outReadJson(p) {
    try { return { data: JSON.parse(fs.readFileSync(p, 'utf-8')) }; }
    catch (e) { return { error: e.message }; }
  }

  function hasEdit() { return fs.existsSync(editFile()); }

  routes['GET /api/output/raw-edit.json'] = (req, res) => {
    if (!hasEdit()) return respond(res, 404, { error: 'edit.output.json not found' });
    const r = outReadJson(editFile());
    r.error ? respond(res, 404, { error: r.error }) : respond(res, 200, r.data);
  };
  routes['GET /api/output/summary'] = (req, res) => {
    if (!hasEdit()) return respond(res, 404, { error: 'edit.output.json not found' });
    const r = outReadJson(editFile());
    r.error ? respond(res, 404, { error: r.error }) : respond(res, 200, r.data);
  };
  routes['GET /api/output/selection'] = (req, res) => {
    if (!hasEdit()) return respond(res, 404, { error: 'edit.output.json not found' });
    try {
      respond(res, 200, readPreviewSelection(projectRoot, { editFile: editFile(), captionsFile: captionsFile() }));
    } catch (e) {
      respondPreviewReadError(res, e);
    }
  };
  routes['GET /api/output/timeline'] = (req, res) => {
    if (!hasEdit()) return respond(res, 404, { error: 'edit.output.json not found' });
    const r = outReadJson(editFile());
    if (r.error) return respond(res, 404, { error: r.error });
    try { respond(res, 200, editToTimeline(r.data, projectRoot)); }
    catch (e) { respond(res, 500, { error: e.message }); }
  };
  // output モードの解決にも cuts 導出済み edit が要る。edit.output.json は raw v2 の
  // ことも、書き出し途中の中間文書（raw v2 に overlays 等の互換フィールドを足した形）の
  // ことも、cuts を持つ v0/v1 のこともある。v2 として読めなければ cuts を持つ raw を
  // そのまま使い、どちらも駄目なら呼び出し元へ投げる（editToTimeline の output 経路と同じ流儀）。
  function outputRenderEdit() {
    const text = fs.readFileSync(editFile(), 'utf-8');
    const raw = JSON.parse(text);
    let captions;
    try {
      const cf = captionsFile();
      captions = fs.existsSync(cf)
        ? toAnchorCaptions(JSON.parse(fs.readFileSync(cf, 'utf-8'))) : undefined;
    } catch {
      captions = undefined;
    }
    try {
      return projectPreviewEdit(
        text, path.join(projectRoot, '.akari', 'preview-projection-output'), projectRoot, captions,
      );
    } catch (error) {
      if (Array.isArray(raw?.cuts)) return raw;
      throw error;
    }
  }

  routes['GET /api/output/captions.json'] = (req, res) => {
    if (!hasEdit()) return respond(res, 404, { error: 'edit.output.json not found' });
    const cf = captionsFile();
    const r = outReadJson(fs.existsSync(cf) ? cf : null);
    if (!r || r.error) return respond(res, 200, []);
    const captionsRoot = applyCaptionStylePresets(r.data, loadTextstyleCatalogSync({ env: process.env }).catalog).root;
    if (Array.isArray(captionsRoot) || !captionsRoot || typeof captionsRoot !== 'object'
      || captionsRoot.display_policy === undefined) {
      return respond(res, 200, captionsRoot);
    }
    // 編集中の経路と同じ解決を通す（ここを素通りさせていたので output プレビューだけ
    // display_policy を無視していた）。ただし output は「書き出し済みの見え方の確認」で、
    // 入力が中間文書のこともあるため fail-safe: 解決できなければ未解決 root を返し、
    // プレビューを 500 で落とさない（クライアントは未解決 root を旧経路で描ける）。
    try {
      const wordBook = resolveWordBookSync({ projectRoot });
      respond(res, 200, resolveCaptionApiPayload(captionsRoot, outputRenderEdit(), {
        extra_protected_terms: protectedTermsFrom(wordBook.entries),
      }));
    } catch (error) {
      console.warn('[preview] output captions display_policy could not be resolved; '
        + `serving the unresolved captions.output.json: ${error instanceof Error ? error.message : String(error)}`);
      respond(res, 200, captionsRoot);
    }
  };
}

function collectBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
  });
}

async function writeWithHistory(label, write) {
  let snapshot = null;
  let historyHashes = null;
  let changed = false;
  await write(async () => {
    changed = true;
    let publish;
    try {
      publish = await captureSnapshot({ projectDir: projectRoot, label });
    } catch (error) {
      console.error('[history] 退避に失敗しました', error.message);
    }
    return async () => {
      try {
        // Read the committed generation before releasing the shared write lock.
        historyHashes = Object.fromEntries(Object.keys(HASH_HEADER).map(name =>
          [name, hashOrNull(readBytesOrNull(path.join(projectRoot, name))) ?? 'none']));
        lastPublishedJsonHashes = historyHashes;
        if (publish) snapshot = await publish();
      } catch (error) {
        console.error('[history] 退避に失敗しました', error.message);
      }
    };
  });
  return { snapshot, historyHashes, changed };
}

// 画面が書き込みごとに付ける操作 ID（x-akari-op-id）。保存・復元の通知（reload / captions-reload）に
// そのまま載せて返し、画面は「自分の操作の通知」と「ほかのタブ・外部の変更の通知」を区別する
// （時間の窓では区別しない）。形式が違えば付けない。
const OP_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;
function requestOpId(req) {
  const value = req?.headers?.['x-akari-op-id'];
  return typeof value === 'string' && OP_ID_PATTERN.test(value) ? value : undefined;
}
function withOpId(message, req) {
  const opId = requestOpId(req);
  return JSON.stringify(opId ? { ...message, opId } : message);
}

/**
 * 保存が編集履歴（edit.json / captions.json の世代）に載ったかを画面へ返す。
 * - recorded: 変更前の世代を退避した（元に戻すで戻せる）
 * - partial: JSON は退避したが、同時に書いた断片 HTML は履歴の対象外（戻すと HTML だけ残る）
 * - untracked: 断片 HTML だけの変更で、履歴の対象外（元に戻すでは戻らない）
 * - failed: JSON を変えたが退避に失敗した（これより前へ戻すとこの保存も消える）
 */
function historyStatus({ jsonChanged, fragmentChanged = false, snapshot }) {
  if (!jsonChanged) return fragmentChanged ? 'untracked' : 'recorded';
  if (!snapshot) return 'failed';
  return fragmentChanged ? 'partial' : 'recorded';
}

function makeLintWriteError(findings) {
  const error = new Error('Lint failed');
  error.findings = findings;
  error.status = 422;
  throw error;
}

// --- 対象指定の書き込み（読み取り → 解決 → lint → 確定）の排他と競合検出 ---
// 同じプロジェクトへの書き込みはこのプロセス内で 1 本ずつ通す（2 つのタブからの同時保存で、
// 両方が変更前の edit.json を読んで後勝ちになり、先の変更が消えるのを防ぐ）。
// さらに確定時は読み取った時点のハッシュ（expectedHash）を渡し、ほかのプロセス（アプリ・エージェント）が
// 間に書いていれば何も書かずに最新を読み直して、解決と lint をやり直す。
const MAX_TARGETED_WRITE_ATTEMPTS = 3;

// --- 中断した保存（edit-store のジャーナル）の回復 ---
// 断片 HTML と edit.json を一緒に書く保存などが途中で止まると、片方だけ新しい状態が残る。
// 起動時は listen・watch の構築・最初の読み込みより前に回復し、書き込みのたびにも読み取りの前に回復する
// （実行中にほかのプロセスが中断を残した場合）。回復できなかったときは、その状態を基に
// 候補を作って上書きしないよう、このサーバーの書き込みを止めて理由を返す。
let writeBlockedReason = null;

const previewWriteOptions = {
  requireRecovery: true,
  validatePath: (name, kind) => { resolveProjectRealPath(projectRoot, name, { expect: kind }); },
};

function describeRecovery(detail) {
  const parts = [];
  if (detail.restored.length) parts.push(`元に戻したファイル: ${detail.restored.join('、')}`);
  if (detail.preserved.length) parts.push(`その後に変更されていたのでそのままにしたファイル: ${detail.preserved.join('、')}`);
  if (detail.missing.length) parts.push(`退避が見つからず戻せなかったファイル: ${detail.missing.join('、')}`);
  if (detail.broken) parts.push('書き込みの記録（.akari/write-journal.json）が壊れています');
  return parts.join('。') || 'ファイルは元のままでした';
}

/** 回復を試み、戻せなかったときは以後の書き込みを止める。回復処理そのものの失敗は投げる。 */
async function recoverInterruptedWrite() {
  const detail = await recoverInterruptedProjectWriteDetailed(projectRoot, previewWriteOptions);
  if (!detail) return null;
  const message = `前回の保存が途中で止まっていました。${describeRecovery(detail)}`;
  if (detail.broken || detail.missing.length) {
    writeBlockedReason = `${message}。途中の状態を基に上書きしないよう、このプレビューからの保存を止めています。`
      + '書き込みの記録と退避を確かめ、復旧してから起動し直してください。';
    console.error(`[preview] ${writeBlockedReason}`);
  } else {
    console.warn(`[preview] ${message}`);
  }
  return detail;
}

/** 書き込みの排他の中で、読み取りの前に呼ぶ。 */
async function prepareProjectWrite() {
  validateWritePaths(previewWriteOptions.validatePath);
  if (!writeBlockedReason) await recoverInterruptedWrite();
  if (writeBlockedReason) {
    const error = new Error(writeBlockedReason);
    error.status = 409;
    error.recoveryFailed = true;
    throw error;
  }
}
let projectWriteTail = Promise.resolve();
function withProjectWriteLock(task) {
  const run = projectWriteTail.then(() => task());
  projectWriteTail = run.then(() => undefined, () => undefined);
  return run;
}

function isWriteConflict(error) {
  return error instanceof ConflictError || error?.code === 'AKARI_WRITE_CONFLICT';
}

function readProjectTextForWrite(name, missingMessage) {
  try {
    return fs.readFileSync(path.join(projectRoot, name), 'utf-8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      const failure = new Error(missingMessage ?? error.message);
      failure.status = 404;
      throw failure;
    }
    throw error;
  }
}

/** edit.json 候補の中で、断片 from を指す参照（source.path / overlays[].html）だけを to へ差し替える。 */
function repointFragmentReferences(editText, from, to) {
  const normalize = value => value.replaceAll('\\', '/').replace(/^(?:\.\/)+/u, '');
  const target = normalize(from);
  const doc = JSON.parse(editText);
  const visit = (value) => {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if ((key === 'path' || key === 'html') && typeof child === 'string' && normalize(child) === target) {
        value[key] = to;
      } else {
        visit(child);
      }
    }
  };
  visit(doc);
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/**
 * 書き込む候補一式を保存前に lint する。断片 HTML を含むときは、候補の断片を本番の断片と
 * 同じディレクトリの一時ファイルへ置き、edit.json 候補の参照をそこへ向けて検査する
 * （相対参照の素材はそのまま同じ場所で解決される。影プロジェクトはリンク越しの素材を
 * プロジェクト外と判定してしまうため使わない）。一時ファイルは検査後に必ず消す。
 */
async function lintWriteCandidates({ files, editText, fragmentName }) {
  if (noLint) return;
  const jsonCandidates = Object.fromEntries(Object.entries(files)
    .filter(([name]) => name === 'edit.json' || name === 'captions.json'));
  if (!fragmentName) {
    const result = await lintProjectCandidates(projectRoot, jsonCandidates);
    if (!result.pass) makeLintWriteError(result.findings);
    return;
  }
  const directory = path.posix.dirname(fragmentName);
  const stagedName = `${directory === '.' ? '' : `${directory}/`}.${path.posix.basename(fragmentName)}`
    + `.akari-lint-${crypto.randomBytes(6).toString('hex')}.html`;
  const stagedPath = resolveProjectRealPath(projectRoot, stagedName, { expect: 'file' });
  fs.writeFileSync(stagedPath, files[fragmentName], { encoding: 'utf8', flag: 'wx' });
  let result;
  try {
    result = await lintProjectCandidates(projectRoot, {
      ...jsonCandidates,
      'edit.json': repointFragmentReferences(files['edit.json'] ?? editText, fragmentName, stagedName),
    });
  } finally {
    fs.rmSync(stagedPath, { force: true });
  }
  if (!result.pass) {
    makeLintWriteError(JSON.parse(JSON.stringify(result.findings ?? []).replaceAll(stagedName, fragmentName)));
  }
}

/**
 * 解決済みの書き込み 1 回分を確定する。edit.json・captions.json・断片 HTML を候補一式で lint し、
 * 通ってから読み取り時のハッシュつきで 1 つのトランザクション（ジャーナルつき）として書く。
 * 途中で失敗・中断しても、書いた分は元のバイト列へ戻る。
 */
async function commitPlannedWrite(plan) {
  const files = {};
  const expectedHashes = {};
  for (const [name, entry] of Object.entries(plan.json ?? {})) {
    expectedHashes[name] = projectFileHash(entry.current);
    if (entry.next === undefined || entry.next === entry.current) continue;
    files[name] = entry.next;
  }
  // 履歴が退避するのは edit.json と captions.json だけ。断片 HTML だけの変更では退避しない
  // （中身の同じ世代が積まれ、元に戻すが「何も起きない 1 手」になるのを防ぐ）。
  const jsonChanged = Object.keys(files).length > 0;
  let snapshot = null;
  let historyHashes = null;
  const fragment = plan.fragment?.changed ? plan.fragment : null;
  let fragmentName;
  let materializedCreated = false;
  try {
    if (fragment) {
      if (fragment.materialized) {
        copyMaterializedFragmentDirectory(fragment);
        materializedCreated = true;
      }
      fragmentName = fragment.relativeTarget;
      resolveProjectRealPath(projectRoot, fragmentName, { expect: 'file', allowMissing: false });
      files[fragmentName] = fragmentWriteText(fragment);
      expectedHashes[fragmentName] = fragment.sourceHash;
    }
    if (Object.keys(files).length === 0) return { snapshot, written: false, history: 'recorded' };
    await lintWriteCandidates({ files, editText: plan.json?.['edit.json']?.current, fragmentName });
    if ('edit.json' in files) markSelfWrite();
    if ('captions.json' in files) markSelfWrite('captions.json');
    if (fragmentName) markSelfWrite(fragmentName);
    const write = prepareHistory => writeProjectFilesGuarded(projectRoot, files, {
      ...previewWriteOptions,
      expectedHashes,
      prepareCommit: async () => {
        if (fragment?.materialized && fragment.expectedHash !== undefined
            && hashOrNull(readBytesOrNull(fragment.sourcePath)) !== fragment.expectedHash) {
          throw new ConflictError([fragment.htmlPath]);
        }
        return prepareHistory?.();
      },
    });
    if (plan.snapshot === false || !jsonChanged) await write();
    else ({ snapshot, historyHashes } = await writeWithHistory(plan.label, write));
  } catch (error) {
    if (materializedCreated) {
      try {
        fs.rmSync(fragment.materialized.directory, { recursive: true, force: true });
      } catch (cleanupError) {
        const detail = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
        console.error('[preview] 実体化した断片の片付けに失敗しました', detail);
        if (error instanceof Error) {
          error.message = `${error.message}（実体化した断片 ${fragment.materialized.targetDirectory} を片付けられませんでした: ${detail}）`;
        }
      }
    }
    throw error;
  }
  return {
    snapshot,
    historyHashes,
    written: true,
    history: historyStatus({ jsonChanged, fragmentChanged: Boolean(fragmentName), snapshot }),
  };
}

/**
 * build() で最新の正本を読み、対象を解決して書き込み計画を返す。排他の中で確定し、
 * ほかのプロセスとの競合なら最新に対して build() からやり直す。
 */
function runTargetedWrite(build, { retryConflicts = true } = {}) {
  return withProjectWriteLock(async () => {
    for (let attempt = 1; ; attempt += 1) {
      await prepareProjectWrite();
      const plan = await build();
      if (!plan.changed) return { plan, changed: false, snapshot: null };
      try {
        const committed = await commitPlannedWrite(plan);
        return { plan, changed: committed.written, snapshot: committed.snapshot, historyHashes: committed.historyHashes, history: committed.history };
      } catch (error) {
        if (!isWriteConflict(error)) throw error;
        if (!retryConflicts || attempt >= MAX_TARGETED_WRITE_ATTEMPTS) {
          error.status = 409;
          throw error;
        }
      }
    }
  });
}


function respondEditWriteFailure(res, error) {
  if (isWriteConflict(error)) return respondConflict(res, error);
  if (Array.isArray(error?.findings)) {
    return respond(res, 422, { error: 'Lint failed', findings: error.findings });
  }
  if (error?.recoveryFailed) return respond(res, 409, { error: error.message, recoveryFailed: true });
  const message = error instanceof Error ? error.message : String(error);
  const status = Number.isInteger(error?.status) ? error.status : 500;
  return respond(res, status, { error: message });
}


const router = {
  'GET /api/raw-edit.json': (req, res) => {
    let bytes;
    let data;
    try {
      bytes = fs.readFileSync(path.join(projectRoot, 'edit.json'));
      data = JSON.parse(bytes.toString('utf-8'));
    } catch (e) {
      return respond(res, 404, { error: e.message });
    }
    respond(res, 200, data, undefined, sourceHashHeaders({ 'edit.json': projectFileHash(bytes) }));
  },
  'GET /api/timeline': (req, res) => {
    const r = readPreviewEdit(path.join(projectRoot, 'edit.json'));
    if (r.error) return respondPreviewReadError(res, r.error);
    try {
      const timeline = editToTimeline(r.data, projectRoot);
      respond(res, 200, timeline);
    } catch (e) {
      respond(res, 500, { error: e.message });
    }
  },
  'GET /api/preview-audio/status': (req, res) => {
    respond(res, 200, { items: latestPreviewAudioSummary?.items ?? [], ts: Date.now() });
  },
  'POST /api/preview-audio/priority': async (req, res) => {
    let parsed;
    try { parsed = JSON.parse(await collectBody(req)); }
    catch { return respond(res, 400, { error: 'Invalid JSON' }); }
    if (!Number.isFinite(parsed?.t)) return respond(res, 400, { error: 'Invalid preview audio time' });
    try {
      return respond(res, 200, promotePreviewAudioSummaryAt(latestPreviewAudioSummary, parsed.t, {
        cacheDir: previewAudioCacheDir, promoteSidecars: promotePreviewAudioSidecars,
      }));
    } catch (error) {
      console.error('[preview] audio priority failed:', error);
      return respond(res, 500, { error: 'Preview audio priority failed' });
    }
  },
  'GET /api/summary': async (req, res) => {
    // 準備段（sidecar 生成・掃除・probe）の例外は 1 リクエストの 500 で済ませる。
    // 以前は unhandled rejection でプロセスが落ち、プレビュー全体が消えていた。
    let r;
    try {
      r = await readFrameEnginePreviewEdit(path.join(projectRoot, 'edit.json'));
    } catch (e) {
      console.error('[preview] summary preparation failed:', e);
      return respond(res, 500, { error: e instanceof Error ? e.message : String(e) });
    }
    if (r.error) return respondPreviewReadError(res, r.error);
    respond(res, 200, r.data, undefined, sourceHashHeaders(r.hashes));
  },
  'GET /api/selection': (req, res) => {
    try {
      respond(res, 200, readPreviewSelection(projectRoot));
    } catch (e) {
      respondPreviewReadError(res, e);
    }
  },
  'PUT /api/edit.json': async (req, res) => {
    const body = await collectBody(req);
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch (e) {
      return respond(res, 400, { error: 'Invalid JSON: ' + e.message });
    }
    let expected;
    try {
      expected = expectedHashesFromRequest(req);
    } catch (e) {
      return respond(res, 400, { error: e.message });
    }
    try {
      // 上書きする前の状態を必ず 1 世代残す。ドラッグ 1 回で書き換わる編集面なので、
      // 「気づかないうちにずれていて、数日後に発見する」が現実に起きる（実機 2026-08-07:
      // 誤ドラッグ 4 件が edit.json に混入、うち 1 件は移動量 0.00004px）。
      // クライアント側の undo はリロードで消えるため、保証はここに置く。
      const { snapshot, historyHashes, changed } = await withProjectWriteLock(async () => {
        await prepareProjectWrite();
        // 画面が summary を取った時点の正本と違えば、古い射影との差分で他の変更を戻さないよう何もしない。
        assertExpectedHashes(expected);
        markSelfWrite();
        if (req.headers['x-akari-preview-projection'] === '1') {
          const project = await openProject(projectRoot);
          const baseline = projectPreviewEdit(
            JSON.stringify(project.edit),
            path.join(projectRoot, '.akari', 'preview-projection'),
            projectRoot,
          );
          applyPreviewProjection(project, parsed, baseline);
          // 確定時（edit-store のロックの中）にも照合する。ほかのプロセスが間に書いていれば 409。
          return writeWithHistory('Web プレビューで編集', prepareCommit => project.save({
            ...previewWriteOptions, lint: !noLint, expectedHashes: expected, prepareCommit,
          }));
        } else {
          const text = serializeEdit(parsed);
          if (!noLint) {
            const lintResult = await lintProjectCandidates(projectRoot, { 'edit.json': text });
            if (!lintResult.pass) makeLintWriteError(lintResult.findings);
          }
          markSelfWrite();
          return writeWithHistory('Web プレビューで編集', prepareCommit => writeProjectFilesGuarded(
            projectRoot, { 'edit.json': text }, { ...previewWriteOptions, expectedHashes: expected, prepareCommit },
          ));
        }
      });
      wss.broadcast(withOpId({ type: 'reload', ts: Date.now() }, req));
      respond(res, 200, { ok: true, changed, snapshot, historyHashes, history: historyStatus({ jsonChanged: true, snapshot }) });
    } catch (e) {
      respondEditWriteFailure(res, e);
    }
  },
  'GET /api/edit-history': async (req, res) => respond(res, 200, {
    entries: (await listHistory(projectRoot)).map(entry => ({ ...entry, name: entry.id, savedAt: entry.at })),
  }),
  // 世代を書き戻す。書き戻し自体も 1 世代残すので、戻しすぎても前へ進み直せる。
  // 画面は復元の前提にした両 JSON のハッシュを expectedHashes（または期待ハッシュの見出し）で送れる。
  // 違えば 409 で何も書かない。送ってこなければ照合しない（従来どおり）。どちらの場合も書き込みは
  // 読み取った時点のハッシュつきのジャーナル書き込みにし、2 つ目のファイルで失敗したら 1 つ目も戻す。
  'POST /api/edit-history/restore': async (req, res) => {
    let id;
    let expected;
    try {
      const body = JSON.parse(await collectBody(req));
      id = body?.id ?? body?.name;
      expected = expectedHashesFromRequest(req, body ?? undefined);
    }
    catch (e) { return respond(res, 400, { error: e.status === 400 ? e.message : 'Invalid JSON: ' + e.message }); }
    if (typeof id !== 'string' || path.basename(id) !== id || id === '.' || id === '..') {
      return respond(res, 400, { error: 'Invalid history id' });
    }
    try {
      let historyHashes = null;
      const result = await withProjectWriteLock(async () => {
        await prepareProjectWrite();
        assertExpectedHashes(expected);
        const current = {};
        for (const name of Object.keys(HASH_HEADER)) {
          current[name] = Object.prototype.hasOwnProperty.call(expected, name)
            ? expected[name] : hashOrNull(readBytesOrNull(path.join(projectRoot, name)));
        }
        markSelfWrite();
        return restoreHistory(projectRoot, id, {
          writeWithSnapshot: async (candidates, label) => {
            const saved = await writeWithHistory(label, prepareCommit => writeProjectFilesGuarded(
              projectRoot, candidates, { ...previewWriteOptions, expectedHashes: current, prepareCommit },
            ));
            historyHashes = saved.historyHashes;
            return saved.snapshot;
          },
        });
      });
      wss.broadcast(withOpId({ type: 'reload', ts: Date.now() }, req));
      respond(res, 200, { ok: true, restored: result.restored, snapshot: result.snapshot, historyHashes });
    } catch (e) {
      if (isWriteConflict(e)) return respondConflict(res, e);
      if (e?.recoveryFailed) return respond(res, 409, { error: e.message, recoveryFailed: true });
      respond(res, /not found/i.test(e.message) ? 404 : 422, { error: e.message });
    }
  },
  'GET /api/captions.json': (req, res) => {
    let captionsBytes = null;
    let r;
    try {
      captionsBytes = readBytesOrNull(path.join(projectRoot, 'captions.json'));
      r = captionsBytes ? { data: JSON.parse(captionsBytes.toString('utf-8')) } : { error: 'captions.json not found' };
    } catch (e) {
      r = { error: e.message };
    }
    const captionsHashHeaders = sourceHashHeaders({ 'captions.json': hashOrNull(captionsBytes) });
    if (r.error) return respond(res, 200, [], undefined, captionsHashHeaders);
    const captionsRoot = applyCaptionStylePresets(r.data, loadTextstyleCatalogSync({ env: process.env }).catalog).root;
    if (Array.isArray(captionsRoot) || !captionsRoot || typeof captionsRoot !== 'object' || captionsRoot.display_policy === undefined) {
      return respond(res, 200, captionsRoot, undefined, captionsHashHeaders);
    }
    // display_policy の射影は cuts（= 素材時間で連続するカット列）を入力に取る。v2 の
    // edit.json に cuts は無く tracks[].items[] から導出するので、生の JSON を渡すと
    // cuts = [] → occurrence 0 → display_cues 0 件になり、字幕が「静かに 1 件も出ない」
    // （実測: 49 件の captions.json で 0 件 / 導出済みなら 67 件）。render / timeline と
    // 同じ front door（readPreviewEdit = readRenderEdit 経由）を通して導出済みを渡す。
    const edit = readPreviewEdit(path.join(projectRoot, 'edit.json'));
    if (edit.error) return respond(res, 422, { error: 'edit.json is required to resolve caption display policy' });
    try {
      const wordBook = resolveWordBookSync({ projectRoot });
      respond(res, 200, resolveCaptionApiPayload(captionsRoot, edit.data, {
        extra_protected_terms: protectedTermsFrom(wordBook.entries),
      }), undefined, { ...sourceHashHeaders({ 'edit.json': edit.hashes['edit.json'] }), ...captionsHashHeaders });
    } catch (error) {
      respond(res, 422, { error: error instanceof Error ? error.message : String(error) });
    }
  },
  'PUT /api/captions.json': async (req, res) => {
    const body = await collectBody(req);
    let text;
    try {
      text = serializeCaptions(JSON.parse(body));
    } catch (e) {
      return respond(res, 400, { error: 'Invalid JSON: ' + e.message });
    }
    let expected;
    try {
      expected = expectedHashesFromRequest(req);
    } catch (e) {
      return respond(res, 400, { error: e.message });
    }
    try {
      // shell の caption 系 RPC と同じく captions.json 候補も書き込み前に lint し、
      // edit.json の保存と同じく履歴へ 1 世代残す（契約 §2.7）。
      const { snapshot, historyHashes, changed } = await withProjectWriteLock(async () => {
        await prepareProjectWrite();
        assertExpectedHashes(expected);
        if (!noLint) {
          const lintResult = await lintProjectCandidates(projectRoot, { 'captions.json': text });
          if (!lintResult.pass) {
            makeLintWriteError(lintResult.findings);
          }
        }
        markSelfWrite('captions.json');
        return writeWithHistory(i18nT('preview.outputPreview.window.changeCaptionPlacementAction'),
          prepareCommit => writeProjectFilesGuarded(projectRoot, { 'captions.json': text }, {
            ...previewWriteOptions, expectedHashes: expected, prepareCommit,
          }));
      });
      wss.broadcast(withOpId({ type: 'captions-reload', ts: Date.now() }, req));
      respond(res, 200, { ok: true, changed, snapshot, historyHashes, history: historyStatus({ jsonChanged: true, snapshot }) });
    } catch (e) {
      if (isWriteConflict(e)) return respondConflict(res, e);
      respondEditWriteFailure(res, e);
    }
  },
  // 字幕の対象指定書き込み。アプリ版 akari-preview の captionWrite RPC と同じ操作を
  // 受け取り、毎回 captions.json の現在の内容に対して適用する（古い画面からの全体 PUT で
  // 外部編集を消さない）。lint・履歴・原子的書き込みは edit.json と同じ共有 helper を通す。
  'POST /api/caption-write': async (req, res) => {
    let request;
    try {
      request = JSON.parse(await collectBody(req));
    } catch (e) {
      return respond(res, 400, { error: 'Invalid JSON: ' + e.message });
    }
    try {
      const result = await runTargetedWrite(() => {
        const source = readProjectTextForWrite('captions.json',
          i18nT('preview.outputPreview.window.captionFileCaptionsJsonMissing'));
        const applied = applyCaptionWrite(source, request);
        return {
          changed: applied.candidate !== source,
          label: captionWriteLabel(request.patch),
          json: { 'captions.json': { current: source, next: applied.candidate } },
          applied,
        };
      });
      if (!result.changed) {
        return respond(res, 200, { ok: true, changed: false, snapshot: null, notices: [] });
      }
      const { applied } = result.plan;
      wss.broadcast(withOpId({ type: 'captions-reload', ts: Date.now() }, req));
      respond(res, 200, {
        ok: true, changed: true, snapshot: result.snapshot, historyHashes: result.historyHashes, history: result.history,
        ...(applied.notices?.length ? { notices: applied.notices } : {}),
        ...(applied.removed ? { removed: true } : {}),
      });
    } catch (e) {
      respondEditWriteFailure(res, e);
    }
  },
  // 断片テキスト編集（contenteditable）の書き戻し先。overlays[].html は契約上ファイル参照
  // （edit-lint が regular file を要求）なので、マークアップは edit.json ではなく参照先の
  // 断片ファイルへ書く。edit.json へ直接マージすると lint 422 で全滅する（実測）
  'PUT /api/overlay-html': async (req, res) => {
    const body = await collectBody(req);
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch (e) {
      return respond(res, 400, { error: 'Invalid JSON: ' + e.message });
    }
    const { id, html } = parsed ?? {};
    if (typeof id !== 'string' || !id) return respond(res, 400, { error: 'id が必要です' });
    if (typeof html !== 'string' || !html.trim()) return respond(res, 400, { error: 'html が必要です' });
    let result;
    try {
      const expectedHash = expectedFragmentHashFromRequest(req, html);
      result = await runTargetedWrite(() => {
        const editFile = path.join(projectRoot, 'edit.json');
        const originalEdit = readProjectTextForWrite('edit.json');
        assertNotLocked(JSON.parse(originalEdit), id);
        const edit = readPreviewEdit(editFile, Buffer.from(originalEdit));
        if (edit.error) {
          const failure = previewReadError(edit.error);
          const error = new Error(failure.body?.error ?? 'edit.json を読めません');
          error.status = failure.status;
          error.body = failure.body;
          throw error;
        }
        const overlay = (edit.data.overlays || []).find(o => String(o?.id) === id);
        if (!overlay) {
          const error = new Error(`オーバーレイが見つかりません: ${id}`);
          error.status = 404;
          throw error;
        }
        // The preview projection replaces html with rewritten markup; htmlPath retains the authored file reference.
        const htmlPath = overlay.htmlPath ?? (typeof overlay.html === 'string' && !overlay.html.trimStart().startsWith('<') ? overlay.html : null);
        if (typeof htmlPath !== 'string' || !htmlPath) {
          const error = new Error(`overlays[].html がファイル参照ではありません: ${id}`);
          error.status = 422;
          throw error;
        }
        const fragment = prepareOverlayFragmentWrite({ projectRoot, overlayId: id, htmlPath, html, expectedHash });
        const editCandidate = fragment.changed && fragment.materialized
          ? replaceFragmentReference(originalEdit, id, htmlPath, fragment.materialized.targetPath, serializeEdit)
          : undefined;
        // 断片だけの変更は履歴に退避しない（commitPlannedWrite が JSON の変更の有無で決める）。
        // ライブラリ断片の実体化で edit.json の参照も変わるときは、その edit.json を退避する。
        return {
          changed: fragment.changed,
          label: 'Web プレビューで編集',
          json: { 'edit.json': { current: originalEdit, next: editCandidate } },
          fragment,
          htmlPath,
        };
      }, { retryConflicts: expectedHash === undefined });
    } catch (e) {
      if (e?.body && Number.isInteger(e.status)) return respond(res, e.status, e.body);
      return respondEditWriteFailure(res, e);
    }
    if (!result.changed) return respond(res, 200, { ok: true, changed: false });
    const { fragment, htmlPath } = result.plan;
    overlayWatchTargets = watchedOverlayPaths();
    wss.broadcast(withOpId({ type: 'reload', ts: Date.now(),
      changedPaths: [(fragment.materialized?.targetPath ?? htmlPath)].map(value => value.replaceAll('\\', '/')), overlayIds: [id] }, req));
    respond(res, 200, { ok: true, changed: true, snapshot: result.snapshot, historyHashes: result.historyHashes, history: result.history });
  },
  // 対象を指定する書き込み。summary 全体を往復せず、正本の対象 1 件だけを書き換える。
  'POST /api/item-write': async (req, res) => {
    let raw;
    try {
      raw = JSON.parse(await collectBody(req));
    } catch (e) {
      return respond(res, 400, { error: 'Invalid JSON: ' + e.message });
    }
    let command;
    try {
      command = normalizeItemWriteCommand(raw);
    } catch (e) {
      return respondEditWriteFailure(res, e);
    }
    let result;
    try {
      const expectedFragmentHash = expectedFragmentHashFromRequest(req, command.patch.html);
      result = await runTargetedWrite(() => {
        const editText = readProjectTextForWrite('edit.json');
        const plan = planPreviewItemWrite({ projectRoot, editText, command, expectedFragmentHash });
        return {
          changed: plan.changed,
          label: 'Web プレビューで編集',
          json: { 'edit.json': { current: editText, next: plan.candidateText } },
          ...(plan.fragment ? { fragment: plan.fragment } : {}),
          item: plan,
        };
      }, { retryConflicts: expectedFragmentHash === undefined });
    } catch (e) {
      return respondEditWriteFailure(res, e);
    }
    if (!result.changed) return respond(res, 200, { ok: true, changed: false });
    const plan = result.plan.item;
    overlayWatchTargets = watchedOverlayPaths();
    wss.broadcast(withOpId({
      type: 'reload',
      ts: Date.now(),
      ...(plan.changedPaths?.length ? { changedPaths: plan.changedPaths } : {}),
      ...(plan.overlayIds?.length ? { overlayIds: plan.overlayIds } : {}),
    }, req));
    respond(res, 200, { ok: true, changed: true, snapshot: result.snapshot, historyHashes: result.historyHashes, history: result.history });
  },
  'POST /api/item-write-batch': async (req, res) => {
    let raw;
    try {
      raw = JSON.parse(await collectBody(req));
    } catch (e) {
      return respond(res, 400, { error: 'Invalid JSON: ' + e.message });
    }
    let commands;
    try {
      commands = normalizeItemWriteBatchRequest(raw);
    } catch (e) {
      return respondEditWriteFailure(res, e);
    }
    let result;
    try {
      result = await runTargetedWrite(() => {
        const editText = readProjectTextForWrite('edit.json');
        const plan = planPreviewItemWriteBatch({ editText, commands });
        return {
          changed: plan.changed,
          label: 'Web プレビューで編集',
          json: { 'edit.json': { current: editText, next: plan.candidateText } },
        };
      });
    } catch (e) {
      return respondEditWriteFailure(res, e);
    }
    if (!result.changed) return respond(res, 200, { ok: true, changed: false });
    overlayWatchTargets = watchedOverlayPaths();
    wss.broadcast(withOpId({ type: 'reload', ts: Date.now() }, req));
    respond(res, 200, { ok: true, changed: true, snapshot: result.snapshot, historyHashes: result.historyHashes, history: result.history });
  },
  'GET /api/codec-info': (req, res) => {
    respond(res, 200, {
      ffprobe: hasFfprobe,
      ffmpeg: hasFfmpeg,
      proxyDir: PROXY_DIR,
      forceSoftwareDecode: process.env.AKARI_FRAME_ENGINE_FORCE_SW === '1',
    });
  },
  'POST /api/auto-proxy': async (req, res) => {
    let body;
    try { body = JSON.parse(await collectBody(req)); }
    catch (error) { return respond(res, 400, { error: `Invalid JSON: ${error.message}` }); }
    const source = resolveAutoProxySource(body?.path);
    if (!source) return respond(res, 404, { error: 'Source not found' });
    respond(res, 200, startAutoProxy(source));
  },
  'GET /api/auto-proxy': (req, res) => {
    const url = new URL(req.url, `http://localhost:${port}`);
    const source = resolveAutoProxySource(url.searchParams.get('path'));
    if (!source) return respond(res, 404, { error: 'Source not found' });
    respond(res, 200, autoProxyStatus(source) ?? { status: 'pending' });
  },
  // Review session recording
  'POST /api/review/start': async (req, res) => {
    try {
      const body = await collectBody(req);
      const parsed = JSON.parse(body);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return respond(res, 400, { error: 'Invalid review session start request' });
      }
      // 保存先（rootDir）はサーバーが決める。本文からは開始時の状態だけを取り出す。
      const started = startReviewSession({
        rootDir: projectRoot,
        startedAt: parsed.startedAt,
        timelineT: parsed.timelineT,
        playing: parsed.playing,
      });
      respond(res, 200, started);
    } catch (e) {
      respond(res, e?.status || 500, { error: e.message });
    }
  },
  // 保存されるプレビュー注釈（review.json）。形式・採番はアプリ版と同じ。
  'GET /api/annotations': async (req, res) => {
    try {
      const result = await listAnnotations({ projectRoot });
      respond(res, 200, result);
    } catch (e) {
      respond(res, Number.isInteger(e?.status) ? e.status : 500, { error: e.message });
    }
  },
  'POST /api/annotations': async (req, res) => {
    let parsed;
    try {
      parsed = JSON.parse(await collectBody(req));
    } catch (e) {
      return respond(res, 400, { error: 'Invalid JSON: ' + e.message });
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return respond(res, 400, { error: 'Invalid annotation request' });
    }
    try {
      // 保存先（projectRoot）はサーバーが決める。本文からは注釈の項目だけを取り出す。
      const annotation = await createAnnotation({
        projectRoot,
        src: parsed.src,
        sourceT: parsed.sourceT,
        sourceRange: parsed.sourceRange,
        target: parsed.target,
        point: parsed.point,
        text: parsed.text,
        strokes: parsed.strokes,
      });
      markAnnotationSelfWrite();
      wss.broadcast(JSON.stringify({ type: 'annotations-reload', ts: Date.now() }));
      respond(res, 200, { ok: true, id: annotation.id, annotation });
    } catch (e) {
      respond(res, Number.isInteger(e?.status) ? e.status : 500, { error: e.message });
    }
  },
};
const ANNOTATION_ROUTES = [
  { method: 'PATCH', pattern: /^\/api\/annotations\/([^/]+)$/, fn: async (req, res, m) => {
    let parsed;
    try {
      parsed = JSON.parse(await collectBody(req));
    } catch (e) {
      return respond(res, 400, { error: 'Invalid JSON: ' + e.message });
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return respond(res, 400, { error: 'Invalid annotation update request' });
    }
    try {
      const result = await updateAnnotation({
        projectRoot,
        id: m[1],
        ...(Object.prototype.hasOwnProperty.call(parsed, 'text') ? { text: parsed.text } : {}),
        ...(Object.prototype.hasOwnProperty.call(parsed, 'status') ? { status: parsed.status } : {}),
      });
      if (result.changed) {
        markAnnotationSelfWrite();
        wss.broadcast(JSON.stringify({ type: 'annotations-reload', ts: Date.now() }));
      }
      respond(res, 200, { ok: true, ...result });
    } catch (e) {
      respond(res, Number.isInteger(e?.status) ? e.status : 500, { error: e.message });
    }
  }},
  { method: 'DELETE', pattern: /^\/api\/annotations\/([^/]+)$/, fn: async (req, res, m) => {
    try {
      const result = await deleteAnnotation({ projectRoot, id: m[1] });
      markAnnotationSelfWrite();
      wss.broadcast(JSON.stringify({ type: 'annotations-reload', ts: Date.now() }));
      respond(res, 200, { ok: true, ...result });
    } catch (e) {
      respond(res, Number.isInteger(e?.status) ? e.status : 500, { error: e.message });
    }
  }},
];
const REVIEW_ROUTES = [
  { method: 'POST', pattern: /^\/api\/review\/(s-\d{4})\/audio$/, fn: async (req, res, m) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const result = saveReviewSessionAudio({
      rootDir: projectRoot,
      sessionId: m[1],
      buffer: Buffer.concat(chunks),
      ffmpegAvailable: hasFfmpeg,
      ffmpegPath,
    });
    respond(res, result.status, result.body);
  }},
  { method: 'POST', pattern: /^\/api\/review\/(s-\d{4})\/events$/, fn: async (req, res, m) => {
    let events;
    try { events = JSON.parse(await collectBody(req)); }
    catch (e) { return respond(res, 400, { error: e.message }); }
    const result = appendReviewSessionEvents({ rootDir: projectRoot, sessionId: m[1], events });
    respond(res, result.status, result.body);
  }},
  { method: 'POST', pattern: /^\/api\/review\/(s-\d{4})\/snapshot$/, fn: async (req, res, m) => {
    const result = snapshotReviewSession({ rootDir: projectRoot, sessionId: m[1] });
    respond(res, result.status, result.body);
  }},
  { method: 'POST', pattern: /^\/api\/review\/(s-\d{4})\/end$/, fn: async (req, res, m) => {
    let parsed;
    try { parsed = JSON.parse(await collectBody(req)); }
    catch (e) { return respond(res, 400, { error: e.message }); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return respond(res, 400, { error: 'Invalid review session end request' });
    }
    // 保存先とセッション ID は URL とサーバーが決める。本文からは終了時の状態だけを取り出す。
    const result = endReviewSession({
      rootDir: projectRoot,
      sessionId: m[1],
      endedAt: parsed.endedAt,
      recT: parsed.recT,
      timelineT: parsed.timelineT,
      editHash: parsed.editHash,
    });
    respond(res, result.status, result.body);
  }},
];
addOutputRoutes(router);

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
}

function servePublicFile(res, pathname, reqHeaders = null) {
  const filePath = path.join(PUBLIC_DIR, pathname);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath);
    return serveFile(res, filePath, MIME[ext] ?? 'application/octet-stream', {}, reqHeaders);
  }
  return false;
}

function serveProjectFile(res, pathname, reqHeaders = null) {
  const rangeHeader = reqHeaders?.range;
  const safe = resolveSafe(projectRoot, pathname);
  if (!safe || !fs.existsSync(safe) || !fs.statSync(safe).isFile()) return false;
  const ext = path.extname(safe).toLowerCase();
  const mime = MIME[ext] ?? 'application/octet-stream';
  if (rangeHeader && mime.startsWith('video/')) {
    // 要求された素材をそのまま返す。以前はここで HEVC を見たら問答無用で .proxy/ へ
    // 差し替えていたが、原本 / proxy の選択は frame-engine 側の chooseSource が唯一の正で、
    // それは WebCodecs の実力（isConfigSupported）を測って決めている。サーバが黙って差し替えると
    // (a) client の判断を無視して H.264 を掴ませ、(b) HW デコードできる器でも素材 1 本あたり
    // 数十分・数 GB の変換を焼き、(c) client は「原本を読んでいるつもり」で別ファイルのバイトを
    // 受け取る（実機 2026-09-05: 4K HEVC が prefer-hardware:true の機で、全カット
    // chosen=original と判定されているのに proxy だけが作られ続けていた）。
    // proxy が要る器は /api/auto-proxy で明示的に要求し、返った .proxy/… の URL を直接読む。
    serveRange(res, safe, mime, rangeHeader);
  } else if (rangeHeader && (mime.startsWith('audio/') || ext === '.pcm')) {
    serveRange(res, safe, mime, rangeHeader);
  } else {
    const extra = (mime.startsWith('video/') || mime.startsWith('audio/') || ext === '.pcm')
      ? { 'accept-ranges': 'bytes' } : {};
    serveFile(res, safe, mime, extra, reqHeaders);
  }
  return true;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  const pathname = decodeURIComponent(url.pathname);
  const routeKey = `${req.method} ${pathname}`;

  const rejected = rejectRequest(req.method, pathname, req.headers, hostPolicy);
  if (rejected) {
    req.resume();
    return respond(res, rejected.status, { error: rejected.error });
  }

  const handler = router[routeKey];
  if (handler) return handler(req, res);

  for (const r of REVIEW_ROUTES) {
    if (req.method !== r.method) continue;
    const m = pathname.match(r.pattern);
    if (m) return r.fn(req, res, m);
  }

  for (const r of ANNOTATION_ROUTES) {
    if (req.method !== r.method) continue;
    const m = pathname.match(r.pattern);
    if (m) return r.fn(req, res, m);
  }

  if (req.method === 'GET' && pathname === '/runtimes.json') {
    res.writeHead(200, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
    return res.end(JSON.stringify(browserManifest()));
  }
  if (req.method === 'GET') {
    const manifest = browserManifest();
    let file = pathname === manifest.registry ? registryPath : null;
    for (const [index, entry] of manifest.runtimes.entries()) {
      const scriptIndex = entry.scripts.findIndex(script => script.url === pathname);
      if (scriptIndex >= 0) file = path.resolve(runtimeRoot, runtimes[index].scripts[scriptIndex].path);
    }
    if (file) return serveFile(res, file, MIME['.js'], {}, req.headers);
    if (pathname.startsWith('/__akari/runtimes/')) {
      res.writeHead(404); return res.end('Not found');
    }
  }
  if (pathname === '/' || pathname === '/index.html') {
    return respond(res, 200, renderPreviewIndex(fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8')),
      'text/html; charset=utf-8');
  }

  // 3D ランタイム（リポ所有の固定ルート。断片が 3D を宣言した時だけ取りに来る）
  if (THREE_ROUTES[pathname] && req.method === 'GET') {
    return serveFile(res, THREE_ROUTES[pathname], MIME['.js'], REPO_ASSET_CORS, req.headers);
  }

  // 3D text の既定フォント。projectRoot を経由しない固定ルートに限定し、ランタイムへは
  // app.js の configure({ defaultFontUrl }) から注入する。
  if (pathname === DEFAULT_THREE_FONT_ROUTE && (req.method === 'GET' || req.method === 'HEAD')) {
    if (req.method === 'HEAD') {
      try {
        const size = fs.statSync(DEFAULT_THREE_FONT_PATH).size;
        res.writeHead(200, {
          'content-type': 'font/ttf',
          'content-length': size,
          ...REPO_ASSET_CORS,
          'cache-control': 'public, max-age=31536000, immutable',
        });
        return res.end();
      } catch {
        return respond(res, 404, { error: 'Default 3D font not found' });
      }
    }
    return serveFile(res, DEFAULT_THREE_FONT_PATH, 'font/ttf', {
      ...REPO_ASSET_CORS,
      'cache-control': 'public, max-age=31536000, immutable',
    });
  }

  // Fixed route to the repository-owned caption font. It is intentionally not
  // resolved from user input or projectRoot, so traversal cannot select another file.
  if ((pathname === CAPTION_FONT_ROUTE || pathname === LATIN_CAPTION_FONT_ROUTE)
      && (req.method === 'GET' || req.method === 'HEAD')) {
    const fontPath = pathname === CAPTION_FONT_ROUTE ? CAPTION_FONT_PATH : LATIN_CAPTION_FONT_PATH;
    if (req.method === 'HEAD') {
      try {
        const size = fs.statSync(fontPath).size;
        res.writeHead(200, {
          'content-type': 'font/ttf',
          'content-length': size,
          ...REPO_ASSET_CORS,
          'cache-control': 'public, max-age=31536000, immutable',
        });
        return res.end();
      } catch {
        return respond(res, 404, { error: 'Caption font not found' });
      }
    }
    return serveFile(res, fontPath, 'font/ttf', {
      ...REPO_ASSET_CORS,
      'cache-control': 'public, max-age=31536000, immutable',
    });
  }

  if (pathname === '/api/output-preview') {
    res.writeHead(302, { location: '/?mode=output' });
    res.end();
    return;
  }

  const prefixMatch = pathname.match(/^\/api\/asset\/(.+)/);
  if (prefixMatch) {
    const assetPath = prefixMatch[1];
    if (serveProjectFile(res, assetPath, req.headers)) return;
    return respond(res, 404, { error: 'Asset not found' });
  }

  if (servePublicFile(res, pathname, req.headers)) return;
  if (serveProjectFile(res, pathname, req.headers)) return;

  respond(res, 404, { error: 'Not found' });
});

const wss = new MiniWSServer(server, {
  verifyUpgrade: req => isAllowedHostHeader(req.headers.host, hostPolicy) && isAllowedOrigin(req.headers, hostPolicy),
});
const unsubscribePreviewAudio = subscribePreviewAudioSidecarEvents(({ key, state }) => {
  wss.broadcast(JSON.stringify({ type: 'preview-audio', key, state, ts: Date.now() }));
});
const sweepAudio = () => {
  if (!latestPreviewAudioSummary) return;
  try {
    sweepPreviewAudioSidecars({ cacheDir: previewAudioCacheDir,
      keepKeys: latestPreviewAudioSummary.keepKeys,
      keepProbes: latestPreviewAudioSummary.keepProbes ?? [], minAgeMs: 60 * 60 * 1000 });
  } catch (error) { console.warn('[preview] audio cache sweep failed', error); }
};
let audioSweepInterval;
let audioSweepStartup;
server.on('close', () => {
  unsubscribePreviewAudio();
  clearTimeout(audioSweepStartup);
  clearInterval(audioSweepInterval);
});
const playState = { time: 0, playing: false };

// Bidirectional timeline sync
wss.on('tick', (msg, socket) => {
  const t = msg.time != null ? msg.time : playState.time;
  const p = msg.playing != null ? msg.playing : playState.playing;
  playState.time = t;
  playState.playing = p;
  wss.broadcastExcept({ type: 'tick', time: t, playing: p, ts: Date.now() }, socket);
});
wss.on('seek', (msg, socket) => {
  const t = msg.time != null ? msg.time : 0;
  playState.time = t;
  wss.broadcastExcept({ type: 'seek', time: t, ts: Date.now() }, socket);
});

// 1 回の編集で reload が何度も飛ぶとプレビューがその回数ぶんチラつく（実測 3 回）。
// 原因は (a) PUT 自身の通知 (b) atomic 書き込み（tmp + rename）が watch を複数回発火させること。
// 自分で書いた直後の watch イベントは PUT が既に通知済みなので捨て、残りはまとめて 1 回にする。
let selfWriteAt = 0;
let lastPublishedJsonHashes = null;
const selfWrittenPaths = new Map();
function markSelfWrite(changedPath) {
  selfWriteAt = Date.now();
  if (changedPath) selfWrittenPaths.set(changedPath.replaceAll('\\', '/'), selfWriteAt);
}
function markAnnotationSelfWrite() {
  selfWrittenPaths.set('review.json', Date.now());
}
let annotationsReloadTimer = null;
function scheduleAnnotationsReload() {
  if (annotationsReloadTimer) return;
  annotationsReloadTimer = setTimeout(() => {
    annotationsReloadTimer = null;
    wss.broadcast(JSON.stringify({ type: 'annotations-reload', ts: Date.now() }));
  }, 120);
}
let reloadTimer = null;
let overlayWatchTargets = new Map();
const changedReloadPaths = new Set();
const changedOverlayIds = new Set();
function scheduleReload(changedPath, overlayIds = []) {
  if (Object.hasOwn(HASH_HEADER, changedPath)) {
    if (Date.now() - selfWriteAt < 1000) return;
    try {
      const hash = hashOrNull(readBytesOrNull(path.join(projectRoot, changedPath))) ?? 'none';
      if (lastPublishedJsonHashes?.[changedPath] === hash) return;
    } catch { /* Report changes that cannot be read. */ }
  }
  changedReloadPaths.add(changedPath);
  for (const id of overlayIds) changedOverlayIds.add(String(id));
  if (reloadTimer) return;
  reloadTimer = setTimeout(() => {
    reloadTimer = null;
    wss.broadcast(JSON.stringify({ type: 'reload', ts: Date.now(),
      changedPaths: [...changedReloadPaths], overlayIds: [...changedOverlayIds] }));
    changedReloadPaths.clear();
    changedOverlayIds.clear();
  }, 120);
}

// edit.json が実際に使う断片と、その宣言が参照する素材だけを watch の通知対象にする。
// Windows の recursive watch はプロジェクト全体に掛けるが、.akari/ や exports/ の
// 大量の書き込みはここで落とす。参照先がまだ存在しなくても集合へ入れる。
function watchedOverlayPaths() {
  const targets = new Map();
  const edit = readPreviewEdit(path.join(projectRoot, 'edit.json'));
  if (edit.error) return targets;
  const add = (reference, id) => {
    if (typeof reference !== 'string' || !reference) return;
    const absolute = path.resolve(projectRoot, reference);
    const relative = path.relative(projectRoot, absolute).replaceAll('\\', '/');
    if (!relative || relative.startsWith('../') || path.isAbsolute(relative)
      || relative.startsWith('.akari/') || relative.startsWith('exports/')) return;
    if (!targets.has(relative)) targets.set(relative, new Set());
    targets.get(relative).add(String(id));
  };
  for (const overlay of edit.data.overlays ?? []) {
    const htmlPath = overlay.htmlPath ?? (typeof overlay.html === 'string'
      && !overlay.html.trimStart().startsWith('<') ? overlay.html : null);
    if (!htmlPath) continue;
    add(htmlPath, overlay.id);
    try {
      const html = fs.readFileSync(path.resolve(projectRoot, htmlPath), 'utf8');
      for (const reference of extractRuntimeAssetReferences(html, htmlPath, String(overlay.id))) {
        add(reference.path, overlay.id);
        if (reference.fallbackPath !== undefined) add(reference.fallbackPath, overlay.id);
      }
    } catch { /* 断片が未作成でも、作成イベントを受けて次回読み直す。 */ }
  }
  return targets;
}

function isEntrypoint() {
  if (!process.argv[1]) return true;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    return true; // 判定できないときは本体起動に倒し、サーバが起動しない事故を防ぐ。
  }
}

export const __testing = {
  hasMoovBox,
  usableProxy,
  toolCommand,
  MAX_PROXY_BOX_SCAN,
  watchedOverlayPaths,
  startReviewSession,
  snapshotReviewSession,
  appendReviewSessionEvents,
  saveReviewSessionAudio,
  endReviewSession,
  listAnnotations,
  createAnnotation,
  updateAnnotation,
  deleteAnnotation,
};

if (isEntrypoint()) {
  // 中断した保存の回復は、watch の構築・最初の読み込み・listen より前に済ませる。
  // 回復処理そのものが失敗したら（ロックを取れない・読めない等）、途中の状態を配らないよう起動しない。
  try {
    await recoverInterruptedWrite();
  } catch (error) {
    console.error(`[preview] 前回途中で止まった保存を回復できませんでした: ${error instanceof Error ? error.message : String(error)}`);
    console.error('[preview] .akari/write-journal.json を確かめてから、もう一度起動してください。');
    process.exit(1);
  }
  audioSweepStartup = setTimeout(() => {
    sweepAudio();
    audioSweepInterval = setInterval(sweepAudio, 10 * 60 * 1000).unref();
  }, 60 * 1000).unref();

  overlayWatchTargets = watchedOverlayPaths();
  fs.watch(projectRoot, { recursive: true }, (eventType, filename) => {
    if (!filename) return;
    const changedPath = String(filename).replaceAll('\\', '/');
    const selfWrittenAt = selfWrittenPaths.get(changedPath);
    if (selfWrittenAt && Date.now() - selfWrittenAt < 1000) return;
    if (selfWrittenAt) selfWrittenPaths.delete(changedPath);
    if (changedPath === 'review.json') {
      scheduleAnnotationsReload();
      return;
    }
    if (changedPath === 'edit.json' || changedPath === 'captions.json') {
      overlayWatchTargets = watchedOverlayPaths();
      scheduleReload(changedPath);
      return;
    }
    const overlayIds = overlayWatchTargets.get(changedPath);
    if (!overlayIds) return;
    scheduleReload(changedPath, overlayIds);
    if (/\.html?$/i.test(changedPath)) overlayWatchTargets = watchedOverlayPaths();
  });
  console.log(`[watch] watching ${projectRoot}`);

  server.listen(port, host, () => {
    const displayHost = host === '0.0.0.0' ? 'localhost' : net.isIPv6(host) ? `[${host}]` : host;
    const address = server.address();
    const boundPort = address && typeof address === 'object' ? address.port : port;
    console.log(`\n  AKARI Video Preview Server`);
    console.log(`  http://${displayHost}:${boundPort}`);
    console.log(`  bind: ${host}:${boundPort}`);
    console.log(`  project: ${projectRoot}`);
    if (hasFfprobe) console.log(`  ffprobe: available`);
    if (hasFfmpeg) console.log(`  ffmpeg: available (HEVC proxy enabled)`);
    if (!hasFfprobe) console.log(`  ffprobe: not found (HEVC detection disabled)`);
  });
}
