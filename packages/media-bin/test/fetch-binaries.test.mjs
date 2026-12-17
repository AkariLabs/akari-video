import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import fsPromises, { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import * as fetchBinaries from "../scripts/fetch-binaries.mjs";

const FETCH_SCRIPT = new URL("../scripts/fetch-binaries.mjs", import.meta.url);
const MANIFEST_MODULE = new URL("../src/binary-manifest.mjs", import.meta.url);
const POSTINSTALL_PRELOAD = new URL("./fixtures/fetch-binaries-preload.mjs", import.meta.url);
const TARGET = "linux-x64";
const ARCHIVE_URL = "https://github.com/example/ffmpeg.tar.xz";

function hasPythonLzma() {
  const res = spawnSync("python3", ["-c", "import lzma, tarfile"], { stdio: "ignore" });
  return !res.error && res.status === 0;
}

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function fixtureEntries(sha256 = "a".repeat(64)) {
  return {
    ffmpeg: { url: ARCHIVE_URL, sha256, member: "pkg/bin/ffmpeg" },
    ffprobe: { url: ARCHIVE_URL, sha256, member: "pkg/bin/ffprobe" },
  };
}

function createTarXzFixture(archivePath) {
  const createScript = `
import io, lzma, sys, tarfile
with lzma.open(sys.argv[1], "wb") as xz:
    with tarfile.open(fileobj=xz, mode="w|") as tf:
        directory = tarfile.TarInfo(name="pkg/bin")
        directory.type = tarfile.DIRTYPE
        tf.addfile(directory)
        for name, body in [
            ("pkg/bin/ffmpeg", b"FFMPEG-BIN-DATA"),
            ("pkg/bin/ffprobe", b"FFPROBE-BIN-DATA"),
            ("pkg/doc/unneeded.txt", b"SHOULD-NOT-BE-EXTRACTED"),
        ]:
            info = tarfile.TarInfo(name=name)
            info.size = len(body)
            tf.addfile(info, io.BytesIO(body))
`;
  const built = spawnSync("python3", ["-c", createScript, archivePath], { encoding: "utf8" });
  assert.ifError(built.error);
  assert.equal(built.status, 0, built.stderr);
}

function extractFixtureWithTar(destDir) {
  const binDir = path.join(destDir, "pkg/bin");
  mkdirSync(binDir, { recursive: true });
  writeFileSync(path.join(binDir, "ffmpeg"), "FFMPEG-BIN-DATA");
  writeFileSync(path.join(binDir, "ffprobe"), "FFPROBE-BIN-DATA");
  return { status: 0 };
}

async function createIsolatedMediaBinCopy(dir) {
  await mkdir(path.join(dir, "scripts"));
  await mkdir(path.join(dir, "src"));
  const scriptPath = path.join(dir, "scripts", "fetch-binaries.mjs");
  await copyFile(FETCH_SCRIPT, scriptPath);
  await copyFile(MANIFEST_MODULE, path.join(dir, "src", "binary-manifest.mjs"));
  return scriptPath;
}

async function seedVendor(dir, target) {
  const targetDir = path.join(dir, "vendor", target);
  await mkdir(targetDir, { recursive: true });
  for (const name of ["ffmpeg", "ffprobe"]) {
    await writeFile(path.join(targetDir, name), "existing vendor binary");
  }
}

async function withTempDir(prefix, fn) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("buildTarExtractArgs: linux では --no-same-owner を付け、darwin / win32 では引数を変えない", () => {
  assert.equal(typeof fetchBinaries.buildTarExtractArgs, "function", "buildTarExtractArgs が公開されている");

  const linuxArgs = fetchBinaries.buildTarExtractArgs("/tmp/a.tar.xz", "/tmp/out", { platform: "linux" });
  assert.ok(linuxArgs.includes("--no-same-owner"), `linux 引数に --no-same-owner が必要: ${linuxArgs.join(" ")}`);
  assert.deepEqual(linuxArgs, ["--no-same-owner", "-xf", "/tmp/a.tar.xz", "-C", "/tmp/out"]);

  const darwinArgs = fetchBinaries.buildTarExtractArgs("/tmp/a.zip", "/tmp/out", { platform: "darwin" });
  assert.ok(!darwinArgs.includes("--no-same-owner"));
  assert.deepEqual(darwinArgs, ["-xf", "/tmp/a.zip", "-C", "/tmp/out"]);

  const win32Args = fetchBinaries.buildTarExtractArgs("C:\\tmp\\a.zip", "C:\\tmp\\out", { platform: "win32" });
  assert.ok(!win32Args.includes("--no-same-owner"));
  assert.deepEqual(win32Args, ["-xf", "C:\\tmp\\a.zip", "-C", "C:\\tmp\\out"]);
});

test("extractArchive: tar 成功時は python3 代替を呼ばず、OS ごとの tar 引数を渡す", () => {
  assert.equal(typeof fetchBinaries.extractArchive, "function", "extractArchive が公開されている");

  const calls = [];
  const fakeSpawn = (cmd, args) => {
    calls.push({ cmd, args });
    return { status: 0 };
  };

  fetchBinaries.extractArchive("/tmp/pkg.tar.xz", "/tmp/dest", {
    platform: "linux",
    members: ["pkg/bin/ffmpeg"],
    spawn: fakeSpawn,
  });
  fetchBinaries.extractArchive("/tmp/pkg.zip", "/tmp/dest", {
    platform: "darwin",
    members: ["ffmpeg"],
    spawn: fakeSpawn,
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].cmd, "tar");
  assert.ok(calls[0].args.includes("--no-same-owner"));
  assert.equal(calls[1].cmd, "tar");
  assert.ok(!calls[1].args.includes("--no-same-owner"));
});

test("extractArchive: tar が失敗したら python3 (lzma + tarfile) の代替を 1 回試し、成功すれば続行する", async () => {
  assert.equal(typeof fetchBinaries.extractArchive, "function", "extractArchive が公開されている");
  assert.equal(typeof fetchBinaries.fetchVendorBinaries, "function", "fetchVendorBinaries が公開されている");

  await withTempDir("akari-fetch-bin-py-fallback-", async (dir) => {
    const vendorRoot = path.join(dir, "vendor");
    const archiveBytes = Buffer.from("fake-tar-xz-payload");
    const expectedSha = sha256Hex(archiveBytes);
    const manifest = { [TARGET]: { entries: fixtureEntries(expectedSha) } };

    const calls = [];
    const fakeSpawn = (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "tar") {
        return { status: 2 };
      }
      if (cmd === "python3") {
        // args = ["-c", script, archivePath, destDir, ...members]
        const destDir = args[3];
        const members = args.slice(4);
        return { status: 0, destDir, members };
      }
      return { status: 1 };
    };

    // extractArchive 単体での呼び出し検証
    fetchBinaries.extractArchive("/tmp/fake.tar.xz", path.join(dir, "single-dest"), {
      platform: "linux",
      members: ["pkg/bin/ffmpeg", "pkg/bin/ffprobe"],
      spawn: fakeSpawn,
    });
    assert.deepEqual(
      calls.map((c) => c.cmd),
      ["tar", "python3"],
    );
    assert.match(calls[1].args[1], /\blzma\b/);
    assert.match(calls[1].args[1], /\btarfile\b/);
    assert.deepEqual(calls[1].args.slice(4), ["pkg/bin/ffmpeg", "pkg/bin/ffprobe"]);

    // fetchVendorBinaries 通しでの続行確認（ネットワーク不使用）
    const flowCalls = [];
    const result = await fetchBinaries.fetchVendorBinaries({
      target: "linux-x64",
      vendorRoot,
      manifest,
      platform: "linux",
      downloadFile: async (_url, destPath) => {
        await writeFile(destPath, archiveBytes);
      },
      spawn: (cmd, args) => {
        flowCalls.push({ cmd, args });
        if (cmd === "tar") return { status: 2 };
        if (cmd === "python3") {
          const destDir = args[3];
          for (const member of args.slice(4)) {
            const out = path.join(destDir, member);
            mkdirSync(path.dirname(out), { recursive: true });
            writeFileSync(out, "#!/bin/sh\nexit 0\n");
          }
          return { status: 0 };
        }
        return { status: 1 };
      },
    });

    assert.equal(result.supported, true);
    assert.equal(existsSync(result.ffmpeg), true);
    assert.equal(existsSync(result.ffprobe), true);
    assert.deepEqual(
      flowCalls.map((c) => c.cmd),
      ["tar", "python3"],
    );
  });
});

