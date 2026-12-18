import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, readlink, symlink, unlink, writeFile, mkdir } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build, version as esbuildVersion } from "esbuild";

import { t as toolsText } from "../../i18n/index.mjs";
import { fetchVendorBinaries } from "../../media-bin/scripts/fetch-binaries.mjs";
import { BINARY_MANIFEST } from "../../media-bin/src/binary-manifest.mjs";
import { runMediaCli } from "../bin/media.mjs";
import { runToolsCli } from "../bin/tools.mjs";
import { WHISPER_MODEL, installWhisperModel } from "../src/media/whisper-model.mjs";
import { resolveWhisper, transcribeMedia } from "../src/media/transcribe.mjs";
import { fixture } from "./fixtures/transcribe-compare/helpers.mjs";

const sink = () => { const chunks = []; return { chunks, write: (text) => { chunks.push(text); } }; };
const fakeModel = (body) => ({ file: "ggml-fake.bin", url: "https://example.invalid/ggml-fake.bin", sha256: createHash("sha256").update(body).digest("hex") });
const fakeFetch = (body, calls = []) => async (url) => { calls.push(url); return new Response(body, { status: 200, headers: { "content-length": String(body.length) } }); };
const tempHome = async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "akari-whisper-cli-"));
  t.after(() => import("node:fs/promises").then(({ rm }) => rm(home, { recursive: true, force: true })));
  return home;
};

test("the shipped model definition is the large-v3-turbo q5_0 pin", () => {
  assert.equal(WHISPER_MODEL.file, "ggml-large-v3-turbo-q5_0.bin");
  assert.match(WHISPER_MODEL.sha256, /^[0-9a-f]{64}$/);
  assert.ok(WHISPER_MODEL.url.endsWith(`/${WHISPER_MODEL.file}`));
  assert.equal(WHISPER_MODEL.mirrorUrl, `https://github.com/AkariLabs/akari-video/releases/download/tools-whisper-linux-1.9.2/${WHISPER_MODEL.file}`);
});

test("install whisper downloads, verifies, and is idempotent", async (t) => {
  const home = await tempHome(t);
  const body = Buffer.from("fake ggml payload");
  const model = fakeModel(body);
  const calls = [];
  const out = sink(); const err = sink();
  const options = { platform: "darwin", env: {}, homeDir: home, fetchImpl: fakeFetch(body, calls), whisperModel: model };
  const code = await runToolsCli(["install", "whisper", "--json"], { ...options, stdout: out, stderr: err });
  assert.equal(code, 0);
  const destination = path.join(home, ".akari", "tools", "models", model.file);
  assert.deepEqual(await readFile(destination), body);
  assert.equal(JSON.parse(out.chunks.join("")).outcome, "installed");
  assert.deepEqual(await readdir(path.dirname(destination)), [model.file]);
  assert.ok(err.chunks.some((line) => /100%/.test(line)));

  const again = sink();
  assert.equal(await runToolsCli(["install", "whisper", "--json"], { ...options, stdout: again, stderr: sink() }), 0);
  assert.equal(JSON.parse(again.chunks.join("")).outcome, "unchanged");
  assert.equal(calls.length, 1);
});

test("install whisper rejects a checksum mismatch and leaves nothing behind", async (t) => {
  const home = await tempHome(t);
  const model = fakeModel(Buffer.from("expected"));
  const result = await installWhisperModel({ homeDir: home, env: {}, fetchImpl: fakeFetch(Buffer.from("tampered")), model });
  assert.equal(result.outcome, "failed");
  assert.deepEqual(await readdir(path.join(home, ".akari", "tools", "models")), []);
  const http = await installWhisperModel({ homeDir: home, env: {}, fetchImpl: async () => new Response("no", { status: 404 }), model });
  assert.equal(http.outcome, "failed");
  assert.match(http.message, /404/);
});

test("Whisper model mirror is used only for source access failures", async t => {
  const body = Buffer.from("verified model");
  const model = { ...fakeModel(body), mirrorUrl: "https://mirror.invalid/ggml-fake.bin" };
  const response = status => () => new Response(null, { status });
  const connectionFailure = code => () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) }); };
  const ok = () => new Response(body);
  for (const [name, primary, mirror, expectedSource] of [
    ["HTTP 403", response(403), ok, model.mirrorUrl],
    ["ENOTFOUND", connectionFailure("ENOTFOUND"), ok, model.mirrorUrl],
    ["ECONNREFUSED", connectionFailure("ECONNREFUSED"), ok, model.mirrorUrl],
    ["timeout", connectionFailure("UND_ERR_CONNECT_TIMEOUT"), ok, model.mirrorUrl],
    ["checksum mismatch", () => new Response("corrupted"), null, null],
    ["HTTP 404", response(404), null, null],
    ["both hosts return HTTP 403", response(403), response(403), null],
    ["mirror checksum mismatch", response(403), () => new Response("corrupted"), null],
    ["body timeout", () => new Response(new ReadableStream({
      pull: controller => controller.error(Object.assign(new Error("body timed out"), { code: "ETIMEDOUT" })),
    })), ok, model.mirrorUrl],
    ["primary success", ok, null, model.url],
  ]) {
    await t.test(name, async t => {
      const calls = [];
      const result = await installWhisperModel({
        homeDir: await tempHome(t), env: {}, model,
        fetchImpl: async url => {
          calls.push(url);
          return (url === model.url ? primary : mirror)();
        },
      });
      assert.deepEqual(calls, mirror ? [model.url, model.mirrorUrl] : [model.url]);
      if (expectedSource) {
        assert.equal(result.outcome, "installed");
        assert.deepEqual(await readFile(result.path), body);
        if (expectedSource === model.url) {
          assert.equal(result.message, toolsText("tools.whisper.cli.installed", { path: result.path }));
          assert.doesNotMatch(result.message, /example\.invalid|mirror\.invalid/);
        } else {
          assert.match(result.message, /mirror\.invalid/);
          assert.doesNotMatch(result.message, /example\.invalid/);
        }
        assert.equal(result.message.split("\n").length, 1);
      } else {
        assert.equal(result.outcome, "failed");
        assert.deepEqual(await readdir(path.dirname(result.path)), []);
        if (mirror) {
          assert.match(result.message, /example\.invalid.*403/s);
          assert.match(result.message, /mirror\.invalid/);
          if (name === "both hosts return HTTP 403") assert.match(result.message, /mirror\.invalid.*403/s);
          assert.match(result.message, /WHISPER_CPP_MODEL/);
          assert.ok(result.message.includes(result.path));
        }
      }
    });
  }
});

