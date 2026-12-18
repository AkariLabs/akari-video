import { spawn, spawnSync } from "node:child_process";
import { constants, existsSync } from "node:fs";
import { access, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { withGpuPreference } from "./gpu-preference.mjs";
import { LINUX_DISPLAY_ENV, resolveLinuxDisplayMode } from "./linux-display.mjs";

export { resolveLinuxDisplayMode };

// BTM は Chromium のバウンス追跡対策（機能名 DIPS）で、user-data-dir に DIPS という SQLite データベース（DB）を作る。
// DB を開く・閉じる処理は優先度の低い裏のスレッドで走り、始まると Chromium の終了処理は完了まで待つ。
// 機械が混むと処理が進まず、書き出しと mp4 の作成が終わっても Electron が数秒から 10 分以上残ることがある。
// 書き出しにはこの機能が要らないため、親が渡す起動引数とランタイム内の両方で無効にする。
// アプリを --render で直接起動すると親を通らないので、ランタイム内の指定も必要になる。
export const EXPORT_DISABLED_FEATURES = Object.freeze(["DIPS"]);
export const CHROMIUM_SWITCHES = Object.freeze([
  "--force-device-scale-factor=1",
  "--force-color-profile=srgb",
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  `--disable-features=${EXPORT_DISABLED_FEATURES.join(",")}`,
]);
// app.commandLine.appendSwitch は同名スイッチを上書きする。既に無効化した機能を消さないよう、
// 現在の disable-features につなぎ、重複を除いてから ready 前に指定する。
export function appendExportDisabledFeatures(commandLine) {
  const current = commandLine.getSwitchValue("disable-features");
  const features = [...new Set([...current.split(",").map((feature) => feature.trim()).filter(Boolean), ...EXPORT_DISABLED_FEATURES])];
  commandLine.appendSwitch("disable-features", features.join(","));
}
export const SOFT_CHROMIUM_SWITCHES = Object.freeze([
  "--disable-gpu",
  "--enable-unsafe-swiftshader",
  "--use-angle=swiftshader",
]);
// Electron 子プロセスへ渡さない環境変数（refs #27）。ELECTRON_RUN_AS_NODE は shell 配布の akari shim・アプリ内書き出し・
// パートナー CLI サーバーが「同梱 Electron を node として使う」ために親側で 1 を立てるが、そのまま継承すると
// 子の AKARI Video / npm Electron も Node モードで起動する（tier 1 は Chromium スイッチを bad option で拒否して exit 9、
// tier 2 は electron-main.mjs が素の Node で走り app が undefined）。名前の比較は Windows の大文字小文字非区別に合わせる。
// 素材参照表の PID は呼び出し元の環境から除き、xvfb-run を使うときだけ現在の PID を設定する。
export const ELECTRON_CHILD_ENV_BLOCKLIST = Object.freeze(["ELECTRON_RUN_AS_NODE", "AKARI_RENDER_MEDIA_REFERENCES_PID"]);
// 開発用の脱出口: allowDesktop が未指定のとき AKARI_EXPORT_ALLOW_DESKTOP=0 で desktop 全体を候補から外す。
// 1 は dev レイアウトの自動判定を無効化し、インストール済みアプリを従来どおり許可する。
// インストール済みアプリは --akari-main を resourcesPath 優先で解決するため、リポジトリ側の変更が実機に乗らない。
// 明示 allowDesktop は env より優先し、明示 allowInstalledDesktop は dev レイアウト自動判定より優先する。
export const EXPORT_ALLOW_DESKTOP_ENV = "AKARI_EXPORT_ALLOW_DESKTOP";
const GUI_SESSION_HINT = "書き出し用の Electron が起動直後に落ちました。ログイン中の画面（GUI セッション）に繋がらない環境（SSH・バックグラウンドのサービス・サンドボックス）から起動すると、macOS が Electron の登録を拒否して SIGABRT になります。ログイン中のターミナルか AKARI Video のアプリ内から書き出してください。";
const GPU_SANDBOX_DLL_HINT = "Windows の保護機能（GPU サンドボックス）の中で、GPU プロセスがシステムの DLL を読み込めず起動できませんでした。セキュリティソフトや権限変更ツールが C:\\Windows\\System32 のアクセス権を変えている可能性があります。";
const GPU_UNSANDBOXED_DLL_HINT = "GPU サンドボックスを外しても、GPU プロセスがシステムの DLL を読み込めませんでした。セキュリティソフトや権限変更ツールが C:\\Windows\\System32 のアクセス権を変えている可能性があります。";
const LINUX_HEADLESS_SWITCH = "--ozone-platform=headless";
const LINUX_DISPLAY_HINT = "Linux の書き出し用の画面を初期化できませんでした。画面が無い環境では xvfb（xvfb-run）をインストールするか、接続できる画面を用意して DISPLAY を設定してください。";
export const LINUX_FRAME_START = "PROGRESS frame-start";
const NON_AQUA_MANAGERS = new Set(["Background", "System", "LoginWindow", "StandardIO"]);
const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "..", "..");
const packageRequire = createRequire(import.meta.url);
let defaultDevRepositoryLayoutPromise;