test("extractArchive: tar と python3 が両方失敗したら例外を投げる", async () => {
  await withTempDir("akari-fetch-bin-python-missing-", async (dir) => {
    const calls = [];
    assert.throws(
      () =>
        fetchBinaries.extractArchive(path.join(dir, "fixture.tar.xz"), path.join(dir, "out"), {
          platform: "linux",
          members: ["pkg/bin/ffmpeg"],
          spawn: (cmd) => {
            calls.push(cmd);
            if (cmd === "tar") return { status: 2 };
            const error = Object.assign(new Error("spawn python3 ENOENT"), { code: "ENOENT" });
            return { error, status: null };
          },
        }),
      /tar .*失敗[\s\S]*python3/u,
    );
    assert.deepEqual(calls, ["tar", "python3"]);
  });
});

test(
  "extractArchive (実 python3 検証): 実 .tar.xz から要求した member だけを取り出し、パストラバーサルを拒否する",
  { skip: !hasPythonLzma() ? "python3 (lzma + tarfile) が無いためスキップ" : false },
  async () => {
    assert.equal(typeof fetchBinaries.extractArchive, "function", "extractArchive が公開されている");

    await withTempDir("akari-fetch-bin-real-py-", async (dir) => {
      const archivePath = path.join(dir, "sample.tar.xz");
      createTarXzFixture(archivePath);

      const destDir = path.join(dir, "extracted");
      await mkdir(destDir, { recursive: true });

      fetchBinaries.extractArchive(archivePath, destDir, {
        platform: "linux",
        members: ["pkg/bin/ffmpeg", "pkg/bin/ffprobe"],
        spawn: (cmd, args, opts) => {
          if (cmd === "tar") return { status: 2 }; // xz 不在を模擬
          return spawnSync(cmd, args, opts);
        },
      });

      assert.equal(await readFile(path.join(destDir, "pkg/bin/ffmpeg"), "utf8"), "FFMPEG-BIN-DATA");
      assert.equal(await readFile(path.join(destDir, "pkg/bin/ffprobe"), "utf8"), "FFPROBE-BIN-DATA");
      assert.equal(existsSync(path.join(destDir, "pkg/doc/unneeded.txt")), false);

      // パストラバーサルを含む member は拒否されること
      const badArchive = path.join(dir, "traversal.tar.xz");
      const badScript = `
import io, lzma, sys, tarfile
with lzma.open(sys.argv[1], "wb") as xz:
    with tarfile.open(fileobj=xz, mode="w|") as tf:
        body = b"PWN"
        info = tarfile.TarInfo(name="../escape.txt")
        info.size = len(body)
        tf.addfile(info, io.BytesIO(body))
`;
      const badBuilt = spawnSync("python3", ["-c", badScript, badArchive], { encoding: "utf8" });
      assert.equal(badBuilt.status, 0, badBuilt.stderr);

      const badDest = path.join(dir, "bad-dest");
      await mkdir(badDest, { recursive: true });
      assert.throws(() =>
        fetchBinaries.extractArchive(badArchive, badDest, {
          platform: "linux",
          members: [],
          spawn: (cmd, args, opts) => {
            if (cmd === "tar") return { status: 2 };
            return spawnSync(cmd, args, opts);
          },
        }),
      );
      assert.equal(existsSync(path.join(dir, "escape.txt")), false);
    });
  },
);