test("Whisper model write timeout reports a save failure without retrying the download", async t => {
  const homeDir = await tempHome(t);
  const body = Buffer.from("verified model");
  const model = { ...fakeModel(body), mirrorUrl: "https://mirror.invalid/ggml-fake.bin" };
  const calls = [];
  const write = t.mock.method(fs, "write", (_fd, _buffer, _offset, _length, _position, callback) => {
    callback(Object.assign(new Error("destination write timed out"), { code: "ETIMEDOUT" }));
  });
  const result = await installWhisperModel({ homeDir, env: {}, model, fetchImpl: fakeFetch(body, calls) });
  assert.deepEqual(calls, [model.url]);
  assert.equal(write.mock.callCount(), 1);
  assert.equal(result.outcome, "failed");
  assert.equal(result.message, toolsText("tools.whisper.cli.modelSaveFailed", { path: result.path, code: " (ETIMEDOUT)" }));
  assert.deepEqual(await readdir(path.dirname(result.path)), []);
});

test("Whisper model waits for a timed-out attempt to close before writing the mirror", { timeout: 5000 }, async t => {
  const homeDir = await tempHome(t);
  const body = Buffer.from("correct-model-contents");
  const partial = Buffer.from("BAD");
  const model = { ...fakeModel(body), mirrorUrl: "https://mirror.invalid/ggml-fake.bin" };
  const open = fs.open;
  const write = fs.write;
  const close = fs.close;
  const temporaryFiles = [];
  let primaryFd;
  let primaryClosed = false;
  let primaryClosedAtMirror;
  let releasePrimary;
  let primaryResponse;
  t.mock.method(fs, "open", (file, flags, ...args) => {
    if (flags === "w") temporaryFiles.push(file);
    open(file, flags, ...args);
  });
  t.mock.method(fs, "write", (fd, buffer, offset, length, position, callback) => {
    if (buffer.equals(partial)) {
      primaryFd = fd;
      // Release after the mirror writes if it starts early. A serialized retry
      // waits for this simulated slow write to finish before starting.
      const timer = setTimeout(() => releasePrimary(), 200);
      releasePrimary = (afterWrite = () => {}) => {
        clearTimeout(timer);
        releasePrimary = undefined;
        write(fd, buffer, offset, length, position, (...args) => {
          callback(...args);
          afterWrite();
        });
      };
      primaryResponse.error(Object.assign(new Error("body timed out"), { code: "ETIMEDOUT" }));
      return;
    }
    write(fd, buffer, offset, length, position, (...args) => {
      if (releasePrimary) releasePrimary(() => callback(...args));
      else callback(...args);
    });
  });
  t.mock.method(fs, "close", (fd, callback) => {
    close(fd, error => {
      if (fd === primaryFd && !error) primaryClosed = true;
      callback(error);
    });
  });
  const result = await installWhisperModel({
    homeDir, env: {}, model,
    fetchImpl: async url => {
      if (url === model.url) return new Response(new ReadableStream({
        start(controller) {
          primaryResponse = controller;
          controller.enqueue(partial);
        },
      }));
      assert.equal(url, model.mirrorUrl);
      primaryClosedAtMirror = primaryClosed;
      return new Response(body);
    },
  });
  assert.equal(result.outcome, "installed");
  const installed = await readFile(result.path);
  assert.equal(installed.toString(), body.toString());
  assert.equal(createHash("sha256").update(installed).digest("hex"), model.sha256);
  assert.equal(primaryClosedAtMirror, true);
  assert.equal(new Set(temporaryFiles).size, 2);
  assert.deepEqual(await readdir(path.dirname(result.path)), [model.file]);
});

test("Whisper model verifies the mirror's saved bytes before installing", async t => {
  const homeDir = await tempHome(t);
  const body = Buffer.from("verified model");
  const model = { ...fakeModel(body), mirrorUrl: "https://mirror.invalid/ggml-fake.bin" };
  const write = fs.write;
  t.mock.method(fs, "write", (fd, _buffer, _offset, length, position, callback) => {
    write(fd, Buffer.alloc(length, "x"), 0, length, position, callback);
  });
  const result = await installWhisperModel({
    homeDir, env: {}, model,
    fetchImpl: async url => url === model.url ? new Response(null, { status: 403 }) : new Response(body),
  });
  assert.equal(result.outcome, "failed");
  assert.ok(result.message.includes(toolsText("tools.whisper.cli.verifyFailed")));
  assert.deepEqual(await readdir(path.dirname(result.path)), []);
});

test("Whisper model retries a transient EAGAIN while saving", { timeout: 5000 }, async t => {
  const homeDir = await tempHome(t);
  const body = Buffer.from("verified model");
  const model = fakeModel(body);
  const write = fs.write;
  const mock = t.mock.method(fs, "write", (...args) => {
    if (mock.mock.callCount() === 0) {
      queueMicrotask(() => {
        args.at(-1)(Object.assign(new Error("try again"), { code: "EAGAIN" }), 0, args[1]);
      });
      return;
    }
    write(...args);
  });
  const result = await installWhisperModel({ homeDir, env: {}, model, fetchImpl: fakeFetch(body) });
  assert.equal(result.outcome, "installed");
  assert.equal(mock.mock.callCount(), 2);
  assert.deepEqual(await readFile(result.path), body);
});

