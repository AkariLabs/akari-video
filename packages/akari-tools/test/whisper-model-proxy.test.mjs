import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runToolsCli } from "../bin/tools.mjs";
import { installWhisperModel } from "../src/media/whisper-model.mjs";

const payload = Buffer.from("fake recognition model");
const sha256 = createHash("sha256").update(payload).digest("hex");
const modelAt = (url) => ({ file: "ggml-test.bin", url, sha256 });

async function tempHome(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), "akari-model-proxy-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

async function listen(t, server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test("install whisper selects HTTP_PROXY, honors lowercase precedence and NO_PROXY, and can fetch directly", async (t) => {
  const requests = [];
  const direct = await listen(t, createServer((request, response) => {
    requests.push(["direct", request.url]);
    response.end(payload);
  }));
  const proxy = await listen(t, createServer((request, response) => {
    requests.push(["proxy", request.url]);
    response.setHeader("Location", `${direct}/model`);
    if (new URL(request.url).pathname === "/redirect") response.writeHead(302).end();
    else response.end(payload);
  }));
  const url = `${direct}/model`;
  for (const env of [
    { HTTP_PROXY: proxy },
    { HTTP_PROXY: direct, http_proxy: proxy },
    { http_proxy: proxy, NO_PROXY: new URL(direct).host },
    { HTTP_PROXY: proxy, NO_PROXY: "other.invalid", no_proxy: "127.0.0.1" },
    {},
  ]) {
    const result = await installWhisperModel({ homeDir: await tempHome(t), env, model: modelAt(url) });
    assert.equal(result.outcome, "installed", result.message);
    assert.deepEqual(await readFile(result.path), payload);
  }
  const redirect = "http://127.0.0.1:1/redirect";
  const redirected = await installWhisperModel({
    homeDir: await tempHome(t), env: { HTTP_PROXY: proxy, NO_PROXY: new URL(direct).host },
    model: modelAt(redirect),
  });
  assert.equal(redirected.outcome, "installed", redirected.message);
  assert.deepEqual(requests, [
    ["proxy", url], ["proxy", url], ["direct", "/model"], ["direct", "/model"], ["direct", "/model"],
    ["proxy", redirect], ["direct", "/model"],
  ]);
});

test("Whisper reports an HTTPS proxy CONNECT rejection and how to place the model manually", async (t) => {
  const connects = [];
  let status = 407;
  const proxy = await listen(t, createServer().on("connect", (request, socket) => {
    connects.push([request.url, request.headers["proxy-authorization"]]);
    socket.end(`HTTP/1.1 ${status} Denied\r\nContent-Length: 0\r\n\r\n`);
  }));
  const authenticated = proxy.replace("//", "//proxyUser:proxySecret@");
  for (const [key, code] of [["HTTPS_PROXY", 407], ["https_proxy", 403]]) {
    status = code;
    const result = await installWhisperModel({
      homeDir: await tempHome(t), env: { [key]: authenticated },
      model: modelAt("https://127.0.0.1:1/model?token=querySecret"),
    });
    assert.equal(result.outcome, "failed");
    assert.match(result.message, /127\.0\.0\.1:1/);
    assert.match(result.message, new RegExp(`HTTP ${code}`));
    assert.match(result.message, /via proxy|プロキシ経由/);
    assert.ok(result.message.includes(result.path));
    assert.match(result.message, /WHISPER_CPP_MODEL/);
    assert.doesNotMatch(result.message, /proxyUser|proxySecret|querySecret|token=/);
    assert.deepEqual(await readdir(path.dirname(result.path)), []);
  }
  assert.deepEqual(connects, Array(2).fill(["127.0.0.1:1", `Basic ${Buffer.from("proxyUser:proxySecret").toString("base64")}`]));
});

test("Whisper reports direct errors without raw URLs or credential text", async (t) => {
  const secret = "https://urlUser:urlSecret@model.invalid/model?token=querySecret";
  const cases = [
    [/HTTP 403/, async () => new Response("forbidden", { status: 403 })],
    [/ENOTFOUND/, async () => { throw new TypeError(secret, { cause: new Error(secret, {
      cause: Object.assign(new Error(secret), { code: "ENOTFOUND" }),
    }) }); }],
    [/timed out|タイムアウト/i, async () => { throw new TypeError(secret, {
      cause: new DOMException(secret, "TimeoutError"),
    }); }],
  ];
  for (const [cause, fetchImpl] of cases) {
    const result = await installWhisperModel({
      homeDir: await tempHome(t), env: {}, model: modelAt(secret), fetchImpl,
    });
    assert.equal(result.outcome, "failed");
    assert.match(result.message, /model\.invalid/);
    assert.match(result.message, cause);
    assert.match(result.message, /direct|直接/);
    assert.doesNotMatch(result.message, /urlUser|urlSecret|querySecret|token=/);
    assert.deepEqual(await readdir(path.dirname(result.path)), []);
  }
});

test("a failing Whisper response stream removes the partially written model", async (t) => {
  const progress = [];
  const fetchImpl = async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(payload.subarray(0, 4)); },
    pull(controller) { controller.error(Object.assign(new Error("broken stream"), { code: "ECONNRESET" })); },
  }));
  const result = await installWhisperModel({
    homeDir: await tempHome(t), env: {}, model: modelAt("https://model.invalid/file"),
    fetchImpl, onProgress: ({ downloadedBytes }) => progress.push(downloadedBytes),
  });
  assert.equal(result.outcome, "failed");
  assert.deepEqual(progress, [4]);
  assert.deepEqual(await readdir(path.dirname(result.path)), []);
  assert.match(result.message, /ECONNRESET/);
});

test("tools install voice uses the same proxy for the diarization models", async (t) => {
  let requestUrl;
  const proxy = await listen(t, createServer((request, response) => {
    requestUrl = request.url;
    response.end(payload);
  }));
  const url = "http://127.0.0.1:1/diarization-model";
  const stdout = [];
  const code = await runToolsCli(["install", "voice", "--json"], {
    env: { HTTP_PROXY: proxy }, homeDir: await tempHome(t), platform: "darwin", arch: "arm64",
    pins: { runtimes: { "darwin-arm64": [] }, models: [{ ...modelAt(url), bytes: payload.length }] },
    statfs: async () => ({ bavail: 100000, bsize: 4096 }),
    stdout: { write: (line) => stdout.push(line) }, stderr: { write() {} },
  });
  assert.equal(code, 0, stdout.join(""));
  assert.equal(requestUrl, url);
  assert.deepEqual(await readFile(path.join(JSON.parse(stdout[0]).voiceHome, "models", "ggml-test.bin")), payload);
});
