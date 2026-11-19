// N1 の対照: 同じ断片がトラック直下なら焼き候補に入り、グループの子なら
// 選別で外れて全体 OSR になることを、公開の 2 関数（readRenderEdit / predictExportEngine）
// だけで示す。Node で実行する（Electron は起こさない）。
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { predictExportEngine } from "../../../src/export-gate.mjs";
import { readRenderEdit } from "../../../src/internal-render.mjs";

const projectRoot = join(import.meta.dirname, "project");
const editText = await readFile(join(projectRoot, "edit.json"), "utf8");
const nested = JSON.parse(editText);
const topLevel = JSON.parse(editText);
topLevel.tracks = [
  { id: "frag-track", lane: "visual", items: [
    { id: "frag", at: 15, duration: 30, source: { kind: "html", path: "overlays/frag.html" } },
  ] },
  topLevel.tracks[0],
];
// N1b の対照: 同じトラック直下でも、時間が重なる HTML が配列で前（背面）にあると
// 焼くと兄弟順が逆転するため選別で外す。
const afterEarlierHtml = JSON.parse(editText);
afterEarlierHtml.tracks = [
  afterEarlierHtml.tracks[0],
  { id: "frag-track", lane: "visual", items: [
    { id: "frag", at: 15, duration: 30, source: { kind: "html", path: "overlays/frag.html" } },
  ] },
];

for (const [label, edit] of [
  ["nested-in-group", nested],
  ["track-top-level", topLevel],
  ["track-top-level-after-earlier-html", afterEarlierHtml],
]) {
  const compat = readRenderEdit(edit, join(projectRoot, ".akari", "gate-check-tmp"), { projectRoot }).edit;
  const gate = await predictExportEngine({ projectRoot, edit: compat, editText });
  console.log(JSON.stringify({
    label,
    engine: gate.engine,
    bake: {
      candidates: gate.bake.candidates,
      excluded: gate.bake.excluded,
      details: gate.bake.details.map((entry) => ({ id: entry.id, conditions: entry.conditions })),
    },
  }));
}
