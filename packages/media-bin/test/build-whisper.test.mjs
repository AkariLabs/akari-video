import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as builder from "../scripts/build-whisper.mjs";

const payload = "fixture archive";
const source = { tag: "fixture", url: "https://example.invalid/source.tar.gz", sha256: createHash("sha256").update(payload).digest("hex") };
const validLdd = {
  "linux-x64": [
    "linux-vdso.so.1 (0x0000)",
    "libm.so.6 => /lib/x86_64-linux-gnu/libm.so.6 (0x0000)",
    "libc.so.6 => /lib/x86_64-linux-gnu/libc.so.6 (0x0000)",
    "/lib64/ld-linux-x86-64.so.2 (0x0000)",
  ].join("\n"),
  "linux-arm64": [
    "linux-vdso.so.1 (0x0000)",
    "libm.so.6 => /lib/aarch64-linux-gnu/libm.so.6 (0x0000)",
    "libc.so.6 => /lib/aarch64-linux-gnu/libc.so.6 (0x0000)",
    "/lib/ld-linux-aarch64.so.1 (0x0000)",
  ].join("\n"),
};

async function fixture(t, { target = "linux-x64", missing = [], helpStatus = () => 0,
  ldd = { status: 0, stdout: validLdd[target] } } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "akari-whisper-build-test-"));
  const outDir = path.join(root, "output");
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  const log = [];
  const spawn = (command, args) => {
    calls.push([command, args]);
    if (missing.includes(command)) return { error: Object.assign(new Error("missing"), { code: "ENOENT" }) };
    if (command === "tar") mkdirSync(path.join(args[args.indexOf("-C") + 1], "source"));
    if (command === "cmake" && args[0] === "--build") {
      mkdirSync(path.join(args[1], "bin"), { recursive: true });
      writeFileSync(path.join(args[1], "bin", "whisper-cli"), "whisper-fixture");
    }
    if (command === "ldd") return ldd;
    if (args[0] === "--help") return { status: helpStatus(command), stderr: "fixture" };
    return { status: 0 };
  };
  return {
    calls, log, outDir, root,
    options: { outDir, target, env: { PATH: "/usr/bin:/bin" }, spawn, source, log: line => log.push(line),
      downloadFile: async (_url, dest) => writeFileSync(dest, payload) },
  };
}

test("Linux x64 and arm64 are eligible, while Windows and other Linux targets skip", async t => {
  for (const target of ["linux-x64", "linux-arm64", "darwin-arm64"]) {
    const f = await fixture(t, { missing: ["cmake"] });
    assert.deepEqual(await builder.buildWhisperCli({ ...f.options, target }), { supported: false, reason: "cmake-missing" });
    assert.match(f.log.join("\n"), /cmake/);
  }
  for (const target of ["win32-x64", "linux-riscv64"]) {
    const f = await fixture(t);
    assert.deepEqual(await builder.buildWhisperCli({ ...f.options, target }), { supported: false, reason: "not-darwin" });
    assert.deepEqual(f.calls, []);
  }
});

test("Linux builder never runs cmake from its working directory", { skip: process.platform === "win32" }, async t => {
  const f = await fixture(t);
  const missingDir = path.join(f.root, "missing");
  const marker = path.join(f.root, "cmake-ran");
  await writeFile(path.join(f.root, "cmake"), "#!/bin/sh\n: > cmake-ran\n", { mode: 0o755 });
  for (const PATH of [`${missingDir}:`, `.:${missingDir}`, ":.", "", undefined]) {
    await t.test(`PATH=${JSON.stringify(PATH)}`, async () => {
      await rm(marker, { force: true });
      const result = await builder.buildWhisperCli({
        ...f.options,
        env: { PATH, CC: path.join(missingDir, "cc") },
        spawn: (command, args, options) => spawnSync(command, args, { ...options, cwd: f.root }),
        downloadFile: () => assert.fail("unexpected download"),
      });
      assert.deepEqual(result, { supported: false, reason: "cmake-missing" });
      await assert.rejects(stat(marker), { code: "ENOENT" });
    });
  }
});

