// ④ ② と同じ bake 構成の capture 13 コマ（可逆）。render-cut の CLI には capture が無いので、
// render-cut の bake 段と同じ部品（part-bake.mjs）で焼き、実行時 edit を作ってから
// gpu-export の capture 経路（captureFramesWithGpu）へ渡す。Electron は 1 本だけ。
//
// 版を切り替えるのは `--repo <worktree>`。モジュールはその worktree から読み込み、Electron の解決
// （require("electron")）もその worktree の node_modules を見る。45 は fixture-work/wt-45 を指す。
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../..");
let REPO = DEFAULT_REPO;
const require = createRequire(import.meta.url);
const options = parse(process.argv.slice(2));
const REPO_ROOT = options.repo ? resolve(options.repo) : DEFAULT_REPO;
REPO = REPO_ROOT;
const load = (path) => import(pathToFileURL(join(REPO, path)).href);
const { collectTrackZByItemId, resolveRecordTrackZ } = require(join(REPO, "packages/edit-store/lib/index.js"));

const { captureFramesWithGpu } = await load("packages/gpu-export/src/index.mjs");
const { evaluateGpuEligibility } = await load("packages/gpu-export/src/eligibility.mjs");
const { inlineFragmentScripts } = await load("packages/gpu-export/src/inline-fragment-scripts.mjs");
const { loadAndBuildGpuPage } = await load("packages/gpu-export/src/page-builder.mjs");
const { embedFragmentAssets } = await load("packages/render-cut/src/fragment-assets.mjs");
const { readRenderEdit } = await load("packages/render-cut/src/internal-render.mjs");
const { preparePartBake } = await load("packages/render-cut/src/part-bake.mjs");
const { loadCaptions, loadOverlays } = await load("packages/render-cut/src/render-cut.mjs");
const { resolveOsrLauncher } = await load("packages/osr-export/src/index.mjs");
const { readCapabilityCache } = await load("packages/gpu-export/src/capability-cache.mjs");
const { resolveGpuLauncher } = await load("packages/gpu-export/src/runner.mjs");
const project = resolve(options.project);
const outputDirectory = resolve(options.out);
const frames = options.frames.map(Number);
const parsedEdit = JSON.parse(await readFile(join(project, "edit.json"), "utf8"));
const temporaryDirectory = join(project, ".akari", "capture-bake");
const renderRead = readRenderEdit(parsedEdit, temporaryDirectory, { projectRoot: project });
const trackZ = collectTrackZByItemId(parsedEdit.tracks);
const loaded = await loadOverlays(project, renderRead.edit);
const overlays = loaded.map((overlay, index) => {
  const declared = renderRead.edit.overlays[index];
  const inline = typeof declared?.html === "string" && declared.html.trimStart().startsWith("<");
  const htmlPath = inline ? declared.htmlPath : declared?.html;
  const embedded = inline && !htmlPath
    ? overlay.html
    : inlineFragmentScripts(
        embedFragmentAssets(overlay.html, { projectRoot: project, htmlPath, overlayId: overlay.id }),
        { projectRoot: project, htmlPath, overlayId: overlay.id },
      ).html;
  return {
    ...overlay,
    html: embedded,
    z: resolveRecordTrackZ(trackZ, overlay),
    start: Number(overlay.start ?? 0),
    duration: Number(overlay.duration ?? 0),
  };
});
const plannedCaptions = await loadCaptions(project, renderRead.edit);
// 製品の export-gate と同じく、能力キャッシュがあれば eligibility に渡す（45 では video: true が
// 効いて video-part が DOM 層へ通る）。--capabilities-cache を付けないときは従来どおり保守的判定。
let capabilities;
if (options.capabilitiesCache) {
  const launcher = await resolveGpuLauncher({ env: process.env }).catch(() => null);
  capabilities = await readCapabilityCache({ projectRoot: project, launcher });
}
const eligibility = evaluateGpuEligibility({
  edit: { ...renderRead.edit, overlays },
  captions: plannedCaptions.captions,
  defaultTextStyle: plannedCaptions.defaultTextStyle,
  emphasisWords: plannedCaptions.emphasisWords,
  ...(options.capabilitiesCache ? { capabilities } : {}),
  // --force は render-cut の --force と同じ（degraded を DOM 層へ回し、焼かない）。
  forceDegraded: options.force,
});
process.stdout.write(`PROGRESS eligibility=${JSON.stringify(eligibility.entries.filter((entry) => !["same", "dom", "dom-isolated"].includes(entry.classification)).map((entry) => `${entry.id}:${entry.classification}`))}\n`);
process.stdout.write(`PROGRESS capabilities=${JSON.stringify(capabilities ?? null)}\n`);
const bake = await preparePartBake({
  engineRequested: "auto",
  eligibility,
  eligibilityEdit: { ...renderRead.edit, overlays },
  overlays,
  captions: plannedCaptions.captions,
  defaultTextStyle: plannedCaptions.defaultTextStyle,
  emphasisWords: plannedCaptions.emphasisWords,
  parsedEdit,
  normalizedEdit: parsedEdit,
  baseRuntimeEdit: parsedEdit,
  projectRoot: project,
  temporaryDirectory,
  fps: parsedEdit.output.fps,
  env: process.env,
  resolveLauncher: (candidate) => resolveOsrLauncher(candidate),
  onProgress: (event) => process.stdout.write(`PROGRESS bake overlay=${event.overlayId} phase=${event.phase}${event.ms === undefined ? "" : ` ms=${event.ms}`}\n`),
});
// --force で degraded を全部 DOM 層へ回したときは焼かない（runtimeEditPath が null）。
// その場合は元の edit をそのまま実行時 edit として使う（baked レイヤーが無い構成）。
let runtimeEditPath = bake.runtimeEditPath;
if (!runtimeEditPath) {
  if ((bake.bakes ?? []).length > 0) throw new Error(`part bake did not produce a runtime edit: ${bake.reason}`);
  runtimeEditPath = join(project, "edit.json");
  process.stdout.write(`PROGRESS bake=none reason=${JSON.stringify(bake.reason)}\n`);
}
process.stdout.write(`bakes: ${JSON.stringify((bake.bakes ?? []).map((entry) => ({ overlayId: entry.overlayId, frames: entry.frames, sha256: entry.sha256.slice(0, 12) })))}\n`);
const built = await loadAndBuildGpuPage({
  projectRoot: project,
  editPath: runtimeEditPath,
  fps: parsedEdit.output.fps,
  width: parsedEdit.output.width,
  height: parsedEdit.output.height,
  duration: options.duration,
});
process.stdout.write(`runtime eligibility: ${JSON.stringify(built.eligibility.summary ?? built.eligibility.eligible)}\n`);
const result = await captureFramesWithGpu({
  projectRoot: project,
  editPath: runtimeEditPath,
  outputDirectory,
  frameNumbers: frames,
  fps: parsedEdit.output.fps,
  width: parsedEdit.output.width,
  height: parsedEdit.output.height,
  duration: options.duration,
  frames: Math.round(options.duration * parsedEdit.output.fps),
  eligibility: built.eligibility,
  // --force は DOM 層直描きの測定用（degraded を焼かずに撮る）。
  force: options.force,
  io: console,
});
process.stdout.write(`${JSON.stringify({
  operation: result.run?.operation ?? null,
  status: result.run?.status ?? null,
  frames: result.run?.captureFrames ?? null,
  verify: result.run?.verify?.matched ?? null,
  bakes: (bake.bakes ?? []).length,
  bakeReason: bake.reason ?? null,
  runtimeEligibility: built.eligibility.summary ?? null,
})}\n`);

function parse(argv) {
  const result = { project: null, out: null, frames: [], duration: 12, repo: null, capabilitiesCache: false, force: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const value = () => {
      if (index + 1 >= argv.length) throw new Error(`${argument} requires a value`);
      return argv[++index];
    };
    if (argument === "--project") result.project = value();
    else if (argument === "--out") result.out = value();
    else if (argument === "--frames") result.frames = value().split(",").filter(Boolean);
    else if (argument === "--duration") result.duration = Number(value());
    else if (argument === "--repo") result.repo = value();
    else if (argument === "--capabilities-cache") result.capabilitiesCache = true;
    else if (argument === "--force") result.force = true;
    else throw new Error(`unknown argument: ${argument}`);
  }
  if (!result.project || !result.out || result.frames.length === 0) {
    throw new Error("usage: capture-baked-frames.mjs --project <dir> --out <dir> --frames <n,n,...> [--duration 12]");
  }
  return result;
}
