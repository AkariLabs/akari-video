import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as fetchBinaries from "../scripts/fetch-binaries.mjs";
import { VENDOR_ROOT } from "../src/binary-manifest.mjs";

const FETCH_SCRIPT_PATH = fileURLToPath(new URL("../scripts/fetch-binaries.mjs", import.meta.url));

function hasPythonLzma() {
  const res = spawnSync("python3", ["-c", "import lzma, tarfile"], { stdio: "ignore" });
  return !res.error && res.status === 0;
}

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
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
    const manifest = {
      "linux-x64": {
        entries: {
          ffmpeg: {
            url: "https://github.com/example/ffmpeg.tar.xz",
            sha256: expectedSha,
            member: "pkg/bin/ffmpeg",
          },
          ffprobe: {
            url: "https://github.com/example/ffmpeg.tar.xz",
            sha256: expectedSha,
            member: "pkg/bin/ffprobe",
          },
        },
      },
    };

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

test("extractArchive: tar も python3 も失敗（または python3 不在）なら 1 回だけ試して例外を投げる", () => {
  assert.equal(typeof fetchBinaries.extractArchive, "function", "extractArchive が公開されている");

  const calls = [];
  assert.throws(
    () =>
      fetchBinaries.extractArchive("/tmp/fake.tar.xz", "/tmp/out", {
        platform: "linux",
        members: ["pkg/bin/ffmpeg"],
        spawn: (cmd) => {
          calls.push(cmd);
          if (cmd === "tar") return { status: 2 };
          const err = new Error("spawn python3 ENOENT");
          err.code = "ENOENT";
          return { error: err, status: null };
        },
      }),
    /tar .*失敗[\s\S]*python3/,
  );
  assert.deepEqual(calls, ["tar", "python3"]);
});

