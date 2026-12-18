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
import { createReadStream, createWriteStream, existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { chmod, copyFile, lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

import { BINARY_MANIFEST, VENDOR_ROOT, currentTarget, vendorBinaryPath } from "../src/binary-manifest.mjs";

const MAX_REDIRECTS = 5;
const VERSION_TIMEOUT_MS = 5_000;
const PYTHON_INVALID_MEMBER_EXIT = 3;
const ERR_SHA256_MISMATCH = "AKARI_MEDIA_BIN_SHA256_MISMATCH";
const ERR_MANIFEST_INCONSISTENT = "AKARI_MEDIA_BIN_MANIFEST_INCONSISTENT";
const ERR_TAR_START = "AKARI_MEDIA_BIN_TAR_START";
const ERR_TAR_EXTRACT = "AKARI_MEDIA_BIN_TAR_EXTRACT";
const VENDOR_PLACEMENT_IO_CODES = new Set(["EROFS", "EACCES", "ENOSPC"]);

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
                    print(f"unexpected non-regular tar member: {info.name}", file=sys.stderr)
                    sys.exit(${PYTHON_INVALID_MEMBER_EXIT})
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

missing = wanted - found
if missing:
    print("missing tar members: " + ", ".join(sorted(missing)), file=sys.stderr)
    sys.exit(${PYTHON_INVALID_MEMBER_EXIT})
`.trim();

class IntegrityError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.fatal = true;
  }
}

class VendorAcquisitionError extends Error {}

function rethrowVendorPlacementError(cause) {
  if (VENDOR_PLACEMENT_IO_CODES.has(cause?.code)) {
    throw new VendorAcquisitionError(cause.message, { cause });
  }
  throw cause;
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

function downloadResponse(url, destPath) {
  return new Promise((resolve, reject) => {
    let receivedResponse = false;
    const request = https.get(
      url,
      { headers: { "user-agent": "akari-video-media-bin-fetch (+https://github.com)" } },
      async (res) => {
        receivedResponse = true;
        try {
          if (res.statusCode === 200) {
            await pipeline(res, createWriteStream(destPath));
          } else {
            res.destroy();
          }
          resolve(res);
        } catch (cause) {
          reject(new VendorAcquisitionError(cause.message, { cause }));
        }
      },
    );
    request.on("error", (cause) => {
      if (!receivedResponse) reject(new VendorAcquisitionError(cause.message, { cause }));
    });
  });
}

async function download(url, destPath) {
  let currentUrl = url;
  for (let redirectsLeft = MAX_REDIRECTS; ; redirectsLeft -= 1) {
    const { statusCode, headers } = await downloadResponse(currentUrl, destPath);
    if (statusCode === 200) return;
    if (statusCode < 300 || statusCode >= 400 || !headers.location) {
      throw new VendorAcquisitionError(`GET ${currentUrl} -> HTTP ${statusCode}`);
    }
    if (redirectsLeft === 0) throw new VendorAcquisitionError(`too many redirects fetching ${url}`);

    const nextUrl = URL.canParse(headers.location, currentUrl) ? new URL(headers.location, currentUrl) : null;
    if (nextUrl?.protocol !== "https:") {
      throw new VendorAcquisitionError(`invalid HTTPS redirect fetching ${currentUrl}`);
    }
    currentUrl = nextUrl.href;
  }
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

/**
 * destDir は展開専用の一時ディレクトリを渡す。Python 代替の前に中身ごと削除して作り直す。
 */
export function extractArchive(
  archivePath,
  destDir,
  { platform = process.platform, members = [], spawn = spawnSync, log = () => {}, linuxWhisperOnly = false, env = process.env } = {},
) {
  // martin-riedl.de は .zip、BtbN は .tar.xz を配布する。両方とも system `tar` で展開できる
  // （macOS/Windows の tar は bsdtar = libarchive ベースで zip も読める。Linux の GNU tar は
  // xz 経由で展開）。新規 npm 依存（zip/xz パーサ）を増やさないための選択。
  const tarArgs = buildTarExtractArgs(archivePath, destDir, { platform });
  const options = linuxWhisperOnly ? { stdio: ["inherit", 2, "inherit"], env: { ...env } } : { stdio: "inherit" };
  if (linuxWhisperOnly) delete options.env.TAR_OPTIONS;
  const result = spawn("tar", tarArgs, options);
  if (!result.error && result.status === 0) {
    return;
  }

  const tarFailure = result.error
    ? `tar の起動に失敗しました（${archivePath} の展開に必要です）: ${result.error.message}`
    : `tar ${tarArgs.join(" ")} が失敗しました（exit ${result.status}）`;
  if (linuxWhisperOnly) {
    const failure = new VendorAcquisitionError(tarFailure, { cause: result.error });
    failure.code = result.error ? ERR_TAR_START : ERR_TAR_EXTRACT;
    failure.status = result.status;
    failure.signal = result.signal;
    throw failure;
  }
  if (platform !== "linux" || !archivePath.endsWith(".tar.xz")) {
    throw new VendorAcquisitionError(tarFailure);
  }

  // xz コマンドが無い環境向けに、python3 の lzma + tarfile で必要な member だけを
  // 取り出す代替を 1 回だけ試す（python3 は必須条件にはしない）。
  try {
    rmSync(destDir, { recursive: true, force: true });
    mkdirSync(destDir, { recursive: true });
  } catch (cause) {
    throw new VendorAcquisitionError(`${tarFailure} / 展開先の再作成に失敗: ${cause.message}`, { cause });
  }

  const pyResult = spawn("python3", ["-c", PYTHON_EXTRACT_XZ_SCRIPT, archivePath, destDir, ...members], {
    stdio: "pipe",
    encoding: "utf8",
  });
  if (!pyResult.error && pyResult.status === 0) {
    log("media-bin: tar での展開に失敗したため python3 (lzma + tarfile) で展開しました");
    return;
  }

  const pyReason = lastNonEmptyLine(pyResult.stderr);
  if (!pyResult.error && pyResult.status === PYTHON_INVALID_MEMBER_EXIT) {
    throw manifestError(path.basename(archivePath), pyReason || "python3 が必須 member の欠落または種類の不一致を検出しました");
  }
  const pyFailure = pyResult.error
    ? `python3 代替も起動不可: ${pyResult.error.message}`
    : `python3 代替も失敗: exit ${pyResult.status}${pyReason ? ` (${pyReason})` : ""}`;
  throw new VendorAcquisitionError(`${tarFailure} / ${pyFailure}`);
}

function manifestError(target, detail) {
  return new IntegrityError(ERR_MANIFEST_INCONSISTENT, `manifest 不整合: ${target} — ${detail}`);
}

function isRelativeMember(member) {
  return typeof member === "string" &&
    !/[\\:<>"|?*\u0000-\u001f\u007f]/u.test(member) &&
    member.split("/").every((part) => part && !/[. ]$/u.test(part));
}

function groupManifestEntries(target, entries, names) {
  if (!entries || !Object.hasOwn(entries, "ffmpeg") || !Object.hasOwn(entries, "ffprobe")) {
    throw manifestError(target, "entries に ffmpeg / ffprobe が必要です");
  }

  const byUrl = new Map();
  for (const name of names) {
    const entry = entries[name];
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name) || name === "supported") {
      throw manifestError(target, `バイナリ名が不正です: ${name}`);
    }
    const url = typeof entry?.url === "string" && URL.canParse(entry.url) ? new URL(entry.url) : null;
    const archiveName = url && path.posix.basename(url.pathname);
    if (url?.protocol !== "https:" || url.username || url.password || url.hash ||
        url.pathname.endsWith("/") || !isRelativeMember(archiveName)) {
      throw manifestError(target, `${name} の取得 URL が不正です`);
    }
    if (typeof entry.sha256 !== "string" || !/^[a-f0-9]{64}$/iu.test(entry.sha256)) {
      throw manifestError(target, `${name} の SHA-256 が不正です`);
    }
    if (!isRelativeMember(entry.member)) {
      throw manifestError(target, `${name} の member が不正です`);
    }
    if (entry.extraMembers !== undefined &&
        (!Array.isArray(entry.extraMembers) || ![...entry.extraMembers].every(isRelativeMember))) {
      throw manifestError(target, `${name} の extraMembers が不正です`);
    }

    const expectedSha = entry.sha256.toLowerCase();
    const group = byUrl.get(url.href) ?? { archiveName, expectedSha, entries: [] };
    if (group.expectedSha !== expectedSha) {
      throw manifestError(target, `同一 URL (${url.href}) に対して ${name} の sha256 が食い違っています`);
    }
    if (group.entries.some(([, otherEntry]) => otherEntry.member === entry.member)) {
      throw manifestError(target, `同一 URL (${url.href}) 内で member が重複しています: ${entry.member}`);
    }
    group.entries.push([name, entry]);
    byUrl.set(url.href, group);
  }
  return byUrl;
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
  linuxWhisperOnly = false,
  env = process.env,
} = {}) {
  const linux = target.startsWith("linux-");
  if (linuxWhisperOnly && (!linux || !manifest[target]?.entries?.["whisper-cli"])) {
    return { supported: false };
  }
  if (!Object.hasOwn(manifest, target)) {
    log(`media-bin: ${target} 向けの取得先ピン留めが manifest にありません。PATH の ffmpeg/ffprobe に委ねます。`);
    return { ffmpeg: null, ffprobe: null, supported: false };
  }

  const targetEntries = manifest[target]?.entries;
  // On Linux the CLI requests Whisper explicitly, with a proxy-aware downloader.
  // The regular vendor setup still gets ffmpeg/ffprobe independently of Whisper.
  const names = linuxWhisperOnly ? ["whisper-cli"]
    : Object.keys(targetEntries ?? {}).filter(name => !linux || name !== "whisper-cli");
  const byUrl = groupManifestEntries(target, targetEntries, names);
  if ((target === "linux-x64" || target === "linux-arm64") && !targetEntries["whisper-cli"]) {
    log("media-bin: No pinned Linux whisper-cli archive. To build it locally, run akari tools install whisper.");
  }

  // entry.extraMembers（例: whisper-cli.exe が実行時に必要とする ggml/whisper の DLL 群）は
  // vendorBinaryPath の隣に basename でコピーされる、名前解決されないコンパニオンファイル。
  // 「揃っているか」の判定にも含める（DLL だけ欠けた中途半端な vendor 状態を「取得済み」と
  // 誤判定しないため）。
  const extraDestPath = (name, extraMember, targetName) =>
    path.join(path.dirname(resolveVendorBinaryPath(name, targetName, vendorRoot)), path.basename(extraMember));

  for (const [url, { archiveName, expectedSha, entries }] of byUrl) {
    const alreadyPresent = entries.every(
      ([name, entry]) =>
        existsSync(resolveVendorBinaryPath(name, target, vendorRoot)) &&
        (entry.extraMembers ?? []).every((extraMember) => existsSync(extraDestPath(name, extraMember, target))),
    );
    if (alreadyPresent && !force) continue;

    const requiredMembers = [
      ...new Set(entries.flatMap(([, entry]) => [entry.member, ...(entry.extraMembers ?? [])])),
    ];

    const tmpDir = await mkdtemp(path.join(linuxWhisperOnly ? vendorRoot : tmpdir(), "akari-media-bin-")).catch((cause) => {
      throw new VendorAcquisitionError(cause.message, { cause });
    });
    let failed = false;
    try {
      const archivePath = path.join(tmpDir, archiveName);
      log(`media-bin: 取得中 ${url}`);
      await downloadFile(url, archivePath);

      const actualSha = await sha256File(archivePath);
      if (actualSha !== expectedSha) {
        throw new IntegrityError(
          ERR_SHA256_MISMATCH,
          `sha256 不一致: ${url}\n  期待値: ${expectedSha}\n  実際値: ${actualSha}\n` +
            "配布元の内容が変わった、またはダウンロードが破損しています。取得を中止しました。",
        );
      }

      const extractDir = path.join(tmpDir, "extract");
      await mkdir(extractDir, { recursive: true }).catch((cause) => {
        throw new VendorAcquisitionError(cause.message, { cause });
      });
      extractArchive(archivePath, extractDir, {
        platform,
        members: requiredMembers,
        spawn,
        log,
        linuxWhisperOnly,
        env,
      });

      // 必須 member がすべて通常ファイルであることを確認してから vendor に配置する。
      for (const member of requiredMembers) {
        const stat = await lstat(path.join(extractDir, member)).catch((error) => {
          if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
          throw manifestError(target, `展開後に想定したファイルがありません: ${member}（アーカイブ: ${url}）`);
        });
        if (!stat.isFile()) {
          throw manifestError(target, `展開後の member が通常ファイルではありません: ${member}（アーカイブ: ${url}）`);
        }
      }

      const vendorDir = path.join(vendorRoot, target);
      await mkdir(vendorDir, { recursive: true }).catch(rethrowVendorPlacementError);

      for (const [name, entry] of entries) {
        const src = path.join(extractDir, entry.member);
        const dest = resolveVendorBinaryPath(name, target, vendorRoot);
        await copyFile(src, dest).catch(rethrowVendorPlacementError);
        if (!target.startsWith("win32-")) {
          await chmod(dest, 0o755).catch(rethrowVendorPlacementError);
        }
        log(`media-bin: ${name} -> ${path.relative(vendorRoot, dest)}`);

        for (const extraMember of entry.extraMembers ?? []) {
          const extraSrc = path.join(extractDir, extraMember);
          const extraDest = extraDestPath(name, extraMember, target);
          await copyFile(extraSrc, extraDest).catch(rethrowVendorPlacementError);
          log(`media-bin: ${name} (companion) -> ${path.relative(vendorRoot, extraDest)}`);
        }
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      try {
        await rm(tmpDir, { recursive: true, force: true });
      } catch (cleanupError) {
        if (!failed) throw cleanupError;
        log(`media-bin: 一時ディレクトリの削除に失敗しました — ${firstLine(cleanupError.message)}`);
      }
    }
  }

  const result = { supported: true };
  for (const name of names) {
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
    const result = spawn(command, ["-version"], {
      stdio: "ignore",
      env,
      timeout: VERSION_TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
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
    if (error instanceof VendorAcquisitionError && env.AKARI_MEDIA_BIN_STRICT !== "1" && platform === "linux") {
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