test("B4: python3 代替は platform === 'linux' かつ .tar.xz のときだけ試し、darwin / win32 や .zip では呼ばない", async (t) => {
  const cases = [
    { platform: "darwin", archive: "/tmp/ffmpeg.zip" },
    { platform: "win32", archive: "C:\\tmp\\ffmpeg.zip" },
    { platform: "darwin", archive: "/tmp/ffmpeg.tar.xz" },
    { platform: "win32", archive: "C:\\tmp\\ffmpeg.tar.xz" },
    { platform: "linux", archive: "/tmp/ffmpeg.zip" },
  ];

  for (const { platform, archive } of cases) {
    await t.test(`${platform} ${archive}`, () => {
      const calls = [];
      assert.throws(
        () =>
          fetchBinaries.extractArchive(archive, "/tmp/nonexistent-out", {
            platform,
            members: ["ffmpeg"],
            spawn: (cmd) => {
              calls.push(cmd);
              return { status: 1 };
            },
          }),
        /tar /,
        `platform=${platform} archive=${archive}`,
      );
      assert.deepEqual(calls, ["tar"], `platform=${platform} archive=${archive} では python3 を呼ばないこと`);
    });
  }
});

test("改善3: tar が途中まで展開して失敗したあと、python3 代替の前に展開先を作り直す", async () => {
  await withTempDir("akari-fetch-bin-recreate-dest-", async (dir) => {
    const destDir = path.join(dir, "extract");
    await mkdir(destDir, { recursive: true });

    let leftoverVisibleInPython = null;
    fetchBinaries.extractArchive(path.join(dir, "sample.tar.xz"), destDir, {
      platform: "linux",
      members: ["pkg/bin/ffmpeg"],
      spawn: (cmd, args) => {
        if (cmd === "tar") {
          const partialFile = path.join(destDir, "partial-leftover.tmp");
          writeFileSync(partialFile, "corrupted-partial-bytes");
          return { status: 2 };
        }
        if (cmd === "python3") {
          const targetDir = args[3];
          leftoverVisibleInPython = existsSync(path.join(targetDir, "partial-leftover.tmp"));
          const out = path.join(targetDir, "pkg/bin/ffmpeg");
          mkdirSync(path.dirname(out), { recursive: true });
          writeFileSync(out, "clean-binary");
          return { status: 0 };
        }
        return { status: 1 };
      },
    });

    assert.equal(leftoverVisibleInPython, false, "python3 実行前に tar の途中展開ファイルが消えていること");
    assert.equal(existsSync(path.join(destDir, "partial-leftover.tmp")), false);
    assert.equal(await readFile(path.join(destDir, "pkg/bin/ffmpeg"), "utf8"), "clean-binary");
  });
});