test("Linux builder sanitizes PATH for every child process without mutating the caller environment", async t => {
  const f = await fixture(t);
  const env = { PATH: ":/tools/bin:.:relative::/usr/bin:", KEEP: "value" };
  const result = await builder.buildWhisperCli({ ...f.options, portable: true, env, spawn(command, args, options) {
    assert.equal(options.env.PATH, "/tools/bin:/usr/bin", command);
    assert.equal(options.env.KEEP, "value", command);
    return f.options.spawn(command, args);
  } });
  assert.equal(result.supported, true);
  assert.equal(env.PATH, ":/tools/bin:.:relative::/usr/bin:");
});

test("missing CMake on Linux gives a localized pip hint without trying to install it", async t => {
  for (const [AKARI_LANG, message] of [["en", /CMake was not found/], ["ja", /CMake が見つかりません/]]) {
    const f = await fixture(t, { missing: ["cmake"] });
    const result = await builder.buildWhisperCli({ ...f.options, env: { ...f.options.env, AKARI_LANG } });
    assert.deepEqual(result, { supported: false, reason: "cmake-missing" });
    assert.deepEqual(f.calls, [["cmake", ["--version"]]]);
    assert.match(f.log.join("\n"), message);
    assert.match(f.log.join("\n"), /\n[^\n]*python3 -m pip install --user cmake/);
  }
});

test("a missing C or C++ compiler is reported before downloading", async t => {
  for (const [missing, reason, name] of [
    [["cc", "gcc", "clang"], "c-compiler-missing", "C compiler"],
    [["c++", "g++", "clang++"], "cxx-compiler-missing", "C++ compiler"],
  ]) {
    const f = await fixture(t, { missing });
    const result = await builder.buildWhisperCli({ ...f.options, downloadFile: () => assert.fail("unexpected download") });
    assert.deepEqual(result, { supported: false, reason });
    assert.ok(f.log.join("\n").includes(name));
  }
});

test("native and portable builds use the requested output directory and distinct compiler flags", async t => {
  for (const [target, portable] of [["linux-x64", false], ["linux-x64", true], ["linux-arm64", true]]) {
    const f = await fixture(t, { target });
    const result = await builder.buildWhisperCli({ ...f.options, portable });
    assert.equal(result.whisperCli, path.join(f.outDir, "whisper-cli"));
    assert.equal(await readFile(result.whisperCli, "utf8"), "whisper-fixture");
    const [, configure] = f.calls.find(([command, args]) => command === "cmake" && args[0] === "-S");
    for (const flag of ["-DBUILD_SHARED_LIBS=OFF", "-DGGML_CUDA=OFF", "-DGGML_VULKAN=OFF", "-DGGML_BLAS=OFF", "-DGGML_CCACHE=OFF",
      `-DGGML_NATIVE=${portable ? "OFF" : "ON"}`]) assert.ok(configure.includes(flag), flag);
    assert.equal(f.calls.some(([command]) => command === "ldd"), portable);
    if (portable) {
      assert.ok(f.log.some(line => line.endsWith(validLdd[target])));
      assert.ok(configure.includes("-DGGML_OPENMP=OFF"));
      assert.ok(configure.includes("-DCMAKE_EXE_LINKER_FLAGS=-static-libstdc++ -static-libgcc"));
      const march = target === "linux-x64" ? "x86-64" : "armv8-a";
      assert.ok(configure.includes(`-DCMAKE_C_FLAGS=-march=${march}`));
      assert.ok(configure.includes(`-DCMAKE_CXX_FLAGS=-march=${march}`));
      const archFlags = target === "linux-x64"
        ? ["-DGGML_SSE42=OFF", "-DGGML_AVX=OFF", "-DGGML_AVX2=OFF", "-DGGML_FMA=OFF", "-DGGML_F16C=OFF", "-DGGML_BMI2=OFF"]
        : ["-DGGML_CPU_ARM_ARCH=armv8-a"];
      for (const flag of archFlags) assert.ok(configure.includes(flag), flag);
    }
  }
});

