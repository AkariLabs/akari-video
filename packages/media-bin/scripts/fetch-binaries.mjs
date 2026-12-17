#!/usr/bin/env node
// fetch-binaries — binary-manifest.mjs に基づき ffmpeg/ffprobe を取得・検証・展開する。
//
// npm install の postinstall から自動実行される（従来の ffmpeg-static/ffprobe-static の
// postinstall と同じタイミング）ほか、apps/shell/resources/scripts/bundle-media-binaries.mjs
// からも ensureVendorBinaries() を直接 import して同梱前の自己修復に使う。
//
// 取得先ドメインはピン留めした配布元のみ（martin-riedl.de / github.com とそのリダイレクト先
// CDN である *.githubusercontent.com）。sha256 不一致は即エラーで停止する（サイレント続行しない）。

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, realpathSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { BINARY_MANIFEST, VENDOR_ROOT, currentTarget, vendorBinaryPath } from "../src/binary-manifest.mjs";

const MAX_REDIRECTS = 5;
const ERR_SHA256_MISMATCH = "AKARI_MEDIA_BIN_SHA256_MISMATCH";
const ERR_MANIFEST_INCONSISTENT = "AKARI_MEDIA_BIN_MANIFEST_INCONSISTENT";

const PYTHON_EXTRACT_XZ_SCRIPT = `
import lzma
import os
import shutil
import sys
import tarfile

archive_path = sys.argv[1]
dest_dir = os.path.realpath(sys.argv[2])
raw_wanted = sys.argv[3:]

def normalize_member(name):
    norm = name.replace("\\\\", "/")
    while norm.startswith("./"):
        norm = norm[2:]
    return norm

wanted = {normalize_member(m) for m in raw_wanted if m}
found = set()

with lzma.open(archive_path, "rb") as xz_stream:
    with tarfile.open(fileobj=xz_stream, mode="r|") as tf:
        for info in tf:
            norm = normalize_member(info.name)
            if wanted and norm not in wanted:
                continue
            if not info.isfile():
                if wanted:
                    raise RuntimeError(f"unexpected non-regular tar member: {info.name}")
                continue
            parts = [p for p in norm.split("/") if p and p != "."]
            if not parts or ".." in parts:
                raise RuntimeError(f"unsafe tar member path: {info.name}")
            out_path = os.path.realpath(os.path.join(dest_dir, *parts))
            if os.path.commonpath([dest_dir, out_path]) != dest_dir or out_path == dest_dir:
                raise RuntimeError(f"path traversal blocked: {info.name}")
            os.makedirs(os.path.dirname(out_path), exist_ok=True)
            src = tf.extractfile(info)
            if src is None:
                raise RuntimeError(f"cannot read tar member: {info.name}")
            with src, open(out_path, "wb") as dst:
                shutil.copyfileobj(src, dst)
            if wanted:
                found.add(norm)
                if found == wanted:
                    break
`.trim();

function createFatalError(code, message) {
  const err = new Error(message);
  err.code = code;
  err.fatal = true;
  return err;
}

export function isFatalIntegrityError(error) {
  if (!error) return false;
  if (error.fatal === true) return true;
  if (error.code === ERR_SHA256_MISMATCH || error.code === ERR_MANIFEST_INCONSISTENT) {
    return true;
  }
  const msg = String(error.message ?? "");
  return msg.includes("sha256 不一致") || msg.includes("manifest 不整合");
}

function firstLine(text) {
  return (
    String(text ?? "")
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  );
}

