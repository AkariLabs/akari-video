// 計測用に、対象 overlay を Station 5 と同じ派生 edit で ProRes 4444 に焼く。
// 実行時 eligibility に依存せず 4 部品（backface / nested / static / video-part）を
// 同じ窓・同じ bake 経路で焼き、B（4444 復号）の基準を作る。
//
//   node scripts/bake-overlays.mjs [--out measure-work/bake-baseline]
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { exportWithOsr, resolveOsrLauncher } from "../../../../osr-export/src/index.mjs";
import { buildBakeDerivedEdit } from "../../../../render-cut/src/part-bake.mjs";
import { FPS } from "./shared/layout.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT = join(ROOT, "fixture-work");
const PARTS = ["css3d-backface", "css3d-nested", "css3d-static", "video-part"];
const args = process.argv.slice(2);
let out = join(ROOT, "measure-work", "bake-baseline");
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--out") out = resolve(args[++index] ?? "");
  else throw new Error(`unknown argument: ${args[index]}`);
}
await mkdir(out, { recursive: true });

const edit = JSON.parse(await readFile(join(PROJECT, "edit.json"), "utf8"));
const env = { ...process.env };
delete env.AKARI_OSR_ELECTRON;
delete env.AKARI_EXPORT_ALLOW_DESKTOP;
delete env.AKARI_FORCE_GPU;
const launcher = await resolveOsrLauncher({ env });
if (!launcher || launcher.tier === 3) throw new Error(`OSR launcher unavailable: ${launcher?.reason}`);

for (const id of PARTS) {
  const item = (edit.tracks ?? []).flatMap((track) => track.items ?? []).find((entry) => String(entry?.id) === id);
  if (!item) throw new Error(`item missing in edit.json: ${id}`);
  const startFrames = Math.max(0, Math.round(Number(item.at ?? 0)));
  const durationFrames = Math.max(1, Math.trunc(Number(item.duration ?? 0)));
  const totalFrames = startFrames + durationFrames;
  const overlay = {
    id,
    start: startFrames / FPS,
    duration: durationFrames / FPS,
    z: 0,
    opacity: 1,
    blend: "normal",
  };
  const derived = buildBakeDerivedEdit({ edit, overlay, fps: FPS, frames: durationFrames, startFrames });
  const derivedPath = join(out, `${id}.edit.json`);
  await writeFile(derivedPath, `${JSON.stringify(derived)}\n`, "utf8");
  const movPath = join(out, `${id}.mov`);
  if (existsSync(movPath)) {
    process.stdout.write(`[bake] ${id}: exists\n`);
    continue;
  }
  const started = Date.now();
  await exportWithOsr({
    projectRoot: PROJECT,
    editPath: derivedPath,
    out: movPath,
    fps: FPS,
    width: 1920,
    height: 1080,
    outputWidth: 1920,
    outputHeight: 1080,
    duration: totalFrames / FPS,
    frames: totalFrames,
    codec: "prores4444",
    bake: { overlayId: id, alpha: true },
    verify: "stamp",
    env,
    launcher,
  });
  // exportWithOsr は最終出力を out に置く（bake は copyFile）。
  if (!existsSync(movPath)) throw new Error(`bake output missing: ${movPath}`);
  process.stdout.write(`[bake] ${id}: ${((Date.now() - started) / 1000).toFixed(1)}s -> ${movPath}\n`);
}