test("B1: manifest の不整合はキャッシュや先行する URL に関係なく fatal", async (t) => {
  await withTempDir("akari-fetch-bin-manifest-", async (dir) => {
    await seedVendor(dir, TARGET);
    const cases = [
      ["同一 URL で異なる SHA-256、vendor 配置済み", { ffmpeg: {}, ffprobe: { sha256: "b".repeat(64) } }, true],
      ["同一 URL で異なる SHA-256、vendor 未配置", { ffmpeg: {}, ffprobe: { sha256: "b".repeat(64) } }, false],
      ["entries が空", {}, true],
      ["ffprobe がない", { ffmpeg: {} }, true],
      ["extraMembers が文字列", { ffmpeg: { extraMembers: "lib/companion.so" }, ffprobe: {} }, false],
      ["extraMembers に非文字列", { ffmpeg: { extraMembers: [1] }, ffprobe: {} }, true],
      ["extraMembers のパストラバーサル", { ffmpeg: { extraMembers: ["../companion.so"] }, ffprobe: {} }, true],
      ["URL が不正、先行する URL も未取得", { ffmpeg: {}, ffprobe: { url: "invalid-url" } }, false],
      ["URL が HTTP", { ffmpeg: { url: "http://github.com/a.tar.xz" }, ffprobe: {} }, true],
      ["SHA-256 の桁数が不正", { ffmpeg: { sha256: "1234" }, ffprobe: {} }, true],
      ["member が絶対パス", { ffmpeg: { member: "/outside/ffmpeg" }, ffprobe: {} }, true],
      ["member が Windows の絶対パス", { ffmpeg: { member: "C:\\outside\\ffmpeg" }, ffprobe: {} }, true],
      ["member のパストラバーサル", { ffmpeg: { member: "pkg/../ffmpeg" }, ffprobe: {} }, true],
    ];

    for (const [label, overrides, cached] of cases) {
      await t.test(label, async () => {
        const entries = fixtureEntries();
        for (const name of Object.keys(entries)) {
          if (Object.hasOwn(overrides, name)) Object.assign(entries[name], overrides[name]);
          else delete entries[name];
        }
        let downloads = 0;
        const ensure = ({ log }) => fetchBinaries.fetchVendorBinaries({
          target: TARGET,
          vendorRoot: path.join(dir, cached ? "vendor" : "empty-vendor"),
          manifest: { [TARGET]: { entries } },
          platform: "linux",
          log,
          downloadFile: async () => {
            downloads += 1;
            throw new Error("download should not run");
          },
        });
        const warnings = [];
        const errors = [];
        const code = await fetchBinaries.runPostinstall({
          platform: "linux",
          env: { PATH: "/usr/bin" },
          ensure,
          spawn: () => ({ status: 0 }),
          log: () => {},
          warn: (msg) => warnings.push(msg),
          errorLog: (msg) => errors.push(msg),
        });
        assert.equal(code, 1);
        assert.equal(downloads, 0);
        assert.deepEqual(warnings, []);
        assert.match(errors[0], /manifest 不整合/u);
        await assert.rejects(() => ensure({}), { code: "AKARI_MEDIA_BIN_MANIFEST_INCONSISTENT", fatal: true });
      });
    }
  });
});

