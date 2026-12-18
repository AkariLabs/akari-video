import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import http, { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import tls from "node:tls";
import { runToolsCli } from "../bin/tools.mjs";
import { installWhisperModel, whisperModelsDir } from "../src/media/whisper-model.mjs";

const payload = Buffer.from("fake recognition model");
const sha256 = createHash("sha256").update(payload).digest("hex");
const modelAt = (url) => ({ file: "ggml-test.bin", url, sha256 });

async function tempHome(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), "akari-model-proxy-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

async function listen(t, server) {
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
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
    requests.push(["proxy", request.url, request.headers.host]);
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
  const defaultPortUrl = "http://model.test/model";
  const defaultPort = await installWhisperModel({
    homeDir: await tempHome(t), env: { HTTP_PROXY: proxy }, model: modelAt(defaultPortUrl),
  });
  assert.equal(defaultPort.outcome, "installed", defaultPort.message);
  assert.deepEqual(requests, [
    ["proxy", url, new URL(url).host], ["proxy", url, new URL(url).host],
    ["direct", "/model"], ["direct", "/model"], ["direct", "/model"],
    ["proxy", redirect, "127.0.0.1:1"], ["direct", "/model"], ["proxy", defaultPortUrl, "model.test"],
  ]);
});

test("Whisper uses the mirror only for rejected HTTP statuses without proxy settings", async (t) => {
  const requests = [];
  const origin = await listen(t, createServer((request, response) => {
    requests.push(request.url);
    if (request.url === "/mirror") response.writeHead(302, { location: "/model" }).end();
    else if (request.url === "/model") response.end(payload);
    else response.writeHead(Number(request.url.slice(1))).end();
  }));
  for (const status of [401, 403, 407, 451, 404]) {
    await t.test(`HTTP ${status}`, async (t) => {
      requests.length = 0;
      const model = { ...modelAt(`${origin}/${status}`), mirrorUrl: `${origin}/mirror` };
      const result = await installWhisperModel({ homeDir: await tempHome(t), env: {}, model });
      if (status === 404) {
        assert.equal(result.outcome, "failed");
        assert.match(result.message, /HTTP 404/);
        assert.deepEqual(requests, ["/404"]);
      } else {
        assert.equal(result.outcome, "installed", result.message);
        assert.deepEqual(requests, [`/${status}`, "/mirror", "/model"]);
        assert.deepEqual(await readFile(result.path), payload);
      }
    });
  }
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

// These certificates and keys identify only the loopback servers in this test.
async function tlsIdentity(name) {
  const [key, cert] = await Promise.all(["key", "crt"].map((ext) =>
    readFile(new URL(`./fixtures/model-download-tls/${name}.${ext}`, import.meta.url))));
  return { key, cert };
}

test("Whisper sends the origin Host through an HTTP CONNECT proxy", { timeout: 5000 }, async (t) => {
  const identity = await tlsIdentity("model");
  const tlsConnect = tls.connect;
  t.mock.method(tls, "connect", (options) => tlsConnect({ ...options, ca: identity.cert }));
  const requests = [];
  const origin = new URL(await listen(t, createHttpsServer(identity, (request, response) => {
    requests.push([request.url, request.headers.host]);
    if (request.headers.host !== "model.test" || request.url === "/loop") {
      response.writeHead(301, { location: request.url }).end();
    } else if (request.url === "/release") {
      response.writeHead(302, { location: "/asset" }).end();
    } else {
      response.end(payload);
    }
  })));
  const connects = [];
  const proxy = await listen(t, createServer().on("connect", (request, socket, head) => {
    connects.push([request.url, request.headers.host]);
    const upstream = connect(Number(origin.port), origin.hostname, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.once("error", () => socket.destroy());
    socket.once("close", () => upstream.destroy());
  }));
  const authority = ["model.test:443", "model.test:443"];
  const env = { HTTPS_PROXY: proxy };

  await t.test("default-port Host avoids a self-redirect and follows the release redirect", async (t) => {
    const result = await installWhisperModel({
      homeDir: await tempHome(t), env, model: modelAt("https://model.test/release"),
    });
    assert.equal(requests[0]?.[1], "model.test");
    assert.equal(result.outcome, "installed", result.message);
    assert.deepEqual(await readFile(result.path), payload);
    assert.deepEqual(requests, [["/release", "model.test"], ["/asset", "model.test"]]);
    assert.deepEqual(connects, [authority, authority]);
  });

  await t.test("a self-redirect fails after one request", async (t) => {
    requests.length = 0;
    connects.length = 0;
    const result = await installWhisperModel({
      homeDir: await tempHome(t), env, model: modelAt("https://model.test/loop"),
    });
    assert.equal(result.outcome, "failed");
    assert.match(result.message, /HTTP 301/);
    assert.equal(connects.length, 1);
    assert.deepEqual(connects, [authority]);
    assert.deepEqual(requests, [["/loop", "model.test"]]);
  });
});

test("HTTPS proxy and redirected HTTPS model each use their own TLS identity", { timeout: 5000 }, async (t) => {
  const [proxyIdentity, modelIdentity] = await Promise.all(["proxy", "model"].map(tlsIdentity));
  const tlsConnect = tls.connect;
  t.mock.method(tls, "connect", (options) => tlsConnect({
    ...options,
    ca: [proxyIdentity.cert, modelIdentity.cert],
    lookup: (_name, { all }, callback) => all
      ? callback(null, [{ address: "127.0.0.1", family: 4 }])
      : callback(null, "127.0.0.1", 4),
  }));

  const requests = [];
  const origin = new URL(await listen(t, createHttpsServer(modelIdentity, (request, response) => {
    requests.push([request.url, request.socket.servername, request.headers.host, request.headers["proxy-authorization"], request.headers.authorization]);
    if (request.url === "/redirect") response.writeHead(302, { location: "/model" }).end();
    else response.end(payload);
  })));
  const connects = [];
  const proxy = new URL(await listen(t, createHttpsServer(proxyIdentity).on("connect", (request, socket, head) => {
    connects.push([request.url, request.socket.servername, request.headers["proxy-authorization"]]);
    const upstream = connect(Number(origin.port), origin.hostname, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.once("error", () => socket.destroy());
    socket.once("close", () => upstream.destroy());
  })));
  const homeDir = await tempHome(t);
  const proxyUrl = (host) => `https://proxyUser:proxySecret@${host}:${proxy.port}`;
  const modelAuthority = `model.test:${origin.port}`;
  const modelUrl = `https://${modelAuthority}/redirect`;
  const proxyAuth = `Basic ${Buffer.from("proxyUser:proxySecret").toString("base64")}`;

  const result = await installWhisperModel({
    homeDir, env: { HTTPS_PROXY: proxyUrl("proxy.test") }, model: modelAt(modelUrl),
  });
  assert.equal(result.outcome, "installed", result.message);
  assert.deepEqual(await readFile(result.path), payload);
  assert.deepEqual(connects, Array(2).fill([modelAuthority, "proxy.test", proxyAuth]));
  assert.deepEqual(requests, [
    ["/redirect", "model.test", modelAuthority, undefined, undefined],
    ["/model", "model.test", modelAuthority, undefined, undefined],
  ]);

  const withIpProxy = await installWhisperModel({
    homeDir: await tempHome(t), env: { HTTPS_PROXY: proxyUrl("127.0.0.1") }, model: modelAt(modelUrl),
  });
  assert.equal(withIpProxy.outcome, "installed", withIpProxy.message);
  assert.deepEqual(connects.slice(2), Array(2).fill([modelAuthority, false, proxyAuth]));

  const mismatchedModel = await installWhisperModel({
    homeDir: await tempHome(t), env: { HTTPS_PROXY: proxyUrl("proxy.test") },
    model: modelAt(`https://wrong.test:${origin.port}/model`),
  });
  assert.equal(mismatchedModel.outcome, "failed");
  assert.match(mismatchedModel.message, /wrong\.test.*ERR_TLS_CERT_ALTNAME_INVALID/);
  assert.equal(requests.length, 4);
});

test("Whisper distinguishes a stalled proxy response body from an interrupted connection", { timeout: 5000 }, async (t) => {
  // Shorten the socket's idle timer so the test exercises the normal timeout event.
  const setTimeout = http.ClientRequest.prototype.setTimeout;
  t.mock.method(http.ClientRequest.prototype, "setTimeout", function (_ms, callback) {
    return setTimeout.call(this, 250, callback);
  });
  let peer;
  const proxy = await listen(t, createServer((request, response) => {
    peer = request.socket;
    response.writeHead(200, { "content-length": payload.length });
    response.write(payload.subarray(0, 4));
  }));
  const url = "http://model.test/model?token=querySecret";
  for (const [disconnect, cause] of [[true, /ECONNRESET/], [false, /timed out|タイムアウト/]]) {
    const progress = [];
    const result = await installWhisperModel({
      homeDir: await tempHome(t),
      env: { HTTP_PROXY: proxy.replace("//", "//proxyUser:proxySecret@") },
      model: modelAt(url),
      onProgress: ({ downloadedBytes }) => {
        progress.push(downloadedBytes);
        if (disconnect) peer.destroy();
      },
    });
    assert.equal(result.outcome, "failed");
    assert.deepEqual(progress, [4]);
    assert.match(result.message, /model\.test/);
    assert.match(result.message, /via proxy|プロキシ経由/);
    assert.match(result.message, cause);
    assert.doesNotMatch(result.message, /proxyUser|proxySecret|querySecret|token=/);
    assert.deepEqual(await readdir(path.dirname(result.path)), []);
  }
});

test("Whisper reports a verified model that could not be moved into place as a save failure", async (t) => {
  const homeDir = await tempHome(t);
  const model = modelAt("https://model.test/model");
  const directory = whisperModelsDir(homeDir, {});
  const destination = path.join(directory, model.file);
  await mkdir(destination, { recursive: true });
  const result = await installWhisperModel({ homeDir, env: {}, model, fetchImpl: async () => new Response(payload) });
  assert.equal(result.outcome, "failed");
  assert.match(result.message, /save|保存/);
  assert.ok(result.message.includes(destination));
  assert.match(result.message, /EISDIR|EEXIST|ENOTEMPTY|EPERM|EACCES/);
  assert.deepEqual(await readdir(directory), [model.file]);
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

test("tools install voice names the package and gives recovery instructions after a registry rejection", async (t) => {
  const proxy = await listen(t, createServer().on("connect", (_request, socket) => {
    socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
  }));
  const stdout = [];
  const pin = { name: "test-runtime", version: "1.2.3", bytes: 256, unpackedBytes: 512 };
  const code = await runToolsCli(["install", "voice", "--json"], {
    env: { HTTPS_PROXY: proxy }, homeDir: await tempHome(t), platform: "darwin", arch: "arm64",
    pins: { runtimes: { "darwin-arm64": [pin] }, models: [] },
    statfs: async () => ({ bavail: 100000, bsize: 4096 }),
    stdout: { write: (line) => stdout.push(line) }, stderr: { write() {} },
  });
  assert.equal(code, 1);
  const { message, voiceHome } = JSON.parse(stdout[0]);
  assert.match(message, /registry\.npmjs\.org.*HTTP 403.*test-runtime@1\.2\.3.*akari tools install voice/);
  assert.ok(message.includes(voiceHome));
});
