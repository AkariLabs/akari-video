// 内訳測定: O（OSR 可逆コマ）/ B（ProRes 4444 を復号して O に合成）/ C（yuv420p 色 + mask）/
// C'（可逆 yuv420p 色 + 同じ mask）/ G（GPU capture）の矩形 MAD を 13 コマで出す。
//
//   node scripts/measure.mjs [--bake measure-work/bake-baseline] [--variants] 
//
// 予備として色の符号化variant（444 / 無損失 / 2x）も同じ合成器で測る（採否の判断材料）。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CAPTURE_FRAMES, COMPONENTS, FPS, HEIGHT, WIDTH, regionOf } from "./shared/layout.mjs";
import { decodePng, rgbMad, round } from "./shared/png-mad.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT = join(ROOT, "fixture-work");
const WORK = join(ROOT, "measure-work");
let OSR = join(WORK, "osr-frames");
let GPU = join(ROOT, "gpu-raw", "frames");
let OUTPUT = join(ROOT, "measure.json");
const PARTS = ["css3d-backface", "css3d-nested", "css3d-static", "video-part"];
const FRAMES = CAPTURE_FRAMES;

const args = process.argv.slice(2);
let bakeDirectory = join(WORK, "bake-baseline");
let variants = true;
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--bake") bakeDirectory = resolve(args[++index] ?? "");
  else if (args[index] === "--gpu") GPU = resolve(args[++index] ?? "");
  else if (args[index] === "--osr") OSR = resolve(args[++index] ?? "");
  else if (args[index] === "--out") OUTPUT = resolve(args[++index] ?? "");
  else if (args[index] === "--no-variants") variants = false;
  else throw new Error(`unknown argument: ${args[index]}`);
}

await mkdir(WORK, { recursive: true });
const result = {
  generatedAt: new Date().toISOString(),
  frames: FRAMES,
  components: PARTS.map((id) => ({ id, ...regionOf(COMPONENTS.find((component) => component.id === id)) })),
  sources: {},
  perComponent: {},
  totals: {},
};

for (const id of PARTS) {
  const mov = join(bakeDirectory, `${id}.mov`);
  if (!existsSync(mov)) throw new Error(`bake mov missing: ${mov}`);
  const directory = join(WORK, "decoded", id);
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true });
  const color420 = join(bakeDirectory, `${id}.color420.mp4`);
  const mask = join(bakeDirectory, `${id}.mask.mp4`);
  if (!existsSync(color420)) throw new Error(`color mp4 missing (prepareAlphaLayers を先に実行): ${color420}`);
  const color420Lossless = join(WORK, "variants", `${id}.color420-lossless.mp4`);
  const color444 = join(WORK, "variants", `${id}.color444.mp4`);
  const color444Lossless = join(WORK, "variants", `${id}.color444-lossless.mp4`);
  const color420x2 = join(WORK, "variants", `${id}.color420-2x.mp4`);
  await mkdir(join(WORK, "variants"), { recursive: true });
  if (variants && ["css3d-backface", "css3d-nested"].includes(id)) {
    encodeColor(mov, color420Lossless, { pixFmt: "yuv420p", crf: 0, profile: null });
    encodeColor(mov, color444, { pixFmt: "yuv444p", crf: 6, profile: "high444" });
    encodeColor(mov, color444Lossless, { pixFmt: "yuv444p", crf: 0, profile: "high444" });
    encodeColor(mov, color420x2, { pixFmt: "yuv420p", crf: 6, profile: null, scale: 2 });
  }
  const sets = {
    O: framesFrom(join(OSR, "frame-%05d.png"), { offset: 1 }),
    G: framesFrom(join(GPU, "frame-%d.png"), { offset: 0 }),
    B: decode(directory, "B", mov, []),
    mask: decode(directory, "mask", mask, []),
    C420: decode(directory, "C420", color420, []),
    C420lossless: variants && ["css3d-backface", "css3d-nested"].includes(id) ? decode(directory, "C420lossless", color420Lossless, []) : null,
    C444: variants && ["css3d-backface", "css3d-nested"].includes(id) ? decode(directory, "C444", color444, []) : null,
    C444lossless: variants && ["css3d-backface", "css3d-nested"].includes(id) ? decode(directory, "C444lossless", color444Lossless, []) : null,
    C420x2: variants && ["css3d-backface", "css3d-nested"].includes(id) ? decode(directory, "C420x2", color420x2, [], { scaleToOutput: true }) : null,
  };
  const source = {};
  for (const [name, paths] of Object.entries(sets)) {
    if (paths === null) continue;
    source[name] = { count: paths.length };
  }
  result.sources[id] = source;

  const perFrame = [];
  for (let index = 0; index < FRAMES.length; index += 1) {
    const frame = FRAMES[index];
    const osr = load(sets.O, index, frame);
    const gpu = load(sets.G, index, frame);
    const baked = load(sets.B, index, frame, { allowMissing: true });
    const maskValue = load(sets.mask, index, frame, { allowMissing: true });
    const compositeB = composite(baked, osr, baked);
    const row = { frame };
    row.OvsG = regionMad(osr, gpu, id);
    row.BvsO = regionMad(compositeB, osr, id);
    for (const name of ["C420", "C420lossless", "C444", "C444lossless", "C420x2"]) {
      if (!sets[name]) continue;
      const color = load(sets[name], index, frame, { allowMissing: true });
      const compositeC = composite(color, osr, maskValue);
      row[`${name}vsB`] = regionMad(compositeC, compositeB, id);
      row[`${name}vsO`] = regionMad(compositeC, osr, id);
      row[`${name}vsG`] = regionMad(compositeC, gpu, id);
    }
    if (sets.C420) {
      const color = load(sets.C420, index, frame, { allowMissing: true });
      row.CvsB = row.C420vsB;
      row.CvsO = row.C420vsO;
      row.CvsG = regionMad(composite(color, osr, maskValue), gpu, id);
    }
    perFrame.push(row);
  }
  const maxOf = (key) => {
    const values = perFrame.map((entry) => entry[key]?.meanAbsoluteDelta).filter((value) => typeof value === "number");
    return values.length ? round(Math.max(...values), 4) : null;
  };
  const component = {
    id,
    perFrame,
    max: Object.fromEntries(Object.keys(perFrame[0]).filter((key) => key !== "frame").map((key) => [key, maxOf(key)])),
    maxRatioOver8: Object.fromEntries(Object.keys(perFrame[0]).filter((key) => key !== "frame")
      .map((key) => [key, round(Math.max(...perFrame.map((entry) => entry[key]?.ratioOver8 ?? 0)), 6)])),
  };
  result.perComponent[id] = component;
}