test("install whisper restarts progress for the mirror", async t => {
  const homeDir = await tempHome(t);
  const body = Buffer.from("0123456789");
  const model = { ...fakeModel(body), mirrorUrl: "https://mirror.invalid/ggml-fake.bin" };
  const headers = { "content-length": String(body.length) };
  const progress = [];
  let primaryResponse;
  const code = await runToolsCli(["install", "whisper"], {
    homeDir, platform: "darwin", env: {}, stdout: sink(), whisperModel: model,
    stderr: { write(line) {
      progress.push(line.trim().split(" ").at(-1));
      if (progress.length === 1) {
        primaryResponse.error(Object.assign(new Error("body timed out"), { code: "ETIMEDOUT" }));
      }
    } },
    fetchImpl: async url => new Response(new ReadableStream({
      start(controller) {
        if (url === model.url) {
          primaryResponse = controller;
          controller.enqueue(body.subarray(0, 8));
        } else {
          controller.enqueue(body.subarray(0, 2));
          controller.enqueue(body.subarray(2));
          controller.close();
        }
      },
    }), { headers }),
  });
  assert.equal(code, 0);
  assert.deepEqual(progress, ["80%", "20%", "100%"]);
});

test("install whisper --json reports a model directory creation failure as one JSON line", async t => {
  const homeDir = await tempHome(t);
  const AKARI_HOME = path.join(homeDir, "custom");
  const models = path.join(AKARI_HOME, "tools", "models");
  await mkdir(path.dirname(models), { recursive: true });
  await writeFile(models, "occupied");
  const stdout = sink();
  const stderr = sink();
  const options = { homeDir, env: { AKARI_HOME }, platform: "darwin", stdout, stderr,
    fetchImpl: () => assert.fail("unexpected model download") };
  assert.equal(await runToolsCli(["install", "whisper", "--json"], options), 1);
  assert.equal(stdout.chunks.length, 1);
  const { ok, outcome, message, path: destination } = JSON.parse(stdout.chunks[0]);
  assert.equal(ok, false);
  assert.equal(outcome, "failed");
  assert.equal(destination, path.join(models, WHISPER_MODEL.file));
  assert.ok(message.includes(models));
  assert.match(message, /AKARI_HOME/);
  assert.deepEqual(stderr.chunks, []);
  assert.equal(await readFile(models, "utf8"), "occupied");
});

test("install whisper leaves a pre-existing download symlink and its target untouched", { skip: process.platform === "win32" }, async t => {
  const homeDir = await tempHome(t);
  const body = Buffer.from("model");
  const model = fakeModel(body);
  const models = path.join(homeDir, ".akari", "tools", "models");
  const existing = path.join(homeDir, "existing");
  const link = path.join(models, `${model.file}.tmp-${process.pid}`);
  await mkdir(models, { recursive: true });
  await writeFile(existing, "keep");
  await symlink(existing, link);

  const result = await installWhisperModel({ homeDir, env: {}, fetchImpl: fakeFetch(body), model });
  assert.equal(result.outcome, "installed");
  assert.equal(await readFile(existing, "utf8"), "keep");
  assert.equal(await readlink(link), existing);
  assert.deepEqual(await readFile(result.path), body);
  assert.deepEqual((await readdir(models)).sort(), [model.file, path.basename(link)].sort());
});

test("status whisper reports a model under ~/.akari/tools/models", async (t) => {
  const home = await tempHome(t);
  const env = { WHISPER_CPP_MODEL: undefined };
  await mkdir(path.join(home, ".akari", "tools", "models"), { recursive: true });
  await writeFile(path.join(home, ".akari", "tools", "models", "ggml-x.bin"), "x");
  const ready = sink();
  assert.equal(await runToolsCli(["status", "whisper", "--json"], { platform: "darwin", env, homeDir: home, stdout: ready, stderr: sink() }), 0);
  assert.equal(JSON.parse(ready.chunks.join("")).state, "ready");
});

test("missing Whisper model status gives the same destination as a refused install", async (t) => {
  const homeDir = await tempHome(t);
  const existsSync = fs.existsSync;
  // The model search also visits shared directories outside the temporary home.
  const sharedModelDirs = [
    path.resolve("..", "share", "whisper-cpp"),
    "/opt/homebrew/share/whisper-cpp",
    "/usr/local/share/whisper-cpp",
  ];
  const isolatedExists = t.mock.method(fs, "existsSync", file => !sharedModelDirs.includes(file) && existsSync(file));
  syncBuiltinESMExports();
  t.after(() => {
    isolatedExists.mock.restore();
    syncBuiltinESMExports();
  });
  const env = { AKARI_HOME: path.join(homeDir, "custom home"), PATH: path.join(homeDir, "empty") };
  const bin = path.join(env.AKARI_HOME, "tools", "bin", "whisper-cli");
  await mkdir(path.dirname(bin), { recursive: true });
  await writeFile(bin, "fixture", { mode: 0o755 });
  const fetchImpl = async () => new Response(null, { status: 403 });
  const spawn = (command, args) => {
    assert.equal(command, bin);
    assert.deepEqual(args, ["--help"]);
    return { status: 0 };
  };
  const options = { env, homeDir, fetchImpl, repoRoot: path.join(homeDir, "repo"), appBin: null, stderr: sink(), spawn };
  for (const [platform, executable] of [["darwin", undefined], ["linux", bin], ["linux", null]]) {
    if (executable === null) await unlink(bin);
    const modelPath = path.join(env.AKARI_HOME, "tools", "models", WHISPER_MODEL.file);
    if (executable !== null) {
      const install = sink();
      assert.equal(await runToolsCli(["install", "whisper", "--json"], { ...options, platform, stdout: install }), 1);
      const failure = JSON.parse(install.chunks.join(""));
      assert.equal(failure.path, modelPath);
      assert.ok(failure.message.includes(modelPath));
    }
    const json = sink();
    assert.equal(await runToolsCli(["status", "whisper", "--json"], { ...options, platform, stdout: json }), 1);
    assert.deepEqual(JSON.parse(json.chunks.join("")), {
      state: "missing", model: null, ...(platform === "linux" ? { bin: executable } : {}), model_path: modelPath,
    });
    const plain = sink();
    assert.equal(await runToolsCli(["status", "whisper"], { ...options, platform, stdout: plain }), 1);
    const lines = plain.chunks.join("").trimEnd().split("\n");
    assert.equal(lines.length, executable ? 3 : 2);
    assert.match(lines[0], /akari tools install whisper/u);
    if (executable) assert.ok(lines[1].includes(executable));
    assert.ok(lines.at(-1).includes(modelPath));
    assert.match(lines.at(-1), /WHISPER_CPP_MODEL/u);
  }
});