test(
  "extractArchive (実 python3 検証): 実 .tar.xz から要求した member だけを取り出し、パストラバーサルを拒否する",
  { skip: !hasPythonLzma() ? "python3 (lzma + tarfile) が無いためスキップ" : false },
  async () => {
    assert.equal(typeof fetchBinaries.extractArchive, "function", "extractArchive が公開されている");

    await withTempDir("akari-fetch-bin-real-py-", async (dir) => {
      const archivePath = path.join(dir, "sample.tar.xz");
      const createScript = `
import io, lzma, sys, tarfile
with lzma.open(sys.argv[1], "wb") as xz:
    with tarfile.open(fileobj=xz, mode="w|") as tf:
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
      assert.equal(built.status, 0, built.stderr);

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

test("runPostinstall: linux + PATH に ffmpeg/ffprobe 両方あり → 警告を出して exit 0", async () => {
  assert.equal(typeof fetchBinaries.runPostinstall, "function", "runPostinstall が公開されている");

  const warnings = [];
  const errors = [];
  const code = await fetchBinaries.runPostinstall({
    platform: "linux",
    env: { PATH: "/usr/bin" },
    ensure: async () => {
      throw new Error("tar --no-same-owner -xf /tmp/ffmpeg.tar.xz が失敗しました（exit 2）\n2行目の詳細");
    },
    spawn: (cmd, args) => {
      if ((cmd === "ffmpeg" || cmd === "ffprobe") && args[0] === "-version") {
        return { status: 0 };
      }
      return { status: 1 };
    },
    warn: (msg) => warnings.push(msg),
    errorLog: (msg) => errors.push(msg),
  });

  assert.equal(code, 0);
  assert.equal(errors.length, 0);
  assert.equal(warnings.length, 1);
  assert.ok(!warnings[0].includes("\n"), "警告は 1 行であること");
  assert.match(warnings[0], /同梱版/);
  assert.match(warnings[0], /PATH/);
  assert.match(warnings[0], /tar --no-same-owner -xf \/tmp\/ffmpeg\.tar\.xz が失敗しました（exit 2）/);
  assert.doesNotMatch(warnings[0], /2行目の詳細/);
});

test("runPostinstall: linux + AKARI_FFMPEG_BIN / AKARI_FFPROBE_BIN 明示指定が両方有効なら exit 0、無効なら exit 1", async () => {
  assert.equal(typeof fetchBinaries.runPostinstall, "function", "runPostinstall が公開されている");

  const warnings = [];
  const okCode = await fetchBinaries.runPostinstall({
    platform: "linux",
    env: {
      PATH: "",
      AKARI_FFMPEG_BIN: "/opt/custom/ffmpeg",
      AKARI_FFPROBE_BIN: "/opt/custom/ffprobe",
    },
    ensure: async () => {
      throw new Error("GET https://github.com/example.tar.xz -> HTTP 503");
    },
    spawn: (cmd, args) => {
      if ((cmd === "/opt/custom/ffmpeg" || cmd === "/opt/custom/ffprobe") && args[0] === "-version") {
        return { status: 0 };
      }
      return { status: 127 };
    },
    warn: (msg) => warnings.push(msg),
    errorLog: () => {},
  });
  assert.equal(okCode, 0);
  assert.equal(warnings.length, 1);

  // AKARI_FFMPEG_BIN が壊れているとき、PATH 上の ffmpeg に勝手に逃げて成功扱いしないこと
  const badExplicitCode = await fetchBinaries.runPostinstall({
    platform: "linux",
    env: {
      PATH: "/usr/bin",
      AKARI_FFMPEG_BIN: "/no/such/ffmpeg",
    },
    ensure: async () => {
      throw new Error("GET https://github.com/example.tar.xz -> HTTP 503");
    },
    spawn: (cmd, args) => {
      if ((cmd === "ffmpeg" || cmd === "ffprobe") && args[0] === "-version") {
        return { status: 0 };
      }
      const err = new Error("ENOENT");
      err.code = "ENOENT";
      return { error: err, status: null };
    },
    warn: () => {},
    errorLog: () => {},
  });
  assert.equal(badExplicitCode, 1);
});

test("runPostinstall: linux でも ffmpeg / ffprobe の片方でも欠ける・-version 失敗なら exit 1", async () => {
  assert.equal(typeof fetchBinaries.runPostinstall, "function", "runPostinstall が公開されている");

  for (const available of [new Set(["ffmpeg"]), new Set(["ffprobe"]), new Set()]) {
    const warnings = [];
    const errors = [];
    const code = await fetchBinaries.runPostinstall({
      platform: "linux",
      env: { PATH: "/usr/bin" },
      ensure: async () => {
        throw new Error("network down");
      },
      spawn: (cmd, args) => {
        if (available.has(cmd) && args[0] === "-version") return { status: 0 };
        const err = new Error(`spawn ${cmd} ENOENT`);
        err.code = "ENOENT";
        return { error: err, status: null };
      },
      warn: (msg) => warnings.push(msg),
      errorLog: (msg) => errors.push(msg),
    });
    assert.equal(code, 1, `available=${[...available].join(",")}`);
    assert.equal(warnings.length, 0);
    assert.equal(errors.length, 1);
  }
});

test("runPostinstall: darwin / win32 では PATH に両方あっても従来どおり exit 1", async () => {
  assert.equal(typeof fetchBinaries.runPostinstall, "function", "runPostinstall が公開されている");

  for (const platform of ["darwin", "win32"]) {
    const warnings = [];
    const errors = [];
    const code = await fetchBinaries.runPostinstall({
      platform,
      env: { PATH: "/usr/bin" },
      ensure: async () => {
        throw new Error("download failed");
      },
      spawn: () => ({ status: 0 }),
      warn: (msg) => warnings.push(msg),
      errorLog: (msg) => errors.push(msg),
    });
    assert.equal(code, 1, `platform=${platform}`);
    assert.equal(warnings.length, 0);
    assert.equal(errors.length, 1);
  }
});

test("runPostinstall: sha256 不一致と manifest 不整合は linux + PATH 完備でも必ず exit 1", async () => {
  assert.equal(typeof fetchBinaries.runPostinstall, "function", "runPostinstall が公開されている");
  assert.equal(typeof fetchBinaries.fetchVendorBinaries, "function", "fetchVendorBinaries が公開されている");

  await withTempDir("akari-fetch-bin-integrity-", async (dir) => {
    const vendorRoot = path.join(dir, "vendor");

    // 1) 実 sha256 検証不一致
    const badShaManifest = {
      "linux-x64": {
        entries: {
          ffmpeg: {
            url: "https://github.com/example/ffmpeg.tar.xz",
            sha256: "0".repeat(64),
            member: "pkg/bin/ffmpeg",
          },
          ffprobe: {
            url: "https://github.com/example/ffmpeg.tar.xz",
            sha256: "0".repeat(64),
            member: "pkg/bin/ffprobe",
          },
        },
      },
    };
    const shaWarnings = [];
    const shaCode = await fetchBinaries.runPostinstall({
      platform: "linux",
      env: { PATH: "/usr/bin" },
      ensure: ({ log }) =>
        fetchBinaries.fetchVendorBinaries({
          target: "linux-x64",
          vendorRoot,
          manifest: badShaManifest,
          platform: "linux",
          log,
          downloadFile: async (_url, destPath) => {
            await writeFile(destPath, "tampered-archive");
          },
        }),
      spawn: () => ({ status: 0 }),
      log: () => {},
      warn: (msg) => shaWarnings.push(msg),
      errorLog: () => {},
    });
    assert.equal(shaCode, 1, "sha256 不一致は必ず exit 1");
    assert.equal(shaWarnings.length, 0);

    // 2) manifest 不整合（同一 URL で sha256 食い違い）
    const inconsistentManifest = {
      "linux-x64": {
        entries: {
          ffmpeg: {
            url: "https://github.com/example/ffmpeg.tar.xz",
            sha256: "a".repeat(64),
            member: "pkg/bin/ffmpeg",
          },
          ffprobe: {
            url: "https://github.com/example/ffmpeg.tar.xz",
            sha256: "b".repeat(64),
            member: "pkg/bin/ffprobe",
          },
        },
      },
    };
    const manifestWarnings = [];
    const manifestCode = await fetchBinaries.runPostinstall({
      platform: "linux",
      env: { PATH: "/usr/bin" },
      ensure: ({ log }) =>
        fetchBinaries.fetchVendorBinaries({
          target: "linux-x64",
          vendorRoot,
          manifest: inconsistentManifest,
          platform: "linux",
          log,
          downloadFile: async () => {
            throw new Error("should not download when manifest is inconsistent");
          },
        }),
      spawn: () => ({ status: 0 }),
      log: () => {},
      warn: (msg) => manifestWarnings.push(msg),
      errorLog: () => {},
    });
    assert.equal(manifestCode, 1, "manifest 不整合は必ず exit 1");
    assert.equal(manifestWarnings.length, 0);
  });
});

test("runPostinstall: AKARI_MEDIA_BIN_STRICT=1 のときは linux + PATH 完備でも緩和せず exit 1", async () => {
  assert.equal(typeof fetchBinaries.runPostinstall, "function", "runPostinstall が公開されている");

  const warnings = [];
  const errors = [];
  const code = await fetchBinaries.runPostinstall({
    platform: "linux",
    env: { PATH: "/usr/bin", AKARI_MEDIA_BIN_STRICT: "1" },
    ensure: async () => {
      throw new Error("network unreachable");
    },
    spawn: () => ({ status: 0 }),
    warn: (msg) => warnings.push(msg),
    errorLog: (msg) => errors.push(msg),
  });

  assert.equal(code, 1);
  assert.equal(warnings.length, 0);
  assert.equal(errors.length, 1);
});

test("import 経路: ensureVendorBinaries() は失敗時に常に throw し、シグネチャと未対応 target の戻り値も保たれる", async (t) => {
  // 未対応 target の戻り値契約
  const unsupported = await fetchBinaries.ensureVendorBinaries({ target: "freebsd-x64" });
  assert.deepEqual(unsupported, { ffmpeg: null, ffprobe: null, supported: false });

  // ネットワークに出ないよう https.get を差し替え、linux-x64 でも throw することを確認
  const linuxVendorDir = path.join(VENDOR_ROOT, "linux-x64");
  const vendorRootExisted = existsSync(VENDOR_ROOT);
  const linuxVendorExisted = existsSync(linuxVendorDir);

  const mockedGet = t.mock.method(https, "get", () => {
    const req = new EventEmitter();
    process.nextTick(() => req.emit("error", new Error("simulated offline import failure")));
    return req;
  });

  try {
    await assert.rejects(
      () => fetchBinaries.ensureVendorBinaries({ target: "linux-x64", force: true }),
      /simulated offline import failure/,
    );
  } finally {
    mockedGet.mock.restore();
    if (!linuxVendorExisted && existsSync(linuxVendorDir)) {
      await rm(linuxVendorDir, { recursive: true, force: true });
    }
    if (!vendorRootExisted && existsSync(VENDOR_ROOT)) {
      await rm(VENDOR_ROOT, { recursive: true, force: true });
    }
  }
});

test(
  "postinstall 直接実行（isMainModule 実サブプロセス・オフライン）: linux + PATH 完備で exit 0、strict=1 や sha256 不一致で exit 1",
  { skip: process.platform === "win32" ? "POSIX シェルスクリプト fixture を使うため" : false },
  async () => {
    const linuxVendorDir = path.join(VENDOR_ROOT, "linux-x64");
    const vendorRootExisted = existsSync(VENDOR_ROOT);
    const linuxVendorExisted = existsSync(linuxVendorDir);
    if (linuxVendorExisted) {
      // 実機の vendor/linux-x64 を壊さないため、既に存在する環境では alreadyPresent 分岐を避ける必要がないか確認
      const hasBoth =
        existsSync(path.join(linuxVendorDir, "ffmpeg")) && existsSync(path.join(linuxVendorDir, "ffprobe"));
      if (hasBoth) return;
    }

    await withTempDir("akari-fetch-bin-cli-", async (dir) => {
      const binDir = path.join(dir, "bin");
      await mkdir(binDir, { recursive: true });
      for (const name of ["ffmpeg", "ffprobe"]) {
        const p = path.join(binDir, name);
        await writeFile(p, "#!/bin/sh\nif [ \"$1\" = \"-version\" ]; then exit 0; fi\nexit 1\n");
        await chmod(p, 0o755);
      }

      const preloadPath = path.join(dir, "offline-preload.mjs");
      await writeFile(
        preloadPath,
        [
          'import { EventEmitter } from "node:events";',
          'import https from "node:https";',
          'import { PassThrough } from "node:stream";',
          'Object.defineProperty(process, "platform", { value: process.env.TEST_FAKE_PLATFORM || "linux", configurable: true });',
          'Object.defineProperty(process, "arch", { value: "x64", configurable: true });',
          "https.get = (_url, _opts, cb) => {",
          "  const req = new EventEmitter();",
          "  process.nextTick(() => {",
          '    if (process.env.TEST_HTTP_MODE === "bad-sha256") {',
          "      const res = new PassThrough();",
          "      res.statusCode = 200;",
          "      res.headers = {};",
          "      cb(res);",
          '      res.end(Buffer.from("corrupted-bytes"));',
          "      return;",
          "    }",
          '    req.emit("error", new Error("offline-postinstall-error"));',
          "  });",
          "  return req;",
          "};",
        ].join("\n"),
      );
      const preloadUrl = pathToFileURL(preloadPath).href;

      const baseChildEnv = (extra = {}) => {
        const env = { ...process.env, PATH: binDir, TEST_FAKE_PLATFORM: "linux", ...extra };
        delete env.AKARI_FFMPEG_BIN;
        delete env.AKARI_FFPROBE_BIN;
        delete env.FFMPEG_PATH;
        if (!("AKARI_MEDIA_BIN_STRICT" in extra)) delete env.AKARI_MEDIA_BIN_STRICT;
        return env;
      };

      try {
        // 1) linux + PATH に両方あり → exit 0 + 警告
        const relaxed = spawnSync(process.execPath, ["--import", preloadUrl, FETCH_SCRIPT_PATH], {
          env: baseChildEnv(),
          encoding: "utf8",
        });
        assert.equal(relaxed.status, 0, `expected exit 0, stderr=${relaxed.stderr}`);
        assert.match(relaxed.stderr, /同梱版/);
        assert.match(relaxed.stderr, /PATH/);
        assert.match(relaxed.stderr, /offline-postinstall-error/);

        // 2) AKARI_MEDIA_BIN_STRICT=1 → exit 1
        const strict = spawnSync(process.execPath, ["--import", preloadUrl, FETCH_SCRIPT_PATH], {
          env: baseChildEnv({ AKARI_MEDIA_BIN_STRICT: "1" }),
          encoding: "utf8",
        });
        assert.equal(strict.status, 1);

        // 3) sha256 不一致 → exit 1
        const badSha = spawnSync(process.execPath, ["--import", preloadUrl, FETCH_SCRIPT_PATH], {
          env: baseChildEnv({ TEST_HTTP_MODE: "bad-sha256" }),
          encoding: "utf8",
        });
        assert.equal(badSha.status, 1);
        assert.match(badSha.stderr, /sha256 不一致/);

        // 4) darwin → PATH に両方あっても exit 1
        const darwinVendorDir = path.join(VENDOR_ROOT, "darwin-x64");
        const darwinVendorExisted = existsSync(darwinVendorDir);
        try {
          const onDarwin = spawnSync(process.execPath, ["--import", preloadUrl, FETCH_SCRIPT_PATH], {
            env: baseChildEnv({ TEST_FAKE_PLATFORM: "darwin" }),
            encoding: "utf8",
          });
          assert.equal(onDarwin.status, 1);
        } finally {
          if (!darwinVendorExisted && existsSync(darwinVendorDir)) {
            await rm(darwinVendorDir, { recursive: true, force: true });
          }
        }
      } finally {
        if (!linuxVendorExisted && existsSync(linuxVendorDir)) {
          await rm(linuxVendorDir, { recursive: true, force: true });
        }
        if (!vendorRootExisted && existsSync(VENDOR_ROOT)) {
          await rm(VENDOR_ROOT, { recursive: true, force: true });
        }
      }
    });
  },
);
