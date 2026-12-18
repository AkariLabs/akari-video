import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { constants as fsConstants, existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import * as runner from "../src/runner.mjs";

import {
  buildElectronArguments,
  appendExportDisabledFeatures,
  desktopCandidates,
  describeElectronExit,
  ELECTRON_CHILD_ENV_BLOCKLIST,
  electronChildEnvironment,
  isDevRepositoryLayout,
  launchElectronExport,
  resolveElectronLauncher,
  resolveExitGraceMs,
} from "../src/runner.mjs";

function spawnMock({ code = 0, signal = null, stdout = [], stderr = [], beforeClose, calls } = {}) {
  return (command, args, options) => {
    calls?.push({ command, args, options });
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    setImmediate(async () => {
      try {
        for (const chunk of stdout) child.stdout.write(chunk);
        for (const chunk of stderr) child.stderr.write(chunk);
        child.stdout.end();
        child.stderr.end();
        await beforeClose?.();
        child.emit("close", code, signal);
      } catch (error) {
        child.emit("error", error);
      }
    });
    return child;
  };
}

function exportOptions(out) {
  return {
    projectRoot: "/project",
    out,
    fps: 30,
    width: 1920,
    height: 1080,
    duration: 1,
    frames: 30,
  };
}

function lingeringSpawn({ chunks = [], chunkGapMs = 0, beforeOutput, closeAfterMs = null, closeCode = 0, killError = null, state }) {
  return (_command, args) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    state.args = args;
    child.kill = (signal) => {
      state.kills.push(signal);
      if (killError) throw killError;
      child.emit("close", null, signal ?? "SIGTERM");
      return true;
    };
    setImmediate(async () => {
      try {
        await beforeOutput?.(args);
        for (const [index, chunk] of chunks.entries()) {
          child.stdout.write(chunk);
          if (index < chunks.length - 1 && chunkGapMs > 0) await new Promise((resolve) => setTimeout(resolve, chunkGapMs));
        }
        if (closeAfterMs !== null) setTimeout(() => child.emit("close", closeCode, null), closeAfterMs);
      } catch (error) { child.emit("error", error); }
    });
    return child;
  };
}

const DEV_REPOSITORY = Object.freeze({
  repoRoot: "/repo",
  readTextFile: async () => JSON.stringify({ workspaces: ["packages/*"] }),
});
const PACKAGED_LAYOUT = Object.freeze({
  repoRoot: "/resources",
  readTextFile: async () => JSON.stringify({ name: "packaged-resources" }),
});

test("isDevRepositoryLayout は workspaces 配列だけを dev レイアウトと判定する", async (t) => {
  await t.test("workspaces 配列あり", async () => {
    let readPath = null;
    assert.equal(await isDevRepositoryLayout({
      repoRoot: "/repo",
      readTextFile: async (path) => {
        readPath = path;
        return JSON.stringify({ workspaces: ["packages/*"] });
      },
    }), true);
    assert.equal(readPath, join("/repo", "package.json"));
  });
  for (const [name, readTextFile] of [
    ["package.json 不在", async () => { throw Object.assign(new Error("missing"), { code: "ENOENT" }); }],
    ["壊れた JSON", async () => "{ broken"],
    ["workspaces なし", async () => JSON.stringify({ name: "packaged-resources" })],
    ["workspaces が配列ではない", async () => JSON.stringify({ workspaces: { packages: ["packages/*"] } })],
  ]) {
    await t.test(name, async () => {
      assert.equal(await isDevRepositoryLayout({ repoRoot: "/repo", readTextFile }), false);
    });
  }
});

test("isDevRepositoryLayout は注入時に結果をメモ化しない", async () => {
  let reads = 0;
  const options = {
    repoRoot: "/repo",
    readTextFile: async () => {
      reads += 1;
      return JSON.stringify({ workspaces: ["packages/*"] });
    },
  };
  assert.equal(await isDevRepositoryLayout(options), true);
  assert.equal(await isDevRepositoryLayout(options), true);
  assert.equal(reads, 2);
});

test("dev レイアウトは installed desktop を外して npm electron を選ぶ", async () => {
  const result = await resolveElectronLauncher({
    ...DEV_REPOSITORY,
    env: {}, platform: "linux", homeDirectory: "/home/test",
    probe: async () => true, resolveElectron: () => "/npm/electron",
  });
  assert.equal(result.tier, 2);
  assert.equal(result.kind, "npm-electron");
});

test("dev レイアウトでも AKARI_OSR_ELECTRON の明示指定は候補に残る", async () => {
  const result = await resolveElectronLauncher({
    ...DEV_REPOSITORY,
    env: { AKARI_OSR_ELECTRON: "/desktop" }, platform: "linux", homeDirectory: "/home/test",
    probe: async (path) => path === "/desktop", resolveElectron: () => null,
  });
  assert.equal(result.tier, 1);
  assert.equal(result.reason, "environment override");
});

test("dev レイアウトで Electron が無ければ tier 3 の理由に脱出口を示す", async () => {
  const result = await resolveElectronLauncher({
    ...DEV_REPOSITORY,
    env: {}, platform: "linux", homeDirectory: "/home/test",
    probe: async () => true, resolveElectron: () => null,
  });
  assert.equal(result.tier, 3);
  assert.equal(result.skippedInstalledDesktop, true);
  assert.match(result.reason, /開発リポジトリ配置/u);
  assert.match(result.reason, /AKARI_EXPORT_ALLOW_DESKTOP=1/u);
  assert.match(result.reason, /AKARI_OSR_ELECTRON=<path>/u);
});

test("AKARI_EXPORT_ALLOW_DESKTOP=1 は dev レイアウトでも tier 1 を許可する", async () => {
  const result = await resolveElectronLauncher({
    ...DEV_REPOSITORY,
    env: { AKARI_EXPORT_ALLOW_DESKTOP: "1" }, platform: "linux", homeDirectory: "/home/test",
    probe: async () => true, resolveElectron: () => null,
  });
  assert.equal(result.tier, 1);
  assert.equal(result.reason, "installed desktop app");
});

test("非 dev レイアウトは env 未設定でも従来どおり tier 1 を許可する", async () => {
  const result = await resolveElectronLauncher({
    ...PACKAGED_LAYOUT,
    env: {}, platform: "linux", homeDirectory: "/home/test",
    probe: async () => true, resolveElectron: () => null,
  });
  assert.equal(result.tier, 1);
});

test("明示 allowInstalledDesktop:true と allowDesktop:true は dev 自動判定より優先される", async () => {
  for (const explicit of [{ allowInstalledDesktop: true }, { allowDesktop: true }]) {
    const result = await resolveElectronLauncher({
      ...DEV_REPOSITORY,
      ...explicit,
      env: {}, platform: "linux", homeDirectory: "/home/test",
      probe: async () => true, resolveElectron: () => null,
    });
    assert.equal(result.tier, 1);
  }
});

test("AKARI_EXPORT_ALLOW_DESKTOP=0 は dev 判定より先に desktop 全体を外す", async () => {
  let reads = 0;
  const result = await resolveElectronLauncher({
    repoRoot: "/repo", readTextFile: async () => { reads += 1; return JSON.stringify({ workspaces: ["packages/*"] }); },
    env: { AKARI_OSR_ELECTRON: "/desktop", AKARI_EXPORT_ALLOW_DESKTOP: "0" },
    platform: "linux", homeDirectory: "/home/test",
    probe: async () => true, resolveElectron: () => null,
  });
  assert.equal(result.tier, 3);
  assert.equal(result.reason, "Electron unavailable");
  assert.equal(reads, 0);
});

test("器は desktop を npm electron より優先する", async () => {
  const result = await resolveElectronLauncher({
    env: { AKARI_OSR_ELECTRON: "/desktop" }, platform: "linux", homeDirectory: "/home/test",
    probe: async (path) => path === "/desktop", resolveElectron: () => "/npm/electron",
  });
  assert.equal(result.tier, 1);
});

test("allowInstalledDesktop:false はインストール済みアプリ候補を飛ばし、tier 3 に理由を残す", async () => {
  const result = await resolveElectronLauncher({
    allowInstalledDesktop: false,
    env: {}, platform: "darwin", homeDirectory: "/opt/akari-test",
    probe: async () => true, resolveElectron: () => null,
  });
  assert.equal(result.tier, 3);
  assert.equal(result.skippedInstalledDesktop, true);
  assert.match(result.reason, /installed desktop app is skipped/);
  assert.equal(Object.hasOwn(result, "warning"), false);
});

test("allowInstalledDesktop:false でも AKARI_OSR_ELECTRON の明示指定は tier 1 になる", async () => {
  const result = await resolveElectronLauncher({
    allowInstalledDesktop: false,
    env: { AKARI_OSR_ELECTRON: "/desktop" }, platform: "darwin", homeDirectory: "/opt/akari-test",
    probe: async (path) => path === "/desktop", resolveElectron: () => null,
  });
  assert.equal(result.tier, 1);
  assert.equal(result.reason, "environment override");
});

test("器は健全な npm electron dist を tier 2 にする", async () => {
  const required = new Set(["/npm/LICENSE", "/npm/LICENSES.chromium.html", "/npm/version", "/npm/electron"]);
  const result = await resolveElectronLauncher({
    env: {}, platform: "linux", homeDirectory: "/home/test",
    probe: async (path) => required.has(path), resolveElectron: () => "/npm/electron",
  });
  assert.equal(result.tier, 2);
});

test("dist 4 エントリの欠損は理由付き tier 3 になる", async () => {
  const result = await resolveElectronLauncher({
    ...PACKAGED_LAYOUT,
    env: {}, platform: "linux", homeDirectory: "/home/test",
    probe: async (path) => path !== "/npm/version" && path.startsWith("/npm/"), resolveElectron: () => "/npm/electron",
  });
  assert.equal(result.tier, 3);
  assert.equal(result.reason, "Electron unavailable");
});

test("tier 2 は script を argv[1] に保ち Chromium スイッチを後置する", () => {
  const args = buildElectronArguments({ tier: 2 }, {
    projectRoot: "/project", out: "/out.mp4", fps: 30, width: 1920, height: 1080,
    duration: 1, frames: 30, soft: true, queueDepth: 2, dumpFrames: [0, 29],
  });
  assert.match(args[0], /electron-main\.mjs$/);
  assert.equal(args[1], "--force-device-scale-factor=1");
  assert.ok(args.includes("--disable-gpu"));
  assert.ok(args.includes("--dump-frames"));
});