export async function isDevRepositoryLayout({ repoRoot, readTextFile } = {}) {
  const useDefaultInputs = repoRoot === undefined && readTextFile === undefined;
  if (useDefaultInputs) {
    defaultDevRepositoryLayoutPromise ??= detectDevRepositoryLayout(DEFAULT_REPOSITORY_ROOT, defaultReadTextFile);
    return defaultDevRepositoryLayoutPromise;
  }
  return detectDevRepositoryLayout(repoRoot ?? DEFAULT_REPOSITORY_ROOT, readTextFile ?? defaultReadTextFile);
}

export async function resolveElectronLauncher({
  env = process.env,
  platform = process.platform,
  homeDirectory = homedir(),
  probe = defaultProbe,
  resolveElectron = defaultResolveElectron,
  runtimePathResolver = desktopRuntimePath,
  // false のとき tier 1（インストール済みデスクトップアプリ）を候補から外す。
  // gpu-export が使う: shell の --render は OSR ランタイムしか読まないため、GPU 用 main を tier 1 に渡せない（v0.1.25 で判明）。
  // 未指定（undefined）なら env AKARI_EXPORT_ALLOW_DESKTOP=0 で false、それ以外は従来どおり true。
  allowDesktop = undefined,
  // false のとき「インストール済みデスクトップアプリ」（/Applications 等の既定候補）だけを候補から外す。
  // env.AKARI_OSR_ELECTRON の明示指定は尊重する。resolveOsrLauncher（製品入口）が使う:
  // 未指定なら dev レイアウトで false に倒す。インストール済みアプリの --render は Theia の起動処理と競合して落ちる
  // （v0.1.26 実ビルドで実証・osr 契約 §11.5）。
  allowInstalledDesktop = undefined,
  repoRoot = undefined,
  readTextFile = undefined,
} = {}) {
  let skippedInstalledDesktop = false;
  let skippedInstalledDesktopForDevLayout = false;
  const desktopAllowed = allowDesktop === undefined ? env[EXPORT_ALLOW_DESKTOP_ENV] !== "0" : Boolean(allowDesktop);
  let installedDesktopAllowed = allowInstalledDesktop === undefined ? true : Boolean(allowInstalledDesktop);
  if (desktopAllowed
    && allowDesktop === undefined
    && allowInstalledDesktop === undefined
    && env[EXPORT_ALLOW_DESKTOP_ENV] !== "1"
    && await isDevRepositoryLayout({ repoRoot, readTextFile })) {
    installedDesktopAllowed = false;
    skippedInstalledDesktopForDevLayout = true;
  }
  for (const executable of desktopAllowed ? desktopCandidates({ env, platform, homeDirectory }) : []) {
    const explicit = executable === env.AKARI_OSR_ELECTRON;
    if (!installedDesktopAllowed && !explicit) { skippedInstalledDesktop = true; continue; }
    const runtime = runtimePathResolver(executable, platform);
    if (executable && await probe(executable, { kind: "desktop" })
      && (explicit || await probe(runtime, { kind: "desktop-runtime" }))) {
      return { tier: 1, kind: "desktop", executable, reason: env.AKARI_OSR_ELECTRON ? "environment override" : "installed desktop app" };
    }
  }
  let executable = null;
  try { executable = resolveElectron(); } catch {}
  if (executable && await probeElectronDist(executable, probe, platform)) {
    return { tier: 2, kind: "npm-electron", executable, reason: "package optionalDependency" };
  }
  let reason = "Electron unavailable";
  if (skippedInstalledDesktop) {
    reason += "; the installed desktop app is skipped because its --render entry crashes (osr contract §11.5)";
  }
  if (skippedInstalledDesktopForDevLayout) {
    reason += `; 開発リポジトリ配置のためインストール済みアプリは候補から外しています（${EXPORT_ALLOW_DESKTOP_ENV}=1 で許可、または AKARI_OSR_ELECTRON=<path> を指定）`;
  }
  return {
    tier: 3, executable: null,
    ...(skippedInstalledDesktop ? { skippedInstalledDesktop: true } : {}),
    reason,
  };
}

