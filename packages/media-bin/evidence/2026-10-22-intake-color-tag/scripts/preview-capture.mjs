// preview-server（frame-engine のクロック）で t=1.0 の 1 コマを取り、PNG に保存する。
// packages/preview-server/test/frame-engine-preview-browser.l1.mjs と同じ作法。
//
//   node .../scripts/preview-capture.mjs <S3|S5>
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = resolve(HERE, "..");
const REPO = resolve(EVIDENCE, "..", "..", "..", "..");
const id = process.argv[2] ?? "S3";
const project = join(EVIDENCE, "fixture-work", "project", id);
const outFile = join(EVIDENCE, "out", `${id}-preview-frame31.png`);

function freePort() {
  return new Promise((resolvePromise, rejectPromise) => {
    const probe = createServer();
    probe.on("error", rejectPromise);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolvePromise(port));
    });
  });
}

async function waitForServer(url) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
    } catch {}
    await new Promise(resolvePromise => setTimeout(resolvePromise, 100));
  }
  throw new Error("preview server did not become ready");
}

const port = await freePort();
const server = spawn(process.execPath, [
  join(REPO, "packages", "preview-server", "src", "server.mjs"),
  project, "--port", String(port), "--no-lint",
], { cwd: join(REPO, "packages", "preview-server"), stdio: ["ignore", "pipe", "pipe"] });
let serverLog = "";
server.stdout.setEncoding("utf8");
server.stderr.setEncoding("utf8");
server.stdout.on("data", chunk => { serverLog += chunk; });
server.stderr.on("data", chunk => { serverLog += chunk; });
const base = `http://127.0.0.1:${port}`;
let browser;
let page = null;
const errors = [];
try {
  await waitForServer(`${base}/api/codec-info`);
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  page.on("requestfailed", request => errors.push(`requestfailed: ${request.url()} ${request.failure()?.errorText}`));
  page.on("console", message => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  await page.goto(`${base}/?frameEngine=1`, { waitUntil: "load" });
  await page.waitForSelector('#frame-engine-preview[data-frame-engine-ready="true"]', { timeout: 60_000 });
  await page.locator("#seek").evaluate((input, next) => {
    input.value = String(next);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, 1.0);
  await page.waitForTimeout(1_500);
  const dataUrl = await page.locator("#frame-engine-canvas").evaluate(canvas => canvas.toDataURL("image/png"));
  if (errors.length > 0) throw new Error(`preview page errors: ${errors.join("; ")}`);
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64"));
  console.log(JSON.stringify({ id, outFile, bytes: Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64").length }));
} catch (error) {
  console.error(JSON.stringify({ pageErrors: errors }, null, 2));
  try {
    console.error(JSON.stringify(await page.evaluate(() => ({
      preview: document.querySelector('#frame-engine-preview')?.outerHTML.slice(0, 400) ?? null,
      errorText: document.querySelector('#frame-engine-error')?.textContent ?? null,
      banner: document.querySelector('#frame-engine-unsupported-banner')?.textContent ?? null,
      metrics: document.querySelector('#frame-engine-metrics')?.outerHTML.slice(0, 400) ?? null,
    })), null, 2));
  } catch (pageDumpError) {
    console.error(`page dump failed: ${pageDumpError.message}`);
  }
  try {
    const summary = await fetch(`${base}/api/summary`).then(response => response.json());
    const sources = Array.isArray(summary.sources)
      ? summary.sources.map(source => ({ id: source.id, path: source.path, proxy: source.proxy })) : summary.sources;
    console.error(JSON.stringify({ sources, frameEngine: summary.frameEngine }, null, 2));
  } catch (summaryError) {
    console.error(`summary failed: ${summaryError.message}`);
  }
  console.error(serverLog);
  throw error;
} finally {
  await browser?.close();
  server.kill("SIGTERM");
}
