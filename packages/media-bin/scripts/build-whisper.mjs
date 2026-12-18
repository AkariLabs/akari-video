#!/usr/bin/env node
// build-whisper — macOS / Linux 向け whisper-cli をソースビルドする。
//
// WHISPER_CPP_SOURCE（binary-manifest.mjs）で固定したソースを取得し、sha256 を照合して
// cmake でビルドする。macOS のリリースは vendor に配置し、Linux は --out でも指定できる。
//
// -DBUILD_SHARED_LIBS=OFF を明示する。既定（ON）だと libwhisper/libggml が dylib に分離され、
// whisper-cli 実行ファイルの LC_RPATH は CMake の既定挙動でビルド木の絶対パスを指す。
// 本パッケージの配布モデルは vendor/ → apps/shell/resources/vendor-ffmpeg/ →
// electron extraResources という 3 段のファイルコピーを経るため、dylib 分離のままだと
// コピー先で動的リンクが解決できない。単一の自己完結バイナリにする方が ffmpeg と同じ
// 「コピーするだけで動く」配布モデルに合致する。Metal/CoreML 等のアクセラレーション既定値には
// 触れていない（BUILD_SHARED_LIBS はリンク形態の切り替えであり高速化オプションではない）。
//
// ビルド不能環境（cmake 無し等）は ffmpeg 取得と同じベストエフォート精神で、平易なメッセージを
// 出して { supported: false } を返す（プロセスを失敗させない）。cmake はあるがビルド自体が
// 失敗した場合は実際の不具合なのでエラーを投げる。

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, realpathSync, writeSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readdir, rename, rm, stat } from "node:fs/promises";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { normalizeLanguage, t as toolsText } from "../../i18n/index.mjs";
import { VENDOR_ROOT, WHISPER_CPP_SOURCE, currentTarget, vendorBinaryPath } from "../src/binary-manifest.mjs";

const MAX_REDIRECTS = 5;
const BUILD_ROOT = path.join(VENDOR_ROOT, ".build-whisper");