test("B1: SHA-256 検証済みのアーカイブと manifest の不整合は postinstall で救済しない", async (t) => {
  const cases = [
    { label: "正常な manifest", commands: ["tar"] },
    { label: "tar 展開後に必須 member が欠落", member: "pkg/bin/ffproeb", commands: ["tar"], error: /ffproeb/u },
    { label: "Python が必須 member の欠落を検出", member: "pkg/bin/ffproeb", commands: ["tar", "python3"], error: /ffproeb/u },
    { label: "tar 展開後に必須 member がディレクトリ", member: "pkg/bin", commands: ["tar"], error: /pkg\/bin/u },
    { label: "Python が必須 member のディレクトリを検出", member: "pkg/bin", commands: ["tar", "python3"], error: /pkg\/bin/u },
    { label: "同梱ファイルが欠落", extraMembers: ["pkg/lib/companion.so"], commands: ["tar"], error: /companion\.so/u },
    { label: "同一 URL で member が重複", member: "pkg/bin/ffmpeg", commands: [], error: /member.*重複/u },
    { label: "member が重複、vendor 配置済み、strict", member: "pkg/bin/ffmpeg", cached: true, commands: [], error: /member.*重複/u },
  ];
  const pythonAvailable = hasPythonLzma();
  for (const { label, member, extraMembers, cached, commands, error } of cases) {
    const usePython = commands.includes("python3");
    await t.test(label, { skip: usePython && !pythonAvailable ? "python3 (lzma + tarfile) がありません" : false }, async () => {
      await withTempDir("akari-fetch-bin-integrity-", async (dir) => {
        let archiveBytes = Buffer.from("fixture archive for simulated tar");
        if (usePython) {
          const archive = path.join(dir, "fixture.tar.xz");
          createTarXzFixture(archive);
          archiveBytes = await readFile(archive);
        }
        const vendorRoot = path.join(dir, "vendor");
        if (cached) await seedVendor(dir, TARGET);
        const entries = fixtureEntries(sha256Hex(archiveBytes));
        if (member) entries.ffprobe.member = member;
        if (extraMembers) entries.ffprobe.extraMembers = extraMembers;
        let downloads = 0;
        let pythonExit;
        const extractionCalls = [];
        const probes = [];
        const warnings = [];
        const errors = [];
        const code = await fetchBinaries.runPostinstall({
          platform: "linux",
          env: cached ? { PATH: "/usr/bin", AKARI_MEDIA_BIN_STRICT: "1" } : { PATH: "/usr/bin" },
          ensure: ({ log }) => fetchBinaries.fetchVendorBinaries({
            target: TARGET,
            vendorRoot,
            manifest: { [TARGET]: { entries } },
            platform: "linux",
            log,
            downloadFile: async (_url, destPath) => {
              downloads += 1;
              await writeFile(destPath, archiveBytes);
            },
            spawn: (cmd, args, opts) => {
              extractionCalls.push(cmd);
              if (cmd === "tar") return usePython ? { status: 2 } : extractFixtureWithTar(args.at(-1));
              const result = spawnSync(cmd, args, opts);
              pythonExit = result.status;
              return result;
            },
          }),
          spawn: (cmd) => {
            probes.push(cmd);
            return { status: 0 };
          },
          log: () => {},
          warn: (msg) => warnings.push(msg),
          errorLog: (msg) => errors.push(msg),
        });

        assert.equal(code, error ? 1 : 0, [...warnings, ...errors].join("\n"));
        assert.equal(downloads, commands.length ? 1 : 0);
        assert.deepEqual(extractionCalls, commands);
        if (usePython) assert.equal(pythonExit, 3);
        assert.deepEqual(probes, []);
        assert.deepEqual(warnings, []);
        if (error) {
          assert.equal(existsSync(vendorRoot), Boolean(cached), "vendor の作成は必須 member の検査後に行う");
          assert.match(errors[0], /manifest 不整合/u);
          assert.match(errors[0], error);
        } else {
          assert.deepEqual(errors, []);
          assert.equal(await readFile(path.join(vendorRoot, TARGET, "ffmpeg"), "utf8"), "FFMPEG-BIN-DATA");
          assert.equal(await readFile(path.join(vendorRoot, TARGET, "ffprobe"), "utf8"), "FFPROBE-BIN-DATA");
        }
      });
    });
  }
});