test("tier 1 も実プロセス引数へ Chromium スイッチを渡す", () => {
  const args = buildElectronArguments({ tier: 1 }, {
    projectRoot: "/project", out: "/out.mp4", fps: 30, width: 1920, height: 1080,
    duration: 1, frames: 30,
  });
  assert.equal(args[0], "--force-device-scale-factor=1");
  assert.ok(args.indexOf("--force-color-profile=srgb") < args.indexOf("--render"));
});

test("tier 1 は短い一時 user data を --render より前へ渡す", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-runner-"));
  try {
    const options = exportOptions(join(root, "video.mp4"));
    const calls = [];
    await launchElectronExport({ tier: 1, executable: "/electron" }, options, {
      spawnImpl: spawnMock({ calls, beforeClose: () => writeFile(options.out, "video") }),
    });
    const args = calls[0].args;
    const userData = args.filter((arg) => arg.startsWith("--user-data-dir="));
    assert.equal(userData.length, 1);
    assert.equal(dirname(userData[0].slice("--user-data-dir=".length)), tmpdir());
    assert.match(userData[0], /akari-osr-/);
    assert.ok(args.indexOf("--force-device-scale-factor=1") < args.indexOf(userData[0]));
    assert.ok(args.indexOf(userData[0]) < args.indexOf("--render"));
    assert.ok(!args.includes(`--user-data-dir=${join(dirname(options.out), "electron-user-data")}`));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("tier 2 は script を先頭に保って短い一時 user data を渡す", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-runner-"));
  try {
    const options = exportOptions(join(root, "video.mp4"));
    const calls = [];
    await launchElectronExport({ tier: 2, executable: "/electron" }, options, {
      spawnImpl: spawnMock({ calls, beforeClose: () => writeFile(options.out, "video") }),
    });
    const args = calls[0].args;
    assert.match(args[0], /electron-main\.mjs$/);
    const userData = args.filter((arg) => arg.startsWith("--user-data-dir="));
    assert.equal(userData.length, 1);
    assert.equal(dirname(userData[0].slice("--user-data-dir=".length)), tmpdir());
    assert.match(userData[0], /akari-osr-/);
    assert.ok(args.indexOf(userData[0]) < args.indexOf("--render"));
    assert.ok(!args.includes(`--user-data-dir=${join(dirname(options.out), "electron-user-data")}`));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("tier 1 は GPU main を --akari-main の POSIX 相対パスとして --render より前へ渡す", () => {
  const args = buildElectronArguments({ tier: 1 }, {
    ...exportOptions("/out.mp4"),
    mainScript: "/x/packages/gpu-export/src/electron-main.mjs",
  });
  const optionIndex = args.indexOf("--akari-main");
  assert.ok(optionIndex >= 0);
  assert.equal(args[optionIndex + 1], "packages/gpu-export/src/electron-main.mjs");
  assert.ok(optionIndex < args.indexOf("--render"));
});

test("tier 1 は mainScript 未指定なら --akari-main を付けない", () => {
  const args = buildElectronArguments({ tier: 1 }, exportOptions("/out.mp4"));
  assert.equal(args.includes("--akari-main"), false);
});

test("tier 2 は明示 mainScript を argv[1] に保ち --akari-main を付けない", () => {
  const mainScript = "/x/packages/gpu-export/src/electron-main.mjs";
  const args = buildElectronArguments({ tier: 2 }, {
    ...exportOptions("/out.mp4"),
    mainScript,
  });
  assert.equal(args[0], mainScript);
  assert.equal(args.includes("--akari-main"), false);
});

test("tier 1 は packages 配下でない mainScript を拒否する", () => {
  assert.throws(
    () => buildElectronArguments({ tier: 1 }, {
      ...exportOptions("/out.mp4"),
      mainScript: "/x/runtime/electron-main.mjs",
    }),
    /OSR launcher: mainScript must live under packages\/ \(got \/x\/runtime\/electron-main\.mjs\)/,
  );
});

test("明示した user data ディレクトリは run 配下の既定より優先される", () => {
  const options = { ...exportOptions(join("render-tmp", "run-3", "video.mp4")), userDataDir: join("custom", "profile") };
  const args = buildElectronArguments({ tier: 1 }, options);
  assert.ok(args.includes(`--user-data-dir=${options.userDataDir}`));
  assert.ok(!args.includes(`--user-data-dir=${join(dirname(options.out), "electron-user-data")}`));
});

test("一時 userData は成功・無出力失敗・spawn reject の後に消え、run ごとに一意", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-runner-"));
  const seen = [];
  try {
    for (const [index, kind] of ["success", "empty", "reject", "success"].entries()) {
      const out = join(root, `video-${index}.mp4`);
      const calls = [];
      const options = exportOptions(out);
      const launch = launchElectronExport({ tier: 1, executable: "/electron" }, options, {
        spawnImpl: spawnMock({
          calls,
          beforeClose: () => kind === "reject" ? Promise.reject(new Error("spawn rejected"))
            : kind === "success" ? writeFile(out, "video") : undefined,
        }),
      });
      if (kind === "success") await launch;
      else await assert.rejects(launch);
      const userData = calls[0].args.find((arg) => arg.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
      seen.push(userData);
      assert.equal(existsSync(userData), false);
    }
    assert.equal(new Set(seen).size, seen.length);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("明示 userDataDir は作らず消さない", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-runner-"));
  try {
    const out = join(root, "video.mp4");
    const userDataDir = join(root, "custom-profile");
    await mkdir(userDataDir);
    const calls = [];
    await launchElectronExport({ tier: 1, executable: "/electron" }, { ...exportOptions(out), userDataDir }, {
      temporaryDirectory: () => { throw new Error("must not create temp userData"); },
      spawnImpl: spawnMock({ calls, beforeClose: () => writeFile(out, "video") }),
    });
    assert.ok(calls[0].args.includes(`--user-data-dir=${userDataDir}`));
    assert.equal(existsSync(userDataDir), true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("exit 0 でも出力が無ければ単一インスタンスロックの可能性を報告する", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-runner-"));
  try {
    const out = join(root, "video.mp4");
    await assert.rejects(
      launchElectronExport({ tier: 1, executable: "/electron" }, exportOptions(out), { spawnImpl: spawnMock() }),
      (error) => {
        assert.match(error.message, /単一インスタンスロック/);
        assert.match(error.message, /PROGRESS 行 0/);
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("exit 0 で空の出力なら分割された PROGRESS 行数を含めて失敗する", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-runner-"));
  try {
    const out = join(root, "video.mp4");
    await assert.rejects(
      launchElectronExport({ tier: 1, executable: "/electron" }, exportOptions(out), {
        spawnImpl: spawnMock({
          stdout: ["PROG", "RESS frame=1 total=2\nPROGRESS frame=2 total=2\n"],
          beforeClose: () => writeFile(out, ""),
        }),
      }),
      /PROGRESS 行 2/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("exit 0 で空でない出力を作れば成功する", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-runner-"));
  try {
    const out = join(root, "video.mp4");
    const result = await launchElectronExport({ tier: 1, executable: "/electron" }, exportOptions(out), {
      spawnImpl: spawnMock({ beforeClose: () => writeFile(out, "video") }),
    });
    assert.equal(Object.hasOwn(result, "fellBackToLegacy"), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("exit 1 は Electron の終了状態を報告する", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-runner-"));
  try {
    const out = join(root, "video.mp4");
    await assert.rejects(
      launchElectronExport({ tier: 1, executable: "/electron" }, exportOptions(out), { spawnImpl: spawnMock({ code: 1 }) }),
      /OSR Electron が終了しました（終了コード: 1/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("DIPS は親の起動引数と両ランタイムの ready 前のスイッチに入る", async () => {
  const args = buildElectronArguments({ tier: 2 }, exportOptions("/out.mp4"));
  assert.ok(args.includes("--disable-features=DIPS"));
  assert.equal(args[1], "--force-device-scale-factor=1");
  const switches = new Map([["disable-features", "ExistingFeature,DIPS"], ["enable-features", "CanvasDrawElement"]]);
  appendExportDisabledFeatures({
    getSwitchValue: (name) => switches.get(name) ?? "",
    appendSwitch: (name, value) => switches.set(name, value),
  });
  assert.equal(switches.get("disable-features"), "ExistingFeature,DIPS");
  assert.equal(switches.get("enable-features"), "CanvasDrawElement");
  for (const [packageName, count] of [["osr-export", 2], ["gpu-export", 1]]) {
    const source = await readFile(join(import.meta.dirname, "..", "..", packageName, "src", "electron-main.mjs"), "utf8");
    assert.equal(source.match(/appendExportDisabledFeatures\(app\.commandLine\)/g)?.length, count);
    assert.match(source, /process\.stdout\.write\(`PROGRESS exit code=\$\{code\}\\n`\)/u);
    if (packageName === "gpu-export") assert.match(source, /\["enable-features", "CanvasDrawElement"\]/u);
  }
});

test("完了報告後に子が残れば SIGKILL し、報告 code 0 と出力で成功する", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-exit-grace-"));
  try {
    const out = join(root, "video.mp4");
    const state = { kills: [] };
    const warnings = [];
    const stdout = [];
    const result = await launchElectronExport({ tier: 2, executable: "/electron" }, {
      ...exportOptions(out), onStderr: (text) => warnings.push(text), onStdout: (text) => stdout.push(text),
    }, {
      platform: "linux", getEffectiveUid: () => 1000, env: {}, exitGraceMs: 20,
      spawnImpl: lingeringSpawn({ chunks: ["PROGRESS exit code=0\n"], beforeOutput: () => writeFile(out, "video"), state }),
    });
    assert.equal(result.launcher.tier, 2);
    assert.deepEqual(state.kills, ["SIGKILL"]);
    assert.deepEqual(stdout, ["PROGRESS exit code=0\n"]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^osr-export warning: 書き出しは完了しましたが、Electron が 0\.02 秒/u);
    assert.equal(warnings[0].split("\n").length, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("完了報告 code 1 の子が残れば停止し、既存形式の失敗を返す", async () => {
  const state = { kills: [] };
  const warnings = [];
  await assert.rejects(launchElectronExport({ tier: 2, executable: "/electron" }, {
    ...exportOptions("/unused.mp4"), onStderr: (text) => warnings.push(text),
  }, {
    platform: "linux", getEffectiveUid: () => 1000, env: {}, exitGraceMs: 20,
    spawnImpl: lingeringSpawn({ chunks: ["PROGRESS exit code=1\n"], state }),
  }), /OSR Electron が終了しました（終了コード: 1/u);
  assert.deepEqual(state.kills, ["SIGKILL"]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^osr-export warning: 書き出しは失敗を報告しましたが（終了コード 1）、Electron が 0\.02 秒たっても終了しないため停止しました\n$/u);
});

test("停止要求が例外を投げても、報告 code 0 と出力で成功する", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-exit-grace-"));
  try {
    const out = join(root, "video.mp4");
    const state = { kills: [] };
    const warnings = [];
    await launchElectronExport({ tier: 2, executable: "/electron" }, {
      ...exportOptions(out), onStderr: (text) => warnings.push(text),
    }, {
      platform: "linux", getEffectiveUid: () => 1000, env: {}, exitGraceMs: 20,
      spawnImpl: lingeringSpawn({ chunks: ["PROGRESS exit code=0\n"], beforeOutput: () => writeFile(out, "video"),
        killError: new Error("kill failed"), state }),
    });
    assert.deepEqual(state.kills, ["SIGKILL"]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /書き出しは完了しましたが/u);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("完了報告後に猶予内で close すれば終了コードをそのまま使い、kill しない", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-exit-grace-"));
  try {
    const out = join(root, "video.mp4");
    const state = { kills: [] };
    await launchElectronExport({ tier: 2, executable: "/electron" }, exportOptions(out), {
      platform: "linux", getEffectiveUid: () => 1000, env: {}, exitGraceMs: 40,
      spawnImpl: lingeringSpawn({ chunks: ["PROGRESS exit code=0\n"], beforeOutput: () => writeFile(out, "video"), closeAfterMs: 5, state }),
    });
    assert.deepEqual(state.kills, []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("完了報告なしの子は猶予より長く待っても止めず、close で成功する", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-exit-grace-"));
  try {
    const out = join(root, "video.mp4");
    const state = { kills: [] };
    await launchElectronExport({ tier: 2, executable: "/electron" }, exportOptions(out), {
      platform: "linux", getEffectiveUid: () => 1000, env: {}, exitGraceMs: 10,
      spawnImpl: lingeringSpawn({ beforeOutput: () => writeFile(out, "video"), closeAfterMs: 30, state }),
    });
    assert.deepEqual(state.kills, []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("分割された完了行は行末で一度だけ認識する", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-exit-grace-"));
  try {
    const out = join(root, "video.mp4");
    const state = { kills: [] };
    const warnings = [];
    await launchElectronExport({ tier: 2, executable: "/electron" }, {
      ...exportOptions(out), onStderr: (text) => warnings.push(text),
    }, {
      platform: "linux", getEffectiveUid: () => 1000, env: {}, exitGraceMs: 20,
      spawnImpl: lingeringSpawn({ chunks: ["PROGRESS exit code=", "0\nPROGRESS exit code=0\n"], chunkGapMs: 30,
        beforeOutput: () => writeFile(out, "video"), state }),
    });
    assert.deepEqual(state.kills, ["SIGKILL"]);
    assert.equal(warnings.length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("終了コードの桁が分割されても改行前の code 1 を誤検出しない", async () => {
  const state = { kills: [] };
  const warnings = [];
  await assert.rejects(launchElectronExport({ tier: 2, executable: "/electron" }, {
    ...exportOptions("/unused.mp4"), onStderr: (text) => warnings.push(text),
  }, {
    platform: "linux", getEffectiveUid: () => 1000, env: {}, exitGraceMs: 20,
    spawnImpl: lingeringSpawn({ chunks: ["PROGRESS exit code=1", "0\n"], chunkGapMs: 30, state }),
  }), /終了コード: 10/u);
  assert.deepEqual(state.kills, ["SIGKILL"]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /終了コード 10/u);
});

test("猶予は正の整数だけを受け付け、不正値は 10 秒に戻す", () => {
  for (const value of [undefined, "", "-1", "abc", "0", "1.5", "9007199254740992"]) {
    assert.equal(resolveExitGraceMs(value), 10_000);
  }
  assert.equal(resolveExitGraceMs("1500"), 1_500);
  assert.equal(resolveExitGraceMs(25), 25);
});

test("強制終了でも一時 userData を削除し、注入 stderr へ警告を出す", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-exit-grace-"));
  try {
    const out = join(root, "video.mp4");
    const state = { kills: [] };
    const warnings = [];
    const otherWarnings = [];
    let userData;
    await launchElectronExport({ tier: 2, executable: "/electron" }, {
      ...exportOptions(out), onStderr: (text) => otherWarnings.push(text),
    }, {
      platform: "linux", getEffectiveUid: () => 1000, env: { AKARI_EXPORT_EXIT_GRACE_MS: "20" },
      temporaryDirectory: () => root,
      stderr: { write: (text) => warnings.push(text) },
      spawnImpl: lingeringSpawn({
        chunks: ["PROGRESS exit code=0\n"], state,
        beforeOutput: async (args) => {
          userData = args.find((arg) => arg.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
          assert.equal(existsSync(userData), true);
          await writeFile(join(userData, "lock"), "test");
          await writeFile(out, "video");
        },
      }),
    });
    assert.deepEqual(state.kills, ["SIGKILL"]);
    assert.equal(existsSync(userData), false);
    assert.equal(warnings.length, 1);
    assert.deepEqual(otherWarnings, []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Windows の猶予切れは child.kill() で停止する", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-exit-grace-"));
  try {
    const out = join(root, "video.mp4");
    const state = { kills: [] };
    await launchElectronExport({ tier: 2, executable: "/electron" }, exportOptions(out), {
      platform: "win32", env: {}, exitGraceMs: 20,
      spawnImpl: lingeringSpawn({ chunks: ["PROGRESS exit code=0\n"], beforeOutput: () => writeFile(out, "video"), state }),
      stderr: { write: () => {} },
    });
    assert.deepEqual(state.kills, [undefined]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("describeElectronExit は GPU の出口を正しく表示する", () => {
  assert.match(describeElectronExit({ exit: "gpu", code: 2, signal: null, platform: "linux" }), /^GPU Electron が終了しました（終了コード: 2/u);
});

test("describeElectronExit は macOS の SIGABRT に GUI セッションの案内を添える", () => {
  const message = describeElectronExit({ exit: "gpu", code: null, signal: "SIGABRT", platform: "darwin" });
  assert.match(message, /^GPU Electron が終了しました（終了コード: null、シグナル: SIGABRT/u);
  assert.match(message, /GUI セッション/u);
  assert.match(message, /ログイン中のターミナル/u);
  assert.match(describeElectronExit({ code: 134, platform: "darwin" }), /GUI セッション/u);
});

test("describeElectronExit は通常の linux 失敗で手がかりを付けず stderr 末尾を表示する", () => {
  const message = describeElectronExit({ code: 1, signal: null, stderrTail: "failure detail", platform: "linux" });
  assert.match(message, /^OSR Electron が終了しました（終了コード: 1、シグナル: なし/u);
  assert.match(message, /failure detail/u);
  assert.doesNotMatch(message, /GUI セッション/u);
});

test("Electron の失敗は stderr の末尾 4KB を保持して転送する", async () => {
  const forwarded = [];
  const tail = "末尾のエラー";
  await assert.rejects(
    launchElectronExport({ tier: 1, executable: "/electron" }, { ...exportOptions("/unused.mp4"), onStderr: (text) => forwarded.push(text) }, {
      spawnImpl: spawnMock({ code: 1, stderr: ["x".repeat(5000), tail] }),
      platform: "linux", getEffectiveUid: () => 1000, env: {},
    }),
    (error) => {
      assert.match(error.message, /末尾のエラー/u);
      const reportedTail = error.message.split("Electron の標準エラー出力（末尾）:\n")[1];
      assert.ok(Buffer.byteLength(reportedTail, "utf8") <= 4096);
      assert.deepEqual(error.electronExit, { exit: undefined, code: 1, signal: null, hint: null });
      return true;
    },
  );
  assert.equal(forwarded.join(""), "x".repeat(5000) + tail);
});

for (const [manager, shouldSpawn] of [["Background", false], ["Aqua", true], ["FutureSession", true], ["Foo", true], [null, true]]) {
  test(`GUI セッション ${manager ?? "probe 失敗"} は ${shouldSpawn ? "spawn する" : "spawn しない"}`, async () => {
    const root = await mkdtemp(join(tmpdir(), "osr-gui-session-"));
    try {
      const out = join(root, "out.mp4");
      const calls = [];
      const guiSession = { probe: () => {
        if (manager === null) throw new Error("probe unavailable");
        return manager;
      } };
      const promise = launchElectronExport({ tier: 1, executable: "/electron" }, exportOptions(out), {
        platform: "darwin", env: {}, guiSession,
        spawnImpl: spawnMock({ calls, beforeClose: () => writeFile(out, "video") }),
      });
      if (shouldSpawn) await promise;
      else await assert.rejects(promise, /osr-export error:.*GUI セッション/u);
      assert.equal(calls.length, shouldSpawn ? 1 : 0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("AKARI_EXPORT_SKIP_GUI_SESSION_CHECK=1 は GUI 判定を飛ばす", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-gui-skip-"));
  try {
    const out = join(root, "out.mp4");
    const calls = [];
    await launchElectronExport({ tier: 1, executable: "/electron" }, exportOptions(out), {
      platform: "darwin", env: { AKARI_EXPORT_SKIP_GUI_SESSION_CHECK: "1" },
      guiSession: { probe: () => "Background" },
      spawnImpl: spawnMock({ calls, beforeClose: () => writeFile(out, "video") }),
    });
    assert.equal(calls.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("electronChildEnvironment は Node モードと継承した素材参照表の PID を外し、他の変数と元の env は保つ", () => {
  const env = { ELECTRON_RUN_AS_NODE: "1", AKARI_RENDER_MEDIA_REFERENCES_PID: "42", PATH: "/usr/bin", AKARI_OSR_SOFT: "1" };
  const child = electronChildEnvironment(env);
  assert.deepEqual(child, { PATH: "/usr/bin", AKARI_OSR_SOFT: "1" });
  assert.equal(env.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(env.AKARI_RENDER_MEDIA_REFERENCES_PID, "42");
  assert.deepEqual([...ELECTRON_CHILD_ENV_BLOCKLIST], ["ELECTRON_RUN_AS_NODE", "AKARI_RENDER_MEDIA_REFERENCES_PID"]);
});

test("electronChildEnvironment は Windows の大文字小文字違いも外す（#27）", () => {
  const child = electronChildEnvironment({ electron_run_as_node: "1", Electron_Run_As_Node: "1", Path: "C:\\Windows" });
  assert.deepEqual(child, { Path: "C:\\Windows" });
});

test("tier 1 の Electron 子プロセスは親の ELECTRON_RUN_AS_NODE を継承しない（#27）", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-runner-"));
  try {
    const out = join(root, "video.mp4");
    const calls = [];
    await launchElectronExport({ tier: 1, executable: "/desktop" }, exportOptions(out), {
      ...gpuPreferenceMocks(),
      spawnImpl: spawnMock({ calls, beforeClose: () => writeFile(out, "video") }),
      env: { AKARI_HOME: root, ELECTRON_RUN_AS_NODE: "1", PATH: "/usr/bin", DISPLAY: ":1" },
      getEffectiveUid: () => 1000,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, "/desktop");
    assert.equal(calls[0].args[0], "--force-device-scale-factor=1");
    assert.equal("ELECTRON_RUN_AS_NODE" in calls[0].options.env, false);
    assert.equal(calls[0].options.env.PATH, "/usr/bin");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("tier 2 の Electron 子プロセスも ELECTRON_RUN_AS_NODE を外して spawn する（#27）", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-runner-"));
  try {
    const out = join(root, "video.mp4");
    const calls = [];
    await launchElectronExport({ tier: 2, executable: "/npm/electron" }, exportOptions(out), {
      spawnImpl: spawnMock({ calls, beforeClose: () => writeFile(out, "video") }),
      env: { ELECTRON_RUN_AS_NODE: "1", AKARI_OSR_VERIFY: "hash" },
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, "/npm/electron");
    assert.match(calls[0].args[0], /electron-main\.mjs$/);
    assert.equal("ELECTRON_RUN_AS_NODE" in calls[0].options.env, false);
    assert.equal(calls[0].options.env.AKARI_OSR_VERIFY, "hash");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("env 未指定なら process.env から ELECTRON_RUN_AS_NODE を外して渡す（shim 経由の CLI 起動・#27）", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-runner-"));
  const previous = process.env.ELECTRON_RUN_AS_NODE;
  process.env.ELECTRON_RUN_AS_NODE = "1";
  try {
    const out = join(root, "video.mp4");
    const calls = [];
    await launchElectronExport({ tier: 1, executable: "/desktop" }, exportOptions(out), {
      spawnImpl: spawnMock({ calls, beforeClose: () => writeFile(out, "video") }),
    });
    assert.equal(calls.length, 1);
    assert.equal("ELECTRON_RUN_AS_NODE" in calls[0].options.env, false);
    assert.equal(calls[0].options.env.PATH, process.env.PATH);
    assert.equal(process.env.ELECTRON_RUN_AS_NODE, "1");
  } finally {
    if (previous === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
    else process.env.ELECTRON_RUN_AS_NODE = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("Windows デスクトップ候補は NSIS 既定を従来候補より優先する", () => {
  const localAppData = join("drive", "Users", "test", "AppData", "Local");
  const candidates = desktopCandidates({ env: { LOCALAPPDATA: localAppData }, platform: "win32", homeDirectory: "home" });
  assert.deepEqual(candidates.slice(0, 2), [
    join(localAppData, "Programs", "@akari-videoshell", "AKARI Video.exe"),
    join(localAppData, "Programs", "AKARI Video", "AKARI Video.exe"),
  ]);
});

// Windows のアプリ別 GPU 設定の一時上書き（gpu-preference.mjs・契約 §11.7）。registry / sidecar は注入し、順序を配列で固定する。
const WINDOWS_ELECTRON = "C:/wt/node_modules/electron/dist/electron.exe";
const WINDOWS_ELECTRON_NORMALIZED = "C:\\wt\\node_modules\\electron\\dist\\electron.exe";

function gpuPreferenceMocks(values = {}) {
  const log = [];
  let sidecarRecord = null;
  return {
    log,
    values,
    registry: {
      read(exe) { log.push(["read", exe]); return Object.hasOwn(values, exe) ? values[exe] : null; },
      write(exe, value) { log.push(["write", exe, value]); values[exe] = value; },
      remove(exe) { log.push(["remove", exe]); delete values[exe]; },
    },
    sidecar: {
      async read() { return sidecarRecord; },
      async write(record) { log.push(["sidecar", record.previous]); sidecarRecord = record; },
      async remove() { sidecarRecord = null; },
      get record() { return sidecarRecord; },
    },
    executableExists: () => true,
    stderr: { write() {} },
  };
}

test("win32・未設定・auto・GPU 出口: registry.write → spawn → registry.remove の順で、exe は \\ 区切りに正規化される（a・j・r1: exit gpu）", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-runner-gpu-pref-"));
  try {
    const out = join(root, "video.mp4");
    const mocks = gpuPreferenceMocks();
    const calls = [];
    const result = await launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, { ...exportOptions(out), exit: "gpu", gpuPreference: "auto" }, {
      spawnImpl: spawnMock({ calls, beforeClose: async () => { mocks.log.push(["spawn"]); await writeFile(out, "video"); } }),
      env: { PATH: "/usr/bin", AKARI_HOME: root }, platform: "win32", ...mocks,
    });
    assert.deepEqual(mocks.log, [
      ["read", WINDOWS_ELECTRON_NORMALIZED],
      ["sidecar", null],
      ["write", WINDOWS_ELECTRON_NORMALIZED, "GpuPreference=2;"],
      ["spawn"],
      ["remove", WINDOWS_ELECTRON_NORMALIZED],
    ]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, WINDOWS_ELECTRON);
    assert.deepEqual(result.gpuPreference, {
      platform: "win32", policy: "auto", exit: "gpu", executable: WINDOWS_ELECTRON_NORMALIZED,
      applied: true, previous: null, restored: true, reason: "unset", recovered_stale: false,
    });
    assert.equal(mocks.sidecar.record, null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("win32: 子が exit ≠ 0 でも spawn が error を emit しても restore は 1 回走る（h）", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-runner-gpu-pref-"));
  try {
    const out = join(root, "video.mp4");
    for (const spawnImpl of [spawnMock({ code: 1 }), spawnMock({ beforeClose: () => { throw new Error("spawn ENOENT"); } })]) {
      const mocks = gpuPreferenceMocks();
      await assert.rejects(
        launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, { ...exportOptions(out), exit: "gpu", gpuPreference: "auto" }, { spawnImpl, env: { AKARI_HOME: root }, platform: "win32", ...mocks }),
        (error) => {
          assert.equal(error.gpuPreference.applied, true);
          assert.equal(error.gpuPreference.restored, true);
          return true;
        },
      );
      assert.deepEqual(mocks.log.filter(([name]) => name === "remove"), [["remove", WINDOWS_ELECTRON_NORMALIZED]]);
      assert.deepEqual(mocks.values, {});
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("win32: 完了報告後の強制終了でも GPU 設定を復元する", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-exit-grace-"));
  try {
    const out = join(root, "video.mp4");
    const mocks = gpuPreferenceMocks();
    const state = { kills: [] };
    const result = await launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, {
      ...exportOptions(out), exit: "gpu", gpuPreference: "auto",
    }, {
      ...mocks, platform: "win32", env: { AKARI_HOME: root }, exitGraceMs: 20,
      spawnImpl: lingeringSpawn({
        chunks: ["PROGRESS exit code=0\n"], state,
        beforeOutput: async () => { mocks.log.push(["spawn"]); await writeFile(out, "video"); },
      }),
    });
    assert.deepEqual(state.kills, [undefined]);
    assert.equal(result.gpuPreference.restored, true);
    assert.deepEqual(mocks.log.map(([action]) => action), ["read", "sidecar", "write", "spawn", "remove"]);
    assert.deepEqual(mocks.values, {});
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("win32: 利用者の GpuPreference=1; は auto で尊重し、force は復元まで行う（b・c）", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-runner-gpu-pref-"));
  try {
    const out = join(root, "video.mp4");
    const respected = gpuPreferenceMocks({ [WINDOWS_ELECTRON_NORMALIZED]: "GpuPreference=1;" });
    const auto = await launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, { ...exportOptions(out), exit: "gpu", gpuPreference: "auto" }, {
      spawnImpl: spawnMock({ beforeClose: () => writeFile(out, "video") }), env: { AKARI_HOME: root }, platform: "win32", ...respected,
    });
    assert.equal(respected.log.filter(([name]) => name === "write" || name === "remove").length, 0);
    assert.equal(auto.gpuPreference.reason, "user-preference-respected");
    const forced = gpuPreferenceMocks({ [WINDOWS_ELECTRON_NORMALIZED]: "GpuPreference=1;" });
    const force = await launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, { ...exportOptions(out), gpuPreference: "force" }, {
      spawnImpl: spawnMock({ beforeClose: async () => { forced.log.push(["spawn"]); await writeFile(out, "video"); } }), env: { AKARI_HOME: root }, platform: "win32", ...forced,
    });
    assert.deepEqual(forced.log.filter(([name]) => name !== "read" && name !== "sidecar"), [
      ["write", WINDOWS_ELECTRON_NORMALIZED, "GpuPreference=2;"],
      ["spawn"],
      ["write", WINDOWS_ELECTRON_NORMALIZED, "GpuPreference=1;"],
    ]);
    assert.equal(forced.values[WINDOWS_ELECTRON_NORMALIZED], "GpuPreference=1;");
    assert.deepEqual([force.gpuPreference.applied, force.gpuPreference.previous, force.gpuPreference.restored], [true, "GpuPreference=1;", true]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("darwin / linux / soft / off / OSR 出口の auto は registry に触らず理由だけ記録し、spawn 引数は従来どおり（e・f・g・r1: not-gpu-exit を追加）", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-runner-gpu-pref-"));
  try {
    const out = join(root, "video.mp4");
    const cases = [
      { platform: "darwin", options: {}, env: {}, reason: "platform" },
      { platform: "linux", options: { exit: "gpu" }, env: { DISPLAY: ":1" }, reason: "platform" },
      { platform: "win32", options: { soft: true, exit: "gpu" }, env: {}, reason: "soft" },
      { platform: "win32", options: { exit: "gpu" }, env: { AKARI_EXPORT_GPU_PREFERENCE: "off" }, reason: "policy-off" },
      { platform: "win32", options: { exit: "osr", gpuPreference: "auto" }, env: {}, reason: "not-gpu-exit" },
      { platform: "win32", options: {}, env: {}, reason: "policy-off" },
    ];
    for (const { platform, options, env, reason } of cases) {
      const mocks = gpuPreferenceMocks();
      const calls = [];
      const launchOptions = { ...exportOptions(out), ...options, userDataDir: join(root, "explicit-user-data") };
      const result = await launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, launchOptions, {
        spawnImpl: spawnMock({ calls, beforeClose: () => writeFile(out, "video") }), env: { AKARI_HOME: root, ...env }, platform,
        getEffectiveUid: () => 1000, ...mocks,
      });
      assert.equal(mocks.log.filter(([name]) => name === "write" || name === "remove").length, 0, `${platform}/${reason}`);
      assert.equal(result.gpuPreference.reason, reason);
      assert.equal(result.gpuPreference.applied, false);
      assert.deepEqual(calls[0].args, buildElectronArguments({ tier: 2, executable: WINDOWS_ELECTRON }, launchOptions));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("win32: 冒頭に stale な sidecar があれば先に復元して recovered_stale: true（i）", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-runner-gpu-pref-"));
  try {
    const out = join(root, "video.mp4");
    const mocks = gpuPreferenceMocks({ [WINDOWS_ELECTRON_NORMALIZED]: "GpuPreference=2;" });
    await mocks.sidecar.write({ version: 1, executable: WINDOWS_ELECTRON_NORMALIZED, previous: null, written_at: "2026-08-31T00:00:00.000Z" });
    mocks.log.length = 0;
    const result = await launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, { ...exportOptions(out), exit: "gpu", gpuPreference: "auto" }, {
      spawnImpl: spawnMock({ beforeClose: async () => { mocks.log.push(["spawn"]); await writeFile(out, "video"); } }), env: { AKARI_HOME: root }, platform: "win32", ...mocks,
    });
    assert.deepEqual(mocks.log.slice(0, 2), [["read", WINDOWS_ELECTRON_NORMALIZED], ["remove", WINDOWS_ELECTRON_NORMALIZED]]);
    assert.equal(result.gpuPreference.recovered_stale, true);
    assert.equal(result.gpuPreference.applied, true);
    assert.deepEqual(mocks.values, {});
    assert.equal(mocks.sidecar.record, null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("不正な gpuPreference は spawn 前に許容値付きで throw する（k）", async () => {
  const mocks = gpuPreferenceMocks();
  await assert.rejects(
    launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, { ...exportOptions("/out.mp4"), gpuPreference: "always" }, {
      spawnImpl: () => assert.fail("must not spawn"), env: { AKARI_HOME: join(tmpdir(), "akari-gpu-test-absent") }, platform: "win32", ...mocks,
    }),
    /gpuPreference must be one of auto\|off\|force, got: always/u,
  );
  await assert.rejects(
    launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, exportOptions("/out.mp4"), {
      spawnImpl: () => assert.fail("must not spawn"), env: { AKARI_EXPORT_GPU_PREFERENCE: "yes" }, platform: "darwin", ...mocks,
    }),
    /gpuPreference must be one of auto\|off\|force, got: yes/u,
  );
});

test("AKARI_EXPORT_ALLOW_DESKTOP=0 は tier 1 候補を飛ばし、明示 allowDesktop: true が env に勝つ（l）", async () => {
  // npm electron 無し（resolveElectron → null）で tier 1 が候補に残るか（tier 1）飛ぶか（tier 3）だけを見る。
  const probe = async (path) => path === "/desktop";
  const skipped = await resolveElectronLauncher({
    env: { AKARI_OSR_ELECTRON: "/desktop", AKARI_EXPORT_ALLOW_DESKTOP: "0" }, platform: "linux", homeDirectory: "/home/test",
    probe, resolveElectron: () => null,
  });
  assert.equal(skipped.tier, 3);
  assert.equal(skipped.reason, "Electron unavailable");
  const explicit = await resolveElectronLauncher({
    allowDesktop: true,
    env: { AKARI_OSR_ELECTRON: "/desktop", AKARI_EXPORT_ALLOW_DESKTOP: "0" }, platform: "linux", homeDirectory: "/home/test",
    probe, resolveElectron: () => null,
  });
  assert.equal(explicit.tier, 1);
  const untouched = await resolveElectronLauncher({
    env: { AKARI_OSR_ELECTRON: "/desktop", AKARI_EXPORT_ALLOW_DESKTOP: "1" }, platform: "linux", homeDirectory: "/home/test",
    probe, resolveElectron: () => null,
  });
  assert.equal(untouched.tier, 1);
  const stillOptOut = await resolveElectronLauncher({
    allowDesktop: false,
    env: { AKARI_OSR_ELECTRON: "/desktop" }, platform: "linux", homeDirectory: "/home/test",
    probe, resolveElectron: () => null,
  });
  assert.equal(stillOptOut.tier, 3);
});

test("win32: OSR 出口（exit osr）の auto は registry に書かず、記録は applied false / not-gpu-exit / exit osr。force なら書いて復元（n・r1 裁定 1 改訂）", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-runner-gpu-pref-"));
  try {
    const out = join(root, "video.mp4");
    const mocks = gpuPreferenceMocks();
    const calls = [];
    const result = await launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, { ...exportOptions(out), exit: "osr", gpuPreference: "auto" }, {
      spawnImpl: spawnMock({ calls, beforeClose: () => writeFile(out, "video") }), env: { AKARI_HOME: root }, platform: "win32", ...mocks,
    });
    assert.equal(mocks.log.filter(([name]) => name === "write" || name === "remove" || name === "sidecar").length, 0);
    assert.equal(calls.length, 1);
    assert.deepEqual(result.gpuPreference, {
      platform: "win32", policy: "auto", exit: "osr", executable: WINDOWS_ELECTRON_NORMALIZED,
      applied: false, previous: null, restored: null, reason: "not-gpu-exit", recovered_stale: false,
    });
    const forced = gpuPreferenceMocks();
    const force = await launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, { ...exportOptions(out), exit: "osr", gpuPreference: "force" }, {
      spawnImpl: spawnMock({ beforeClose: async () => { forced.log.push(["spawn"]); await writeFile(out, "video"); } }), env: { AKARI_HOME: root }, platform: "win32", ...forced,
    });
    assert.deepEqual(forced.log.filter(([name]) => name !== "read" && name !== "sidecar"), [
      ["write", WINDOWS_ELECTRON_NORMALIZED, "GpuPreference=2;"],
      ["spawn"],
      ["remove", WINDOWS_ELECTRON_NORMALIZED],
    ]);
    assert.deepEqual([force.gpuPreference.exit, force.gpuPreference.applied, force.gpuPreference.restored], ["osr", true, true]);
    assert.deepEqual(forced.values, {});
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


function gpuDllStderr(code = -1073741515, marker = "") {
  return `[123:ERROR:content\\browser\\gpu\\gpu_process_host.cc:999] GPU process exited unexpectedly: exit_code=${code}\r\n`
    + `[123:FATAL:content\\browser\\gpu\\gpu_data_manager_impl_private.cc:415] GPU process isn't usable. Goodbye. ${marker}\r\n`;
}

const LINUX_HEADLESS_SWITCH = "--ozone-platform=headless";
const MISSING_DISPLAY = "Missing X server or $DISPLAY\n";
const OZONE_FAILURE = "The platform failed to initialize. Exiting.\n";
const ANGLE_FAILURE = "[124:1218/065148.301731:ERROR:ui/gl/angle_platform_impl.cc:42] Display.cpp:1093 (initialize): ANGLE Display::initialize error 12289: Could not open the default X display.\n";

test("Linux display mode honors X11, Wayland and explicit overrides", () => {
  const scenarios = [
    ["linux", {}, "headless"],
    ["linux", { DISPLAY: "", WAYLAND_DISPLAY: "", AKARI_EXPORT_LINUX_DISPLAY: "auto" }, "headless"],
    ["linux", { DISPLAY: ":1" }, "none"],
    ["linux", { WAYLAND_DISPLAY: "wayland-0" }, "none"],
    ["linux", { DISPLAY: ":1", AKARI_EXPORT_LINUX_DISPLAY: "headless" }, "headless"],
    ["linux", { WAYLAND_DISPLAY: "wayland-0", AKARI_EXPORT_LINUX_DISPLAY: "xvfb" }, "xvfb"],
    ["linux", { AKARI_EXPORT_LINUX_DISPLAY: "none" }, "none"],
    ["darwin", { AKARI_EXPORT_LINUX_DISPLAY: "headless" }, "none"],
    ["win32", { AKARI_EXPORT_LINUX_DISPLAY: "xvfb" }, "none"],
  ];
  for (const [platform, env, expected] of scenarios) {
    assert.equal(runner.resolveLinuxDisplayMode({ platform, env }), expected);
  }
});

for (const tier of [1, 2]) {
  test(`Linux headless and root switches are in the Chromium argument group at tier ${tier}`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "osr-linux-args-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const out = join(root, "out.mp4");
    const mainScript = "/repo/packages/gpu-export/src/electron-main.mjs";
    const calls = [];
    const warnings = [];
    await launchElectronExport({ tier, executable: "/electron" }, { ...exportOptions(out), mainScript }, {
      platform: "linux", env: {}, getEffectiveUid: () => 0,
      stderr: { write: (line) => warnings.push(line) },
      spawnImpl: spawnMock({ calls, beforeClose: () => writeFile(out, "video") }),
    });

    assert.equal(calls.length, 1);
    const [{ args }] = calls;
    for (const flag of [LINUX_HEADLESS_SWITCH, "--no-sandbox", ...runner.SOFT_CHROMIUM_SWITCHES]) {
      assert.equal(args.filter((arg) => arg === flag).length, 1);
      assert.ok(args.indexOf(flag) < args.indexOf(tier === 1 ? "--akari-main" : "--render"));
      if (tier === 2) assert.ok(args.indexOf(flag) > args.indexOf(mainScript));
    }
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /warning:.*root.*--no-sandbox/u);
  });
}

for (const { name, platform = "linux", env = {}, uid = 1000, extraArgs = [], headless = false, noSandbox = false } of [
  { name: "X11", env: { DISPLAY: ":1" } },
  { name: "Wayland", env: { WAYLAND_DISPLAY: "wayland-0" } },
  { name: "root already has the switch", uid: 0, extraArgs: ["--no-sandbox"], headless: true, noSandbox: true },
  { name: "forced headless", env: { DISPLAY: ":1", AKARI_EXPORT_LINUX_DISPLAY: "headless" }, headless: true },
  { name: "forced none", env: { AKARI_EXPORT_LINUX_DISPLAY: "none" } },
  { name: "macOS", platform: "darwin", env: { AKARI_EXPORT_LINUX_DISPLAY: "headless" }, uid: 0 },
  { name: "Windows", platform: "win32", env: { AKARI_EXPORT_LINUX_DISPLAY: "xvfb" }, uid: 0 },
]) {
  test(`Electron display and sandbox arguments for ${name}`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "osr-linux-args-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const out = join(root, "out.mp4");
    const calls = [];
    const warnings = [];
    await launchElectronExport({ tier: 2, executable: "/electron" }, { ...exportOptions(out), extraArgs }, {
      ...gpuPreferenceMocks(), platform, env: { ...env, AKARI_HOME: root }, getEffectiveUid: () => uid,
      guiSession: { probe: () => "Aqua" },
      stderr: { write: (line) => warnings.push(line) },
      spawnImpl: spawnMock({ calls, beforeClose: () => writeFile(out, "video") }),
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, "/electron");
    assert.equal(calls[0].args.filter((arg) => arg === LINUX_HEADLESS_SWITCH).length, Number(headless));
    assert.equal(calls[0].args.filter((arg) => arg === "--no-sandbox").length, Number(noSandbox));
    assert.equal(warnings.length, Number(noSandbox));
  });
}

test("Linux xvfb-run lookup skips empty and relative PATH entries and requires an executable file", async () => {
  const checked = [];
  const found = await runner.findXvfbRun(":/missing:./relative:bin:/denied:/directory:/bin:", {
    accessFile: async (path, mode) => {
      assert.equal(mode, fsConstants.X_OK);
      checked.push(path);
      const code = { "/missing/xvfb-run": "ENOENT", "/denied/xvfb-run": "EACCES" }[path];
      if (code) throw Object.assign(new Error(code), { code });
    },
    statFile: async (path) => ({ isFile: () => path !== "/directory/xvfb-run" }),
  });
  assert.deepEqual(checked, ["/missing/xvfb-run", "/denied/xvfb-run", "/directory/xvfb-run", "/bin/xvfb-run"]);
  assert.equal(found, "/bin/xvfb-run");
});

for (const code of ["ENOENT", "EACCES"]) {
  test(`Linux xvfb-run lookup returns null on ${code}`, async () => {
    assert.equal(await runner.findXvfbRun("/bin", {
      accessFile: async () => { throw Object.assign(new Error(code), { code }); },
      statFile: () => assert.fail("inaccessible paths should not be inspected"),
    }), null);
  });
}

for (const { name, mode, xvfbInstalled, firstFailure, firstStdout = [], retryFailure, attempts, hasHint = false } of [
  { name: "auto retries Missing X", xvfbInstalled: true, firstFailure: MISSING_DISPLAY, attempts: 2 },
  { name: "auto retries ozone initialization failure once", xvfbInstalled: true, firstFailure: OZONE_FAILURE, retryFailure: OZONE_FAILURE, attempts: 2, hasHint: true },
  { name: "auto does not add a display hint to an unrelated retry failure", xvfbInstalled: true, firstFailure: MISSING_DISPLAY, retryFailure: "ffmpeg: No space left on device\n", attempts: 2 },
  { name: "auto does not retry after the first frame starts", xvfbInstalled: true, firstFailure: MISSING_DISPLAY, firstStdout: ["PROGRESS frame-", "start\n"], attempts: 1 },
  { name: "auto does not retry after an older runtime has processed a frame", xvfbInstalled: true, firstFailure: MISSING_DISPLAY, firstStdout: ["PROGRESS frame=1 total=2\n"], attempts: 1 },
  { name: "auto reports a missing display without xvfb-run", firstFailure: MISSING_DISPLAY, attempts: 1, hasHint: true },
  { name: "auto retries an ANGLE startup SIGSEGV", xvfbInstalled: true, firstFailure: ANGLE_FAILURE, attempts: 2 },
  { name: "auto reports an ANGLE startup SIGSEGV without xvfb-run", firstFailure: ANGLE_FAILURE, attempts: 1, hasHint: true },
  { name: "auto does not retry an ANGLE SIGSEGV after a frame starts", xvfbInstalled: true, firstFailure: ANGLE_FAILURE, firstStdout: ["PROGRESS frame-start\n"], attempts: 1 },
  { name: "auto ignores unrelated child failures", xvfbInstalled: true, firstFailure: "render failed\n", attempts: 1 },
  { name: "forced headless does not retry", mode: "headless", xvfbInstalled: true, firstFailure: MISSING_DISPLAY, attempts: 1, hasHint: true },
  { name: "forced xvfb wraps the initial launch", mode: "xvfb", xvfbInstalled: true, attempts: 1 },
  { name: "forced xvfb reports a missing executable", mode: "xvfb", attempts: 0, hasHint: true },
  { name: "forced none disables display handling", mode: "none", xvfbInstalled: true, firstFailure: MISSING_DISPLAY, attempts: 1 },
]) {
  test(`Linux display launch: ${name}`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "osr-linux-display-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const out = join(root, "out.mp4");
    const xvfbRun = "/usr/bin/xvfb-run";
    const path = ":./bin:/usr/bin:bin:/bin:";
    const calls = [];
    const warnings = [];
    const launched = launchElectronExport({ tier: 2, executable: "/electron" }, exportOptions(out), {
      platform: "linux", env: { PATH: path, AKARI_EXPORT_LINUX_DISPLAY: mode }, getEffectiveUid: () => 1000,
      findXvfbRun: async (searchPath) => {
        assert.equal(searchPath, path);
        return xvfbInstalled ? xvfbRun : null;
      },
      stderr: { write: (line) => warnings.push(line) }, temporaryDirectory: () => root,
      spawnImpl: (command, args, options) => {
        const failure = calls.length === 0 ? firstFailure : retryFailure;
        const stderr = failure === MISSING_DISPLAY
          ? [failure.slice(0, 12), failure.slice(12), "x".repeat(4096)]
          : failure ? [failure] : [];
        return spawnMock({
          calls, code: failure === ANGLE_FAILURE ? null : failure ? 1 : 0, signal: failure === ANGLE_FAILURE ? "SIGSEGV" : null,
          stderr, stdout: calls.length === 0 ? firstStdout : [],
          beforeClose: failure ? undefined : () => writeFile(out, "video"),
        })(command, args, options);
      },
    });
    if (hasHint || retryFailure || (firstFailure && attempts === 1)) {
      await assert.rejects(launched, (error) => {
        assert.equal(/画面.*xvfb.*DISPLAY/u.test(error.message), hasHint);
        return true;
      });
    } else {
      await launched;
    }

    assert.equal(calls.length, attempts);
    const first = calls[0];
    if (first && mode !== "xvfb") {
      assert.equal(first.command, "/electron");
      assert.ok(!first.options.detached);
      assert.equal(first.options.env.PATH, path);
      assert.equal(first.args.includes(LINUX_HEADLESS_SWITCH), mode !== "none");
    }
    if (attempts === 2 || (mode === "xvfb" && first)) {
      const wrapped = calls.at(-1);
      assert.equal(wrapped.command, xvfbRun);
      assert.ok(!wrapped.options.detached);
      assert.equal(wrapped.options.env.PATH, "/usr/bin:/bin");
      assert.deepEqual(wrapped.args.slice(0, 2), ["-a", "/electron"]);
      assert.equal(wrapped.args.includes(LINUX_HEADLESS_SWITCH), false);
      if (attempts === 2) assert.deepEqual(wrapped.args.slice(2), first.args.filter((arg) => arg !== LINUX_HEADLESS_SWITCH));
    }
    assert.equal(warnings.length, attempts === 2 ? 1 : 0);
    if (attempts === 2) assert.match(warnings[0], /warning:.*xvfb-run.*再試行/u);
    for (const { args } of calls) {
      const arg = args.find((value) => value.startsWith("--user-data-dir="));
      assert.equal(existsSync(arg.slice("--user-data-dir=".length)), false);
    }
  });
}

test("Linux GPU keeps its headless startup diagnosis when Xvfb cannot spawn", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "osr-xvfb-spawn-error-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  await assert.rejects(launchElectronExport({ tier: 2, executable: "/electron" }, {
    ...exportOptions(join(root, "out.mp4")), exit: "gpu",
  }, {
    platform: "linux", env: {}, getEffectiveUid: () => 1000, temporaryDirectory: () => root,
    findXvfbRun: async () => "/usr/bin/xvfb-run", stderr: { write() {} },
    spawnImpl: (command, args, options) => {
      if (command === "/electron") {
        return spawnMock({ calls, code: null, signal: "SIGSEGV", stderr: [ANGLE_FAILURE] })(command, args, options);
      }
      calls.push({ command, args });
      throw Object.assign(new Error("spawn xvfb-run ENOENT"), { code: "ENOENT" });
    },
  }), (error) => {
    assert.equal(error.electronExit.linuxGpuStartupReason, "linux-headless-gpu-startup-failed");
    assert.match(error.message, /SIGSEGV/u);
    assert.match(error.message, /spawn xvfb-run ENOENT/u);
    assert.match(error.message, /画面.*xvfb.*DISPLAY/u);
    return true;
  });
  assert.deepEqual(calls.map(({ command }) => command), ["/electron", "/usr/bin/xvfb-run"]);
});

test("GPU sandbox retry predicate accepts only Windows GPU DLL load failures without the switch", () => {
  for (const code of [-1073741515, -1073741790]) {
    const input = { platform: "win32", stderrTail: gpuDllStderr(code), args: ["main.mjs", "--render"] };
    assert.equal(runner.shouldRetryGpuSandbox(input), true);
    for (const platform of ["darwin", "linux"]) assert.equal(runner.shouldRetryGpuSandbox({ ...input, platform }), false);
    assert.equal(runner.shouldRetryGpuSandbox({ ...input, args: ["--disable-gpu-sandbox"] }), false);
  }
  for (const stderrTail of ["", "VGPU-DEVICE-LOST\r\n", "exit_code=-1073741515\r\n", gpuDllStderr(-10737415150)]) {
    assert.equal(runner.shouldRetryGpuSandbox({ platform: "win32", stderrTail, args: [] }), false);
  }
});

test("Linux root warns once per root launch, Xvfb retry, and descendant timeout", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "osr-xvfb-exit-grace-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const out = join(root, "out.mp4");
  const warnings = [];
  const signals = [];
  const calls = [];
  const state = { kills: [] };
  await launchElectronExport({ tier: 2, executable: "/electron" }, exportOptions(out), {
    platform: "linux", env: {}, getEffectiveUid: () => 0, exitGraceMs: 20,
    stderr: { write: (line) => warnings.push(line) },
    findXvfbRun: async () => "/usr/bin/xvfb-run",
    listDescendantPids: (pid) => {
      assert.equal(pid, 12345);
      return [12349, 12347, 12346];
    },
    killProcess: (pid, signal) => { signals.push([pid, signal]); },
    spawnImpl: (command, args, options) => {
      calls.push({ command, args, options });
      if (calls.length === 1) return spawnMock({ code: 1, stderr: [MISSING_DISPLAY] })(command, args, options);
      const child = lingeringSpawn({
        chunks: ["PROGRESS exit code=0\n"], state, beforeOutput: () => writeFile(out, "video"),
      })(command, args);
      child.pid = 12345;
      return child;
    },
  });
  assert.deepEqual(calls.map(({ command }) => command), ["/electron", "/usr/bin/xvfb-run"]);
  assert.ok(!calls[1].options.detached);
  assert.equal(calls[1].options.env.PATH, "/usr/bin:/bin");
  for (const { args } of calls) assert.equal(args.filter((arg) => arg === "--no-sandbox").length, 1);
  assert.deepEqual(signals, [[12349, "SIGKILL"], [12347, "SIGKILL"], [12346, "SIGKILL"]]);
  assert.deepEqual(state.kills, ["SIGKILL"]);
  assert.equal(warnings.length, 3);
  assert.match(warnings[0], /warning:.*root.*--no-sandbox/u);
  assert.match(warnings[1], /warning:.*xvfb-run.*再試行/u);
  assert.match(warnings[2], /warning:.*終了しないため停止/u);
});

for (const { name, listFails, wrapperStops, warning } of [
  { name: "process listing fails", listFails: true, wrapperStops: true, warning: /子孫.*失敗.*本体には停止を要求/u },
  { name: "one descendant refuses the signal", wrapperStops: true, warning: /子孫.*失敗.*本体には停止を要求/u },
  { name: "the wrapper also refuses the signal", wrapperStops: false, warning: /子孫.*本体.*停止要求に失敗/u },
]) {
  test(`Xvfb timeout still stops the wrapper when ${name}`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "osr-xvfb-kill-failure-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const out = join(root, "out.mp4");
    const signals = [];
    const warnings = [];
    const state = { kills: [] };
    await launchElectronExport({ tier: 2, executable: "/electron" }, exportOptions(out), {
      platform: "linux", env: { AKARI_EXPORT_LINUX_DISPLAY: "xvfb" }, getEffectiveUid: () => 1000, exitGraceMs: 20,
      findXvfbRun: async () => "/usr/bin/xvfb-run",
      stderr: { write: (line) => warnings.push(line) },
      listDescendantPids: () => {
        if (listFails) throw new Error("ps failed");
        return [12346, 12347];
      },
      killProcess: (pid, signal) => {
        signals.push([pid, signal]);
        if (pid === 12346) throw Object.assign(new Error("not permitted"), { code: "EPERM" });
      },
      spawnImpl: (command, args) => {
        const child = lingeringSpawn({
          chunks: ["PROGRESS exit code=0\n"], state, beforeOutput: () => writeFile(out, "video"),
        })(command, args);
        child.pid = 12345;
        if (!wrapperStops) child.kill = (signal) => { state.kills.push(signal); return false; };
        return child;
      },
    });
    assert.deepEqual(signals, listFails ? [] : [[12346, "SIGKILL"], [12347, "SIGKILL"]]);
    assert.deepEqual(state.kills, ["SIGKILL"]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], warning);
  });
}

const xvfbTreeFixture = fileURLToPath(new URL("fixtures/xvfb-process-tree.mjs", import.meta.url));
const psPath = ["/bin/ps", "/usr/bin/ps"].find(existsSync);

// Ignore zombies, which cannot continue the export and may still await reaping on CI hosts.
function liveProcessIds(pids) {
  if (pids.length === 0) return [];
  const { stdout, stderr, error } = spawnSync(psPath, ["-p", pids.join(","), "-o", "pid=", "-o", "stat="], {
    encoding: "utf8", timeout: 1_000, killSignal: "SIGKILL",
  });
  if (error) throw error;
  assert.equal(stderr, "");
  return [...stdout.matchAll(/^\s*(\d+)\s+[^Z\s]/gm)].map((match) => Number(match[1]));
}

for (const signal of ["SIGINT", "SIGTERM", "SIGKILL", null]) {
  test(`Xvfb process tree exits ${signal ? `on group ${signal} after completion` : "when the exit grace period expires"}`, {
    skip: process.platform === "win32" || !psPath, timeout: 10_000,
  }, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "osr-xvfb-process-tree-"));
    const out = join(root, "out.mp4");
    await writeFile(out, "video");
    // As in desktop export, only the CLI is a new process group leader.
    const cli = spawn(process.execPath, [xvfbTreeFixture, "runner", out, signal ? "60000" : "200"], {
      detached: true, stdio: ["ignore", "pipe", "pipe"],
    });
    const closed = once(cli, "close");
    const pids = [];
    let stderr = "";
    cli.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    t.after(async () => {
      const alive = liveProcessIds(pids);
      if (cli.pid && cli.exitCode === null && cli.signalCode === null) alive.push(-cli.pid);
      for (const pid of alive) {
        try { process.kill(pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
      }
      await closed;
      await rm(root, { recursive: true, force: true });
    });

    let completionReported = false;
    for await (const line of createInterface({ input: cli.stdout })) {
      if (line.startsWith("TREE ")) pids.push(...line.slice(5).split(" ").map(Number));
      if (line === "PROGRESS exit code=0") {
        completionReported = true;
        if (signal) process.kill(-cli.pid, signal);
      }
    }
    assert.equal(completionReported, true, stderr);
    assert.equal(pids.length, 4, stderr);
    assert.deepEqual(await closed, signal ? [null, signal] : [0, null], stderr);
    const deadline = Date.now() + 600;
    let survivors = liveProcessIds(pids);
    while (survivors.length && Date.now() < deadline) {
      await delay(20);
      survivors = liveProcessIds(pids);
    }
    assert.deepEqual(survivors, [], "Xvfb wrapper, display server, Electron and Chromium descendant must exit");
  });
}

for (const tier of [1, 2]) {
  for (const soft of [false, true]) {
    test(`Windows GPU DLL failure retries once with Chromium switch (tier ${tier}, soft ${soft})`, async () => {
      const root = await mkdtemp(join(tmpdir(), "osr-gpu-sandbox-"));
      try {
        const out = join(root, "video.mp4");
        const mocks = gpuPreferenceMocks();
        const calls = [];
        const warnings = [];
        const forwarded = [];
        const result = await launchElectronExport({ tier, executable: WINDOWS_ELECTRON }, {
          ...exportOptions(out), soft, exit: "gpu", gpuPreference: "auto",
          mainScript: "/repo/packages/gpu-export/src/electron-main.mjs",
          onStderr: (line) => forwarded.push(line),
        }, {
          ...mocks, stderr: { write: (line) => warnings.push(line) },
          env: { AKARI_HOME: root }, platform: "win32", temporaryDirectory: () => root,
          spawnImpl: (...args) => {
            mocks.log.push(["spawn"]);
            const retry = calls.length === 1;
            return spawnMock({ calls, code: retry ? 0 : 2147483651,
              stderr: retry ? [] : [gpuDllStderr(soft ? -1073741790 : -1073741515)],
              beforeClose: async () => {
                const userData = args[1].find((arg) => arg.startsWith("--user-data-dir=")).split("=")[1];
                assert.equal(existsSync(userData), true);
                if (retry) await writeFile(out, "video");
              },
            })(...args);
          },
        });
        assert.equal(calls.length, 2);
        const firstArgs = calls[0].args;
        const retryArgs = calls[1].args;
        assert.equal(firstArgs.includes("--disable-gpu-sandbox"), false);
        assert.equal(retryArgs.filter((arg) => arg === "--disable-gpu-sandbox").length, 1);
        assert.deepEqual(retryArgs.filter((arg) => arg !== "--disable-gpu-sandbox"), firstArgs);
        const switchIndex = retryArgs.indexOf("--disable-gpu-sandbox");
        if (tier === 1) assert.ok(switchIndex < retryArgs.indexOf("--akari-main"));
        else assert.ok(switchIndex > 0 && switchIndex < retryArgs.indexOf("--render"));
        assert.equal(retryArgs.includes("--no-sandbox"), false);
        assert.equal(retryArgs.includes("--disable-gpu"), soft);
        assert.equal(retryArgs.includes("--use-angle=swiftshader"), soft);
        assert.deepEqual(result.gpuSandbox, { disabled: true, reason: "dll-load-failed" });
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /^osr-export warning: .*GPU サンドボックス.*再試行.*\n$/u);
        assert.equal(warnings[0].trim().includes("\n"), false);
        assert.equal(forwarded.join(""), gpuDllStderr(soft ? -1073741790 : -1073741515));
        assert.deepEqual(mocks.log.map(([action]) => action), soft ? ["spawn", "spawn"] : ["read", "sidecar", "write", "spawn", "spawn", "remove"]);
        assert.equal(mocks.sidecar.record, null);
        assert.deepEqual(mocks.values, {});
        const userData = firstArgs.find((arg) => arg.startsWith("--user-data-dir=")).split("=")[1];
        assert.equal(existsSync(userData), false);
      } finally { await rm(root, { recursive: true, force: true }); }
    });
  }
}

test("Windows retry failure stops after two children, restores once, and keeps the second stderr tail and hint", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-gpu-sandbox-"));
  try {
    const calls = [];
    const warnings = [];
    const mocks = gpuPreferenceMocks();
    await assert.rejects(launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, {
      ...exportOptions(join(root, "video.mp4")), exit: "gpu", gpuPreference: "auto",
      onStderr: (line) => warnings.push(line),
    }, {
      ...mocks, stderr: undefined, platform: "win32", env: { AKARI_HOME: root }, temporaryDirectory: () => root,
      spawnImpl: (...args) => {
        mocks.log.push(["spawn"]);
        return spawnMock({ calls, code: 2147483651,
          stderr: ["old log\r\n".repeat(1000), gpuDllStderr(-1073741515, `attempt-${calls.length + 1}`)],
        })(...args);
      },
    }), (error) => {
      assert.match(error.message, /GPU サンドボックスを外しても、GPU プロセスがシステムの DLL を読み込めませんでした/u);
      assert.doesNotMatch(error.message, /サンドボックス）の中で/u);
      assert.match(error.message, /セキュリティソフトや権限変更ツール/u);
      assert.ok(error.message.includes("C:\\Windows\\System32"));
      assert.match(error.message, /attempt-2/);
      assert.doesNotMatch(error.message, /attempt-1/);
      assert.ok(Buffer.byteLength(error.electronExit.stderrTail) <= 4096);
      assert.equal(error.gpuPreference.restored, true);
      assert.match(error.message, /GPU サンドボックスを外した再試行も失敗しました/u);
      assert.deepEqual(error.gpuSandbox, {
        disabled: true, reason: "dll-load-failed",
        firstAttempt: {
          code: 2147483651, signal: null,
          stderrTail: Buffer.from("old log\r\n".repeat(1000) + gpuDllStderr(-1073741515, "attempt-1")).subarray(-4096).toString("utf8"),
        },
      });
      return true;
    });
    assert.equal(calls.length, 2);
    assert.equal(warnings.filter((line) => line.startsWith("osr-export warning:")).length, 1);
    assert.deepEqual(mocks.log.map(([action]) => action), ["read", "sidecar", "write", "spawn", "spawn", "remove"]);
    assert.equal(mocks.sidecar.record, null);
    const userData = calls[0].args.find((arg) => arg.startsWith("--user-data-dir=")).split("=")[1];
    assert.equal(existsSync(userData), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

for (const scenario of [
  { platform: "darwin", stderrTail: gpuDllStderr() },
  { platform: "linux", stderrTail: gpuDllStderr() },
  { platform: "win32", stderrTail: "VGPU-DEVICE-LOST\r\n" },
  { platform: "win32", stderrTail: "unrelated failure\r\n", signal: "SIGABRT" },
  { platform: "win32", stderrTail: gpuDllStderr(), disabled: true },
]) {
  test(`GPU sandbox failure does not retry ${JSON.stringify(scenario)}`, async () => {
    const root = await mkdtemp(join(tmpdir(), "osr-gpu-sandbox-"));
    try {
      const calls = [];
      await assert.rejects(launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, {
        ...exportOptions(join(root, "video.mp4")),
        extraArgs: scenario.disabled ? ["--disable-gpu-sandbox"] : [],
      }, {
        ...gpuPreferenceMocks(), platform: scenario.platform, getEffectiveUid: () => 1000, env: { AKARI_HOME: root }, guiSession: { probe: () => "Aqua" },
        spawnImpl: spawnMock({ calls, code: 2147483651, signal: scenario.signal, stderr: [scenario.stderrTail] }),
      }), (error) => {
        assert.equal(error.message.includes("GPU サンドボックスを外しても"), Boolean(scenario.disabled));
        assert.equal(error.message.includes("Windows の保護機能"), false);
        return true;
      });
      assert.equal(calls.length, 1);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
}

test("exit zero without output does not retry even when stderr contains the DLL failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-gpu-sandbox-"));
  try {
    const calls = [];
    await assert.rejects(launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, exportOptions(join(root, "out.mp4")), {
      ...gpuPreferenceMocks(), platform: "win32", env: { AKARI_HOME: root },
      spawnImpl: spawnMock({ calls, stderr: [gpuDllStderr()] }),
    }), /出力がありません/u);
    assert.equal(calls.length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

for (const code of [-1073741515, -1073741790]) {
  test(`Windows DLL failure hint remains available without a retry (${code})`, () => {
    const message = describeElectronExit({ platform: "win32", code: 2147483651, stderrTail: gpuDllStderr(code) });
    assert.match(message, /GPU プロセスがシステムの DLL を読み込めず/u);
    assert.match(message, /アクセス権/u);
  });
}


for (const [name, chunks] of [
  ["more than 4KB after the GPU line", [gpuDllStderr(), "later log\r\n".repeat(1000)]],
  ["GPU message split across chunks", ["[123:ERROR] GPU process exited unexp", "ectedly: exit_code=-1073741790\r\n"]],
  ["NTSTATUS split across chunks", ["GPU process exited unexpectedly: exit_code=-10737", "41515\r\n"]],
]) {
  test(`Windows retry detection retains ${name}`, async () => {
    const root = await mkdtemp(join(tmpdir(), "osr-gpu-sandbox-"));
    try {
      const calls = [];
      const out = join(root, "video.mp4");
      const result = await launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, exportOptions(out), {
        ...gpuPreferenceMocks(), platform: "win32", env: { AKARI_HOME: root },
        spawnImpl: (...args) => spawnMock(calls.length === 0
          ? { calls, code: 2147483651, stderr: chunks }
          : { calls, beforeClose: () => writeFile(out, "video") })(...args),
      });
      assert.equal(calls.length, 2);
      assert.deepEqual(result.gpuSandbox, { disabled: true, reason: "dll-load-failed" });
    } finally { await rm(root, { recursive: true, force: true }); }
  });
}

test("retry resets stdout fragments so the second completion starts the exit grace timer", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-gpu-sandbox-"));
  try {
    const calls = [];
    const warnings = [];
    const state = { kills: [] };
    const out = join(root, "video.mp4");
    const forwarded = [];
    await launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, {
      ...exportOptions(out), onStdout: (text) => forwarded.push(text),
    }, {
      ...gpuPreferenceMocks(), stderr: { write: (text) => warnings.push(text) },
      platform: "win32", env: { AKARI_HOME: root }, exitGraceMs: 20,
      spawnImpl: (...args) => {
        if (calls.length === 0) return spawnMock({ calls, code: 2147483651,
          stdout: ["PROGRESS timing name=init ms="], stderr: [gpuDllStderr()],
        })(...args);
        calls.push({ args: args[1] });
        return lingeringSpawn({ state, chunks: ["PROGRESS exit code=0\n"],
          beforeOutput: () => writeFile(out, "video"), closeAfterMs: 100, closeCode: 0,
        })(...args);
      },
    });
    assert.equal(calls.length, 2);
    assert.deepEqual(state.kills, [undefined]);
    assert.equal(warnings.filter((text) => text.includes("終了しないため停止しました")).length, 1);
    assert.deepEqual(forwarded, ["PROGRESS timing name=init ms=", "PROGRESS exit code=0\n"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("retry resets progress counts used in the final missing-output diagnostic", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-gpu-sandbox-"));
  try {
    const calls = [];
    await assert.rejects(launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, exportOptions(join(root, "video.mp4")), {
      ...gpuPreferenceMocks(), platform: "win32", env: { AKARI_HOME: root },
      spawnImpl: (...args) => spawnMock(calls.length === 0
        ? { calls, code: 2147483651, stdout: ["PROGRESS frame=0\n"], stderr: [gpuDllStderr()] }
        : { calls })(...args),
    }), /出力がありません（PROGRESS 行 0）/u);
    assert.equal(calls.length, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a retry with a different failure keeps its own error and the first DLL failure diagnostics", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-gpu-sandbox-"));
  try {
    const calls = [];
    await assert.rejects(launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, exportOptions(join(root, "video.mp4")), {
      ...gpuPreferenceMocks(), platform: "win32", env: { AKARI_HOME: root },
      spawnImpl: (...args) => spawnMock(calls.length === 0
        ? { calls, code: 2147483651, signal: "SIGTRAP", stderr: [gpuDllStderr()] }
        : { calls, code: 7, stderr: ["VGPU-DEVICE-LOST\r\n"] })(...args),
    }), (error) => {
      assert.equal(error.electronExit.code, 7);
      assert.equal(error.electronExit.hint, null);
      assert.equal(error.electronExit.stderrTail, "VGPU-DEVICE-LOST\r\n");
      assert.match(error.message, /VGPU-DEVICE-LOST/u);
      assert.match(error.message, /GPU サンドボックスを外した再試行も失敗しました/u);
      assert.deepEqual(error.gpuSandbox, {
        disabled: true, reason: "dll-load-failed",
        firstAttempt: { code: 2147483651, signal: "SIGTRAP", stderrTail: gpuDllStderr() },
      });
      return true;
    });
    assert.equal(calls.length, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

for (const stderrTail of ["ffmpeg exited: -1073741515\r\n", "ffmpeg exited: -1073741790\r\n"]) {
  test(`non-GPU NTSTATUS does not produce a GPU sandbox hint: ${stderrTail.trim()}`, () => {
    const message = describeElectronExit({ platform: "win32", code: 1, stderrTail });
    assert.doesNotMatch(message, /GPU サンドボックス|システムの DLL|アクセス権/u);
  });
}

test("a longer NTSTATUS split after the matching prefix does not trigger retry or hint", async () => {
  const root = await mkdtemp(join(tmpdir(), "osr-gpu-sandbox-"));
  try {
    const calls = [];
    await assert.rejects(launchElectronExport({ tier: 2, executable: WINDOWS_ELECTRON }, exportOptions(join(root, "video.mp4")), {
      ...gpuPreferenceMocks(), platform: "win32", env: { AKARI_HOME: root },
      spawnImpl: spawnMock({ calls, code: 1, stderr: ["GPU process exited unexpectedly: exit_code=-1073741515", "0\r\n"] }),
    }), (error) => {
      assert.equal(error.electronExit.hint, null);
      return true;
    });
    assert.equal(calls.length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});