function lastNonEmptyLine(text) {
  const lines = String(text ?? "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.at(-1) ?? "";
}

function download(url, destPath) {
  return new Promise((resolve, reject) => {
    const attempt = (currentUrl, redirectsLeft) => {
      const request = https.get(
        currentUrl,
        { headers: { "user-agent": "akari-video-media-bin-fetch (+https://github.com)" } },
        (res) => {
          const { statusCode } = res;
          if (statusCode >= 300 && statusCode < 400 && res.headers.location) {
            res.resume();
            if (redirectsLeft <= 0) {
              reject(new Error(`too many redirects fetching ${url}`));
              return;
            }
            attempt(new URL(res.headers.location, currentUrl).toString(), redirectsLeft - 1);
            return;
          }
          if (statusCode !== 200) {
            res.resume();
            reject(new Error(`GET ${currentUrl} -> HTTP ${statusCode}`));
            return;
          }
          const file = createWriteStream(destPath);
          res.pipe(file);
          file.on("finish", () => file.close((err) => (err ? reject(err) : resolve())));
          file.on("error", reject);
        },
      );
      request.on("error", reject);
    };
    attempt(url, MAX_REDIRECTS);
  });
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

/**
 * OS ごとの tar 展開引数を組み立てる純関数。
 * Linux（GNU tar）は root で動くコンテナでの所有者変更失敗を防ぐため --no-same-owner を付ける。
 * macOS / Windows（bsdtar）の引数は変えない。
 * @param {string} archivePath
 * @param {string} destDir
 * @param {{ platform?: string }} [opts]
 */
export function buildTarExtractArgs(archivePath, destDir, { platform = process.platform } = {}) {
  if (platform === "linux") {
    return ["--no-same-owner", "-xf", archivePath, "-C", destDir];
  }
  return ["-xf", archivePath, "-C", destDir];
}

export function extractArchive(
  archivePath,
  destDir,
  { platform = process.platform, members = [], spawn = spawnSync, log = () => {} } = {},
) {
  // martin-riedl.de は .zip、BtbN は .tar.xz を配布する。両方とも system `tar` で展開できる
  // （macOS/Windows の tar は bsdtar = libarchive ベースで zip も読める。Linux の GNU tar は
  // xz 経由で展開）。新規 npm 依存（zip/xz パーサ）を増やさないための選択。
  const tarArgs = buildTarExtractArgs(archivePath, destDir, { platform });
  const result = spawn("tar", tarArgs, { stdio: "inherit" });
  if (!result.error && result.status === 0) {
    return;
  }

  const tarFailure = result.error
    ? `tar の起動に失敗しました（${archivePath} の展開に必要です）: ${result.error.message}`
    : `tar ${tarArgs.join(" ")} が失敗しました（exit ${result.status}）`;

  // xz コマンドが無い環境向けに、python3 の lzma + tarfile で必要な member だけを
  // 取り出す代替を 1 回だけ試す（python3 は必須条件にはしない）。
  const pyResult = spawn("python3", ["-c", PYTHON_EXTRACT_XZ_SCRIPT, archivePath, destDir, ...members], {
    stdio: "pipe",
    encoding: "utf8",
  });
  if (!pyResult.error && pyResult.status === 0) {
    log("media-bin: tar での展開に失敗したため python3 (lzma + tarfile) で展開しました");
    return;
  }

  const pyReason = lastNonEmptyLine(pyResult.stderr);
  const pyFailure = pyResult.error
    ? `python3 代替も起動不可: ${pyResult.error.message}`
    : `python3 代替も失敗: exit ${pyResult.status}${pyReason ? ` (${pyReason})` : ""}`;
  throw new Error(`${tarFailure} / ${pyFailure}`);
}

function resolveVendorBinaryPath(name, targetName, vendorRoot) {
  if (vendorRoot === VENDOR_ROOT) {
    return vendorBinaryPath(name, targetName);
  }
  const exeName = targetName.startsWith("win32-") ? `${name}.exe` : name;
  return path.join(vendorRoot, targetName, exeName);
}

export async function fetchVendorBinaries({
  target = currentTarget(),
  force = false,
  log = () => {},
  vendorRoot = VENDOR_ROOT,
  manifest = BINARY_MANIFEST,
  platform = process.platform,
  downloadFile = download,
  spawn = spawnSync,
} = {}) {
  const config = manifest[target];
  if (!config) {
    log(`media-bin: ${target} 向けの取得先ピン留めが manifest にありません。PATH の ffmpeg/ffprobe に委ねます。`);
    return { ffmpeg: null, ffprobe: null, supported: false };
  }

  if (!config.entries || typeof config.entries !== "object") {
    throw createFatalError(ERR_MANIFEST_INCONSISTENT, `manifest 不整合: ${target} に entries がありません`);
  }

  const byUrl = new Map();
  for (const [name, entry] of Object.entries(config.entries)) {
    if (
      !entry ||
      typeof entry.url !== "string" ||
      !entry.url ||
      typeof entry.sha256 !== "string" ||
      !entry.sha256 ||
      typeof entry.member !== "string" ||
      !entry.member
    ) {
      throw createFatalError(
        ERR_MANIFEST_INCONSISTENT,
        `manifest 不整合: ${target} の ${name} エントリに必須フィールド（url / sha256 / member）がありません`,
      );
    }
    if (!byUrl.has(entry.url)) byUrl.set(entry.url, []);
    byUrl.get(entry.url).push([name, entry]);
  }

  // entry.extraMembers（例: whisper-cli.exe が実行時に必要とする ggml/whisper の DLL 群）は
  // vendorBinaryPath の隣に basename でコピーされる、名前解決されないコンパニオンファイル。
  // 「揃っているか」の判定にも含める（DLL だけ欠けた中途半端な vendor 状態を「取得済み」と
  // 誤判定しないため）。
  const extraDestPath = (name, extraMember, targetName) =>
    path.join(path.dirname(resolveVendorBinaryPath(name, targetName, vendorRoot)), path.basename(extraMember));

  for (const [url, entries] of byUrl) {
    const alreadyPresent = entries.every(
      ([name, entry]) =>
        existsSync(resolveVendorBinaryPath(name, target, vendorRoot)) &&
        (entry.extraMembers ?? []).every((extraMember) => existsSync(extraDestPath(name, extraMember, target))),
    );
    if (alreadyPresent && !force) continue;

    const expectedSha = entries[0][1].sha256;
    for (const [name, entry] of entries) {
      if (entry.sha256 !== expectedSha) {
        throw createFatalError(
          ERR_MANIFEST_INCONSISTENT,
          `manifest 不整合: 同一 URL (${url}) に対して ${name} の sha256 が食い違っています`,
        );
      }
    }

    const requiredMembers = [
      ...new Set(entries.flatMap(([, entry]) => [entry.member, ...(entry.extraMembers ?? [])])),
    ];

    const tmpDir = await mkdtemp(path.join(tmpdir(), "akari-media-bin-"));
    try {
      const archivePath = path.join(tmpDir, path.basename(new URL(url).pathname));
      log(`media-bin: 取得中 ${url}`);
      await downloadFile(url, archivePath);

      const actualSha = await sha256File(archivePath);
      if (actualSha !== expectedSha) {
        throw createFatalError(
          ERR_SHA256_MISMATCH,
          `sha256 不一致: ${url}\n  期待値: ${expectedSha}\n  実際値: ${actualSha}\n` +
            "配布元の内容が変わった、またはダウンロードが破損しています。取得を中止しました。",
        );
      }

      const extractDir = path.join(tmpDir, "extract");
      await mkdir(extractDir, { recursive: true });
      extractArchive(archivePath, extractDir, {
        platform,
        members: requiredMembers,
        spawn,
        log,
      });

      const vendorDir = path.join(vendorRoot, target);
      await mkdir(vendorDir, { recursive: true });

      for (const [name, entry] of entries) {
        const src = path.join(extractDir, entry.member);
        if (!existsSync(src)) {
          throw new Error(`展開後に想定したファイルがありません: ${entry.member}（アーカイブ: ${url}）`);
        }
        const dest = resolveVendorBinaryPath(name, target, vendorRoot);
        await copyFile(src, dest);
        if (!target.startsWith("win32-")) {
          await chmod(dest, 0o755);
        }
        log(`media-bin: ${name} -> ${path.relative(vendorRoot, dest)}`);

        for (const extraMember of entry.extraMembers ?? []) {
          const extraSrc = path.join(extractDir, extraMember);
          if (!existsSync(extraSrc)) {
            throw new Error(`展開後に想定した同梱ファイルがありません: ${extraMember}（アーカイブ: ${url}）`);
          }
          const extraDest = extraDestPath(name, extraMember, target);
          await copyFile(extraSrc, extraDest);
          log(`media-bin: ${name} (companion) -> ${path.relative(vendorRoot, extraDest)}`);
        }
      }
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  }

  const result = { supported: true };
  for (const name of Object.keys(config.entries)) {
    result[name] = resolveVendorBinaryPath(name, target, vendorRoot);
  }
  return result;
}

/**
 * 現在の対象（既定はプロセスの platform/arch）向けに ffmpeg/ffprobe を取得・検証・配置する。
 * @param {{ target?: string, force?: boolean, log?: (msg: string) => void }} [opts]
 */
export async function ensureVendorBinaries({ target = currentTarget(), force = false, log = () => {} } = {}) {
  return fetchVendorBinaries({ target, force, log });
}

function canRunVersion(command, { env = process.env, spawn = spawnSync } = {}) {
  try {
    const result = spawn(command, ["-version"], { stdio: "ignore", env });
    return !result?.error && result?.status === 0;
  } catch {
    return false;
  }
}

export function probeSystemFfmpeg({ env = process.env, spawn = spawnSync } = {}) {
  const ffmpegCandidate = env.AKARI_FFMPEG_BIN || env.FFMPEG_PATH || "ffmpeg";
  const ffprobeCandidate = env.AKARI_FFPROBE_BIN || "ffprobe";
  const ffmpegOk = canRunVersion(ffmpegCandidate, { env, spawn });
  const ffprobeOk = canRunVersion(ffprobeCandidate, { env, spawn });
  return {
    ok: ffmpegOk && ffprobeOk,
    ffmpeg: ffmpegOk ? ffmpegCandidate : null,
    ffprobe: ffprobeOk ? ffprobeCandidate : null,
  };
}

export async function runPostinstall({
  platform = process.platform,
  env = process.env,
  spawn = spawnSync,
  ensure = ensureVendorBinaries,
  log = (msg) => console.log(msg),
  warn = (msg) => console.warn(msg),
  errorLog = (msg) => console.error(msg),
} = {}) {
  try {
    const result = await ensure({ log });
    if (result.supported === false) {
      log(
        "media-bin: このプラットフォームの同梱バイナリは提供していません。" +
          "resolveFfmpeg()/resolveFfprobe() は PATH または AKARI_FFMPEG_BIN/AKARI_FFPROBE_BIN に委ねます。",
      );
      return 0;
    }
    log(`media-bin: 完了（ffmpeg: ${result.ffmpeg} / ffprobe: ${result.ffprobe}）`);
    return 0;
  } catch (error) {
    if (!isFatalIntegrityError(error) && env.AKARI_MEDIA_BIN_STRICT !== "1" && platform === "linux") {
      const system = probeSystemFfmpeg({ env, spawn });
      if (system.ok) {
        const reason = firstLine(error?.message ?? error);
        warn(
          `media-bin: 警告: 同梱版は取得できなかったので PATH のものを使います（ffmpeg: ${system.ffmpeg} / ffprobe: ${system.ffprobe}） — ${reason}`,
        );
        return 0;
      }
    }
    errorLog(`media-bin: バイナリ取得に失敗しました — ${error?.message ?? error}`);
    return 1;
  }
}

// 両辺 realpath（AGENTS.md の規約）。失敗時は false = 実行しない（fail-closed）
function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

const isMainModule = isDirectRun();
if (isMainModule) {
  runPostinstall().then((code) => {
    if (code !== 0) {
      process.exit(code);
    }
  });
}