test("tools usage mentions install whisper", async () => {
  const out = sink();
  assert.equal(await runToolsCli(["--help"], { stdout: out }), 0);
  assert.match(out.chunks.join(""), /install voice\|whisper/);
  assert.equal(await runToolsCli(["install", "nothing"], { stdout: out, stderr: sink() }), 2);
});

test("media --help works for every subcommand and transcribe lists its real options", async () => {
  for (const command of ["probe", "grab", "filmstrip", "waveform", "transcribe", "transcribe-diff", "transcribe-cuts", "audio-level"]) {
    for (const flag of ["--help", "-h"]) {
      const lines = []; const errors = [];
      assert.equal(await runMediaCli([command, flag], { stdout: (line) => lines.push(line), stderr: (line) => errors.push(line) }), 0, `${command} ${flag}`);
      assert.deepEqual(errors, []);
      assert.match(lines.join("\n"), /akari media/);
    }
  }
  const lines = [];
  await runMediaCli(["transcribe", "--help"], { stdout: (line) => lines.push(line) });
  const text = lines.join("\n");
  for (const option of ["--in", "--out", "--backend", "--lang", "speech-analyzer|whisper-cpp|cloud:<id>"]) assert.ok(text.includes(option), option);
});

test("SpeechAnalyzer failure without whisper explains how to get a model and keeps the original reason", async (t) => {
  const f = await fixture(t, []);
  const reason = '{"error":"Speech model installation request unavailable","code":5}';
  const options = { ...f.options, backend: undefined, speechAnalyzerAvailable: true, whisperAvailable: false, unrecognized: false, uiLanguage: "ja",
    backendRunner: async () => { throw new Error(reason); } };
  await assert.rejects(transcribeMedia(f.target, options), (error) => {
    assert.equal(error.code, "WHISPER_UNAVAILABLE");
    assert.equal(error.cause.message, reason);
    for (const expected of [reason, "akari tools install whisper", "WHISPER_CPP_MODEL", ".akari/tools/models", "ggml"]) {
      assert.ok(error.message.includes(expected), expected);
    }
    return true;
  });
  await assert.rejects(transcribeMedia(f.target, { ...options, uiLanguage: "en" }), /Fix \(any one\)[\s\S]*akari tools install whisper/);
});

test('whisper-model.mjs はアプリの backend（cjs）に束ねられるので top-level await を持つ i18n を引かない', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../src/media/whisper-model.mjs', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /from ["']\.\.\/i18n\.mjs["']/);
});

test("Theia backend can load tool detection and its tools.mjs import as CommonJS", async t => {
  const shell = new URL("../../../apps/shell/", import.meta.url);
  const lockfile = JSON.parse(await readFile(new URL("package-lock.json", shell), "utf8"));
  assert.equal(esbuildVersion, lockfile.packages["node_modules/esbuild"].version);
  const entry = fileURLToPath(new URL("extensions/akari-surfaces/src/node/tool-detection.ts", shell));
  const { outputFiles } = await build({
    entryPoints: [entry], bundle: true, platform: "node", format: "cjs", mainFields: ["node", "module", "main"],
    external: ["electron"], write: false, logLevel: "silent",
  });
  const homeDir = await tempHome(t);
  const bundle = path.join(homeDir, "tool-detection.cjs");
  await writeFile(bundle, outputFiles[0].contents);
  const { detectTools, akariToolsModelsDir } = createRequire(import.meta.url)(bundle);
  assert.equal(typeof detectTools, "function");
  await t.test("desktop detection finds the model in its install directory with AKARI_HOME set", async () => {
    const models = akariToolsModelsDir(homeDir);
    const model = path.join(models, "ggml-desktop.bin");
    const bin = path.join(homeDir, "whisper-cli");
    const { tools } = await detectTools({
      platform: "darwin", arch: "arm64", homeDir, repoRoot: homeDir, devSearchRoots: [],
      env: { AKARI_HOME: path.join(homeDir, "custom"), AKARI_WHISPER_BIN: bin },
      pathExists: async candidate => candidate === model,
      listDir: async dir => dir === models ? [path.basename(model)] : [],
      runCommand: async command => ({ ok: command === bin, stdout: "", stderr: "" }),
      fetchImpl: async () => new Response(null, { status: 404 }),
    });
    const whisper = tools.find(tool => tool.id === "whisper");
    assert.equal(whisper.available, true);
    assert.deepEqual(whisper.model, { available: true, path: model });
  });
});