function download(url, destPath) {
  return new Promise((resolve, reject) => {
    const attempt = (currentUrl, redirectsLeft) => {
      const request = https.get(
        currentUrl,
        { headers: { "user-agent": "akari-video-media-bin-build-whisper (+https://github.com)" } },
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
          pipeline(res, createWriteStream(destPath)).then(resolve, reject);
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

function commandExists(command, spawn, env) {
  return spawn(command, ["--version"], { stdio: "ignore", env }).status === 0;
}

function compilerExists(setting, commands, spawn, env) {
  if (!setting) return commands.some(command => commandExists(command, spawn, env));
  // CC / CXX may specify a wrapper or a quoted compiler path followed by flags.
  const match = /^(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(setting.trim());
  return Boolean(match && commandExists(match[1] ?? match[2] ?? match[3], spawn, env));
}

function linuxFlags(target, portable) {
  const flags = ["-DGGML_CUDA=OFF", "-DGGML_VULKAN=OFF", "-DGGML_BLAS=OFF", "-DGGML_OPENMP=OFF", "-DGGML_CCACHE=OFF",
    `-DGGML_NATIVE=${portable ? "OFF" : "ON"}`];
  if (!portable) return flags;

  // With GGML_NATIVE=OFF, ggml v1.9.2 defaults several x86 extensions to ON.
  const x64 = target === "linux-x64";
  const arch = x64 ? "x86-64" : "armv8-a";
  flags.push(`-DCMAKE_C_FLAGS=-march=${arch}`, `-DCMAKE_CXX_FLAGS=-march=${arch}`,
    "-DCMAKE_EXE_LINKER_FLAGS=-static-libstdc++ -static-libgcc");
  if (x64) {
    flags.push(...["SSE42", "AVX", "AVX2", "BMI2", "FMA", "F16C"].map(isa => `-DGGML_${isa}=OFF`));
  } else {
    flags.push("-DGGML_CPU_ARM_ARCH=armv8-a");
  }
  return flags;
}

function verifyHelp(binary, spawn, env, timeout) {
  const result = spawn(binary, ["--help"], { encoding: "utf8", env, timeout });
  if (result.error || result.status !== 0) {
    throw new Error(`whisper-cli --help failed: ${result.error?.message ?? `exit ${result.status}`} ${result.stderr?.slice(0, 500) ?? ""}`);
  }
}

function canReuseLinuxBinary(binary, spawn, env, log) {
  try {
    verifyHelp(binary, spawn, env, 5000);
    return true;
  } catch (error) {
    log(`build-whisper: existing executable will be rebuilt: ${error.message.trim()}`);
    return false;
  }
}

function verifyLinuxLibraries(binary, spawn, env, log) {
  const result = spawn("ldd", [binary], { encoding: "utf8", env: { ...env, LC_ALL: "C" } });
  if (result.error?.code === "ENOENT") {
    log("build-whisper: ldd is unavailable; shared libraries were not checked.");
    return;
  }
  if (result.error || result.status !== 0) {
    throw new Error(`ldd failed: ${result.error?.message ?? (result.stderr || `exit ${result.status}`)}`);
  }
  // glibc and the two native ELF loaders are the only runtime dependencies.
  const allowed = /^(?:linux-vdso\.so\.1|lib(?:c|m|pthread|dl|rt)\.so\.[0-9]+\s+=>\s+\/\S+|\/\S*\/ld-linux-(?:x86-64|aarch64)\.so\.[12])\s+\(0x[0-9a-f]+\)$/;
  const lines = result.stdout?.trim().split("\n").map(line => line.trim()) ?? [];
  const unexpected = lines.filter(line => !allowed.test(line));
  if (unexpected.length || !lines.some(line => line.startsWith("libc.so.6 "))) {
    throw new Error(`ldd reported missing or unexpected shared libraries: ${unexpected.join(", ") || result.stdout}`);
  }
  log(`build-whisper: ldd verified\n${result.stdout.trim()}`);
}

async function publishLinuxBinary(builtBinary, dest, portable, spawn, env, log) {
  const outDir = path.dirname(dest);
  await mkdir(outDir, { recursive: true });
  const stage = await mkdtemp(path.join(outDir, ".whisper-cli-"));
  try {
    const stagedBinary = path.join(stage, path.basename(dest));
    await copyFile(builtBinary, stagedBinary);
    await chmod(stagedBinary, 0o755);
    verifyHelp(stagedBinary, spawn, env, 5000);
    if (portable) verifyLinuxLibraries(stagedBinary, spawn, env, log);
    await rename(stagedBinary, dest);
    return [];
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function findSingleSubdirectory(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const dirs = entries.filter((e) => e.isDirectory());
  if (dirs.length !== 1) {
    throw new Error(`ソース展開結果が想定外です（${dir} 直下のディレクトリ数 ${dirs.length}）`);
  }
  return path.join(dir, dirs[0].name);
}

/**
 * whisper-cli を現在の target（既定はプロセスの platform/arch）向けにソースビルドし、
 * vendor または outDir へ配置する。ビルドツールが無い環境では { supported: false } を返す。
 */
export async function buildWhisperCli({
  target = currentTarget(), force = false, outDir, workDir, env = process.env, portable = env.AKARI_WHISPER_PORTABLE === "1",
  log = () => {}, spawn = spawnSync, source = WHISPER_CPP_SOURCE, downloadFile = download,
} = {}) {
  const linux = target === "linux-x64" || target === "linux-arm64";
  if (!linux && !target.startsWith("darwin-")) {
    log(`build-whisper: ${target} はソースビルド対象外です（win32 は fetch-binaries.mjs の通常経路を使用）。`);
    return { supported: false, reason: "not-darwin" };
  }

  // POSIX command lookup treats empty and relative PATH entries as relative to the working directory.
  const childEnv = linux ? { ...env, PATH: (env.PATH ?? "").split(":").filter(path.posix.isAbsolute).join(":") } : env;
  const canSearchPath = !linux || Boolean(childEnv.PATH);
  const dest = outDir ? path.resolve(outDir, "whisper-cli") : vendorBinaryPath("whisper-cli", target);
  if (canSearchPath && !force && existsSync(dest) && (!linux || (!portable && canReuseLinuxBinary(dest, spawn, childEnv, log)))) {
    log(`build-whisper: 既に存在するためスキップします: ${path.relative(VENDOR_ROOT, dest)}`);
    return { supported: true, whisperCli: dest, skipped: true };
  }

  if (!canSearchPath || !commandExists("cmake", spawn, childEnv)) {
    if (linux) {
      const language = env.AKARI_LANG ? normalizeLanguage(env.AKARI_LANG) : undefined;
      log(`build-whisper: ${toolsText('tools.whisper.cli.cmakeMissingLinux', {}, language)}`);
    } else log(
      "build-whisper: cmake が見つかりません。whisper-cli のソースビルドをスキップします " +
        "（システムへの自動インストールはしません — 必要なら手動で cmake を導入してください）。",
    );
    return { supported: false, reason: "cmake-missing" };
  }

  if (linux) {
    if (!compilerExists(env.CC, ["cc", "gcc", "clang"], spawn, childEnv)) {
      log("build-whisper: C compiler (cc, gcc or clang) not found. Make it available on PATH or set CC.");
      return { supported: false, reason: "c-compiler-missing" };
    }
    if (!compilerExists(env.CXX, ["c++", "g++", "clang++"], spawn, childEnv)) {
      log("build-whisper: C++ compiler (c++, g++ or clang++) not found. Make it available on PATH or set CXX.");
      return { supported: false, reason: "cxx-compiler-missing" };
    }
  }

  // Linux installs can run from a read-only checkout or npm package.
  let buildWorkDir = BUILD_ROOT;
  if (linux) {
    const workRoot = path.resolve(workDir || env.AKARI_WHISPER_WORK_DIR || env.TMPDIR || os.tmpdir());
    await mkdir(workRoot, { recursive: true });
    buildWorkDir = await mkdtemp(path.join(workRoot, "akari-build-whisper-"));
  }
  try {
    return await build({ dest, workDir: buildWorkDir, linux, portable, target, spawn, env: childEnv, source, downloadFile, log });
  } finally {
    if (linux) await rm(buildWorkDir, { recursive: true, force: true });
  }
}

async function build({ dest, workDir, linux, portable, target, spawn, env, source, downloadFile, log }) {
  const startedAt = Date.now();
  if (!linux) {
    await rm(workDir, { recursive: true, force: true });
    await mkdir(workDir, { recursive: true });
  }

  const archivePath = path.join(workDir, `whisper.cpp-${source.tag}.tar.gz`);
  log(`build-whisper: ソース取得中 ${source.url}`);
  await downloadFile(source.url, archivePath);

  const actualSha = await sha256File(archivePath);
  if (actualSha !== source.sha256) {
    throw new Error(
      `sha256 不一致: ${source.url}\n  期待値: ${source.sha256}\n  実際値: ${actualSha}\n` +
        "配布元の内容が変わった、またはダウンロードが破損しています。ビルドを中止しました。",
    );
  }

  const extractDir = path.join(workDir, "src");
  await mkdir(extractDir, { recursive: true });
  const extractResult = spawn("tar", ["-xf", archivePath, "-C", extractDir, ...(linux ? ["--no-same-owner"] : [])],
    { stdio: "inherit", env });
  if (extractResult.status !== 0) {
    throw new Error(`tar -xf ${archivePath} が失敗しました（exit ${extractResult.status}）`);
  }
  const sourceDir = await findSingleSubdirectory(extractDir);

  const buildDir = path.join(workDir, "build");
  log(`build-whisper: cmake configure（${sourceDir}）`);
  const configure = spawn(
    "cmake",
    ["-S", sourceDir, "-B", buildDir, "-DCMAKE_BUILD_TYPE=Release", "-DBUILD_SHARED_LIBS=OFF",
      ...(linux ? linuxFlags(target, portable) : [])],
    { stdio: "inherit", env },
  );
  if (configure.status !== 0) {
    throw new Error(`cmake configure が失敗しました（exit ${configure.status}）`);
  }

  const jobs = linux ? Math.min(os.availableParallelism(), 4) : Math.max(1, os.cpus()?.length ?? 1);
  log(`build-whisper: cmake build --target whisper-cli -j${jobs}`);
  const build = spawn(
    "cmake",
    ["--build", buildDir, "--target", "whisper-cli", "--config", "Release", "-j", String(jobs)],
    { stdio: "inherit", env },
  );
  if (build.status !== 0) {
    throw new Error(`cmake --build が失敗しました（exit ${build.status}）`);
  }

  const builtBinary = path.join(buildDir, "bin", "whisper-cli");
  if (!existsSync(builtBinary)) {
    throw new Error(`ビルド後に想定した成果物がありません: ${builtBinary}`);
  }

  const dylibCompanions = linux
    ? await publishLinuxBinary(builtBinary, dest, portable, spawn, env, log)
    : await publishMacBinary(builtBinary, dest, spawn, env, log);
  const elapsedSeconds = ((Date.now() - startedAt) / 1000).toFixed(1);
  const sizeBytes = (await stat(dest)).size;
  const sizeMb = (sizeBytes / (1024 * 1024)).toFixed(1);
  log(
    `build-whisper: 完了 — ${path.relative(VENDOR_ROOT, dest)}（${sizeMb}MB, ${elapsedSeconds}s, ` +
      `dylib companions: ${dylibCompanions.length}）--help exit 0 確認済み`,
  );

  return { supported: true, whisperCli: dest, elapsedSeconds: Number(elapsedSeconds), sizeBytes, dylibCompanions };
}

async function publishMacBinary(builtBinary, dest, spawn, env, log) {
  await mkdir(path.dirname(dest), { recursive: true });
  await copyFile(builtBinary, dest);
  await chmod(dest, 0o755);

  // -DBUILD_SHARED_LIBS=OFF で単一バイナリになる想定だが、想定外に dylib が残った場合に
  // 備えた保険（コストがほぼ無いため常に実施）。存在すれば同ディレクトリへ並べてコピーする。
  const buildBinDir = path.dirname(builtBinary);
  const buildBinEntries = await readdir(buildBinDir, { withFileTypes: true }).catch(() => []);
  const strayDylibs = buildBinEntries.filter((e) => e.isFile() && e.name.endsWith(".dylib"));
  for (const dylib of strayDylibs) {
    const dylibDest = path.join(path.dirname(dest), dylib.name);
    await copyFile(path.join(buildBinDir, dylib.name), dylibDest);
    log(`build-whisper: 想定外の dylib を同梱しました（保険）: ${path.relative(VENDOR_ROOT, dylibDest)}`);
  }

  verifyHelp(dest, spawn, env);
  return strayDylibs.map(entry => entry.name);
}

export function parseBuildArgs(args, env = process.env) {
  const { values } = parseArgs({ args, options: {
    force: { type: "boolean" },
    portable: { type: "boolean" },
    out: { type: "string" },
    "work-dir": { type: "string" },
    "report-skip": { type: "boolean" },
  } });
  return {
    force: values.force ?? false,
    portable: values.portable ?? env.AKARI_WHISPER_PORTABLE === "1",
    outDir: values.out,
    workDir: values["work-dir"],
    reportSkip: values["report-skip"] ?? false,
  };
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
  Promise.resolve()
    .then(async () => {
      const { reportSkip, ...options } = parseBuildArgs(process.argv.slice(2));
      const result = await buildWhisperCli({ ...options, log: (msg) => console.log(msg) });
      if (result.supported === false) {
        if (reportSkip) writeSync(3, result.reason);
        console.log(`build-whisper: スキップしました（reason: ${result.reason}）。`);
        return;
      }
      console.log(`build-whisper: whisper-cli -> ${result.whisperCli}`);
    })
    .catch((error) => {
      console.error(`build-whisper: 失敗しました — ${error.message}`);
      process.exit(1);
    });
}