export function electronChildEnvironment(env = process.env) {
  const blocked = new Set(ELECTRON_CHILD_ENV_BLOCKLIST.map((name) => name.toUpperCase()));
  const child = {};
  for (const [name, value] of Object.entries(env)) {
    if (!blocked.has(name.toUpperCase())) child[name] = value;
  }
  return child;
}

export function describeElectronExit({ exit, code, signal, stderrTail, platform, args, gpuDllLoadFailed } = {}) {
  const label = exit === "gpu" ? "GPU Electron" : "OSR Electron";
  const hint = electronExitHint({ code, signal, stderrTail, platform, args, gpuDllLoadFailed });
  return `${label} が終了しました（終了コード: ${code ?? "null"}、シグナル: ${signal ?? "なし"}）${hint ? `: ${hint}` : ""}${stderrTail ? `\nElectron の標準エラー出力（末尾）:\n${stderrTail}` : ""}`;
}

// The GPU child reports loader NTSTATUS values; the parent Electron exit code alone is ambiguous.
function hasGpuDllLoadFailure(stderr, endOfStream = true) {
  const match = /GPU process exited unexpectedly: exit_code=-(?:1073741515|1073741790)(?=\s|$)/u.exec(stderr);
  // A chunk ending at the status code still needs a delimiter (or EOF) to rule out a longer number.
  return match !== null && (endOfStream || match.index + match[0].length < stderr.length);
}

function gpuSandboxDisabled(args) {
  return args.some((arg) => arg.split("=")[0] === "--disable-gpu-sandbox");
}

export function shouldRetryGpuSandbox({ platform, stderrTail = "", gpuDllLoadFailed = hasGpuDllLoadFailure(stderrTail), args = [] } = {}) {
  return platform === "win32"
    && gpuDllLoadFailed
    && !gpuSandboxDisabled(args);
}

function hasLinuxDisplayStartupFailure(stderr) {
  return /Missing X server or \$DISPLAY|Could not open the default X display|ANGLE Display::initialize error|The platform failed to initialize\.|Invalid ozone platform:|ozone_platform_[^\s:]+\.cc:[^\r\n]*(?:failed to (?:initialize|connect)|unable to (?:initialize|connect))|xvfb-run: error:/iu.test(stderr);
}

function hasLinuxGpuStartupFailure(stderr) {
  return /WebGL2 is unavailable|GPU process launch failed|Failed to launch GPU process|GPU process exited unexpectedly|GPU process isn't usable|Exiting GPU process due to errors during initialization/iu.test(stderr);
}

function linuxGpuStartupReason({ headless, displayStartupFailed, gpuStartupFailed, signal }) {
  if (headless && (displayStartupFailed || gpuStartupFailed)) return "linux-headless-gpu-startup-failed";
  if (signal) return "linux-gpu-startup-signal";
  return gpuStartupFailed ? "linux-gpu-startup-failed" : null;
}

function absoluteLinuxPathEntries(path = "/usr/bin:/bin") {
  return path.split(":").filter((directory) => posix.isAbsolute(directory));
}

export async function findXvfbRun(path, { accessFile = access, statFile = stat } = {}) {
  for (const directory of absoluteLinuxPathEntries(path)) {
    const candidate = posix.join(directory, "xvfb-run");
    try {
      await accessFile(candidate, constants.X_OK);
      if ((await statFile(candidate)).isFile()) return candidate;
    } catch { /* Keep searching PATH. */ }
  }
  return null;
}

function addChromiumSwitches(launcher, args, switches) {
  // tier 2 keeps its main script first; tier 1 puts switches before --akari-main.
  const index = launcher.tier === 2 ? 1 : 0;
  return [...args.slice(0, index), ...switches.filter((flag) => !args.includes(flag)), ...args.slice(index)];
}

function withLinuxDisplayHint(error) {
  error.message += `\n${LINUX_DISPLAY_HINT}`;
  return error;
}