test("vendor 配置の I/O エラーは Linux の postinstall で PATH が揃う場合だけ救済する", async (t) => {
  for (const [operation, errno] of [["mkdir", "EROFS"], ["copyFile", "ENOSPC"], ["chmod", "EACCES"]]) {
    await t.test(`${operation}: ${errno}`, async (t) => {
      await withTempDir("akari-fetch-bin-vendor-io-", async (dir) => {
        const vendorRoot = path.join(dir, "vendor");
        const archiveBytes = Buffer.from("fixture archive for simulated tar");
        const entries = fixtureEntries(sha256Hex(archiveBytes));
        const original = fsPromises[operation];
        const failure = t.mock.method(fsPromises, operation, async (...args) => {
          const dest = operation === "copyFile" ? args[1] : args[0];
          if (dest.startsWith(vendorRoot + path.sep)) {
            throw Object.assign(new Error(`${errno}: simulated vendor ${operation} failure`), { code: errno });
          }
          return original(...args);
        });
        syncBuiltinESMExports();

        try {
          for (const [label, platform, env, ffprobeStatus, expectedCode] of [
            ["PATH 完備", "linux", {}, 0, 0],
            ["strict", "linux", { AKARI_MEDIA_BIN_STRICT: "1" }, 0, 1],
            ["PATH 不足", "linux", {}, 1, 1],
            ["macOS", "darwin", {}, 0, 1],
            ["Windows", "win32", {}, 0, 1],
          ]) {
            if (platform === "win32" && operation === "chmod") continue;
            await t.test(label, async () => {
              const warnings = [];
              const errors = [];
              const code = await fetchBinaries.runPostinstall({
                platform,
                env: { PATH: "/usr/bin", ...env },
                ensure: ({ log }) => fetchBinaries.fetchVendorBinaries({
                  target: `${platform}-x64`,
                  vendorRoot,
                  manifest: { [`${platform}-x64`]: { entries } },
                  platform,
                  log,
                  downloadFile: (_url, destPath) => writeFile(destPath, archiveBytes),
                  spawn: (_cmd, args) => extractFixtureWithTar(args.at(-1)),
                }),
                spawn: (cmd) => ({ status: cmd === "ffprobe" ? ffprobeStatus : 0 }),
                log: () => {},
                warn: (msg) => warnings.push(msg),
                errorLog: (msg) => errors.push(msg),
              });
              assert.equal(code, expectedCode, [...warnings, ...errors].join("\n"));
              if (expectedCode === 0) {
                assert.deepEqual(errors, []);
                assert.equal(warnings.length, 1);
                assert.match(warnings[0], new RegExp(`PATH.*${errno}: simulated vendor ${operation} failure`, "u"));
              } else {
                assert.deepEqual(warnings, []);
                assert.equal(errors.length, 1);
                assert.match(errors[0], new RegExp(`${errno}: simulated vendor ${operation} failure`, "u"));
              }
            });
          }
        } finally {
          failure.mock.restore();
          syncBuiltinESMExports();
        }
      });
    });
  }
});

test("改善2: -version に有限のタイムアウトを設定する", () => {
  const calls = [];
  const system = fetchBinaries.probeSystemFfmpeg({
    env: {},
    spawn: (command, args, { timeout, killSignal }) => {
      calls.push(command);
      assert.deepEqual(args, ["-version"]);
      assert.ok(Number.isFinite(timeout) && timeout > 0, `timeout=${timeout}`);
      assert.equal(killSignal, "SIGKILL");
      return { status: 0, signal: null };
    },
  });
  assert.deepEqual(calls, ["ffmpeg", "ffprobe"]);
  assert.equal(system.ok, true);
});