test("CLI flags and environment select portable mode, --out, and --work-dir", () => {
  assert.deepEqual(builder.parseBuildArgs(["--portable", "--out", "/custom/bin", "--work-dir", "/custom/build", "--force"],
    { AKARI_WHISPER_WORK_DIR: "/environment/build" }),
    { portable: true, outDir: "/custom/bin", workDir: "/custom/build", force: true, reportSkip: false });
  assert.equal(builder.parseBuildArgs([], { AKARI_WHISPER_PORTABLE: "1" }).portable, true);
  assert.throws(() => builder.parseBuildArgs(["--out"], {}), /--out/);
});

test("the builder reports missing CMake to its parent and exits successfully", {
  skip: !["linux", "darwin"].includes(process.platform) || !["arm64", "x64"].includes(process.arch),
}, async t => {
  const f = await fixture(t);
  const script = fileURLToPath(new URL("../scripts/build-whisper.mjs", import.meta.url));
  const missing = path.join(f.root, "empty-path");
  const result = spawnSync(process.execPath, [script, "--out", f.outDir, "--report-skip"], {
    env: { PATH: missing, AKARI_LANG: "en" }, stdio: ["ignore", "pipe", "pipe", "pipe"], encoding: "utf8",
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output[3], "cmake-missing");
  assert.match(result.stdout, /cmake-missing/);
});

test("Linux extracts as the current user in the selected work directory and cleans it up", async t => {
  for (const choice of ["workDir", "AKARI_WHISPER_WORK_DIR", "TMPDIR"]) {
    const f = await fixture(t);
    const parent = path.join(f.root, choice);
    const env = { ...f.options.env, TMPDIR: f.root };
    const options = { ...f.options, env };
    if (choice === "workDir") {
      options.workDir = parent;
      env.AKARI_WHISPER_WORK_DIR = f.root;
    } else {
      env[choice] = parent;
    }
    await builder.buildWhisperCli(options);
    const [, tar] = f.calls.find(([command]) => command === "tar");
    assert.ok(tar.includes("--no-same-owner"));
    const sourceDir = tar[tar.indexOf("-C") + 1];
    const workDir = path.dirname(sourceDir);
    assert.equal(path.dirname(workDir), parent);
    await assert.rejects(stat(workDir), { code: "ENOENT" });
  }
});

test("Linux reuses existing output only after it passes --help", async t => {
  for (const status of [0, 1]) {
    const f = await fixture(t, { helpStatus: command => command === dest ? status : 0 });
    const dest = path.join(f.outDir, "whisper-cli");
    await mkdir(f.outDir);
    await writeFile(dest, "existing", { mode: 0o755 });
    const result = await builder.buildWhisperCli(f.options);
    assert.deepEqual(f.calls[0], [dest, ["--help"]]);
    if (status === 0) {
      assert.equal(result.skipped, true);
      assert.equal(f.calls.length, 1);
      assert.equal(await readFile(dest, "utf8"), "existing");
    } else {
      assert.equal(result.supported, true);
      assert.equal(await readFile(dest, "utf8"), "whisper-fixture");
    }
  }
});

test("Linux rejects failing help and unexpected or unresolved shared libraries before publication", async t => {
  for (const [setup, pattern] of [
    [{ helpStatus: () => 1 }, /--help/],
    [{ ldd: { status: 1, stderr: "ldd failure" } }, /ldd/],
    [{ ldd: { status: 0, stdout: `${validLdd["linux-x64"]}\nlibstdc++.so.6 => /lib/libstdc++.so.6 (0x0)` } }, /libstdc\+\+/],
    [{ ldd: { status: 0, stdout: "libc.so.6 => not found" } }, /not found/],
  ]) {
    const f = await fixture(t, setup);
    await assert.rejects(builder.buildWhisperCli({ ...f.options, portable: true }), pattern);
    await assert.rejects(readFile(path.join(f.outDir, "whisper-cli")), { code: "ENOENT" });
  }
});

test("portable build still verifies --help when ldd is unavailable", async t => {
  const f = await fixture(t, { missing: ["ldd"] });
  assert.equal((await builder.buildWhisperCli({ ...f.options, portable: true })).supported, true);
  assert.ok(f.calls.some(([, args]) => args[0] === "--help"));
});
