// 実機 fixture: 内部 lab/backface-authoring/project（A / B / C の 3 枚 + 背景・4 秒・121 コマ）を
// `fixture-work/` にコピーし、edit.json を lab の build-project.mjs と同じ形（sources: []）で書く。
//
//   node scripts/build-fixture.mjs --lab <internal>/lab/backface-authoring [--out <dir>]
//
// 内部 lab は読み取りだけ（project/ の edit.json は手元の古い sources を含むことがあるため、
// コピーしたうえで工場出荷の buildEdit と同じ内容に正規化する）。
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CARDS, FRAMES, FPS, HEIGHT, WIDTH, CARD } from "./shared/layout.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
let lab = null;
let out = join(ROOT, "fixture-work");
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--lab") lab = resolve(args[++index] ?? "");
  else if (args[index] === "--out") out = resolve(args[++index] ?? "");
  else throw new Error(`unknown argument: ${args[index]}`);
}
if (!lab) throw new Error("usage: build-fixture.mjs --lab <internal>/lab/backface-authoring [--out <dir>]");

const sourceProject = join(lab, "project");
// exports/ は走の間で残す（R1 の OSR コマ・R2 / R3 の mp4 を後段の compare が読む）。
// 作り直すのは fixture の入力（overlays / plates / edit.json）だけ。
await rm(join(out, "overlays"), { recursive: true, force: true });
await rm(join(out, "plates"), { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp(join(sourceProject, "overlays"), join(out, "overlays"), { recursive: true });
await cp(join(sourceProject, "plates"), join(out, "plates"), { recursive: true });

const items = [
  { id: "background", at: 0, duration: FRAMES, source: { kind: "html", path: "overlays/background.html" } },
  ...CARDS.map((card) => ({
    id: card.id,
    at: 0,
    duration: FRAMES,
    source: { kind: "html", path: `overlays/${card.id}.html` },
  })),
];
const edit = {
  version: 2,
  output: { width: WIDTH, height: HEIGHT, fps: FPS },
  sources: [],
  tracks: [
    { id: "v-background", lane: "visual", items: [items[0]] },
    ...CARDS.map((card, index) => ({ id: `v-${card.id}`, lane: "visual", items: [items[index + 1]] })),
  ],
};
await writeFile(join(out, "edit.json"), `${JSON.stringify(edit, null, 2)}\n`);
await writeFile(join(out, "fixture-meta.json"), `${JSON.stringify({
  source: "internal lab/backface-authoring/project",
  lab,
  width: WIDTH, height: HEIGHT, fps: FPS, frames: FRAMES,
  durationSeconds: FRAMES / FPS,
  cards: CARDS.map((card) => ({ id: card.id, label: card.label, x: card.x, y: card.y, width: CARD.width, height: CARD.height })),
}, null, 2)}\n`);

// コピーした overlay が lab の生成物と一致することを軽く確認する（A/B/C + 背景）。
for (const id of ["a", "b", "c", "background"]) {
  const html = await readFile(join(out, "overlays", `${id}.html`), "utf8");
  if (!html.includes("<!doctype html>")) throw new Error(`overlay ${id}.html is missing its doctype`);
}
process.stdout.write(`fixture built: ${out}\n`);