test("改善4: -version の非ゼロ終了・シグナル・タイムアウト・不在は救済しない", async (t) => {
  const systemError = (code) => Object.assign(new Error(code), { code });
  const failures = [
    ["ffmpeg 不在", "ffmpeg", { error: systemError("ENOENT"), status: null, signal: null }],
    ["ffprobe 非ゼロ終了", "ffprobe", { status: 1, signal: null }],
    ["ffmpeg シグナル終了", "ffmpeg", { status: null, signal: "SIGTERM" }],
    ["ffprobe タイムアウト", "ffprobe", { error: systemError("ETIMEDOUT"), status: null, signal: "SIGKILL" }],
  ];
  for (const [label, failingCommand, result] of failures) {
    await t.test(label, async () => {
      const commands = [];
      const warnings = [];
      const errors = [];
      const code = await fetchBinaries.runPostinstall({
        platform: "linux",
        env: { PATH: "/usr/bin" },
        ensure: () => fetchBinaries.extractArchive("archive.tar.xz", "unused", {
          platform: "darwin",
          spawn: () => ({ status: 2 }),
        }),
        spawn: (command) => {
          commands.push(command);
          return command === failingCommand ? result : { status: 0, signal: null };
        },
        warn: (msg) => warnings.push(msg),
        errorLog: (msg) => errors.push(msg),
      });
      assert.equal(code, 1);
      assert.deepEqual(commands, ["ffmpeg", "ffprobe"]);
      assert.deepEqual(warnings, []);
      assert.match(errors[0], /tar .*失敗/u);
    });
  }
});

test("改善5: 未分類の例外で PATH 代替しない", async () => {
  const warnings = [];
  const errors = [];
  const commands = [];
  const code = await fetchBinaries.runPostinstall({
    platform: "linux",
    env: { PATH: "/usr/bin" },
    ensure: async () => { throw new TypeError("unexpected implementation error"); },
    spawn: (command) => {
      commands.push(command);
      return { status: 0 };
    },
    warn: (msg) => warnings.push(msg),
    errorLog: (msg) => errors.push(msg),
  });
  assert.equal(code, 1);
  assert.deepEqual(commands, []);
  assert.deepEqual(warnings, []);
  assert.match(errors[0], /unexpected implementation error/u);
});

test("import: 取得失敗を throw し、未対応の戻り値を維持する", async (t) => {
  await withTempDir("akari-fetch-bin-import-", async (dir) => {
    const scriptPath = await createIsolatedMediaBinCopy(dir);
    const { ensureVendorBinaries } = await import(pathToFileURL(scriptPath).href);
    assert.deepEqual(await ensureVendorBinaries({ target: "freebsd-x64" }), {
      ffmpeg: null, ffprobe: null, supported: false,
    });
    t.mock.method(https, "get", () => {
      const request = new EventEmitter();
      process.nextTick(() => request.emit("error", new Error("offline-import-error")));
      return request;
    });
    await assert.rejects(() => ensureVendorBinaries({ target: TARGET }), /offline-import-error/u);
    await seedVendor(dir, TARGET);
    await assert.rejects(() => ensureVendorBinaries({ target: TARGET, force: true }), /offline-import-error/u);
  });
});