for (const id of PARTS) {
  const component = result.perComponent[id];
  result.totals[id] = {
    ...component.max,
    identity: {
      // AA と色差の和が O vs G に近いか（支配要因の確認）。BvsO + CvsB + CvsG を OvsG と並べる。
      sumBtoCandCtoG: component.max.BvsO !== null && component.max.CvsB !== null && component.max.CvsG !== null
        ? round(component.max.BvsO + component.max.CvsB + component.max.CvsG, 4) : null,
      oVsG: component.max.OvsG,
    },
  };
}
await writeFile(OUTPUT, `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(Object.fromEntries(PARTS.map((id) => [id, result.totals[id]])), null, 2)}\n`);

function load(paths, index, frame, { allowMissing = false } = {}) {
  const path = paths[index];
  if (!path) throw new Error(`frame ${frame} missing (index ${index})`);
  // 焼いた mov の長さより後のコマは「その部品は敷かれていない」= 完全透明として扱う。
  if (allowMissing && !existsSync(path)) return Buffer.alloc(WIDTH * HEIGHT * 4);
  return decodePng(path, WIDTH, HEIGHT);
}

function regionMad(left, right, id) {
  const component = COMPONENTS.find((candidate) => candidate.id === id);
  return rgbMad(left, right, { width: WIDTH, height: HEIGHT, region: regionOf(component) });
}

function composite(colorRgba, backdropRgba, alphaRgba) {
  const output = Buffer.alloc(WIDTH * HEIGHT * 4);
  for (let offset = 0; offset < output.length; offset += 4) {
    const alpha = alphaRgba[offset] / 255;
    const inverse = 1 - alpha;
    output[offset] = Math.round(colorRgba[offset] * alpha + backdropRgba[offset] * inverse);
    output[offset + 1] = Math.round(colorRgba[offset + 1] * alpha + backdropRgba[offset + 1] * inverse);
    output[offset + 2] = Math.round(colorRgba[offset + 2] * alpha + backdropRgba[offset + 2] * inverse);
    output[offset + 3] = 255;
  }
  return output;
}

function framesFrom(pattern, { offset }) {
  return FRAMES.map((frame) => pattern.replace(/%0?\d*d/u, (token) => {
    const digits = token.length > 2 ? Number(token.slice(2, -1)) : 0;
    const value = frame + offset;
    return digits > 0 ? String(value).padStart(digits, "0") : String(value);
  }));
}

function decode(directory, name, input, extraArgs, { scaleToOutput = false } = {}) {
  const output = join(directory, name);
  const paths = FRAMES.map((frame) => join(output, `frame-${String(frame).padStart(3, "0")}.png`));
  if (paths.every((path) => existsSync(path))) return paths;
  spawnSync("rm", ["-rf", output]);
  mkdirSync(output);
  const selection = FRAMES.map((frame) => `eq(n\\,${frame})`).join("+");
  const filter = `select='${selection}',format=rgba${scaleToOutput ? `,scale=${WIDTH}:${HEIGHT}:flags=bilinear` : ""}`;
  const result = spawnSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y", "-i", input,
    ...extraArgs, "-vf", filter, "-vsync", "0",
    join(output, "frame-%03d.png"),
  ], { encoding: "utf8", timeout: 600_000 });
  if (result.status !== 0) throw new Error(`decode failed for ${name} (${input}): ${result.stderr}`);
  const written = FRAMES.map((frame) => join(output, `frame-${String(frame).padStart(3, "0")}.png`));
  // ffmpeg の連番は選択順。frame 名に合わせて rename する。
  for (let index = 0; index < FRAMES.length; index += 1) {
    const source = join(output, `frame-${String(index + 1).padStart(3, "0")}.png`);
    if (source !== written[index]) {
      spawnSync("mv", [source, written[index]]);
    }
  }
  return written;
}

function mkdirSync(path) {
  spawnSync("mkdir", ["-p", path]);
}

function encodeColor(input, output, { pixFmt, crf, profile, scale = 1 }) {
  if (existsSync(output)) return;
  const filters = [`setpts=PTS-STARTPTS`, scale === 1 ? `format=${pixFmt}` : `scale=${WIDTH * scale}:${HEIGHT * scale}:flags=bicubic,format=${pixFmt}`];
  const encode = spawnSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y", "-i", input,
    "-map", "0:v:0", "-an", "-vf", filters.join(","),
    "-c:v", "libx264", "-pix_fmt", pixFmt, ...(profile ? ["-profile:v", profile] : []),
    "-preset", "medium", "-crf", String(crf), "-threads", "1",
    "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-bf", "0",
    "-movflags", "+faststart", output,
  ], { encoding: "utf8", timeout: 900_000 });
  if (encode.status !== 0) throw new Error(`variant encode failed (${output}): ${encode.stderr}`);
}