test("Linux install whisper builds into AKARI_HOME before installing the model", async (t) => {
  const homeDir = await tempHome(t);
  const safePath = "/tools/bin:/usr/bin";
  const env = { AKARI_HOME: path.join(homeDir, "workspace"), PATH: `:${safePath}:.:relative:` };
  const out = sink();
  const body = Buffer.from("model");
  const whisperModel = fakeModel(body);
  const calls = [];
  const executable = path.join(env.AKARI_HOME, "tools", "bin", "whisper-cli");
  const spawn = (command, args, options) => {
    if (args[0] === "--help") {
      assert.equal(command, executable);
      return { status: 0 };
    }
    calls.push(command);
    assert.deepEqual(options.env, { ...env, PATH: safePath });
    assert.equal(args[0], path.join(homeDir, "packages", "media-bin", "scripts", "build-whisper.mjs"));
    const bin = path.join(env.AKARI_HOME, "tools", "bin");
    assert.deepEqual(args.slice(1), ["--out", bin, "--report-skip"]);
    mkdirSync(bin, { recursive: true });
    writeFileSync(executable, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    return { status: 0 };
  };
  const options = { platform: "linux", arch: "x64", env, homeDir, repoRoot: homeDir, appBin: null, stdout: out, stderr: sink(), spawn,
    fetchImpl: async () => { assert.equal(calls.length, 1); return new Response(body); }, whisperModel };
  assert.equal(await runToolsCli(["install", "whisper", "--json"], options), 0);
  const modelPath = path.join(env.AKARI_HOME, "tools", "models", whisperModel.file);
  assert.equal(JSON.parse(out.chunks.join("")).path, modelPath);
  assert.deepEqual(await readFile(modelPath), body);
  assert.equal(await runToolsCli(["install", "whisper"], options), 0);
  assert.equal(calls.length, 1);
  const status = sink();
  assert.equal(await runToolsCli(["status", "whisper", "--json"], { ...options, stdout: status }), 0);
  assert.deepEqual(JSON.parse(status.chunks.join("")), { state: "ready", model: modelPath, bin: executable });
});

test("Linux install whisper tries the pinned download before probing the build toolchain", async t => {
  for (const [name, downloadFails, helpFails, buildFails, expected, cleanupLanguage] of [
    ["no CMake required", false, false, false, ["download", "prebuilt --help", "model"]],
    ["download fails", true, false, false, ["download", "build", "built --help", "model"]],
    ["prebuilt --help fails", false, true, false, ["download", "prebuilt --help", "build", "built --help", "model"]],
    ["both attempts fail", true, false, true, ["download", "build"]],
    ["cleanup fails after prebuilt success", false, false, false, ["download", "prebuilt --help", "model"], "en"],
    ["cleanup fails before source fallback", true, false, false, ["download", "build", "built --help", "model"], "ja"],
  ]) {
    await t.test(name, async t => {
      const homeDir = await tempHome(t);
      const cwd = homeDir;
      const env = { AKARI_HOME: path.join(homeDir, "workspace"), PATH: "/akari-test-empty" };
      const binDir = path.join(env.AKARI_HOME, "tools", "bin");
      const bin = path.join(binDir, "whisper-cli");
      const license = "LICENSE.whisper.cpp.txt";
      const buildScript = path.join(homeDir, "packages", "media-bin", "scripts", "build-whisper.mjs");
      const stdout = sink();
      const stderr = sink();
      const body = Buffer.from("model");
      const whisperModel = fakeModel(body);
      const archiveUrl = "https://release.invalid/whisper-cli-linux-x64.tar.gz";
      const calls = [];
      let stagedBin;
      let stage;
      if (cleanupLanguage) {
        env.AKARI_LANG = cleanupLanguage;
        const rm = fs.promises.rm;
        t.mock.method(fs.promises, "rm", async (file, options) => {
          if (file === stage) throw Object.assign(new Error("stage is busy"), { code: "EBUSY" });
          return rm(file, options);
        });
      }
      const code = await runToolsCli(["install", "whisper", "--json"], {
        platform: "linux", arch: "x64", homeDir, repoRoot: homeDir, appBin: null, cwd, env, stdout, stderr, whisperModel,
        fetchWhisperVendor: async ({ target, vendorRoot, linuxWhisperOnly, downloadFile }) => {
          calls.push("download");
          stage = vendorRoot;
          assert.equal(target, "linux-x64");
          assert.equal(linuxWhisperOnly, true);
          const archive = path.join(vendorRoot, "archive.tar.gz");
          await downloadFile(archiveUrl, archive);
          assert.equal(await readFile(archive, "utf8"), "archive bytes");
          stagedBin = path.join(vendorRoot, target, "whisper-cli");
          await mkdir(path.dirname(stagedBin), { recursive: true });
          await writeFile(stagedBin, "prebuilt", { mode: 0o755 });
          await writeFile(path.join(path.dirname(stagedBin), license), "MIT license");
          return { supported: true, "whisper-cli": stagedBin };
        },
        fetchImpl: async url => {
          if (url === archiveUrl) return new Response(downloadFails ? null : "archive bytes", { status: downloadFails ? 403 : 200 });
          assert.equal(url, whisperModel.url);
          calls.push("model");
          return new Response(body);
        },
        spawn: (command, args, options) => {
          if (command === stagedBin) {
            assert.deepEqual(args, ["--help"]);
            calls.push("prebuilt --help");
            return helpFails ? { status: 1, stderr: "GLIBC_2.35 not found" } : { status: 0 };
          }
          if (command === bin) {
            assert.deepEqual(args, ["--help"]);
            calls.push("built --help");
            return { status: 0 };
          }
          assert.equal(command, process.execPath);
          assert.deepEqual(args, [buildScript, "--out", binDir, "--report-skip"]);
          assert.deepEqual(options.stdio, ["inherit", 2, "inherit", "pipe"]);
          calls.push("build");
          if (buildFails) return { status: 0, output: [null, null, null, Buffer.from("cmake-missing")] };
          assert.ok(downloadFails || helpFails, "the source build must not run after a working download");
          mkdirSync(binDir, { recursive: true });
          writeFileSync(bin, "built", { mode: 0o755 });
          return { status: 0 };
        },
      });
      assert.deepEqual(calls, expected);
      assert.equal(code, buildFails ? 1 : 0);
      const result = JSON.parse(stdout.chunks.join(""));
      if (cleanupLanguage) {
        assert.match(stderr.chunks.join(""), cleanupLanguage === "en"
          ? /Warning.*could not remove.*EBUSY/
          : /警告.*削除できません.*EBUSY/);
      }
      if (buildFails) {
        assert.match(result.message, /release\.invalid.*403/s);
        assert.ok(result.message.includes(toolsText("tools.whisper.cli.cmakeMissingLinux")));
      } else {
        assert.equal(await readFile(bin, "utf8"), downloadFails || helpFails ? "built" : "prebuilt");
        if (!downloadFails && !helpFails) {
          assert.equal(await readFile(path.join(binDir, license), "utf8"), "MIT license");
          assert.doesNotMatch(stderr.chunks.join(""), /cmake/i);
        }
        assert.deepEqual(await readFile(result.path), body);
      }
    });
  }
});

test("Linux install whisper localizes archive failures and isolates tar from JSON output", async t => {
  const homeDir = await tempHome(t);
  const target = "linux-x64";
  const bytes = "fixture archive";
  const entries = BINARY_MANIFEST[target].entries;
  const entry = { ...entries["whisper-cli"], sha256: createHash("sha256").update(bytes).digest("hex") };
  const manifest = { [target]: { entries: { ...entries, "whisper-cli": entry } } };
  for (const [name, response, tarResult, en, ja] of [
    ["checksum", "corrupted archive", undefined, /SHA-256 checksum does not match/, /SHA-256 が一致しません/],
    ["tar could not start", bytes, { error: Object.assign(new Error("missing tar"), { code: "ENOENT" }) }, /could not start tar/i, /tar を起動できません/],
    ["tar could not extract", bytes, { status: 2 }, /tar could not extract/i, /tar でアーカイブを展開できません/],
  ]) {
    for (const AKARI_LANG of ["en", "ja"]) {
      await t.test(`${name} (${AKARI_LANG})`, async () => {
        const stdout = sink();
        const tarCalls = [];
        const env = { AKARI_HOME: path.join(homeDir, "workspace"), PATH: "/akari-test-empty", TAR_OPTIONS: "-v", AKARI_LANG };
        const code = await runToolsCli(["install", "whisper", "--json"], {
          platform: "linux", arch: "x64", homeDir, repoRoot: homeDir, appBin: null, env, stdout, stderr: sink(),
          fetchWhisperVendor: options => fetchVendorBinaries({ ...options, manifest }),
          fetchImpl: async url => {
            assert.equal(url, entry.url);
            return new Response(response);
          },
          spawn: (command, _args, options) => {
            if (command !== "tar") return { status: 0 };
            tarCalls.push(options);
            return tarResult;
          },
        });
        assert.equal(code, 1);
        assert.equal(stdout.chunks.length, 1);
        const { message } = JSON.parse(stdout.chunks[0]);
        assert.match(message, AKARI_LANG === "en" ? en : ja);
        if (AKARI_LANG === "en") assert.doesNotMatch(message, /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u);
        assert.equal(tarCalls.length, tarResult ? 1 : 0);
        if (tarResult) {
          assert.equal(Object.hasOwn(tarCalls[0].env, "TAR_OPTIONS"), false);
          assert.deepEqual(tarCalls[0].stdio, ["inherit", 2, "inherit"]);
        }
      });
    }
  }
});

test("Linux install whisper skips the builder when PATH has no absolute entries", async t => {
  const homeDir = await tempHome(t);
  for (const PATH of [undefined, "", ":.:relative:"]) {
    const stdout = sink();
    const stderr = sink();
    const code = await runToolsCli(["install", "whisper", "--json"], {
      platform: "linux", arch: "x64", homeDir, repoRoot: homeDir, appBin: null, env: { PATH },
      stdout, stderr, spawn: () => assert.fail("unexpected child process"),
      fetchImpl: () => assert.fail("unexpected model download"),
    });
    assert.equal(code, 1);
    assert.equal(JSON.parse(stdout.chunks.join("")).outcome, "failed");
    assert.match(stderr.chunks.join(""), /python3 -m pip install --user cmake/);
  }
});

test("Linux status whisper reports a missing executable even when a model is installed", async t => {
  const homeDir = await tempHome(t);
  const models = path.join(homeDir, ".akari", "tools", "models");
  const model = path.join(models, "ggml-fake.bin");
  await mkdir(models, { recursive: true });
  await writeFile(model, "model");
  const options = { platform: "linux", arch: "x64", homeDir, repoRoot: homeDir, appBin: null,
    env: { PATH: path.join(homeDir, "empty") }, stderr: sink(), spawn: () => assert.fail("unexpected command") };
  const json = sink();
  assert.equal(await runToolsCli(["status", "whisper", "--json"], { ...options, stdout: json }), 1);
  assert.deepEqual(JSON.parse(json.chunks.join("")), { state: "missing", model, bin: null });
  const plain = sink();
  assert.equal(await runToolsCli(["status", "whisper"], { ...options, stdout: plain }), 1);
  assert.match(plain.chunks.join(""), /whisper-cli.*akari tools install whisper/);
});

test("Linux install whisper rebuilds an executable whose help command fails", async t => {
  const homeDir = await tempHome(t);
  const binDir = path.join(homeDir, ".akari", "tools", "bin");
  const bin = path.join(binDir, "whisper-cli");
  await mkdir(binDir, { recursive: true });
  await writeFile(bin, "broken", { mode: 0o755 });
  const calls = [];
  const body = Buffer.from("model");
  const code = await runToolsCli(["install", "whisper"], {
    platform: "linux", arch: "arm64", homeDir, repoRoot: homeDir, appBin: null, env: { PATH: path.join(homeDir, "empty") },
    stdout: sink(), stderr: sink(), whisperModel: fakeModel(body), fetchImpl: fakeFetch(body),
    spawn: (command, args) => {
      calls.push([command, args]);
      if (command === bin) return { status: calls.length === 1 ? 1 : 0 };
      writeFileSync(bin, "rebuilt");
      return { status: 0 };
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(calls, [
    [bin, ["--help"]],
    [process.execPath, [path.join(homeDir, "packages", "media-bin", "scripts", "build-whisper.mjs"), "--out", binDir, "--report-skip"]],
    [bin, ["--help"]],
  ]);
  assert.equal(await readFile(bin, "utf8"), "rebuilt");
});

test("Linux status, install and transcription skip a broken automatic candidate", async t => {
  const homeDir = await tempHome(t);
  const body = Buffer.from("model");
  const whisperModel = fakeModel(body);
  const models = path.join(homeDir, ".akari", "tools", "models");
  const model = path.join(models, whisperModel.file);
  const vendor = path.join(homeDir, "packages", "media-bin", "vendor", "linux-x64", "whisper-cli");
  const bin = path.join(homeDir, ".akari", "tools", "bin", "whisper-cli");
  for (const file of [vendor, bin, model]) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, body, { mode: 0o755 });
  }
  const stdout = sink();
  const checked = [];
  const options = { platform: "linux", arch: "x64", homeDir, repoRoot: homeDir, appBin: null, env: {},
    stdout, stderr: sink(), whisperModel, fetchImpl: () => assert.fail("model is already installed"),
    spawn: (command, args) => {
      assert.deepEqual(args, ["--help"]);
      checked.push(command);
      return { status: command === bin ? 0 : 1 };
    } };
  assert.equal(await runToolsCli(["status", "whisper", "--json"], options), 0);
  assert.deepEqual(JSON.parse(stdout.chunks[0]), { state: "ready", model, bin });
  assert.equal(await runToolsCli(["install", "whisper"], options), 0);
  assert.deepEqual(resolveWhisper(options), { bin, model });
  assert.deepEqual(checked, [vendor, bin, vendor, bin, vendor, bin]);

  const override = { ...options, env: { WHISPER_CPP_BIN: vendor } };
  assert.equal(await runToolsCli(["status", "whisper"], override), 1);
  assert.match(stdout.chunks.at(-1), /WHISPER_CPP_BIN/);
  assert.equal(await runToolsCli(["install", "whisper", "--json"], override), 1);
  assert.match(JSON.parse(stdout.chunks.at(-1)).message, /WHISPER_CPP_BIN/);
  assert.equal(resolveWhisper(override), null);
  assert.deepEqual(checked.slice(6), [vendor, vendor, vendor]);
});

test("Linux Whisper discovery only resolves bare commands through nonempty PATH entries", async t => {
  const homeDir = await tempHome(t);
  const cwd = path.join(homeDir, "project");
  const binDir = path.join(homeDir, "path");
  const model = path.join(homeDir, "ggml-fixture.bin");
  await mkdir(cwd);
  await mkdir(binDir);
  await writeFile(path.join(cwd, "whisper-cli"), "outside PATH", { mode: 0o755 });
  await writeFile(path.join(binDir, "whisper-cli"), "inside PATH", { mode: 0o755 });
  await writeFile(model, "model");

  // Run with the project as the real working directory to exercise bare-name resolution.
  const script = `
    import { runToolsCli } from ${JSON.stringify(new URL("../bin/tools.mjs", import.meta.url).href)};
    import { resolveWhisper } from ${JSON.stringify(new URL("../src/media/transcribe.mjs", import.meta.url).href)};
    const [homeDir, model, binDir, delimiter] = process.argv.slice(1);
    const results = [];
    for (const [override, PATH] of [
      ["AKARI_WHISPER_BIN", binDir],
      ["WHISPER_CPP_BIN", binDir],
      ["AKARI_WHISPER_BIN", binDir + "/empty"],
      [null, undefined],
      [null, delimiter + binDir + "/empty" + delimiter],
    ]) {
      const calls = [];
      const env = { PATH, WHISPER_CPP_MODEL: model, ...(override && { [override]: "whisper-cli" }) };
      const options = { homeDir, env, platform: "linux", arch: "x64", repoRoot: homeDir, appBin: null,
        stdout: { write() {} }, stderr: { write() {} },
        spawn(command, args) { calls.push(command); return { status: args[0] === "--help" ? 0 : 1 }; } };
      await runToolsCli(["status", "whisper"], options);
      if (override && PATH !== binDir) await runToolsCli(["install", "whisper"], options);
      const bin = resolveWhisper(options)?.bin ?? null;
      results.push({ calls, bin });
    }
    console.log(JSON.stringify(results));
  `;
  const output = execFileSync(process.execPath, ["--input-type=module", "--eval", script, homeDir, model, binDir, path.delimiter], { cwd, encoding: "utf8" });
  const bin = path.join(binDir, "whisper-cli");
  assert.deepEqual(JSON.parse(output), [
    { calls: [bin, bin], bin },
    { calls: [bin, bin], bin },
    { calls: [], bin: null },
    { calls: [], bin: null },
    { calls: [], bin: null },
  ]);
});

test("Linux install whisper skips model download when the builder leaves no executable", async (t) => {
  const homeDir = await tempHome(t);
  const stdout = sink();
  let builds = 0;
  const code = await runToolsCli(["install", "whisper", "--json"], {
    platform: "linux", arch: "arm64", homeDir, repoRoot: homeDir, appBin: null, env: { PATH: path.join(homeDir, "empty") },
    stdout, stderr: sink(), spawn: () => { builds++; return { status: 0 }; },
    fetchImpl: () => assert.fail("unexpected model download"),
  });
  assert.equal(code, 1);
  assert.equal(JSON.parse(stdout.chunks.join("")).ok, false);
  assert.equal(builds, 1);
});

test("whisper binary and model discovery preserve overrides and search order with and without AKARI_HOME", async (t) => {
  const homeDir = await tempHome(t);
  const root = name => path.join(homeDir, name);
  const repoRoot = root("repo");
  const env = { PATH: root("path") };
  const put = async (file, mode) => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "fixture", { mode });
    return file;
  };
  const pathBin = await put(path.join(env.PATH, "whisper-cli"), 0o755);
  const repoModel = await put(path.join(repoRoot, "models", "ggml-repo.bin"));
  const legacyBin = await put(root(".akari/tools/bin/whisper-cli"), 0o755);
  const legacyModel = await put(root(".akari/tools/models/ggml-legacy.bin"));
  const customBin = await put(root("custom/tools/bin/whisper-cli"), 0o755);
  const customModel = await put(root("custom/tools/models/ggml-custom.bin"));
  const vendorBin = await put(path.join(repoRoot, "packages/media-bin/vendor/linux-x64/whisper-cli"), 0o755);
  const explicitBin = await put(root("explicit-bin"), 0o755);
  const legacyOverride = await put(root("legacy-override"), 0o755);
  const overrideModel = await put(root("ggml-override.bin"));
  const appBin = await put(root("app/whisper-cli"), 0o755);
  const locate = (overrides = {}) => resolveWhisper({ env: { ...env, ...overrides }, homeDir, repoRoot, platform: "linux", arch: "x64",
    appBin, spawn: () => ({ status: 0 }) });

  assert.deepEqual(locate({ AKARI_WHISPER_BIN: explicitBin, WHISPER_CPP_BIN: legacyOverride, WHISPER_CPP_MODEL: overrideModel }),
    { bin: explicitBin, model: overrideModel });
  assert.deepEqual(locate({ WHISPER_CPP_BIN: legacyOverride }), { bin: legacyOverride, model: legacyModel });
  assert.deepEqual(locate(), { bin: appBin, model: legacyModel });
  await unlink(appBin);
  assert.deepEqual(locate(), { bin: vendorBin, model: legacyModel });
  await unlink(vendorBin);
  assert.deepEqual(locate(), { bin: legacyBin, model: legacyModel });
  assert.deepEqual(locate({ AKARI_HOME: root("custom") }), { bin: customBin, model: customModel });
  assert.deepEqual(locate({ AKARI_HOME: root("unused") }), { bin: pathBin, model: legacyModel });
  await unlink(legacyModel);
  assert.deepEqual(locate({ AKARI_HOME: root("unused") }), { bin: pathBin, model: repoModel });
});