test("B5: 実行入口を隔離して postinstall の終了コードを確認する", {
  skip: process.platform === "win32" ? "POSIX の PATH fixture を使用" : false,
}, async (t) => {
  await withTempDir("akari-fetch-bin-cli-", async (dir) => {
    const scriptPath = await createIsolatedMediaBinCopy(dir);
    const bin = path.join(dir, "bin");
    const missing = path.join(dir, "missing-bin");
    await mkdir(bin);
    await mkdir(missing);
    for (const name of ["ffmpeg", "ffprobe"]) {
      const executable = path.join(bin, name);
      await writeFile(executable, '#!/bin/sh\n[ "$1" = "-version" ]\n');
      await chmod(executable, 0o755);
    }

    const run = (extra = {}) => spawnSync(process.execPath, ["--import", POSTINSTALL_PRELOAD.href, scriptPath], {
      env: { PATH: bin, TMPDIR: dir, TEST_PLATFORM: "linux", TEST_HTTP: "offline", ...extra },
      encoding: "utf8",
      timeout: 10_000,
    });

    await t.test("HTTP リクエスト失敗", () => {
      const relaxed = run();
      assert.ifError(relaxed.error);
      assert.equal(relaxed.status, 0, relaxed.stderr);
      assert.match(relaxed.stderr, /同梱版.*PATH.*offline-postinstall-error/u);
      assert.equal(relaxed.stderr.trim().split("\n").length, 1);
      const strict = run({ AKARI_MEDIA_BIN_STRICT: "1" });
      assert.equal(strict.status, 1, strict.stderr);
      assert.match(strict.stderr, /失敗.*offline-postinstall-error/u);
      for (const platform of ["darwin", "win32"]) {
        const other = run({ TEST_PLATFORM: platform });
        assert.equal(other.status, 1, other.stderr);
        assert.match(other.stderr, /失敗.*offline-postinstall-error/u);
      }
    });

    await t.test("明示指定した ffmpeg と ffprobe", () => {
      const explicit = {
        PATH: missing,
        AKARI_FFMPEG_BIN: path.join(bin, "ffmpeg"),
        AKARI_FFPROBE_BIN: path.join(bin, "ffprobe"),
      };
      assert.equal(run(explicit).status, 0);
      const invalid = run({ ...explicit, PATH: bin, AKARI_FFMPEG_BIN: path.join(missing, "ffmpeg") });
      assert.equal(invalid.status, 1);
    });

    await t.test("FFMPEG_PATH は ffmpeg の既存互換指定として使う", () => {
      const explicit = {
        PATH: missing,
        FFMPEG_PATH: path.join(bin, "ffmpeg"),
        AKARI_FFPROBE_BIN: path.join(bin, "ffprobe"),
      };
      const legacy = run(explicit);
      assert.equal(legacy.status, 0, legacy.stderr);
      assert.match(legacy.stderr, /PATH のものを使います/u);
      assert.equal(run({ ...explicit, AKARI_FFMPEG_BIN: path.join(missing, "ffmpeg") }).status, 1);
    });

    await t.test("B2: SHA-256 不一致と rm 失敗が重なっても終了コードは 1", () => {
      const badSha = run({ TEST_HTTP: "bad-sha" });
      assert.equal(badSha.status, 1, badSha.stderr);
      assert.match(badSha.stderr, /sha256 不一致/u);
      const cleanupFailed = run({ TEST_HTTP: "bad-sha", TEST_CLEANUP_FAILURE: "1" });
      assert.equal(cleanupFailed.status, 1, cleanupFailed.stderr);
      assert.match(cleanupFailed.stderr, /sha256 不一致/u);
      assert.match(cleanupFailed.stdout + cleanupFailed.stderr, /EPERM: simulated cleanup failure/u);
      assert.doesNotMatch(cleanupFailed.stderr, /PATH のものを使います/u);
    });

    for (const [mode, reason] of [
      ["truncated", /aborted|premature close|ECONNRESET/u],
      ["write-error", /ENOSPC: simulated write failure/u],
    ]) {
      for (const [policy, extra, status] of [
        ["strict", { AKARI_MEDIA_BIN_STRICT: "1" }, 1],
        ["PATH 完備", {}, 0],
        ["PATH 不足", { PATH: missing }, 1],
      ]) {
        await t.test(`B3: ${mode} / ${policy}`, () => {
          const result = run({ TEST_HTTP: mode, ...extra });
          assert.ifError(result.error);
          assert.equal(result.status, status, result.stderr);
          assert.match(result.stderr, reason);
          assert.match(result.stderr, status === 0 ? /PATH のものを使います/u : /バイナリ取得に失敗/u);
          assert.doesNotMatch(result.stdout, /完了/u);
        });
      }
    }

    await t.test("配置済み vendor は隔離コピー内で再現する", async () => {
      for (const platform of ["linux", "darwin"]) {
        await seedVendor(dir, `${platform}-x64`);
        const result = run({ TEST_PLATFORM: platform });
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /完了/u);
        assert.equal(result.stderr, "");
      }
    });
  });
});
