// 外部素材のローカル化は、プロジェクト側の HTML / CSS だけを置き換える。
// テンプレート由来のプロジェクトでは原本がハードリンクで共有されているため、既存ファイルを
// 直接書き換えると原本（別プロジェクト・テンプレート）まで変わってしまう。
import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runLocalizeExternalCli } from "../bin/localize-external.mjs";

function sink() {
  const chunks = [];
  return { chunks, write: (text) => { chunks.push(text); } };
}

const EDIT = {
  version: 2,
  output: { width: 320, height: 180, fps: 30 },
  sources: [],
  tracks: [{
    id: "visual",
    lane: "visual",
    items: [{ id: "part", at: 0, duration: 30, source: { kind: "html", path: "overlays/part.html" } }],
  }],
};

test("--apply rewrites hard-linked project HTML and CSS without changing the template originals", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "akari-localize-hardlink-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "project");
  const template = join(root, "template");
  await mkdir(join(project, "overlays"), { recursive: true });
  await mkdir(template, { recursive: true });
  await writeFile(join(project, "edit.json"), `${JSON.stringify(EDIT, null, 2)}\n`);

  const originalHtml = '<img src="https://evil.test/logo.png" alt="">'
    + '<link rel="stylesheet" href="theme.css">\n';
  const originalCss = '@font-face{font-family:T;src:url(https://evil.test/t.woff2) format("woff2")}\n';
  const templateHtml = join(template, "part.html");
  const templateCss = join(template, "theme.css");
  await writeFile(templateHtml, originalHtml);
  await writeFile(templateCss, originalCss);
  const projectHtml = join(project, "overlays", "part.html");
  const projectCss = join(project, "overlays", "theme.css");
  await link(templateHtml, projectHtml);
  await link(templateCss, projectCss);

  const out = sink();
  const err = sink();
  const code = await runLocalizeExternalCli([project, "--apply", "--json"], {
    stdout: out,
    stderr: err,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "image/png" },
      arrayBuffer: async () => Buffer.from("fetched-bytes"),
    }),
  });
  assert.equal(code, 0, err.chunks.join(""));

  assert.equal(await readFile(templateHtml, "utf8"), originalHtml, "template HTML original must stay unchanged");
  assert.equal(await readFile(templateCss, "utf8"), originalCss, "template CSS original must stay unchanged");

  const rewrittenHtml = await readFile(projectHtml, "utf8");
  const rewrittenCss = await readFile(projectCss, "utf8");
  assert.doesNotMatch(rewrittenHtml, /https?:\/\//u);
  assert.match(rewrittenHtml, /\.\.\/assets\/external\/evil\.test\/logo\.png/u);
  assert.doesNotMatch(rewrittenCss, /https?:\/\//u);
  assert.match(rewrittenCss, /\.\.\/assets\/external\/evil\.test\/t\.woff2/u);
});