test("missing Linux whisper-cli reports the setup command in both languages", async t => {
  const f = await fixture(t, []);
  const options = { ...f.options, platform: "linux", arch: "arm64", env: { PATH: path.join(f.project, "empty") },
    homeDir: f.project, repoRoot: f.project, appBin: null, backend: "whisper-cpp" };
  await assert.rejects(transcribeMedia(f.target, { ...options, uiLanguage: "en" }), /not found[^\n]*akari tools install whisper/i);
  await assert.rejects(transcribeMedia(f.target, { ...options, uiLanguage: "ja" }), /見つかりません[^\n]*akari tools install whisper/);
  const brokenOverride = { ...options, env: { ...options.env, AKARI_WHISPER_BIN: "missing-whisper" } };
  await assert.rejects(transcribeMedia(f.target, { ...brokenOverride, uiLanguage: "en" }), /specified by AKARI_WHISPER_BIN/);
  await assert.rejects(transcribeMedia(f.target, { ...brokenOverride, uiLanguage: "ja" }), /AKARI_WHISPER_BIN で指定した/);
});

test("missing Whisper model reports AKARI_HOME and checks the executable once per request", async t => {
  const f = await fixture(t, []);
  const AKARI_HOME = path.join(f.project, "custom");
  const models = path.join(AKARI_HOME, "tools", "models");
  const bin = path.join(f.project, "whisper-cli");
  await writeFile(bin, "fixture", { mode: 0o755 });
  for (const uiLanguage of ["en", "ja"]) {
    for (const route of [
      { backend: "whisper-cpp" },
      { speechAnalyzerAvailable: false },
      { speechAnalyzerAvailable: true, backendRunner: async () => { throw new Error("SpeechAnalyzer failed"); } },
    ]) {
      const helpCalls = [];
      const options = { ...f.options, ...route, env: { AKARI_HOME, AKARI_WHISPER_BIN: bin }, uiLanguage,
        platform: "linux", homeDir: f.project, repoRoot: f.project, appBin: null, unrecognized: false,
        spawn(command, args) {
          if (args[0] !== "--help") return f.options.spawn(command, args);
          helpCalls.push(command);
          return { status: 0 };
        },
      };
      await assert.rejects(transcribeMedia(f.target, options), error => {
        const [setup] = error.message.split("\n").filter(line => line.includes("akari tools install whisper"));
        assert.deepEqual({ modelDirectoryShown: setup?.includes(models), helpCalls }, { modelDirectoryShown: true, helpCalls: [bin] });
        return true;
      });
    }
  }
});
