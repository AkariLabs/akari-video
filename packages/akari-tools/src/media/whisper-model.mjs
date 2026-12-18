import { createHash } from "node:crypto";
import fs, { createReadStream, createWriteStream, existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import tls from "node:tls";
// アプリの backend（esbuild の cjs 出力）にも束ねられるので、top-level await を含む ../i18n.mjs ではなく
// bin/tools.mjs と同じ i18n の本体から引く。
import { t as toolsText } from "../../../i18n/index.mjs";
import { whisperModelsDir } from "./whisper-model-candidates.mjs";

export { whisperModelsDir };

/**
 * 認識モデルの既定（アプリの初回セットアップ / 設定 → 道具 と同じもの）。
 * アプリ側 (tool-install.ts) もここを参照するので、URL と sha256 の正本はこの 1 か所。
 * HF の `resolve/main` はブランチ追従だが、内容が変われば sha256 不一致で失敗するので版固定と同じ効果になる。
 */
export const WHISPER_MODEL = {
  file: "ggml-large-v3-turbo-q5_0.bin",
  url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
  mirrorUrl: "https://github.com/AkariLabs/akari-video/releases/download/tools-whisper-linux-1.9.2/ggml-large-v3-turbo-q5_0.bin",
  sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
};

async function sha256OfFile(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

class ModelSaveError extends Error {
  constructor(cause) {
    super("Could not save the model", { cause });
    this.code = cause.code;
  }
}

// Mark filesystem errors at their source. Pipeline also forwards body errors to the writable.
function modelSaveOperation(method) {
  return (...args) => {
    const callback = args.pop();
    fs[method](...args, (error, ...values) => callback(error ? new ModelSaveError(error) : null, ...values));
  };
}

const modelSaveFs = {
  open: modelSaveOperation("open"),
  write: modelSaveOperation("write"),
  writev: modelSaveOperation("writev"),
  close: modelSaveOperation("close"),
};

async function downloadModelToFile(url, temporary, { env, fetchImpl, onProgress, source }) {
  // Node's fetch rejects HTTP 407 without exposing its status for mirror selection.
  await downloadModel(url, { env, fetchImpl, useHttpWithoutProxy: true }, async (response) => {
    const total = Number(response.headers?.get?.("content-length")) || undefined;
    const body = response.body?.getReader ? response.body : [Buffer.from(await response.arrayBuffer())];
    const output = createWriteStream(temporary, { fs: modelSaveFs });
    const closed = new Promise(resolve => output.once("close", resolve));
    let downloaded = 0;
    try {
      await pipeline(body, async function* (chunks) {
        for await (const chunk of chunks) {
          downloaded += chunk.length;
          onProgress?.({ downloadedBytes: downloaded, totalBytes: total, source });
          yield chunk;
        }
      }, output);
    } finally {
      // A body error can reject the pipeline while a file write is still pending.
      await closed;
    }
  });
}

/**
 * モデルを tmp に落として sha256 を検証してから rename する。置き済みで sha256 が合えば何もしない。
 * model / fetchImpl / homeDir は差し替え可能（テストは小さい偽ファイルで回す）。
 */
export async function installWhisperModel({ homeDir = os.homedir(), env = process.env, fetchImpl = fetch, model = WHISPER_MODEL, onProgress } = {}) {
  const directory = whisperModelsDir(homeDir, env);
  const destination = path.join(directory, model.file);
  if (existsSync(destination) && statSync(destination).isFile() && await sha256OfFile(destination) === model.sha256) {
    return { outcome: "unchanged", message: toolsText("tools.whisper.cli.alreadyReady", { path: destination }), path: destination };
  }
  let stage;
  try {
    await mkdir(directory, { recursive: true });
    stage = await mkdtemp(path.join(directory, ".whisper-download-"));
  } catch (error) {
    const message = toolsText("tools.whisper.cli.modelDirectoryFailed", { directory, error: error.message });
    return { outcome: "failed", message, path: destination };
  }
  let source = model.url;
  let primaryFailure;
  try {
    let temporary = path.join(stage, "primary");
    const options = { env, fetchImpl, onProgress };
    try {
      await downloadModelToFile(source, temporary, { ...options, source: "primary" });
    } catch (error) {
      const failure = modelDownloadFailure(error, { sourceUrl: source });
      if (!model.mirrorUrl || !failure?.mirrorEligible) throw error;
      await rm(temporary, { force: true }).catch(error => { throw new ModelSaveError(error); });
      primaryFailure = failure;
      source = model.mirrorUrl;
      temporary = path.join(stage, "mirror");
      await downloadModelToFile(source, temporary, { ...options, source: "mirror" });
    }
    const sha256 = await sha256OfFile(temporary).catch(error => { throw new ModelSaveError(error); });
    if (sha256 !== model.sha256) {
      throw new Error(toolsText("tools.whisper.cli.verifyFailed"));
    }
    await rename(temporary, destination).catch(error => { throw new ModelSaveError(error); });
    const message = primaryFailure
      ? toolsText("tools.whisper.cli.installedFromMirror", { path: destination, host: sourceHost(source) })
      : toolsText("tools.whisper.cli.installed", { path: destination });
    return { outcome: "installed", message, path: destination };
  } catch (error) {
    if (error instanceof ModelSaveError) {
      const code = errorCodes.has(error.code) || timeoutCodes.has(error.code) ? ` (${error.code})` : "";
      const message = toolsText("tools.whisper.cli.modelSaveFailed", { path: destination, code });
      return { outcome: "failed", message, path: destination };
    }
    const failure = modelDownloadFailure(error, { sourceUrl: primaryFailure ? source : undefined });
    const verifyFailed = toolsText("tools.whisper.cli.verifyFailed");
    let message = failure
      ? toolsText("tools.whisper.cli.downloadFailed", { error: failure.detail })
      : verifyFailed;
    if (primaryFailure) {
      message = toolsText("tools.whisper.cli.downloadSourcesFailed", {
        primary: primaryFailure.detail,
        mirror: failure?.detail ?? `${sourceHost(source)} (${verifyFailed})`,
      });
    }
    if (failure?.rejected || primaryFailure?.rejected) {
      message += ` ${toolsText("tools.models.download.rejected")}`;
    }
    if (primaryFailure || failure?.rejected) {
      message += ` ${toolsText("tools.whisper.cli.placeModel", { path: destination })}`;
    }
    return { outcome: "failed", message, path: destination };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

const TIMEOUT_MS = 30_000;
const redirects = new Set([301, 302, 303, 307, 308]);
const errorCodes = new Set([
  "EAI_AGAIN", "ENOTFOUND", "ECONNABORTED", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH",
  "ENETUNREACH", "EPIPE", "UND_ERR_SOCKET", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_TLS_CERT_ALTNAME_INVALID", "EPROTO", "EACCES", "ENOSPC", "EISDIR",
  "EBUSY", "EEXIST", "ENOENT", "ENOTEMPTY", "EPERM", "EROFS", "EXDEV",
]);
const timeoutCodes = new Set(["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);
const mirrorNetworkCodes = new Set(["EAI_AGAIN", "ENOTFOUND", "ECONNREFUSED"]);

const hostname = (url) => url.hostname.replace(/^\[|\]$/g, "");
const sourceHost = url => URL.canParse(url) ? new URL(url).host : "";
const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });

function bypassProxy(url, noProxy) {
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return noProxy.toLowerCase().split(/[\s,]+/).some((entry) => {
    if (entry === "*") return true;
    const [, pattern, onlyPort] = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(entry) ?? [];
    if (!pattern || (onlyPort && onlyPort !== port)) return false;
    const domain = pattern.replace(/\.$/, "");
    if (domain.startsWith("*.")) return host.endsWith(domain.slice(1));
    if (domain.startsWith(".")) return host === domain.slice(1) || host.endsWith(domain);
    return host === domain;
  });
}

class ModelDownloadError extends Error {
  constructor(url, proxied, cause) {
    super("Model download failed", { cause });
    this.host = url?.host ?? "";
    this.proxied = proxied;
  }
}

function request(url, options, event = "response") {
  const client = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request({
      hostname: hostname(url), port: url.port, path: url.pathname + url.search, ...options,
    });
    let response;
    const timeout = () => {
      // Once the body is exposed, destroy it with the timeout cause before the socket can report a reset.
      (response ?? req).destroy(Object.assign(new Error("Download timed out"), { code: "ETIMEDOUT" }));
    };
    const timer = setTimeout(timeout, TIMEOUT_MS);
    req.setTimeout(TIMEOUT_MS, timeout);
    req.once(event, (...args) => {
      clearTimeout(timer);
      if (event === "response") response = args[0];
      resolve(args);
    });
    req.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    req.end();
  });
}

async function requestModel(url, proxyValue) {
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid download URL");
  const downloadHeaders = { "accept-encoding": "identity" };
  if (!proxyValue) {
    const [response] = await request(url, { agent: false, headers: downloadHeaders });
    return response;
  }
  const proxy = new URL(proxyValue.includes("://") ? proxyValue : `http://${proxyValue}`);
  if (!["https:", "http:"].includes(proxy.protocol)) throw new Error("Unsupported proxy protocol");
  const proxyHost = hostname(proxy);
  // The Host header addresses the origin. The outer TLS connection authenticates the proxy.
  const proxyConnection = { agent: false, servername: isIP(proxyHost) ? "" : proxyHost };
  const headers = {};
  if (proxy.username || proxy.password) {
    const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
    headers["proxy-authorization"] = `Basic ${Buffer.from(credentials).toString("base64")}`;
    proxy.username = "";
    proxy.password = "";
  }
  if (url.protocol === "http:") {
    url.hash = "";
    const [response] = await request(proxy, {
      ...proxyConnection, path: url.href, headers: { ...downloadHeaders, ...headers, host: url.host },
    });
    return response;
  }
  const authority = `${url.hostname}:${url.port || "443"}`;
  const [handshake, socket, head] = await request(proxy, {
    ...proxyConnection, method: "CONNECT", path: authority, headers: { ...headers, host: authority },
  }, "connect");
  if (handshake.statusCode !== 200) {
    socket.destroy();
    throw httpError(handshake.statusCode);
  }
  if (head.length) socket.unshift(head);
  try {
    const host = hostname(url);
    const [response] = await request(url, {
      headers: { ...downloadHeaders, host: url.host },
      createConnection: (options) => tls.connect({ ...options, socket, host, servername: isIP(host) ? "" : host }),
    });
    return response;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

/**
 * With a configured proxy, route each redirect independently using Node's HTTP and TLS clients.
 * Without a proxy, use fetch by default. Callers can opt into the HTTP client to inspect all statuses.
 */
export async function downloadModel(url, { env = process.env, fetchImpl = fetch, useHttpWithoutProxy = false } = {}, consume) {
  let target;
  let proxied = false;
  try {
    target = new URL(url);
    const httpProxy = env.http_proxy || env.HTTP_PROXY;
    const httpsProxy = env.https_proxy || env.HTTPS_PROXY || httpProxy;
    const noProxy = env.no_proxy || env.NO_PROXY || "";
    if (fetchImpl !== fetch || (!httpsProxy && !useHttpWithoutProxy)) {
      const response = await fetchImpl(url, { redirect: "follow" });
      if (response.url) target = new URL(response.url);
      if (!response.ok) {
        await response.body?.cancel?.();
        throw httpError(response.status);
      }
      return await consume(response);
    }
    for (let remaining = 20; ; remaining--) {
      const proxy = bypassProxy(target, noProxy) ? undefined : target.protocol === "https:" ? httpsProxy : httpProxy;
      proxied = Boolean(proxy);
      const response = await requestModel(target, proxy);
      const status = response.statusCode;
      if (redirects.has(status) && response.headers.location && remaining > 0) {
        response.destroy();
        const next = new URL(response.headers.location, target);
        if (next.href === target.href) throw httpError(status);
        target = next;
        continue;
      }
      if (status < 200 || status >= 300) {
        response.destroy();
        throw httpError(status);
      }
      try {
        return await consume({ body: Readable.toWeb(response), headers: new Headers(response.headers) });
      } finally {
        response.destroy();
      }
    }
  } catch (error) {
    if (error instanceof ModelSaveError) throw error;
    throw new ModelDownloadError(target, proxied, error);
  }
}

export function modelDownloadFailure(error, { sourceUrl } = {}) {
  if (!(error instanceof ModelDownloadError)) return null;
  let reason = toolsText("tools.models.download.unknown");
  let mirrorEligible = false;
  const visited = new Set();
  const pending = [error.cause];
  while (pending.length) {
    const cause = pending.pop();
    if (!cause || visited.has(cause)) continue;
    visited.add(cause);
    if (cause.cause) pending.push(cause.cause);
    if (cause instanceof AggregateError) pending.push(...cause.errors);
    if (Number.isInteger(cause.status) && cause.status >= 100 && cause.status <= 599) {
      const rejected = [401, 403, 407, 451].includes(cause.status);
      return {
        detail: describeRoute(error, `HTTP ${cause.status}`, sourceUrl),
        rejected,
        mirrorEligible: rejected,
      };
    }
    if (timeoutCodes.has(cause.code) || cause.name === "TimeoutError") {
      reason = toolsText("tools.models.download.timeout");
      mirrorEligible = true;
    } else if (errorCodes.has(cause.code)) {
      reason = cause.code;
      mirrorEligible ||= mirrorNetworkCodes.has(cause.code);
    }
  }
  return { detail: describeRoute(error, reason, sourceUrl), rejected: false, mirrorEligible };
}

function describeRoute(error, reason, sourceUrl) {
  const route = error.proxied ? toolsText("tools.models.download.viaProxy") : toolsText("tools.models.download.direct");
  const host = [...new Set([sourceHost(sourceUrl), error.host].filter(Boolean))].join(" → ");
  return toolsText("tools.models.download.detail", { host, reason, route });
}