function electronExitHint({ code, signal, stderrTail = "", platform, args = [], gpuDllLoadFailed = hasGpuDllLoadFailure(stderrTail) }) {
  if (platform === "win32" && gpuDllLoadFailed) return gpuSandboxDisabled(args) ? GPU_UNSANDBOXED_DLL_HINT : GPU_SANDBOX_DLL_HINT;
  return platform === "darwin" && (signal === "SIGABRT" || code === 134) ? GUI_SESSION_HINT : null;
}

function defaultGuiSessionProbe() {
  const result = spawnSync("/bin/launchctl", ["managername"], {
    encoding: "utf8", timeout: 35, maxBuffer: 256, windowsHide: true,
  });
  return result.status === 0 && !result.error ? result.stdout.trim() : null;
}

export async function launchElectronExport(launcher, options, {
  spawnImpl = spawn,
  argumentBuilder = buildElectronArguments,
  env = process.env,
  // Windows のアプリ別 GPU 設定の一時上書き（gpu-preference.mjs・osr 契約 §11.7）。テストは registry / sidecar を注入する。
  platform = process.platform,
  getEffectiveUid = process.geteuid,
  findXvfbRun: findXvfbRunImpl = findXvfbRun,
  listDescendantPids = listXvfbDescendantPids,
  killProcess = process.kill,
  guiSession = { probe: defaultGuiSessionProbe },
  registry = undefined,
  sidecar = undefined,
  executableExists = undefined,
  stderr = undefined,
  temporaryDirectory = tmpdir,
  exitGraceMs = undefined,
} = {}) {
  if (launcher.tier === 3) {
    throw new Error(`osr-export error: Electron launcher unavailable: ${launcher.reason ?? "Electron unavailable"}`);
  }
  if (platform === "darwin" && env.AKARI_EXPORT_SKIP_GUI_SESSION_CHECK !== "1") {
    let manager = null;
    try { manager = guiSession.probe(); } catch { /* 判定できない場合は従来どおり起動する。 */ }
    if (NON_AQUA_MANAGERS.has(String(manager).trim())) {
      const error = new Error(`osr-export error: ${GUI_SESSION_HINT}`);
      error.electronExit = { exit: options.exit, code: null, signal: null, hint: GUI_SESSION_HINT };
      throw error;
    }
  }
  const temporaryUserData = options.userDataDir == null
    ? await mkdtemp(join(temporaryDirectory(), "akari-osr-")) : null;
  const launchOptions = { ...options, userDataDir: temporaryUserData ?? options.userDataDir };
  try {
    const warn = (message) => {
      const line = `osr-export warning: ${message}\n`;
      try {
        if (stderr?.write) stderr.write(line);
        else if (options.onStderr) options.onStderr(line);
        else process.stderr.write(line);
      } catch { /* 警告の出力失敗で書き出し結果を変えない。 */ }
    };
    const displayMode = resolveLinuxDisplayMode({ platform, env });
    const headless = displayMode === "headless";
    const gpuExit = options.exit === "gpu";
    const linuxSwitches = headless ? [LINUX_HEADLESS_SWITCH, ...SOFT_CHROMIUM_SWITCHES] : [];
    // GPU keeps its encoder policy. OSR also uses the child runtime's soft profile.
    if (headless && !gpuExit) launchOptions.soft = true;
    if (platform === "linux" && getEffectiveUid?.() === 0) {
      linuxSwitches.push("--no-sandbox");
      warn("Linux で root として実行しているため、Electron を --no-sandbox 付きで起動します");
    }
    const baseArgs = argumentBuilder(launcher, launchOptions);
    const args = linuxSwitches.length ? addChromiumSwitches(launcher, baseArgs, linuxSwitches) : baseArgs;
    const effectiveExitGraceMs = resolveExitGraceMs(exitGraceMs === undefined ? env.AKARI_EXPORT_EXIT_GRACE_MS : exitGraceMs);
    let progressLines = 0;
    let pendingStdout = "";
    let frameProcessingStarted = false;
    const onStdout = (text, reportExit) => {
      pendingStdout += text;
      const lines = pendingStdout.split(/\r?\n/);
      pendingStdout = lines.pop() ?? "";
      progressLines += lines.filter((line) => line.startsWith("PROGRESS frame=")).length;
      frameProcessingStarted ||= lines.includes(LINUX_FRAME_START);
      for (const line of lines) {
        const match = /^PROGRESS exit code=(\d+)$/.exec(line);
        if (match) reportExit(Number(match[1]));
      }
      options.onStdout?.(text);
    };
    const warnOnExitTimeout = (reportedCode, stopResult = "停止しました") => {
      const seconds = effectiveExitGraceMs / 1_000;
      const result = reportedCode === 0
        ? "書き出しは完了しましたが"
        : `書き出しは失敗を報告しましたが（終了コード ${reportedCode}）`;
      warn(`${result}、Electron が ${seconds} 秒たっても終了しないため${stopResult}`);
    };
    let gpuSandbox = null;
    const run = (launchArgs, xvfbRun = null) => {
      progressLines = 0;
      pendingStdout = "";
      frameProcessingStarted = false;
      const childEnv = electronChildEnvironment(env);
      if (xvfbRun) {
        childEnv.PATH = absoluteLinuxPathEntries(env.PATH).join(":");
        // Electron の親が xvfb-run になるので、素材参照表を書いた CLI の PID を伝える。
        childEnv.AKARI_RENDER_MEDIA_REFERENCES_PID = String(process.pid);
      }
      return spawnAndWait(xvfbRun ?? launcher.executable, launchArgs, {
        spawnImpl, env: childEnv,
        onStdout, onStderr: options.onStderr, exit: options.exit, platform,
        stopXvfb: xvfbRun ? (child) => stopXvfbTree(child, listDescendantPids, killProcess) : null,
        detectLinuxDisplayFailure: displayMode !== "none",
        linuxGpu: platform === "linux" && gpuExit, headless,
        // 古いランタイムは処理開始を報告しないため、処理済みフレームの報告も検査する。
        hasStartedFrames: () => frameProcessingStarted || progressLines > 0
          || pendingStdout === LINUX_FRAME_START || pendingStdout.startsWith("PROGRESS frame="),
        exitGraceMs: effectiveExitGraceMs,
        warnOnExitTimeout,
      });
    };
    const runWithXvfb = async (xvfbRun, firstError = null) => {
      try {
        await run(["-a", launcher.executable, ...args.filter((arg) => arg !== LINUX_HEADLESS_SWITCH)], xvfbRun);
      } catch (error) {
        if (firstError && error.cause) {
          firstError.message += `\nxvfb-run: ${error.cause.message}`;
          throw withLinuxDisplayHint(firstError);
        }
        if (error.electronExit?.displayStartupFailed || error.cause) {
          throw withLinuxDisplayHint(error);
        }
        throw error;
      }
    };
    // Keep both attempts inside one GPU preference override and one temporary userData lifetime.
    const { gpuPreference } = await withGpuPreference(
      launcher,
      options,
      async () => {
        if (displayMode === "xvfb") {
          const xvfbRun = await findXvfbRunImpl(env.PATH);
          if (!xvfbRun) throw withLinuxDisplayHint(new Error("xvfb-run was not found in PATH"));
          await runWithXvfb(xvfbRun);
          return;
        }
        try {
          await run(args);
        } catch (error) {
          if (headless && !error.cause && error.electronExit?.displayStartupFailed) {
            const xvfbRun = env[LINUX_DISPLAY_ENV] === "headless" ? null : await findXvfbRunImpl(env.PATH);
            if (!xvfbRun) throw withLinuxDisplayHint(error);
            warn("画面なしでの Electron の起動に失敗したため、xvfb-run -a で再試行します");
            await runWithXvfb(xvfbRun, error);
            return;
          }
          if (error.cause || !shouldRetryGpuSandbox({ platform, gpuDllLoadFailed: error.electronExit?.gpuDllLoadFailed, args })) throw error;
          gpuSandbox = { disabled: true, reason: "dll-load-failed" };
          warn("GPU プロセスがサンドボックス内でシステム DLL を読み込めなかったため、GPU サンドボックスを外して再試行しました");
          const retryArgs = addChromiumSwitches(launcher, args, ["--disable-gpu-sandbox"]);
          try { await run(retryArgs); }
          catch (retryError) {
            const { code, signal, stderrTail } = error.electronExit;
            retryError.gpuSandbox = { ...gpuSandbox, firstAttempt: { code, signal, stderrTail } };
            retryError.message += "\nGPU サンドボックスを外した再試行も失敗しました";
            throw retryError;
          }
        }
      },
      { env, platform, registry, sidecar, executableExists, stderr },
    );
    if (pendingStdout.startsWith("PROGRESS frame=")) progressLines += 1;
    const output = await stat(options.out).catch(() => null);
    const outputMissing = !output || (output.isDirectory()
      ? (await readdir(options.out).catch(() => [])).length === 0
      : output.size === 0);
    if (outputMissing) {
      const error = new Error(`osr-export error: OSR Electron は exit 0 で終了しましたが出力がありません（PROGRESS 行 ${progressLines}）。起動中の AKARI Video デスクトップアプリの単一インスタンスロックに弾かれた可能性があります（--user-data-dir の伝播を確認）: ${options.out}`);
      error.gpuPreference = gpuPreference;
      throw error;
    }
    return { launcher, gpuPreference, ...(headless && !gpuExit ? { soft: true } : {}), ...(gpuSandbox ? { gpuSandbox } : {}) };
  } finally {
    if (temporaryUserData) {
      await rm(temporaryUserData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
        .catch((error) => {
          const line = `osr-export warning: Electron の一時 userData を削除できませんでした: ${temporaryUserData}: ${error?.message ?? error}\n`;
          try {
            if (stderr?.write) stderr.write(line);
            else if (options.onStderr) options.onStderr(line);
            else process.stderr.write(line);
          } catch { /* Cleanup diagnostics must never replace the launch result. */ }
        });
    }
  }
}

export function buildElectronArguments(launcher, options) {
  // Direct callers retain the historical output-adjacent default; launchElectronExport supplies
  // a short per-launch directory before calling this synchronous builder.
  const userDataDir = options.userDataDir ?? join(dirname(options.out), "electron-user-data");
  const chromiumSwitches = [
    CHROMIUM_SWITCHES[0],
    `--user-data-dir=${userDataDir}`,
    ...CHROMIUM_SWITCHES.slice(1),
    ...(options.soft ? SOFT_CHROMIUM_SWITCHES : []),
  ];
  const common = [
    "--render", options.projectRoot, "--out", options.out,
    "--fps", String(options.fps), "--width", String(options.width), "--height", String(options.height),
    "--quality", options.quality ?? "high", "--encoder", options.encoder ?? "auto",
    "--verify", options.verify ?? "stamp",
    "--duration", String(options.duration), "--frames", String(options.frames),
    "--queue-depth", String(options.queueDepth ?? 3),
    ...(options.dumpFrames?.length > 0 ? ["--dump-frames", options.dumpFrames.join(",")] : []),
    ...(options.soft ? ["--soft"] : []),
    ...(options.extraArgs ?? []),
  ];
  const tierOneMain = launcher.tier === 1 && options.mainScript
    ? ["--akari-main", packageRelativeMain(options.mainScript)]
    : [];
  const args = launcher.tier === 2
    ? [options.mainScript ?? join(PACKAGE_ROOT, "src", "electron-main.mjs"), ...chromiumSwitches, ...common]
    : [...chromiumSwitches, ...tierOneMain, ...common];
  return args;
}

function packageRelativeMain(mainScript) {
  const portable = mainScript.replaceAll("\\", "/");
  const match = portable.match(/(?:^|\/)(packages\/.*)$/);
  if (!match) {
    throw new Error(`OSR launcher: mainScript must live under packages/ (got ${mainScript})`);
  }
  return match[1];
}

export function desktopCandidates({ env, platform, homeDirectory }) {
  const candidates = [env.AKARI_OSR_ELECTRON];
  if (platform === "darwin") {
    candidates.push("/Applications/AKARI Video.app/Contents/MacOS/AKARI Video", join(homeDirectory, "Applications", "AKARI Video.app", "Contents", "MacOS", "AKARI Video"));
  } else if (platform === "win32") {
    // electron-builder NSIS per-user 既定 = sanitize-filename(`apps/shell/package.json` の `name`)。
    candidates.push(
      env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs", "@akari-videoshell", "AKARI Video.exe"),
      env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs", "AKARI Video", "AKARI Video.exe"),
    );
  } else {
    candidates.push("/opt/AKARI Video/akari-video", join(homeDirectory, ".local", "bin", "akari-video"));
  }
  return candidates.filter(Boolean);
}

export function desktopRuntimePath(executable, platform) {
  if (platform === "darwin") {
    return resolve(dirname(executable), "../Resources/packages/osr-export/src/electron-main.mjs");
  }
  return resolve(dirname(executable), "resources/packages/osr-export/src/electron-main.mjs");
}

async function probeElectronDist(executable, probe, platform) {
  const dist = platform === "darwin"
    ? resolve(executable, "../../../../")
    : dirname(executable);
  const required = ["LICENSE", "LICENSES.chromium.html", "version"];
  if (platform === "darwin") required.push("Electron.app");
  else required.push(platform === "win32" ? "electron.exe" : "electron");
  for (const entry of required) {
    if (!(await probe(join(dist, entry), { kind: "dist-entry" }))) return false;
  }
  return probe(executable, { kind: "npm-electron" });
}

async function detectDevRepositoryLayout(repoRoot, readTextFile) {
  try {
    const source = await readTextFile(join(repoRoot, "package.json"));
    const manifest = JSON.parse(String(source).replace(/^\uFEFF/u, ""));
    return Array.isArray(manifest?.workspaces);
  } catch {
    return false;
  }
}

function defaultReadTextFile(path) {
  return readFile(path, "utf8");
}

function defaultResolveElectron() {
  return packageRequire("electron");
}

async function defaultProbe(path) {
  return existsSync(path);
}

// 完了報告を受けてからの猶予は既定で 10 秒。AKARI_EXPORT_EXIT_GRACE_MS で上書きできるが、
// 長い書き出しを誤って止めないよう、正の整数のミリ秒以外は既定値に戻す。
export function resolveExitGraceMs(value) {
  if (!/^[1-9]\d*$/.test(String(value))) return 10_000;
  const milliseconds = Number(value);
  return Number.isSafeInteger(milliseconds) ? milliseconds : 10_000;
}

function listXvfbDescendantPids(wrapperPid) {
  const ps = existsSync("/bin/ps") ? "/bin/ps" : "/usr/bin/ps";
  const result = spawnSync(ps, ["-e", "-o", "pid=", "-o", "ppid="], {
    encoding: "utf8", env: { LC_ALL: "C" }, timeout: 1_000, killSignal: "SIGKILL",
  });
  if (result.error || result.status !== 0) throw result.error ?? new Error("ps failed");

  const childrenByParent = new Map();
  for (const [, pidText, parentText] of result.stdout.matchAll(/^\s*([1-9]\d*)\s+(\d+)\s*$/gm)) {
    const pid = Number(pidText);
    const parent = Number(parentText);
    const children = childrenByParent.get(parent) ?? [];
    children.push(pid);
    childrenByParent.set(parent, children);
  }
  if (!childrenByParent.get(process.pid)?.includes(wrapperPid)) throw new Error("xvfb-run is no longer a child process");

  const descendants = [...(childrenByParent.get(wrapperPid) ?? [])];
  for (const pid of descendants) {
    descendants.push(...(childrenByParent.get(pid) ?? []));
  }
  return descendants.reverse();
}

function stopXvfbTree(child, listDescendantPids, killProcess) {
  // 中止シグナルが届くよう、xvfb-run は親と同じグループに残す。
  // 終了猶予切れではこの書き出しの子孫だけを深い順に止め、最後に xvfb-run を止める。
  let descendantsStopped = true;
  try {
    for (const pid of listDescendantPids(child.pid)) {
      try { if (killProcess(pid, "SIGKILL") === false) descendantsStopped = false; }
      catch (error) { if (error?.code !== "ESRCH") descendantsStopped = false; }
    }
  } catch { descendantsStopped = false; }

  let wrapperStopped;
  try { wrapperStopped = child.kill("SIGKILL"); }
  catch (error) { wrapperStopped = error?.code === "ESRCH"; }

  // 停止要求が失敗してパイプが開いたままでも、報告済みの終了結果を返す。
  child.stdout?.destroy();
  child.stderr?.destroy();
  child.unref?.();

  if (descendantsStopped && wrapperStopped) return "停止しました";
  if (descendantsStopped) return "xvfb-run 本体への停止要求に失敗しました";
  if (wrapperStopped) return "xvfb-run の子孫への停止要求に失敗しました。xvfb-run 本体には停止を要求しました";
  return "xvfb-run の子孫と本体への停止要求に失敗しました";
}

function spawnAndWait(command, args, {
  spawnImpl, env, onStdout, onStderr, exit, platform, stopXvfb,
  detectLinuxDisplayFailure, linuxGpu, headless, hasStartedFrames, exitGraceMs, warnOnExitTimeout,
}) {
  return new Promise((resolvePromise, rejectPromise) => {
    let stderrTail = Buffer.alloc(0);
    let gpuDetectionTail = "";
    let gpuDllLoadFailed = false;
    let displayDetectionTail = "";
    let displayStartupFailed = false;
    let linuxGpuStartupFailed = false;
    let exitTimer = null;
    let reportedCode = null;
    let settled = false;
    let timedOut = false;
    const finish = (code, signal, cause) => {
      if (settled) return;
      settled = true;
      if (exitTimer !== null) clearTimeout(exitTimer);
      if (code === 0 && !cause) resolvePromise();
      else rejectPromise(failure(code, signal, cause));
    };
    const failure = (code, signal, cause) => {
      const tail = stderrTail.toString("utf8");
      if (platform === "win32") gpuDllLoadFailed ||= hasGpuDllLoadFailure(gpuDetectionTail);
      const message = describeElectronExit({ exit, code, signal, stderrTail: tail, platform, args, gpuDllLoadFailed });
      const error = new Error(cause ? `${message}\nElectron の起動エラー: ${cause.message}` : message);
      error.electronExit = { exit, code, signal, hint: electronExitHint({ code, signal, stderrTail: tail, platform, args, gpuDllLoadFailed }) };
      if (platform === "win32") Object.assign(error.electronExit, { stderrTail: tail, gpuDllLoadFailed });
      if (linuxGpu && headless) error.electronExit.linuxHeadless = true;
      if (!cause && !hasStartedFrames()) {
        if (displayStartupFailed) error.electronExit.displayStartupFailed = true;
        if (linuxGpu) {
          const reason = linuxGpuStartupReason({ headless, displayStartupFailed, gpuStartupFailed: linuxGpuStartupFailed, signal });
          if (reason) error.electronExit.linuxGpuStartupReason = reason;
        }
      }
      if (cause) error.cause = cause;
      return error;
    };
    let child;
    try {
      child = spawnImpl(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) { finish(null, null, error); return; }
    // 子は結果を報告したあとも Chromium の終了処理で待つことがあり、親も close を待つので、
    // ユーザーには「mp4 はできているのに書き出しが終わらない」状態に見える。
    // PROGRESS exit code=<n> の行が来てからだけ猶予を始める。報告がなければ上限を設けず、
    // 長い書き出しを途中で止めない。猶予切れでは子を止め、止めた子の close は待たず、
    // 報告された code で確定する。0 は成功、0 以外は従来と同じ終了エラーを返す。
    const reportExit = (code) => {
      if (settled || reportedCode !== null) return;
      reportedCode = code;
      exitTimer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        if (stopXvfb) {
          warnOnExitTimeout(reportedCode, stopXvfb(child));
        } else {
          try {
            if (platform === "win32") child.kill();
            else child.kill("SIGKILL");
          } catch { /* 停止要求の例外で、子が報告した書き出し結果を変えない。 */ }
          warnOnExitTimeout(reportedCode);
        }
        finish(reportedCode, null);
      }, exitGraceMs);
    };
    child.stdout?.on("data", (chunk) => { onStdout?.(chunk.toString(), reportExit); });
    child.stderr?.on("data", (chunk) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stderrTail = Buffer.concat([stderrTail, bytes]).subarray(-4096);
      if (platform === "win32" && !gpuDllLoadFailed) {
        const text = gpuDetectionTail + bytes.toString("utf8");
        gpuDllLoadFailed = hasGpuDllLoadFailure(text, false);
        // Only the ASCII signature can span chunks; keep bounded overlap independently of the display tail.
        gpuDetectionTail = text.slice(-128);
      }
      if ((detectLinuxDisplayFailure && !displayStartupFailed) || (linuxGpu && !linuxGpuStartupFailed)) {
        const text = displayDetectionTail + bytes.toString("utf8");
        if (detectLinuxDisplayFailure) displayStartupFailed ||= hasLinuxDisplayStartupFailure(text);
        if (linuxGpu) linuxGpuStartupFailed ||= hasLinuxGpuStartupFailure(text);
        // stderrTail から消えた起動エラーも再試行の判定に使う。
        displayDetectionTail = text.slice(-256);
      }
      onStderr?.(chunk.toString());
    });
    child.once("error", (error) => { if (!timedOut) finish(null, null, error); });
    child.once("close", (code, signal) => { if (!timedOut) finish(code, signal); });
  });
}
