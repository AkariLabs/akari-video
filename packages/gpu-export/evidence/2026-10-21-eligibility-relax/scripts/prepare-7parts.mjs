// 10 部品 fixture から 7 部品版を作る。
//   1. Station 0 で NO-GO だった 3 部品（canvas-2d / canvas-webgl / css3d-backface）のトラックを外す。
//   2. css3d-static / css3d-nested の inline style を同じ宣言の CSS 規則へ移す。
//      inline style の奥行き変形は既存の depthTransform ガード（2026-09-23 B-1）で degraded になるため、
//      判定（css-3d-transform = dom）を変えずに同じ計算スタイルで 7 部品版を組むための fixture 側の変換。
//      data-gc の値は overlay id で一意にする（断片間の CSS 衝突を避ける）。
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const project = join(here, "..", "fixture-work", "project");
const editPath = join(project, "edit.json");
const drop = new Set(["v-canvas-2d", "v-canvas-webgl", "v-css3d-backface"]);
const edit = JSON.parse(readFileSync(editPath, "utf8"));
const before = edit.tracks.length;
edit.tracks = edit.tracks.filter((track) => !drop.has(track.id));
writeFileSync(editPath, `${JSON.stringify(edit, null, 2)}\n`);
process.stdout.write(`tracks ${before} -> ${edit.tracks.length}: ${edit.tracks.map((track) => track.id).join(", ")}\n`);

for (const id of ["css3d-static", "css3d-nested"]) {
  const path = join(project, "overlays", `${id}.html`);
  const html = readFileSync(path, "utf8");
  const rules = [];
  const rewritten = html.replace(/(<([a-z][\w:-]*)\b[^>]*?)\sstyle="([^"]*)"([^>]*>)/giu,
    (_match, head, name, css, tail) => {
      const key = `${id}-${rules.length}`;
      rules.push({ key, css });
      return `${head} data-gc="${key}"${tail}`;
    });
  if (rules.length === 0) throw new Error(`${id}: no inline style found`);
  const style = `<style>${rules.map(({ key, css }) => `[data-gc="${key}"]{${css}}`).join("")}</style>`;
  // html-root lint requires exactly one root element; the rules live inside the root div.
  const rootEnd = rewritten.indexOf(">");
  writeFileSync(path, `${rewritten.slice(0, rootEnd + 1)}${style}${rewritten.slice(rootEnd + 1)}`);
  process.stdout.write(`${id}: ${rules.length} inline styles -> CSS rules\n`);
}
