import { settleDecisionLog } from "../../akari-tools/src/decision-log/settle.mjs";
import { renderText } from './i18n.mjs';
import { randomBytes } from "node:crypto";
import { constants as fsConstants, existsSync, realpathSync } from "node:fs";
import {
  access,
  copyFile,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import {
  containerForCodec,
  resolveEncodingPolicy,
} from "./encode-preset.mjs";
import {
  embedOverlays,
  evaluateExportGate,
  isInlineHtml,
  isRegularFile,
  loadCaptions,
  loadOverlays,
  overlaySourcePath,
  prepareExportInputs,
  readRequired,
} from "./export-gate.mjs";
import { buildPlan, selectDefaultOutput } from "./plan.mjs";
import { isImageLayerSource } from "./layers.mjs";
import { renderReport } from "./report.mjs";
import { createProgressReporter } from "./progress.mjs";
import {
  buildRenderMediaReferences,
  applyColorIntakeDeclaredInputs as applyLegacyColorIntakeDeclaredInputs,
  createDeclaredMediaResolver,
  enumerateBakeRenderInputs,
  enumerateDeclaredRenderInputs,
  enumerateExplicitRenderInputs,
  hashDeclaredRenderInputs,
  projectResolvedMediaPaths,
  RenderInputError,
  resolveDeclaredProjectInput,
} from "./render-inputs.mjs";
import { createImmutableRenderReceipt, prepareContainedReportDirectory } from "./render-receipt.mjs";
import { buildAudioQc, measurementErrorAudioQc, probeToolVersion } from "./audio-qc.mjs";
import { runSyncCapturingStderrTail } from "./audio-capture.mjs";
import { countAudioItems, prepareAudioMixExecution } from "./audio-command.mjs";
import { resolveFfmpeg, resolveFfprobe } from "../../media-bin/src/index.mjs";
import { alphaMaskPathFor, colorPathFor, prepareAlphaLayers } from "../../media-bin/src/alpha-intake.mjs";
import {
  applyColorIntakeToEdit, collectUsedSourceIds, ensureColorIntake, exportIntermediatePolicy, exportSourceLayerUsage,
  hasVideoAlpha, probeVideoColor,
} from "../../media-bin/src/color-intake.mjs";
import { resolveCanonicalCaptionFontAsset } from "./caption-font.mjs";
import { exportWithOsr, resolveOsrLauncher } from "../../osr-export/src/index.mjs";
import { launchElectronExport } from "../../osr-export/src/runner.mjs";
import { renderMediaReferencesPath } from "../../osr-export/src/static-server.mjs";
import { FALLBACK_REASONS, exportWithGpu, gpuRuntimeFallbackReason, launchGpuExportWithOutputSize } from "../../gpu-export/src/index.mjs";
import { H264_ENCODER_UNSUPPORTED_REASON } from "../../gpu-export/src/gpu-diagnostics.mjs";
import { preparePartBake } from "./part-bake.mjs";
import { resolveGpuLauncher, isVgpuFailure } from "../../gpu-export/src/runner.mjs";
import { buildGpuElectronArguments, buildGpuOutputArguments, launchGpuExport } from "../../gpu-export/src/runner.mjs";
import {
  projectRendererCompatibilityEdit,
  readRenderEdit,
} from "./internal-render.mjs";

import { ExecutionError, RefusalError, messageOf, parseJson } from "./errors.mjs";
import { RETIRED_ENGINE, applyOutputScaleToPlan, assertCodecEngine, assertGpuEligibility, assertHevcPresetSupported, assertOsrLauncherAvailable, formatGpuEligibilityFailures, parseArguments, readForceGpu, resolveEngineChoice, sinkForCodec } from "./cli-arguments.mjs";
import { cleanupFailedRunTemporaryDirectory, createRunTemporaryDirectory } from "./run-directory.mjs";
import { parseRate, probeMedia, verifyArtifact } from "./verify-artifact.mjs";
import { AUDIO_LEVEL_THRESHOLD_DB } from "./verify-declared.mjs";
import { addWarning, additionalBgmInputs, isNonEmptyString, relativeOrAbsolute, sha256, sha256File } from "./render-support.mjs";
import { buildInitialRenderState, runCutAudioStage, runVerifyStage, runContactSheetStage, runReceiptStage } from "./render-stages.mjs";
export { ExecutionError, RefusalError } from "./errors.mjs";
export { applyOutputScaleToPlan, assertCodecEngine, assertGpuEligibility, assertHevcPresetSupported, assertOsrLauncherAvailable, buildEngineProvenance, parseArguments, parseScaleToValue, readForceGpu, resolveEngineChoice, sinkForCodec } from "./cli-arguments.mjs";
export { cleanupFailedRunTemporaryDirectory, cleanupStaleRunDirectories, createRunTemporaryDirectory, isProcessAlive, parseRunDirectoryOwner } from "./run-directory.mjs";
export { VIDEO_STREAM_IDENTITY_FIELDS, fpsWithinOneFrameTolerance, hashVideoBitstream, oneFrameFpsTolerance, proveVideoStreamIdentity, resolveVideoEvidenceReuse, reusableGpuVerificationResult, verifyArtifact } from "./verify-artifact.mjs";
export { sha256PngDirectory } from "./render-support.mjs";
// 既存の呼び出し（テスト / akari-tools の capture）との互換のため、切り出し前と同じ名前で公開する。
export { loadCaptions, loadOverlays };
export { evaluateExportGate, predictExportEngine } from "./export-gate.mjs";

const packageRequire = createRequire(import.meta.url);
const {
  timelineDurationSeconds,
  projectLegacyAudioView,
  toAnchorCaptions,
} = packageRequire("../../edit-store/lib/index.js");
const activeMediaReferencePaths = new Set();
const LINT_REFUSAL = ".akari/lint.json is missing or not PASS";
const USAGE = `Usage: render-cut <project-root> [--plan-only] [--out <path>] [--force]
  [--quality master|high|standard|light] [--encoder auto|videotoolbox|nvenc|qsv|amf|mf|x264]
  [--codec h264|hevc|prores422|png] [--fps <number>] [--scale-to <width>x<height>] [--engine auto|gpu|osr]
  [--gpu-preference auto|off|force] [--preview auto|off] [--progress]
  [--decoder-stall-ms <ms>] [--decoder-retries <n>]
  [--bake-cache on|off] [--bake-cache-max <size>] [--storyboard]
  [--no-verify-blank] [--no-audio]
  [--no-settle]

Omitting --quality/--encoder/--fps/--progress reproduces the exact ffmpeg command lines from
before this flag set existed. --quality/--encoder default to today's plain libx264 encode only
when explicitly passed as (or defaulted to) "standard"/"x264"; --fps defaults to edit.json's
output.fps; --progress emits stage lines, engine-originated "PROGRESS frame=<n> total=<n>" lines,
audio-cut "PROGRESS out_time_ms=<n> total_ms=<n>" lines, then "PROGRESS done total_ms=<n>".
--engine defaults to auto; eligible projects use gpu, and headless Linux and ineligible projects use osr.
--storyboard exports the placeholder cards of unfilled slots (source.kind "slot") as they are and
records provenance.storyboard in the receipt; without it an unfilled slot refuses the export.
--codec prores422|png also works with --engine gpu|auto: the GPU path uses the readback sink
(prores422 -> .mov yuv422p10le + PCM, png -> frame-00001.png sequence + audio.wav); --engine osr keeps
the OSR output. h264|hevc stay on the zero-readback WebCodecs sink.
--bake-cache defaults to on: a baked part is reused only when the derived edit, fragment HTML,
referenced project files, Electron build and window/size all hash to the same key
(<project>/.akari/cache/part-bake/). off neither reads nor writes the cache. The directory is
safe to delete at any time (contract §14.6). The cache is capped at 2 GiB by default; the oldest
entries (by sidecar lastUsedAt, falling back to createdAt) are removed until it fits, never the
keys written or hit by the current run. --bake-cache-max accepts 2G / 512M / 0 (0 = no limit) and
overrides AKARI_BAKE_CACHE_MAX_BYTES.
--gpu-preference (Windows hybrid GPU only) controls the temporary per-app GPU setting written for the
export child process: auto (gpu engine only, skipped when the user pinned a preference), off,
or force (gpu and osr engines). Omitting it defers to AKARI_EXPORT_GPU_PREFERENCE, then saved consent, then off. Other
platforms ignore it.

Exit codes: 0 verified pass (or plan complete), 1 refusal/verify fail, 2 execution error`;

// N4: 退避の理由コード（engine_fallback.reason）だけでは実際の原因が分からない。
// 元の GPU 失敗メッセージを 1 行に潰して短く切り、receipt に併記する。退避の条件は変えない。
const GPU_FALLBACK_MESSAGE_MAX = 200;

function h264FallbackDiagnostic(message) {
  // Match the localized H.264 diagnostic before its cause, which may mention OSR independently.
  const [causePrefix] = renderText("render.gpu.diagnostics.cause").split("{cause}");
  for (const key of ["noDevices", "noEncoder", "highPerformance"]) {
    const [beforeGpu, afterGpu] = renderText(`render.gpu.diagnostics.${key}`).split("{gpu}");
    if (!afterGpu || !message.startsWith(beforeGpu)) continue;
    const gpuEnd = message.indexOf(afterGpu, beforeGpu.length);
    if (gpuEnd === -1) continue;
    const details = message.slice(gpuEnd + afterGpu.length);
    if (details && !details.startsWith(causePrefix)) continue;
    const gpu = message.slice(beforeGpu.length, gpuEnd);
    return renderText(`render.gpu.fallback.${key}`, { gpu }) + details;
  }
  return message;
}

export function shortGpuFallbackMessage(error, reason) {
  const message = messageOf(error);
  const diagnostic = reason === H264_ENCODER_UNSUPPORTED_REASON ? h264FallbackDiagnostic(message) : message;
  const text = diagnostic.replace(/\s+/gu, " ").trim();
  if (text === "") return null;
  return text.length <= GPU_FALLBACK_MESSAGE_MAX
    ? text
    : `${text.slice(0, GPU_FALLBACK_MESSAGE_MAX - 3)}...`;
}

export async function runGpuWithRuntimeFallback({ engineRequested, runGpu, runOsr }) {
  try {
    return { engine: "gpu", result: await runGpu() };
  } catch (error) {
    if (isVgpuFailure(error)) throw error;
    const reason = error?.electronExit?.linuxGpuStartupReason ?? gpuRuntimeFallbackReason(error, FALLBACK_REASONS);
    if (engineRequested === "gpu" && reason === "hevc-unsupported") {
      throw new RefusalError(renderText('render.gpu.error.hevcUnsupported'));
    }
    if (engineRequested === "gpu" && error?.electronExit?.linuxHeadless === true) {
      error.message += "\nOn headless Linux, retry with --engine osr or --engine auto.";
    }
    if (engineRequested !== "auto" || reason === null) throw error;
    const message = shortGpuFallbackMessage(error, reason);
    return {
      engine: "osr",
      result: await runOsr(reason),
      fallback: { from: "gpu", reason, ...(message === null ? {} : { message }) },
      gpuFailureRunPath: error?.gpuFailureRunPath ?? null,
    };
  }
}

export async function runCli(argv, io = console, deps = {}) {
  let options;
  try {
    options = parseArguments(argv);
  } catch (error) {
    if (error instanceof RefusalError && argv.includes("--progress")) io.log(formatRefusedLine(error));
    io.error(error.message);
    io.error(USAGE);
    return 2;
  }
  if (options.help) {
    io.log(USAGE);
    return 0;
  }

  try {
    const state = await (deps.renderProject ?? renderProject)(options.projectRoot, options, io);
    if (!options.planOnly && options.settle && state.verify?.verdict === "pass") {
      try {
        await (deps.settleDecisionLog ?? settleDecisionLog)({ projectRoot: resolve(options.projectRoot), actor: "machine:render-cut" });
      } catch (error) {
        io.error(`render-cut settle warning: ${messageOf(error).replace(/[\r\n]+/gu, " ")}`);
      }
    }
    for (const line of formatWarningLines(state.warnings ?? [])) {
      io.error(line);
    }
    if (options.planOnly) {
      io.log(`PLAN: ${state.plan.output} (${state.plan.predicted_duration_seconds}s)`);
      return 0;
    }
    return logVerificationResult(state, io);
  } catch (error) {
    if (error instanceof RefusalError) {
      const refusal = process.env.AKARI_RENDER_VIA_LAUNCHER === "1" && error.message.includes(LINT_REFUSAL)
        ? launcherLintRefusal(options.projectRoot)
        : error;
      if (options.progress) io.log(formatRefusedLine(refusal));
      io.error(`render-cut refused: ${refusal.message}`);
      return error.exitCode;
    }
    io.error(`render-cut execution error: ${messageOf(error)}`);
    return 2;
  }
}

export function formatEngineLine(engine, reasons = []) {
  return engine === "gpu" ? "ENGINE gpu" : `ENGINE osr reasons=${JSON.stringify(reasons)}`;
}

function launcherLintRefusal(path) {
  const windows = process.platform === "win32";
  const safe = /^[A-Za-z0-9 ._:/\\-]+$/u.test(path) && !(windows && path.endsWith("\\"));
  const quote = windows ? '"' : "'";
  const project = safe ? `${quote}${path}${quote}` : "<project>";
  return new RefusalError(`${LINT_REFUSAL}; ${renderText('render.cli.refusal.lintRequired', { project })}`);
}

export function formatRefusedLine(error) {
  const code = error.message.includes(LINT_REFUSAL) ? "lint-not-pass" : "render-refused";
  return `REFUSED code=${code} detail=${JSON.stringify({ message: error.message })}`;
}

export function formatWarningLines(warnings, limit = 5) {
  const groups = new Map();
  for (const warning of warnings) {
    const key = warningType(warning);
    const group = groups.get(key) ?? [];
    group.push(warning);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap((group) => [
    ...group.slice(0, limit).map((warning) => `render-cut warning: ${warning}`),
    ...(group.length > limit
      ? [renderText('render.warning.group.more', { count: group.length - limit, n: group.length - limit })]
      : []),
  ]);
}

function warningType(warning) {
  return String(warning)
    .replace(/audio\.sfx\[\d+\]/gu, "audio.sfx[]")
    .replace(/^narration [^:]+:/u, "narration <id>:")
    .replace(/(?<![\p{L}\p{N}_])[-+]?\d+(?:\.\d+)?(?:e[+-]?\d+)?/giu, "<value>");
}

// 空の仮枠（source.kind: "slot"・standin の有無を問わず）を edit.tracks から再帰で集める。
// 状態の語彙は edit-store の slotState に合わせる（locked は確定なので数えない）。
export function collectStoryboardSlots(edit) {
  const slots = [];
  const visit = (items, trackId) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (item === null || typeof item !== "object") continue;
      if (item.source?.kind === "slot") {
        const state = item.locked === true
          ? "locked"
          : (typeof item.source.standin === "string" && item.source.standin.trim().length > 0 ? "draft" : "empty");
        if (state === "empty" || state === "draft") {
          slots.push({
            id: typeof item.id === "string" ? item.id : String(item.id ?? ""),
            state,
            kind: typeof item.slot?.expects?.kind === "string" ? item.slot.expects.kind : null,
            track: trackId ?? null,
          });
        }
      }
      visit(item.items, trackId);
    }
  };
  for (const track of Array.isArray(edit?.tracks) ? edit.tracks : []) {
    visit(track?.items, typeof track?.id === "string" ? track.id : null);
  }
  return slots;
}

// 門の判断だけを純関数にする（文言・warning の出し分けは呼び手が state へ渡す）。
export function resolveStoryboardGate(slots, { storyboard = false, planOnly = false } = {}) {
  if (!Array.isArray(slots) || slots.length === 0) return { refusal: null, warning: null };
  const params = { count: slots.length, n: slots.length, ids: slots.map(slot => slot.id).join(", ") };
  // --storyboard は「仮枠のまま出す」明示の同意なので、--plan-only との併用でも黙る。
  if (storyboard === true) return { refusal: null, warning: null };
  if (planOnly) return { refusal: null, warning: renderText('render.slot.warning.planOnly', params) };
  return { refusal: renderText('render.slot.error.unfilled', params), warning: null };
}

async function runAudioMixStage({ options, codec, container, projectRoot, edit, capabilities, declaredInputs, inputSnapshot, captionLayout, explicitOutput, outputPath, temporaryDirectory, plan, state, reporter, emitTiming, compositePath }) {
  reporter.stageStart("audio-mix");
  const audioMixStarted = performance.now();
  const finalPath = container.kind === "directory"
    ? compositePath
    : join(temporaryDirectory, `final.${container.ext}`);
  const audioExecution = await executeAudioPlan(plan.commands.audio_mix, capabilities.ffmpegVersion, {
    projectRoot, temporaryDirectory, audioItemCount: countAudioItems(edit.audio),
  });
  const audioMaster = !options.noAudio && edit.audio?.master && typeof edit.audio.master === "object" ? edit.audio.master : null;
  if (audioMaster && audioExecution.error) {
    state.audio_qc = measurementErrorAudioQc({
      master: audioMaster,
      phase: "filter_report",
      code: audioExecution.error.code,
      message: audioExecution.error.message,
      toolVersion: capabilities.ffmpegVersion,
      toolVersionError: capabilities.ffmpegVersionError,
    });
    if (codec === "png") throw new RefusalError(`audio QC filter report measurement failed: ${audioExecution.error.message}`);
    const failedArtifactPath = await persistFailedRenderArtifact(projectRoot, compositePath);
    const failedVerification = verifyArtifact({
      outputPath: failedArtifactPath,
      plan,
      inputs: state.provenance.sources,
      edit,
      projectRoot,
      ffprobeCommand: capabilities.ffprobeCommand,
      ffmpegCommand: capabilities.ffmpegCommand,
      verifyBlank: options.verifyBlank,
    });
    // A failed mix can leave an artifact whose audio track is missing or digital silence. Say so
    // explicitly (sibling memo + failure message) instead of presenting it as a normal deliverable.
    const failedArtifactAudio = describeFailedArtifactAudio(failedVerification);
    let silenceNote = "";
    if (failedArtifactAudio.silent) {
      const memoPath = await writeFailedArtifactSilenceMemo(failedArtifactPath, failedArtifactAudio);
      silenceNote = `; failed artifact audio is silent (${failedArtifactAudio.reason}); see ${relativeOrAbsolute(projectRoot, memoPath)}`;
    }
    state.artifacts = [{
      path: relativeOrAbsolute(projectRoot, failedArtifactPath),
      sha256: await sha256File(failedArtifactPath),
      ffprobe: failedVerification.measured,
    }];
    if (failedVerification.verdict === "pass") {
      const receipt = await createImmutableRenderReceipt({
        projectRoot,
        declaredInputs,
        inputSnapshot,
        outputPath: failedArtifactPath,
        ffprobe: failedVerification.measured,
        plan,
        verify: failedVerification,
        tools: {
          node: capabilities.nodeVersion,
          ffmpeg: capabilities.ffmpegVersion,
          ffprobe: capabilities.ffprobeVersion,
        },
        captionLayout,
        audioQc: state.audio_qc,
        provenance: state.provenance,
        createdAt: options.receiptCreatedAt,
      });
      state.render_receipt = { path: receipt.path, sha256: receipt.sha256 };
    }
    throw new RefusalError(`audio QC filter report measurement failed: ${audioExecution.error.message}${silenceNote}`);
  }

  if (codec === "png") {
    const mixedAudioPath = plan.commands.audio_mix.output ?? plan.commands.audio_mix.args.at(-1);
    await rm(join(finalPath, "audio.wav"), { force: true });
    await rename(mixedAudioPath, join(finalPath, "audio.wav"));
  }
  await mkdir(dirname(outputPath), { recursive: true });
  if (explicitOutput) {
    await rm(outputPath, { recursive: codec === "png", force: true });
    await rename(finalPath, outputPath);
  } else if (codec === "png") {
    await rename(finalPath, outputPath);
  } else {
    await copyFile(finalPath, outputPath, fsConstants.COPYFILE_EXCL);
    await rm(finalPath, { force: true });
  }
  state.phase = "rendered";
  if (audioMaster) {
    state.audio_qc = buildAudioQc({
      master: audioMaster,
      audioCodec: plan.preset.audio_codec,
      filterStderr: audioExecution.stderr,
      outputPath: codec === "png" ? join(outputPath, "audio.wav") : outputPath,
      ffmpegCommand: capabilities.ffmpegCommand,
      toolVersion: capabilities.ffmpegVersion,
      toolVersionError: capabilities.ffmpegVersionError,
    });
    if (state.audio_qc.verdict === "INCONCLUSIVE") {
      addWarning(state, "audio_qc is INCONCLUSIVE and requires human acceptance review");
    }
  }
  reporter.stageEnd("audio-mix");
  emitTiming("audio_mix", audioMixStarted);
}

async function collectRenderInputs({ options, codec, env, projectRoot, editText, edit, internalEdit, colorIntake }) {
  const capabilities = await measureCapabilities(
    projectRoot,
    edit,
    env,
    options.probeMediaImpl,
    options.planOnly === true,
  );
  const encodingPolicy = options.encodingPolicy ?? resolveEncodingPolicy({
    cli: { quality: options.quality, encoder: options.encoder, ...(codec === "h264" ? {} : { codec }) },
    edit,
    capabilities,
  });
  const plannedCaptions = await loadCaptions(projectRoot, edit);
  // Caption HTML embeds this exact canonical file URL. Resolve the binding once only when an
  // overlay will actually be rasterized, then hand the same binding to the receipt enumerator.
  const captionFontAsset = plannedCaptions.overlays.length > 0
    ? resolveCanonicalCaptionFontAsset()
    : null;
  const declaredInputs = await collectDeclaredRenderInputs({
    projectRoot, edit, editText, captionFontAsset, internalEdit, env,
  });
  applyColorIntakeDeclaredInputs(declaredInputs, colorIntake, { projectRoot, env });
  const inputSnapshot = await hashDeclaredRenderInputs(declaredInputs, { useConsumedText: true });
  const inputs = Object.fromEntries(
    inputSnapshot.map((input) => [input.path, {
      sha256: input.sha256,
      bytes: input.bytes,
      ...(input.scope === "library" ? { scope: "library" } : {}),
    }]),
  );
  const captionOverlays = plannedCaptions.overlays;
  const captionLayout = plannedCaptions.layout
    ? await persistCaptionLayout(projectRoot, plannedCaptions.layout, capabilities)
    : null;
  const loadedOverlays = await loadOverlays(projectRoot, edit, env);
  // eligibility に渡す HTML は、描く側（gpu/osr の page-builder）と同じ embedFragmentAssets で
  // project 相対資源を data: にしてから判定する。別の取り込み規則を持たない。
  const { embeddedOverlays, inlinedScripts } = embedOverlays({
    projectRoot, edit, loadedOverlays,
  });
  return { capabilities, encodingPolicy, plannedCaptions, captionFontAsset, declaredInputs, inputSnapshot, inputs, captionOverlays, captionLayout, loadedOverlays, embeddedOverlays, inlinedScripts };
}

export function applyColorIntakeDeclaredInputs(declaredInputs, colorIntake, { projectRoot, env = process.env } = {}) {
  const results = colorIntake?.results ?? [];
  applyLegacyColorIntakeDeclaredInputs(declaredInputs, {
    results: results.filter(result => result?.action !== "intermediate"),
  }, { projectRoot, env });
  const entries = [];
  for (const result of results) {
    if (result?.action !== "intermediate" || !result.role) continue;
    const sourceRole = `source:${result.id}`;
    // A cut already has a source entry pointing at the substituted path. Layers and masks
    // use other roles (or none), so list both the original and intermediate explicitly.
    const index = declaredInputs.findIndex(input => input.role === sourceRole);
    if (index !== -1) declaredInputs.splice(index, 1);
    entries.push(
      { role: sourceRole, path: result.originalPath },
      { role: result.role, path: relative(projectRoot, result.outputPath) },
    );
  }
  if (entries.length > 0) {
    declaredInputs.push(...enumerateExplicitRenderInputs(projectRoot, entries, { env }));
    declaredInputs.sort((a, b) => a.role.localeCompare(b.role, "en") || a.path.localeCompare(b.path, "en"));
  }
  return declaredInputs;
}

export async function prepareRenderColorIntake(normalizedEdit, {
  projectRoot, platform = process.platform, env = process.env, captions, logger,
  originalEdit, declaredInputs = [], outputPath, editPath, runFfmpegImpl, probeVideo, intermediateOnly = false,
}) {
  const exportingIntermediate = exportIntermediatePolicy({ platform, env }) !== "never";
  const resolveInput = createDeclaredMediaResolver(projectRoot, { env });
  const original = originalEdit ?? (exportingIntermediate
    ? readRenderEdit(normalizedEdit, join(projectRoot, ".akari", "render-tmp"), { captions, expandParts: false }).edit
    : null);
  const masks = original ? collectUsedSourceIds(normalizedEdit, { visualOnly: true, masksOnly: true }) : null;
  const withMediaBindings = paths => paths
    .filter(path => typeof path === "string" && path !== "")
    .flatMap(path => [path, resolveInput("original", { path })?.absolute].filter(Boolean));
  const outputAliases = outputPath ? pathAliases([outputPath]) : null;
  const protectedPaths = new Set();
  if (original) {
    const maskPaths = [
      ...original.sources.filter(source => masks?.has(source.id)).map(source => source.path),
      ...original.layers.flatMap(layer => [layer.mask, ...(layer.regions ?? []).map(region => region.maskRef)]),
    ];
    const outputInputs = renderInputPaths(projectRoot, original, declaredInputs, [editPath, ...withMediaBindings(maskPaths)]);
    if (outputPath) assertOutputPathAvailable(outputPath, outputInputs);
    // A previous export may be listed as an unused source and can still be overwritten by --out.
    // Intake must protect every declared original, even when it is unused in this render.
    for (const path of outputInputs) protectedPaths.add(path);
    const sourcePaths = withMediaBindings(original.sources.flatMap(source => [source.path, source.proxy]));
    for (const path of pathAliases(sourcePaths.map(path => resolve(projectRoot, path)))) protectedPaths.add(path);
    // Use the alpha resolver to find the actual destinations, including library cache paths.
    // Probe only metadata here so the batch can be checked before intake writes anything.
    await prepareAlphaLayers(original, {
      projectRoot, env, resolveInput,
      ensure(input, { colorOut = colorPathFor(input), maskOut = alphaMaskPathFor(input) }) {
        let probeFailure;
        try {
          const video = probeVideoColor(input, { includeAlpha: true });
          if (!hasVideoAlpha(video)) {
            if (video?.pix_fmt && video.pix_fmt !== "unknown") return { ok: true, alpha: false };
            probeFailure = "video pixel format unavailable";
          }
        } catch (error) {
          probeFailure = messageOf(error);
        }
        // With an inconclusive probe, refuse only a potential overwrite. Otherwise let the
        // existing alpha intake handle the probe failure as it normally would.
        const detail = probeFailure ? ` (could not determine alpha for ${relative(projectRoot, input)}: ${probeFailure})` : "";
        for (const path of [colorOut, maskOut]) {
          if (pathOverlapsInputs(path, protectedPaths)) {
            throw new RefusalError(`alpha intake would replace a declared input: ${relative(projectRoot, path)}${detail}`);
          }
          if (outputAliases && pathOverlapsInputs(path, outputAliases)) {
            throw new RefusalError(`--out must not replace an input file${detail}`);
          }
        }
        return { ok: true, alpha: false };
      },
    });
  }
  const intake = await applyColorIntakeToEdit(normalizedEdit, {
    projectRoot,
    proxyPolicy: "never",
    exportIntermediate: true,
    platform,
    env,
    resolveInput,
    async ensure(input, options) {
      let refusal;
      const result = await ensureColorIntake(input, {
        ...options, runFfmpegImpl, probeVideo, intermediateOnly,
        checkOutputPaths(paths) {
          const collision = paths.find(path => pathOverlapsInputs(path, protectedPaths));
          if (collision) {
            refusal = new RefusalError(`color intake would replace a declared input: ${relative(projectRoot, collision)}`);
          } else if (outputAliases && paths.some(path => pathOverlapsInputs(path, outputAliases))) {
            refusal = new RefusalError("--out must not replace an input file");
          }
          if (refusal) throw refusal;
        },
      });
      if (refusal) throw refusal;
      return result;
    },
    ...(env.FFMPEG ? { ffmpeg: env.FFMPEG } : {}),
    ...(env.FFPROBE ? { ffprobe: env.FFPROBE } : {}),
    ...(original ? { exportSourceUsage: (id, source) => exportSourceLayerUsage(original, id, source.path, masks) } : {}),
    logger,
  });
  for (const result of intake.results) {
    if (result.action !== "intermediate") continue;
    if (!result.ok) {
      const params = {
        source: result.originalPath, codec: result.classification.codec, detail: result.reason,
        width: result.dimensions?.[0], height: result.dimensions?.[1],
      };
      const key = {
        codec: "render.intake.error.intermediate",
        oddDimensions: "render.intake.error.oddDimensions",
        storage: "render.intake.error.storage",
        permissions: "render.intake.error.permissions",
        color: "render.intake.error.color",
        dimensions: "render.intake.error.dimensions",
        alpha: "render.intake.error.alpha",
      }[result.failure] ?? "render.intake.error.general";
      throw new ExecutionError(renderText(key, params));
    }
    const { classification, conversion, durationDifference } = result;
    const warnings = [renderText("render.intake.warning.intermediate", {
      id: result.id, source: result.originalPath, codec: classification.codec,
      pixFmt: classification.pixFmt ?? "unknown",
      reason: renderText(conversion.selectionReason === "forced"
        ? "render.intake.reason.forced" : "render.intake.reason.linuxDecoder"),
    })];
    if (conversion.pixelFormatChanges.includes("alpha")) warnings.push(renderText("render.intake.warning.alphaLoss"));
    if (durationDifference) {
      warnings.push(renderText("render.intake.warning.durationDifference", {
        source: durationDifference.source_seconds.toFixed(6),
        intermediate: durationDifference.intermediate_seconds.toFixed(6),
        difference: durationDifference.difference_seconds.toFixed(6),
      }));
    }
    intake.warnings.push(warnings.join(" "));
  }

  const alphaSources = new Set(intake.results.filter(result => result.reason === "alpha-layer").map(result => result.id));
  if (alphaSources.size > 0) {
    const sources = normalizedEdit.sources ?? [{ id: "default", ...normalizedEdit.source }];
    const paths = sources.filter(source => alphaSources.has(source.id)).map(source => source.path);
    const layers = original.layers.filter(layer => typeof layer.src === "string"
      && paths.some(sourcePath => resolve(projectRoot, sourcePath) === resolve(projectRoot, layer.src)));
    const alpha = await prepareAlphaLayers({ layers }, { projectRoot, env, resolveInput });
    const failure = alpha.layerResults.find(result => !result.intake?.ok || !result.intake.alpha);
    if (failure) {
      throw new ExecutionError(renderText("render.intake.error.alphaLayer", {
        source: failure.layer.src, detail: failure.intake?.reason ?? "",
      }));
    }
  }
  return intake;
}

export async function renderProject(input, options = {}, io = console) {
  const engineRequested = options.engine ?? "auto";
  const codec = options.codec ?? "h264";
  if (options.noAudio && codec === "png") throw new RefusalError("--no-audio is only supported for video containers");
  const env = options.env ?? process.env;
  const forceGpu = engineRequested === "gpu" && readForceGpu(env);
  assertCodecEngine(codec, engineRequested);
  const container = containerForCodec(codec);
  let resolvedEngine = engineRequested === RETIRED_ENGINE
    ? RETIRED_ENGINE
    : resolveEngineChoice(engineRequested, process.platform);
  const projectRoot = resolve(input);
  const editPath = options.editPath ? resolve(projectRoot, options.editPath) : join(projectRoot, "edit.json");
  const editText = await readRequired(editPath, options.editPath ?? "edit.json");
  const parsedEdit = parseJson(editText, options.editPath ?? "edit.json");
  const renderTmpRoot = join(projectRoot, ".akari", "render-tmp");
  const captionsRoot = await readJsonIfPresent(join(projectRoot, "captions.json"));
  const captions = captionsRoot === undefined ? undefined : toAnchorCaptions(captionsRoot);
  const normalizedEdit = parsedEdit?.version === 2 && parsedEdit.sources === undefined
    ? { ...parsedEdit, sources: [] } : parsedEdit;
  const storyboardSlots = collectStoryboardSlots(normalizedEdit);
  const original = readRenderEdit(normalizedEdit, renderTmpRoot, { captions });
  validateEditShape(original.edit, original.internal);
  // CLI legacy is retired. Preserve the specific refusal for vgpu overlays.
  if (!["gpu", "osr"].includes(resolvedEngine)) {
    const overlays = await loadOverlays(projectRoot, original.edit, env);
    if (overlays.some(overlay => /data-akari-vgpu-scene/u.test(overlay.html))) {
      throw new RefusalError("vgpu overlays require --engine gpu");
    }
    resolveEngineChoice(engineRequested, process.platform);
  }
  const lint = await validateLint(projectRoot, options.force === true);
  const slotGate = resolveStoryboardGate(storyboardSlots, options);
  if (slotGate.refusal !== null) throw new RefusalError(slotGate.refusal, 2);

  const explicitOutput = options.out ? resolveOutput(projectRoot, options.out) : null;
  const statePath = join(projectRoot, ".akari", "render.json");
  const reportPath = join(projectRoot, ".akari", "reports", "render-report.html");
  const platform = options.platform ?? process.platform;
  const captureMedia = options.planOnly === true && typeof options.onCaptureMediaPrepared === "function"
    && exportIntermediatePolicy({ platform, env }) !== "never";

  async function writePreparationFailure(error, plannedOutput) {
    if (error instanceof RefusalError || options.writeState === false) return;
    // Preparation can fail before the command plan and input hashes are available.
    const output = plannedOutput ?? explicitOutput ?? selectDefaultOutput(projectRoot, original.edit, existsSync, codec);
    const state = {
      version: 1,
      validation: { lint },
      plan: {
        output: relativeOrAbsolute(projectRoot, output),
        predicted_duration_seconds: timelineDurationSeconds(original.internal).seconds,
        preset: original.edit.output,
        rasterizer: { selected: resolvedEngine },
        intermediates: [],
        commands: {},
      },
      ...renderExecutionFailure(error),
    };
    await writeState(state, statePath, reportPath, projectRoot);
  }

  let colorIntake = { edit: normalizedEdit, results: [], warnings: [] };
  // --plan-only は観察だけ。capture は同じ門と衝突検査を通して中間ファイルだけを準備する。
  if (options.planOnly !== true || captureMedia) {
    for (const source of usedSources(original.edit)) resolveRenderSource(projectRoot, source, env);
    const originals = await collectDeclaredRenderInputs({
      projectRoot, edit: original.edit, editText, internalEdit: original.internal, env,
    });
    const plannedOutput = explicitOutput ?? selectDefaultOutput(projectRoot, original.edit, existsSync, codec);
    try {
      colorIntake = await prepareRenderColorIntake(normalizedEdit, {
        projectRoot, platform, env, captions, editPath, intermediateOnly: captureMedia,
        originalEdit: original.edit, declaredInputs: originals, outputPath: plannedOutput,
        logger: warning => io.log?.(`[color-intake] ${warning}`),
      });
    } catch (error) {
      await writePreparationFailure(error, plannedOutput);
      throw error;
    }
  }
  const renderEdit = colorIntake.edit;
  const renderRead = colorIntake.results.some(result => result.role)
    ? readRenderEdit(renderEdit, renderTmpRoot, { captions }) : original;
  let edit = renderRead.edit;
  const internalEdit = renderRead.internal;

  let { capabilities, encodingPolicy, plannedCaptions, captionFontAsset, declaredInputs, inputSnapshot, inputs, captionOverlays, captionLayout, loadedOverlays, embeddedOverlays, inlinedScripts } = await collectRenderInputs({
    options, codec, env, projectRoot, editText, edit, internalEdit, colorIntake,
  }).catch(async error => {
    if (platform === "linux" && options.planOnly !== true) await writePreparationFailure(error);
    throw error;
  });
  // 出力形式に依らず、エンジンの判定は edit-lint の予告と同じ関数を通す。
  const gate = await evaluateExportGate({
    projectRoot,
    edit,
    plannedCaptions,
    embeddedOverlays,
    engine: engineRequested,
    force: forceGpu,
    planOnly: options.planOnly === true,
    env,
  });
  let gpuLauncher = gate.launcher;
  const gpuEligibility = gate.eligibility;
  // 契約 §14: degraded の部品だけを OSR で焼き、実行時 edit の baked レイヤーへ差し替えて
  // GPU を続行する。plan-only は焼けないので従来どおり（eligibility のまま engine を決める）。
  let effectiveGpuEligibility = gpuEligibility;
  let bakeResult = { attempted: false, bakes: [], failures: [], runtimeEditPath: null, reason: null, eligibility: gpuEligibility };
  let bakeInputs = [];
  let bakeTemporaryDirectory = null;
  const bakeSelection = gate.bakeSelection;
  if (bakeSelection.candidates.length > 0 && !options.planOnly) {
    const progressEnabledForBake = options.progress === true;
    const tempDirectory = options.temporaryDirectory
      ? resolve(options.temporaryDirectory)
      : await createRunTemporaryDirectory(renderTmpRoot);
    bakeTemporaryDirectory = tempDirectory;
    if (progressEnabledForBake) io.log("PROGRESS stage=bake status=start");
    try {
      const backgroundBase = await buildOverlayOnlyRuntimeEdit({
        parsedEdit,
        // 色の取り込みで差し替えた `sources[]` を土台にする。ここで差し替え前の edit を渡すと、
        // GPU が読む part-bake-edit.json と receipt が一致しなくなる（E3）。
        normalizedEdit: renderEdit,
        projectRoot,
        temporaryDirectory: tempDirectory,
        frames: Math.round(timelineDurationSeconds(internalEdit).seconds * edit.output.fps),
      });
      bakeResult = await preparePartBake({
        engineRequested,
        force: forceGpu,
        eligibility: gpuEligibility,
        eligibilityEdit: { ...edit, overlays: embeddedOverlays },
        overlays: embeddedOverlays,
        captions: plannedCaptions.captions,
        defaultTextStyle: plannedCaptions.defaultTextStyle,
        emphasisWords: plannedCaptions.emphasisWords,
        parsedEdit,
        normalizedEdit: renderEdit,
        baseRuntimeEdit: backgroundBase ?? renderEdit,
        capabilities: gate.capabilities ?? undefined,
        projectRoot,
        temporaryDirectory: tempDirectory,
        fps: edit.output.fps,
        bakeCache: options.bakeCache ?? "on",
        bakeCacheMaxBytes: options.bakeCacheMax,
        env,
        resolveLauncher: candidate => resolveOsrLauncher(candidate),
        onProgress: (event) => {
          if (!progressEnabledForBake) return;
          if (event.phase === "cache-hit") io.log(`PROGRESS stage=bake overlay=${event.overlayId} status=cache-hit ms=${event.ms}`);
          else if (event.phase === "start") io.log(`PROGRESS stage=bake overlay=${event.overlayId} status=start`);
          else io.log(`PROGRESS stage=bake overlay=${event.overlayId} status=end ms=${event.ms}`);
        },
      });
      effectiveGpuEligibility = bakeResult.eligibility ?? gpuEligibility;
      if (progressEnabledForBake && bakeResult.bakeCache && bakeResult.bakeCache.removed > 0) {
        io.log(`PROGRESS stage=bake status=pruned removed=${bakeResult.bakeCache.removed}`
          + ` before=${bakeResult.bakeCache.before} after=${bakeResult.bakeCache.after}`);
      }
      if (bakeResult.bakes.length > 0) {
        bakeInputs = enumerateBakeRenderInputs(projectRoot, bakeResult.bakes, { env });
        declaredInputs.push(...bakeInputs);
        declaredInputs.sort((a, b) => a.role.localeCompare(b.role, "en") || a.path.localeCompare(b.path, "en"));
        inputSnapshot = await hashDeclaredRenderInputs(declaredInputs, { useConsumedText: true });
        inputs = Object.fromEntries(inputSnapshot.map((input) => [input.path, {
          sha256: input.sha256,
          bytes: input.bytes,
          ...(input.scope === "library" ? { scope: "library" } : {}),
        }]));
      }
    } catch (error) {
      bakeResult = {
        attempted: true,
        bakes: [],
        failures: [{ overlayId: null, reason: messageOf(error) }],
        runtimeEditPath: null,
        reason: `part bake failed: ${messageOf(error)}`,
        eligibility: gpuEligibility,
      };
    } finally {
      if (progressEnabledForBake) io.log("PROGRESS stage=bake status=end");
    }
  }
  try {
    assertGpuEligibility(engineRequested, effectiveGpuEligibility, { force: forceGpu });
  } catch (error) {
    if (bakeTemporaryDirectory && !options.temporaryDirectory) {
      await cleanupFailedRunTemporaryDirectory(bakeTemporaryDirectory);
    }
    throw error;
  }
  const gpuForceBypassed = forceGpu
    && effectiveGpuEligibility?.eligible === false
    && effectiveGpuEligibility?.summary?.unsupported === 0;
  if (gpuForceBypassed) {
    io.error(renderText('render.gpu.warning.forced', { failures: formatGpuEligibilityFailures(effectiveGpuEligibility) }));
  }
  resolvedEngine = bakeResult.attempted
    ? resolveEngineChoice(engineRequested, process.platform, effectiveGpuEligibility)
    : gate.engine;
  const outputPath = explicitOutput ?? selectDefaultOutput(projectRoot, edit, existsSync, codec);
  // 原本（宣言済み入力）と派生物の両方を、出力の削除より前に衝突検査へ入れる（E4）。
  ensureOutputDoesNotReplaceInput(projectRoot, edit, outputPath, declaredInputs);

  // Concurrency isolation (render-tmp-isolation の設計に基づく): a plan-only
  // preview never touches disk, so it keeps using the flat, deterministic render-tmp path (stable
  // across repeated --plan-only calls). An actual render claims its own uniquely-named
  // subdirectory so two processes racing on the same project never clobber each other's
  // intermediates; only the owning process ever writes into it.
  const temporaryDirectory = options.temporaryDirectory
    ? resolve(options.temporaryDirectory)
    : options.planOnly
      ? renderTmpRoot
      : bakeTemporaryDirectory ?? await createRunTemporaryDirectory(renderTmpRoot);
  edit = projectRendererCompatibilityEdit(parsedEdit, internalEdit, temporaryDirectory);
  const planningEdit = projectResolvedMediaPaths({ projectRoot, edit, inputs: declaredInputs });
  const bgms = projectLegacyAudioView(internalEdit).bgms ?? [];
  if (bgms.length > 1) {
    const bgmBindings = new Map(declaredInputs.filter(input => input.scope === "library")
      .map(input => [resolve(projectRoot, input.path), input.absolute_path]));
    planningEdit.audio.bgms = bgms.map(item => ({
      ...item, path: bgmBindings.get(resolve(projectRoot, item.path)) ?? item.path,
    }));
  }
  ensureOutputDoesNotReplaceInput(projectRoot, planningEdit, outputPath, declaredInputs);

  const plan = buildPlan({
    edit: planningEdit,
    // buildPlan が internalEdit から読むのは総尺とトラックの mute。宣言パスは保持する。
    internalEdit,
    projectRoot,
    outputPath,
    capabilities,
    hasSourceAudio: capabilities.sourceHasAudio,
    renderOverlays: [...edit.overlays, ...captionOverlays],
    captionOverlays,
    temporaryDirectory,
    encodingPolicy,
    codec,
    fpsOverride: options.fps,
    resolvedEngine,
    noAudio: options.noAudio === true,
  });
  applyOutputScaleToPlan(plan, edit.output, options.scaleTo);
  assertHevcPresetSupported(plan.preset);
  const state = buildInitialRenderState({ lint, inputs, plan, capabilities, projectRoot, temporaryDirectory, engineRequested, gpuEligibility: effectiveGpuEligibility, codec, gpuForceBypassed, captionLayout });
  if (gate.engineReason) state.provenance.engine_reason = gate.engineReason;
  const selectionReasons = gate.engineReason
    ? [{ kind: "engine", id: "osr", reason: gate.engineReason }]
    : resolvedEngine === "osr" && effectiveGpuEligibility?.eligible === false
      ? effectiveGpuEligibility.entries.filter(entry => entry.forced === true || ["degraded", "unsupported"].includes(entry.classification))
      : [];
  // --storyboard は仮枠カードを描いたまま通し、どの仮枠をそのまま出したかを receipt に残す。
  if (options.storyboard === true) {
    state.provenance.storyboard = { slots: storyboardSlots.map(slot => ({ ...slot })) };
  }
  if (slotGate.warning !== null) addWarning(state, slotGate.warning);
  if (engineRequested === "auto" && effectiveGpuEligibility?.eligible === false) {
    addWarning(state, `GPU export is ineligible; using OSR: ${formatGpuEligibilityFailures(effectiveGpuEligibility)}`);
  }
  if (bakeResult.attempted && bakeResult.bakes.length === 0 && bakeResult.reason) {
    addWarning(state, `GPU part bake was not used; using OSR: ${bakeResult.reason}`);
  }
  // 選別で外した断片は焼かずに全体 OSR へ退避する。理由を receipt と進捗に残す（N1 / N1b）。
  const bakeExcluded = gate.bake?.excluded ?? [];
  if (bakeExcluded.length > 0) {
    state.provenance.bake_skipped = bakeExcluded.map((entry) => ({
      overlayId: String(entry.id),
      reason: String(entry.reason),
      ...(entry.parentId !== undefined ? { parentId: String(entry.parentId) } : {}),
      ...(entry.blockedBy !== undefined && entry.blockedBy !== "" ? { blockedBy: String(entry.blockedBy) } : {}),
    }));
    for (const entry of bakeExcluded) {
      const label = entry.parentId !== undefined
        ? `${entry.id} (${entry.reason}; parent ${entry.parentId})`
        : `${entry.id} (${entry.reason})`;
      addWarning(state, `GPU part bake skipped; keeping whole OSR: ${label}`);
      if (options.progress === true) io.log(`PROGRESS stage=bake overlay=${entry.id} status=skipped reason=${entry.reason}`);
    }
  }
  if (bakeResult.bakes.length > 0) {
    state.provenance.bake = bakeReceiptRecords(bakeResult.bakes);
  }
  if (bakeResult.bakeCache) {
    // 上限と間引きの結果（契約 §14.6）。removed は今回消したキー数。
    state.provenance.bakeCache = {
      maxBytes: bakeResult.bakeCache.maxBytes,
      before: bakeResult.bakeCache.before,
      after: bakeResult.bakeCache.after,
      removed: bakeResult.bakeCache.removed,
    };
  }
  for (const warning of bakeResult.cacheWarnings ?? []) addWarning(state, warning);
  if (bakeResult.failures.length > 0) {
    state.provenance.bake_failures = bakeResult.failures.map((failure) => ({
      overlayId: failure.overlayId ?? null,
      reason: failure.reason,
    }));
  }
  for (const warning of plannedCaptions.warnings) addWarning(state, warning);
  for (const warning of colorIntake.warnings) addWarning(state, warning);
  const colorApplied = (colorIntake.results ?? []).filter(result => result?.role);
  const intermediates = colorApplied.filter(result => result.action === "intermediate");
  if (colorApplied.length > 0) {
    state.provenance.color_intake = colorApplied.map(result => ({
      id: result.id,
      action: result.action,
      role: result.role,
      source: relativeOrAbsolute(projectRoot, result.input),
      path: relativeOrAbsolute(projectRoot, result.outputPath),
      input_sha256: result.inputSha256 ?? null,
      ...(result.conversion ? {
        reason: result.conversion.selectionReason,
        input_codec: result.classification.codec,
        input_pixel_format: result.classification.pixFmt,
        settings: {
          recipe: result.conversion.recipe,
          ffmpeg_input_args: result.conversion.inputArgs,
          ffmpeg_output_args: result.conversion.outputArgs,
          rotation_remux_args: result.conversion.rotationRemuxArgs,
          audio: result.conversion.audio,
          pixel_format_changes: result.conversion.pixelFormatChanges,
        },
        cached: result.skipped,
      } : {}),
      ...(result.durationDifference ? { duration_difference: result.durationDifference } : {}),
      // ライブラリ参照は実体が project の外にある。receipt だけが scope と読み取り root を持つ。
      ...(result.scope === "library" ? {
        scope: "library",
        library_root: result.libraryRoot ?? null,
      } : {}),
    }));
  }

  if (options.writeState !== false) await writeState(state, statePath, reportPath, projectRoot);
  if (options.planOnly) {
    if (captureMedia) {
      let runtimeEditPath = editPath;
      if (colorApplied.length > 0) {
        await mkdir(temporaryDirectory, { recursive: true });
        runtimeEditPath = await writeColorIntakeRuntimeEdit(renderEdit, temporaryDirectory);
      }
      options.onCaptureMediaPrepared({ edit, editPath: runtimeEditPath, declaredInputs, warnings: colorIntake.warnings });
    }
    if (options.progress && gate.engineReason) io.log(formatEngineLine(resolvedEngine, selectionReasons));
    return state;
  }

  // 色の取り込みでパスを差し替えたときは、その写しを子プロセスの edit として渡す
  // （プロジェクト直下の edit.json は変えない）。overlay-only の派生 edit とは同時に起きない
  // （overlay-only は sources が空のときだけ）。
  const colorRuntimeEditPath = colorApplied.length > 0
    ? await writeColorIntakeRuntimeEdit(renderEdit, temporaryDirectory)
    : null;
  const runtimeEditPath = colorRuntimeEditPath ?? await prepareOverlayOnlyRuntimeEdit({
    parsedEdit, normalizedEdit: renderEdit, projectRoot, temporaryDirectory,
    frames: Math.round(plan.predicted_duration_seconds * plan.preset.fps),
  });
  const bakeRuntimeEditPath = bakeResult.runtimeEditPath ?? null;
  const gpuRuntimeEditPath = bakeRuntimeEditPath ?? runtimeEditPath;
  // The display decision and the Electron arguments must read the same overrides.
  // Read process.env at launch so the media-reference token and decoder settings reach the child.
  const displayOverride = process.platform === "linux" && env !== process.env ? {
    DISPLAY: env.DISPLAY, WAYLAND_DISPLAY: env.WAYLAND_DISPLAY,
    AKARI_EXPORT_LINUX_DISPLAY: env.AKARI_EXPORT_LINUX_DISPLAY,
  } : null;
  const displayDependencies = () => displayOverride ? { env: { ...process.env, ...displayOverride } } : {};
  const runtimeLauncher = {
    ...(runtimeEditPath || displayOverride ? {
      osr: (launcher, args) => launchElectronExport(launcher, {
        ...args, ...(runtimeEditPath ? { extraArgs: [...(args.extraArgs ?? []), "--edit", runtimeEditPath] } : {}),
      }, displayDependencies()),
    } : {}),
    ...(gpuRuntimeEditPath || displayOverride ? {
      gpu: (launcher, args) => gpuRuntimeEditPath
        ? launchGpuExport(launcher, { ...args, editPath: gpuRuntimeEditPath }, {
          argumentBuilder: buildOverlayOnlyGpuArguments,
          ...displayDependencies(),
        })
        : launchGpuExportWithOutputSize(launcher, args, displayDependencies()),
    } : {}),
  };

  const progressEnabled = options.progress === true;
  const reporter = createProgressReporter({
    enabled: progressEnabled,
    io,
    totalMs: plan.predicted_duration_seconds * 2 * 1000,
  });
  const parentTiming = {};
  const recordParentTiming = (name, ms) => {
    parentTiming[name] = ms;
    if (state.provenance.gpu) {
      state.provenance.gpu.timing = { ...(state.provenance.gpu.timing ?? {}), ...parentTiming };
    }
    if (progressEnabled) io.log(`PROGRESS timing name=${name} ms=${ms}`);
  };
  const emitTiming = (name, started) => {
    const ms = Math.max(0, Math.round(performance.now() - started));
    recordParentTiming(name, ms);
    return ms;
  };
  let reusableGpuVerification = null;
  let engineFallbackReason = null;

  try {
    let osrLauncher = resolvedEngine === "osr" ? await resolveOsrLauncher() : null;
    if (resolvedEngine === "gpu" && gpuLauncher === null) gpuLauncher = await resolveGpuLauncher();
    if (resolvedEngine === "gpu" && gpuLauncher?.tier === 3) {
      if (engineRequested === "gpu") throw new RefusalError(`GPU export is unavailable: ${gpuLauncher.reason}`);
      addWarning(state, `GPU export is unavailable; using OSR: ${gpuLauncher.reason}`);
      resolvedEngine = "osr";
      osrLauncher = await resolveOsrLauncher();
      gpuLauncher = null;
      state.provenance.engine = "osr";
      state.provenance.sink = null;
      state.provenance.engine_fallback = { from: "gpu", reason: "GPU Electron launcher unavailable" };
      engineFallbackReason = "GPU Electron launcher unavailable";
    }
    assertOsrLauncherAvailable(osrLauncher);

    if (progressEnabled) {
      const reasons = engineFallbackReason
        ? [{ kind: "engine", id: "gpu", reason: engineFallbackReason }]
        : selectionReasons;
      io.log(formatEngineLine(resolvedEngine, reasons));
    }

    reporter.stageStart("prepare");
    if (progressEnabled && colorApplied.length > 0) {
      const tagged = colorApplied.filter(result => result.action === "tagged").length;
      const proxied = colorApplied.filter(result => result.action === "proxy").length;
      const converted = intermediates.length ? ` intermediate=${intermediates.length}` : "";
      io.log(`PROGRESS stage=prepare color-intake tagged=${tagged} proxy=${proxied}${converted}`);
    }
    reporter.stageEnd("prepare");
    const audioSourcePath = await runCutAudioStage({ state, plan, capabilities, projectRoot, temporaryDirectory, progressEnabled, reporter });
    const compositePath = join(temporaryDirectory, container.kind === "directory" ? "composite" : `composite.${container.ext}`);
    const alphaLayers = await prepareAlphaLayers(edit, {
      projectRoot,
      env,
      resolveInput: createDeclaredMediaResolver(projectRoot, { env }),
    });
    for (const warning of alphaLayers.warnings) addWarning(state, warning);
    const commonV2Options = {
      projectRoot,
      out: compositePath,
      audioSourcePath,
      fps: plan.preset.fps,
      width: edit.output.width,
      height: edit.output.height,
      outputWidth: plan.preset.width,
      outputHeight: plan.preset.height,
      duration: plan.predicted_duration_seconds,
      frames: Math.round(plan.predicted_duration_seconds * plan.preset.fps),
      quality: options.quality ?? encodingPolicy?.effective.quality.value ?? "standard",
      codec,
      // GPU の出口は codec から導出する（prores422 / png → readback、h264 / hevc → webcodecs）。
      sink: sinkForCodec(codec),
      // OSR と同じ encoder 解決を readback sink の ffmpeg 引数にも使う。
      encoder: options.encoder ?? encodingPolicy?.effective.encoder.value ?? "x264",
      // --gpu-preference auto|off|force（省略時 undefined → env AKARI_EXPORT_GPU_PREFERENCE → saved consent → off）。Windows 以外は no-op。
      gpuPreference: options.gpuPreference,
      ffmpegCommand: capabilities.ffmpegCommand,
      ffprobeCommand: capabilities.ffprobeCommand,
      io,
    };

    reporter.stageStart("render", { engine: resolvedEngine });
    await withRenderMediaReferences(projectRoot, declaredInputs, async () => {
      if (resolvedEngine === "gpu") {
        const execution = await runGpuWithRuntimeFallback({
          engineRequested,
          runGpu: () => withGpuDecoderEnvironment(options, () => exportWithGpu({
            ...commonV2Options,
            eligibility: effectiveGpuEligibility,
            inlinedScripts,
            force: forceGpu,
            launcher: gpuLauncher,
            ...(runtimeLauncher?.gpu ? { launcherRunner: runtimeLauncher.gpu } : {}),
            preview: options.preview ?? "auto",
            previewOutputDirectory: join(projectRoot, ".akari", "cache", "export-preview"),
            collectLuma: options.verifyBlank,
            progress: progressEnabled,
          })),
          runOsr: async fallbackReason => {
            osrLauncher = await resolveOsrLauncher();
            assertOsrLauncherAvailable(osrLauncher);
            if (progressEnabled) io.log(formatEngineLine("osr", [{ kind: "engine", id: "gpu", reason: fallbackReason }]));
            reporter.stageStart("render", { engine: "osr" });
            return exportWithOsr({
              ...commonV2Options,
              encoder: options.encoder ?? encodingPolicy?.effective.encoder.value ?? "x264",
              launcher: osrLauncher,
              ...(runtimeLauncher?.osr ? { launcherRunner: runtimeLauncher.osr } : {}),
            });
          },
        });
        if (execution.engine === "gpu") {
          state.provenance.gpu = {
            ...execution.result.receipt,
            timing: execution.result.run?.timing ?? null,
            ...(bakeResult.bakes.length > 0
              ? { eligibilityBeforeBake: [...(gpuEligibility?.entries ?? [])] }
              : {}),
          };
          reusableGpuVerification = {
            finalVerify: execution.result.run?.finalVerify ?? null,
            luma: execution.result.run?.luma ?? null,
          };
          state.provenance.rasterizer.adopted = "gpu";
          state.provenance.rasterizer.attempts.push({ method: "gpu", status: "adopted", reason: null });
        } else {
          resolvedEngine = "osr";
          state.provenance.engine = "osr";
          state.provenance.sink = null;
          state.provenance.engine_fallback = execution.fallback;
          if (execution.gpuFailureRunPath) state.provenance.gpu_failure_run = execution.gpuFailureRunPath;
          state.provenance.osr = execution.result.receipt;
          state.provenance.rasterizer.adopted = "osr";
          state.provenance.rasterizer.attempts.push({ method: "gpu", status: "failed", reason: execution.fallback.reason });
          state.provenance.rasterizer.attempts.push({ method: "osr", status: "adopted", reason: null });
          addWarning(state, `GPU export failed closed; using OSR: ${execution.fallback.reason}`);
        }
      } else {
        const osr = await exportWithOsr({
          ...commonV2Options,
          encoder: options.encoder ?? encodingPolicy?.effective.encoder.value ?? "x264",
          launcher: osrLauncher,
          ...(runtimeLauncher?.osr ? { launcherRunner: runtimeLauncher.osr } : {}),
        });
        state.provenance.osr = osr.receipt;
        state.provenance.rasterizer.adopted = "osr";
        state.provenance.rasterizer.attempts.push({ method: "osr", status: "adopted", reason: null });
      }
    });
    reporter.stageEnd("render");

    await runAudioMixStage({ options, codec, container, projectRoot, edit, capabilities, declaredInputs, inputSnapshot, captionLayout, explicitOutput, outputPath, temporaryDirectory, plan, state, reporter, emitTiming, compositePath });
    const verification = await runVerifyStage({ reusableGpuVerification, plan, outputPath, capabilities, recordParentTiming, emitTiming, reporter, state, options, codec, edit, projectRoot });
    if (verification.verdict === "pass" && codec !== "png") {
      await runContactSheetStage({ edit, loadedOverlays, captionOverlays, plan, projectRoot, capabilities, outputPath, temporaryDirectory, state, emitTiming });
    }
    if (verification.verdict === "pass" && codec !== "png") {
      // The receipt stage relabels converted cuts itself. Supply the extra derived inputs
      // that have no cut binding alongside the other generated inputs.
      const cutIds = new Set(edit.cuts.map(cut => cut.src));
      const extraRoles = new Set(intermediates.filter(result => !cutIds.has(result.id)).map(result => result.role));
      const receiptExtraInputs = [...bakeInputs, ...declaredInputs.filter(input => extraRoles.has(input.role))];
      await runReceiptStage({
        editPath, outputPath, projectRoot, edit, internalEdit, captionFontAsset, env, state, plan,
        verification, capabilities, captionLayout, options, emitTiming, declaredInputs, inputSnapshot,
        bakeInputs: receiptExtraInputs, colorIntake,
      });
    }
    if (state.audio_qc?.verdict === "MEASUREMENT_ERROR") {
      throw new RefusalError("audio QC decoded artifact measurement failed");
    }
    await writeState(state, statePath, reportPath, projectRoot);
    if (verification.verdict === "pass") {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
    reporter.done();
    return state;
  } catch (error) {
    Object.assign(state, renderExecutionFailure(error));
    try {
      await writeState(state, statePath, reportPath, projectRoot);
    } finally {
      await cleanupFailedRunTemporaryDirectory(temporaryDirectory);
    }
    throw error;
  }
}

function renderExecutionFailure(error) {
  return {
    phase: "error",
    verify: {
      verdict: "fail",
      findings: [{ severity: "error", check: "render.execution", message: messageOf(error) }],
      measured: null,
    },
  };
}

export async function withGpuDecoderEnvironment(options, run) {
  const values = [
    ["AKARI_EXPORT_DECODER_STALL_MS", options.decoderStallMs],
    ["AKARI_EXPORT_DECODER_RETRIES", options.decoderRetries],
  ];
  const previous = values.map(([key]) => process.env[key]);
  try {
    for (const [key, value] of values) if (value !== undefined) process.env[key] = String(value);
    return await run();
  } finally {
    values.forEach(([key, value], index) => {
      if (value === undefined) return;
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
  }
}

// gpu-export's normal launcher keeps its output-size / codec / diagnostics options in
// buildGpuOutputArguments. Share it so overlay-only carries the same --codec (and --sink)
// to the child; --ffmpeg stays out of this path to keep the h264/hevc argument list unchanged.
export function buildOverlayOnlyGpuArguments(launcher, options) {
  return [
    ...buildGpuElectronArguments(launcher, options),
    ...buildGpuOutputArguments(options, { includeFfmpeg: false }),
  ];
}

// overlay-only 経路の実行時 edit（背景色のために 1 本足すだけ）を組み立てる。
// ベイク段もこの写しを土台にするので、ファイル書き込みとは分けて純粋に返す。
export async function buildOverlayOnlyRuntimeEdit({ parsedEdit, normalizedEdit, projectRoot, temporaryDirectory, frames }) {
  if (parsedEdit?.version !== 2 || normalizedEdit.sources.length > 0) return null;
  const background = parsedEdit.output?.background;
  if (background !== undefined && !/^#[0-9a-fA-F]{6}$/u.test(background)) {
    throw new ExecutionError("edit.json output.background must be a #rrggbb color");
  }
  const needsBackground = background !== undefined && background.toLowerCase() !== "#000000";
  if (!needsBackground && parsedEdit.sources !== undefined) return null;
  let runtimeEdit = normalizedEdit;
  if (needsBackground) {
    const htmlPath = join(temporaryDirectory, "overlay-only-background.html");
    await writeFile(htmlPath,
      `<div style="position:absolute;inset:0;background:${background}"></div>\n`, "utf8");
    const relativeHtml = relative(projectRoot, htmlPath).replaceAll("\\", "/");
    const ids = new Set(normalizedEdit.tracks.flatMap(track => [track.id, ...(track.items ?? []).map(item => item.id)]));
    let id = "akari-render-background";
    for (let suffix = 2; ids.has(id); suffix += 1) id = `akari-render-background-${suffix}`;
    runtimeEdit = { ...normalizedEdit, tracks: [{
      id, lane: "visual", items: [{ id: `${id}-item`, at: 0, duration: frames,
        source: { kind: "html", path: relativeHtml } }],
    }, ...normalizedEdit.tracks] };
  }
  return runtimeEdit;
}

export async function prepareOverlayOnlyRuntimeEdit(args) {
  const runtimeEdit = await buildOverlayOnlyRuntimeEdit(args);
  if (!runtimeEdit) return null;
  const path = join(args.temporaryDirectory, "overlay-only-edit.json");
  await writeFile(path, `${JSON.stringify(runtimeEdit)}\n`, "utf8");
  return path;
}

// 色の取り込みで `sources[].path` を派生物へ差し替えた写しを、子プロセス用の edit として
// 実行ディレクトリへ書く（元の edit.json は触らない）。
export async function writeColorIntakeRuntimeEdit(edit, temporaryDirectory) {
  const path = join(temporaryDirectory, "color-intake-edit.json");
  await writeFile(path, `${JSON.stringify(edit)}\n`, "utf8");
  return path;
}

// 表は子の起動前に閉じ、両出口と GPU→OSR 再試行が終了したら必ず消す。
// 使用中の表だけを保護し、PID 再利用で残った自分の表は回収する。
export async function withRenderMediaReferences(projectRoot, inputs, run) {
  const path = renderMediaReferencesPath(await realpath(projectRoot), process.pid);
  if (activeMediaReferencePaths.has(path)) {
    throw Object.assign(new Error(`render media references already in use: ${path}`), { code: "EEXIST" });
  }
  // await より前に確保する。同時呼び出しが作成途中の表を残存表と誤認しないため。
  activeMediaReferencePaths.add(path);
  let created = false;
  try {
    const token = randomBytes(32).toString("hex");
    await mkdir(dirname(path), { recursive: true });
    // この PID の別プロセスは同時に存在しない。他 PID の表には触れない。
    await rm(path, { force: true });
    const file = await open(path, "wx", 0o600);
    created = true;
    try {
      await file.writeFile(JSON.stringify({ token, references: buildRenderMediaReferences(inputs) }), "utf8");
    } finally {
      await file.close();
    }
    const previousToken = process.env.AKARI_RENDER_MEDIA_REFERENCES_TOKEN;
    process.env.AKARI_RENDER_MEDIA_REFERENCES_TOKEN = token;
    try {
      return await run();
    } finally {
      if (previousToken === undefined) delete process.env.AKARI_RENDER_MEDIA_REFERENCES_TOKEN;
      else process.env.AKARI_RENDER_MEDIA_REFERENCES_TOKEN = previousToken;
    }
  } finally {
    try {
      if (created) await rm(path, { force: true });
    } finally {
      activeMediaReferencePaths.delete(path);
    }
  }
}

async function validateLint(projectRoot, force) {
  const lintPath = join(projectRoot, ".akari", "lint.json");
  let lint = null;
  try {
    lint = parseJson(await readFile(lintPath, "utf8"), ".akari/lint.json");
  } catch (error) {
    if (error?.code !== "ENOENT") throw new ExecutionError(messageOf(error));
  }
  const verdict = lint?.verdict ?? "missing";
  if (verdict !== "pass" && !force) {
    throw new RefusalError(`${LINT_REFUSAL}; run edit-lint first (or use --force with explicit approval)`);
  }
  return {
    verdict,
    sha256: lint ? sha256(JSON.stringify(lint)) : null,
    override: verdict === "pass" ? null : { used: true, option: "--force", original_verdict: verdict },
  };
}

function resolveRenderSource(projectRoot, source, env) {
  const role = `source:${source.id}`;
  try {
    return resolveDeclaredProjectInput(projectRoot, source.path, role, env);
  } catch (error) {
    // Preserve the CLI diagnostic for sources absent from both the project and its library.
    if (!(error instanceof RenderInputError) || !error.message.startsWith(`${role} could not be resolved:`)) throw error;
    const path = resolve(projectRoot, source.path);
    throw new ExecutionError(`ffprobe failed for ${basename(path)}: ${path}: No such file or directory`);
  }
}

async function measureCapabilities(
  projectRoot,
  edit,
  env = process.env,
  probeMediaImpl = probeMedia,
  planOnly = false,
) {
  // --plan-only は計画の観察だけを目的とし、実行には ffmpeg / ffprobe を使わない。
  // ツールが無い環境（CI の pure レーン等）ではコマンド名だけを残して計画を返す
  // （実行経路は従来どおり解決失敗をそのままエラーにする）。
  const resolveTool = (explicit, resolver, fallback) => {
    if (explicit !== undefined) return explicit;
    try {
      return resolver();
    } catch (error) {
      if (planOnly) return fallback;
      throw error;
    }
  };
  const ffmpegCommand = resolveTool(env.FFMPEG, () => resolveFfmpeg(), "ffmpeg");
  const ffprobeCommand = resolveTool(env.FFPROBE, () => resolveFfprobe(), "ffprobe");
  const ffmpegVersionProbe = probeToolVersion(ffmpegCommand, ["-version"]);
  const ffmpegVersion = ffmpegVersionProbe.version;
  const ffprobeVersion = commandVersion(ffprobeCommand, ["-version"]);
  const shared = {
    ffmpegCommand,
    ffprobeCommand,
    ffmpegVersion,
    ffmpegVersionError: ffmpegVersionProbe.error,
    ffprobeVersion,
    nodeVersion: process.version,
  };
  const sourceInputs = usedSources(edit).map((source) => {
    const path = resolveRenderSource(projectRoot, source, env);
    const probe = probeMediaImpl(ffprobeCommand, path);
    const video = probe.streams.find((stream) => stream.codec_type === "video");
    // docs/contract-2026-08-12-still-image-cut-source-v0.md: same still-image duration exemption
    // as the v0 branch above, per source.
    const isStillImage = isImageLayerSource(source.path);
    const duration = isStillImage ? null : Number(probe.format?.duration ?? video?.duration);
    if (!isStillImage && (!Number.isFinite(duration) || duration <= 0)) {
      throw new ExecutionError(`ffprobe did not report a positive source duration for ${source.id}`);
    }
    return {
      id: source.id,
      path,
      ...(source.chroma_key !== undefined ? { chromaKey: source.chroma_key } : {}),
      duration,
      hasAudio: probe.streams.some((stream) => stream.codec_type === "audio"),
      width: video?.width ?? null,
      height: video?.height ?? null,
      fps: parseRate(video?.avg_frame_rate ?? video?.r_frame_rate),
      pixFmt: video?.pix_fmt ?? null,
      colorRange: video?.color_range ?? null,
    };
  });
  return { ...shared, sourceInputs };
}

// renderProject が書き出しに渡す宣言済み入力（素材ライブラリへ解決した library scope を含む）の全列挙。
async function collectDeclaredRenderInputs({ projectRoot, edit, editText, captionFontAsset = null, internalEdit, env }) {
  const declaredInputs = await enumerateDeclaredRenderInputs({
    projectRoot, edit, editText, captionFontAsset, internalEdit, env,
  });
  declaredInputs.push(...await additionalBgmInputs({ projectRoot, edit, editText, internalEdit, env }));
  declaredInputs.sort((a, b) => a.role.localeCompare(b.role, "en") || a.path.localeCompare(b.path, "en"));
  return declaredInputs;
}

/**
 * render-cut を経ない書き出し入口（akari-gpu-export の直接実行・capture）が、renderProject と
 * 同じ規則で宣言済み入力を得るための入口。withRenderMediaReferences に渡すと、プロジェクト内に
 * 実体が無い素材ライブラリ参照（.akari/asset-references.json 経由の assets/<category>/<id>/…）も
 * 静的サーバーの /media/ から配信される。これを通さない入口ではライブラリ素材が 404 になる。
 * 字幕フォントは akari scope（媒体表の対象外）なので列挙しない。
 */
export async function enumerateProjectRenderInputs({
  projectRoot,
  editPath = join(projectRoot, "edit.json"),
  env = process.env,
}) {
  const editText = await readRequired(editPath, "edit.json");
  const captionsRoot = await readJsonIfPresent(join(projectRoot, "captions.json"));
  const renderRead = readRenderEdit(editText, join(projectRoot, ".akari", "render-tmp"), {
    captions: captionsRoot === undefined ? undefined : toAnchorCaptions(captionsRoot),
  });
  return collectDeclaredRenderInputs({
    projectRoot,
    edit: renderRead.edit,
    editText,
    internalEdit: renderRead.internal,
    env,
  });
}

async function collectInputReceipts(projectRoot, edit, editText) {
  const files = new Map([["edit.json", { path: join(projectRoot, "edit.json"), text: editText }]]);
  for (const source of usedSources(edit)) {
    addReference(files, projectRoot, `source:${source.id}`, source.path);
  }
  for (const [index, overlay] of edit.overlays.entries()) {
    addReference(files, projectRoot, `overlay:${index}`, overlaySourcePath(overlay));
  }
  const captionsPath = join(projectRoot, "captions.json");
  if (await isRegularFile(captionsPath)) files.set("captions.json", { path: captionsPath });
  for (const [index, item] of (edit.audio?.bgms ?? (edit.audio?.bgm ? [edit.audio.bgm] : [])).entries()) {
    const bgm = audioPath(item);
    if (bgm) addReference(files, projectRoot, index === 0 ? "audio:bgm" : `audio:bgm:${index}`, bgm);
  }
  for (const [index, sfx] of (edit.audio?.sfx ?? []).entries()) {
    const path = audioPath(sfx);
    if (path) addReference(files, projectRoot, `audio:sfx:${index}`, path);
  }
  for (const [index, layer] of (edit.layers ?? []).entries()) {
    addReference(files, projectRoot, `layer:${index}`, layer.src);
  }
  if (edit.thumbnail?.path) addReference(files, projectRoot, "thumbnail", edit.thumbnail.path);

  const receipts = {};
  for (const [label, file] of files) {
    if (!(await isRegularFile(file.path))) throw new ExecutionError(`${label} does not resolve to a regular file`);
    receipts[relative(projectRoot, file.path)] = {
      sha256: file.text === undefined ? await sha256File(file.path) : sha256(file.text),
      bytes: (await stat(file.path)).size,
    };
  }
  return receipts;
}

async function readJsonIfPresent(path) {
  try {
    if (!(await isRegularFile(path))) return undefined;
    return parseJson(await readFile(path, "utf8"), "captions.json");
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
}

async function persistCaptionLayout(projectRoot, result, capabilities) {
  const root = await realpath(resolve(projectRoot));
  const boundaryProjectionSha256 = sha256(JSON.stringify(result.boundary_projection));
  const payload = {
    ...result,
    runtime: { node: capabilities.nodeVersion, icu: process.versions.icu ?? null },
    boundary_projection_sha256: boundaryProjectionSha256,
  };
  const bytes = `${JSON.stringify(payload, null, 2)}\n`;
  const digest = sha256(bytes);
  const directory = await prepareContainedReportDirectory(root, "caption-layout");
  const path = join(directory, `${digest}.json`);
  try {
    await writeFile(path, bytes, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    if (await readFile(path, "utf8") !== bytes) throw new ExecutionError("caption layout content-address collision");
  }
  return {
    path: relative(root, path),
    sha256: digest,
    schema: result.schema,
    summary: {
      source_cue_count: result.source_cue_count,
      occurrence_count: result.occurrence_count,
      display_cue_count: result.display_cue_count,
      split_source_cue_count: result.split_source_cue_count,
      boundary_projection_sha256: boundaryProjectionSha256,
    },
  };
}

export async function executeAudioPlan(audioPlan, ffmpegVersion, { projectRoot, temporaryDirectory = dirname(audioPlan.output), audioItemCount = 0 } = {}) {
  if (audioPlan.operation === "copy") {
    await copyFile(audioPlan.input, audioPlan.output);
    return { stderr: "" };
  }
  const graphPath = join(temporaryDirectory, `audio-filter-${process.pid}.txt`);
  let prepared;
  try {
    prepared = prepareAudioMixExecution(audioPlan, { ffmpegVersion, graphPath, projectRoot, audioItemCount });
  } catch (error) {
    throw new RefusalError(error.message);
  }
  if (prepared.filterGraph !== null) await writeFile(graphPath, prepared.filterGraph, 'utf8');
  // Keep only the stderr tail. A noisy (but successful) loudnorm mix must not be turned into a
  // CAPTURE_LIMIT failure by maxBuffer, and the loudnorm JSON report is printed last anyway.
  const stderrPath = join(temporaryDirectory, `audio-mix-stderr-${process.pid}.log`);
  let result;
  try {
    result = runSyncCapturingStderrTail(audioPlan.command, prepared.args, {
      cwd: projectRoot,
      stderrPath,
    });
  } finally {
    if (prepared.filterGraph !== null) await rm(graphPath, { force: true });
  }
  if (result.error) {
    return {
      stderr: result.stderr ?? "",
      error: {
        code: result.error.code === "ENOBUFS" ? "CAPTURE_LIMIT" : "PROCESS_FAILED",
        message: result.error.code === "ENOBUFS" ? "filter report exceeded bounded capture" : `audio filter process failed: ${result.error.message}; ${summarizeAudioStderr(result.stderr)}`,
      },
    };
  }
  if (result.status !== 0) {
    return { stderr: result.stderr ?? "", error: { code: "PROCESS_FAILED", message: `audio filter process exited unsuccessfully: ${summarizeAudioStderr(result.stderr)}` } };
  }
  return { stderr: result.stderr ?? "" };
}

function summarizeAudioStderr(stderr) {
  return String(stderr ?? '').split(/\r?\n/u).map(line => line.trim()).filter(Boolean).slice(-3).join(' | ').slice(0, 240) || 'no stderr';
}

async function persistFailedRenderArtifact(projectRoot, sourcePath) {
  const root = await realpath(resolve(projectRoot));
  const digest = await sha256File(sourcePath);
  const directory = await prepareContainedReportDirectory(root, "failed-render-artifacts");
  const target = join(directory, `${digest}.mp4`);
  try {
    await copyFile(sourcePath, target, fsConstants.COPYFILE_EXCL);
  } catch (error) {
    if (error?.code !== "EEXIST" || await sha256File(target) !== digest) {
      throw new ExecutionError("failed render artifact content-address collision");
    }
  }
  return join(resolve(projectRoot), relative(root, target));
}

/**
 * 失敗アーティファクトの音声が「無い」「デジタル無音」のどちらかを、既に走らせた
 * verifyArtifact の測定値から判定する（追加の ffmpeg パスは張らない）。測定自体が失敗した
 * 場合は silent:false（断定しない）。閾値は verify-declared の音声検査と同じ -80dB。
 */
export function describeFailedArtifactAudio(verification) {
  if (!verification?.measured?.audio_codec) {
    return { silent: true, max_db: null, reason: "no audio stream" };
  }
  const maxDb = verification.declared?.audio_level?.max_db;
  if (typeof maxDb !== "number" || Number.isNaN(maxDb)) {
    return { silent: false, max_db: null, reason: "audio level was not measurable" };
  }
  return {
    silent: maxDb < AUDIO_LEVEL_THRESHOLD_DB,
    max_db: Number.isFinite(maxDb) ? maxDb : null,
    reason: `max_volume ${maxDb === Number.NEGATIVE_INFINITY ? "-inf" : maxDb}dB below ${AUDIO_LEVEL_THRESHOLD_DB}dB`,
  };
}

async function writeFailedArtifactSilenceMemo(artifactPath, audio) {
  const memoPath = `${artifactPath}.silence.json`;
  await writeFile(memoPath, `${JSON.stringify({
    schema: "akari-failed-render-artifact-audio-v1",
    artifact: basename(artifactPath),
    silent: true,
    max_db: audio.max_db,
    threshold_db: AUDIO_LEVEL_THRESHOLD_DB,
    reason: audio.reason,
  }, null, 2)}\n`, "utf8");
  return memoPath;
}

function bakeReceiptRecords(bakes) {
  return bakes.map((bake) => ({
    overlayId: bake.overlayId,
    reason: bake.reason,
    conditions: [...(bake.conditions ?? [])],
    src: bake.src,
    sha256: bake.sha256,
    bytes: bake.bytes,
    frames: bake.frames,
    ms: bake.ms,
    osrLauncherTier: bake.osrLauncherTier,
    cache: bake.cache ?? null,
    cacheKey: bake.cacheKey ?? null,
  }));
}

async function writeState(state, statePath, reportPath, projectRoot) {
  const root = await realpath(projectRoot);
  const akariDirectory = dirname(statePath);
  try {
    await mkdir(akariDirectory);
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
  await assertContainedDirectory(root, akariDirectory, ".akari");
  const reportsDirectory = dirname(reportPath);
  try {
    await mkdir(reportsDirectory);
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
  await assertContainedDirectory(root, reportsDirectory, ".akari/reports");
  await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  await writeFile(reportPath, renderReport(state, reportPath, projectRoot), "utf8");
}

async function assertContainedDirectory(root, directory, label) {
  let info;
  let actual;
  try {
    info = await lstat(directory);
    actual = await realpath(directory);
  } catch (error) {
    throw new ExecutionError(`${label} is not a regular project directory: ${messageOf(error)}`);
  }
  const value = relative(root, actual);
  if (!info.isDirectory() || info.isSymbolicLink()
    || !(value === "" || (!value.startsWith("..") && !isAbsolute(value)))) {
    throw new ExecutionError(`${label} is not a regular contained project directory`);
  }
}

function validateEditShape(edit, internalEdit) {
  if (!edit || typeof edit !== "object" || Array.isArray(edit)) throw new ExecutionError("edit.json must be an object");
  if (!edit.output || !positive(edit.output.width) || !positive(edit.output.height) || !positive(edit.output.fps)) throw new ExecutionError("edit.json output width, height, and fps must be positive numbers");
  {
    if (!Array.isArray(edit.sources)) throw new ExecutionError("edit.json sources must be an array");
    const sourceIds = new Set();
    for (const [index, source] of edit.sources.entries()) {
      if (!source || typeof source !== "object" || Array.isArray(source)) {
        throw new ExecutionError(`edit.json sources[${index}] must be an object`);
      }
      if (!isNonEmptyString(source.id)) {
        throw new ExecutionError(`edit.json sources[${index}].id is required`);
      }
      if (sourceIds.has(source.id)) {
        throw new ExecutionError(`edit.json sources[].id is duplicated: ${source.id}`);
      }
      sourceIds.add(source.id);
      if (!isNonEmptyString(source.path)) {
        throw new ExecutionError(`edit.json sources[${index}].path is required`);
      }
    }
    // v1 の cuts 空/欠落は v0 の「素材全体」ではなく空タイムラインを意味する。
    if (edit.cuts === undefined || (Array.isArray(edit.cuts) && edit.cuts.length === 0)) {
      const duration = internalEdit ? timelineDurationSeconds(internalEdit).seconds : 0;
      if (!(duration > 0)) {
        throw new RefusalError("edit.json version 1 has no output duration because cuts is empty");
      }
    }
    if (!Array.isArray(edit.cuts)) throw new ExecutionError("edit.json cuts must be an array");
    for (const [index, cut] of edit.cuts.entries()) {
      if (!cut || typeof cut !== "object" || Array.isArray(cut)) {
        throw new ExecutionError(`edit.json cuts[${index}] must be an object`);
      }
      if (!Number.isFinite(cut.in) || !Number.isFinite(cut.out) || cut.in < 0 || cut.out <= cut.in) {
        throw new ExecutionError(`edit.json cuts[${index}] must satisfy 0 <= in < out`);
      }
      if (!isNonEmptyString(cut.src) || !sourceIds.has(cut.src)) {
        throw new ExecutionError(`edit.json cuts[${index}].src does not reference sources[].id: ${cut.src ?? ""}`);
      }
    }
  }
  if (!Array.isArray(edit.overlays)) throw new ExecutionError("edit.json cuts and overlays must be arrays");
}

export function commandVersion(command, args) {
  return probeToolVersion(command, args).version;
}

// Only used for the ffmpeg not-found message (task scope: detection logic itself stays unchanged).
export function ffmpegInstallHint(platform = process.platform) {
  const install = platform === "win32"
    ? "winget install ffmpeg"
    : platform === "darwin"
      ? "brew install ffmpeg"
      : "install ffmpeg via your package manager";
  return `set the FFMPEG environment variable to its path, or install it (${install})`;
}

export function logVerificationResult(state, io = console) {
  for (const finding of state.verify?.findings ?? []) {
    if (finding.severity === "warning") {
      const write = finding.check === "verify.blank-frames" && typeof io.error === "function"
        ? io.error.bind(io)
        : io.log.bind(io);
      write(`WARN ${finding.check}: ${finding.message}`);
    }
  }
  io.log(`${state.verify.verdict.toUpperCase()}: ${state.plan.output}`);
  return state.verify.verdict === "pass" ? 0 : 1;
}

function addReference(map, root, label, path) {
  if (typeof path !== "string" || path === "") throw new ExecutionError(`${label} path is required`);
  map.set(label, { path: resolve(root, path) });
}

function audioPath(value) {
  return typeof value === "string" ? value : value?.path;
}

function resolveOutput(projectRoot, value) {
  return isAbsolute(value) ? value : resolve(projectRoot, value);
}

function renderInputPaths(projectRoot, edit, declaredInputs, additionalPaths = []) {
  const inputs = [
    ...additionalPaths.filter(path => typeof path === "string" && path !== "").map(path => resolve(projectRoot, path)),
    resolve(projectRoot, "edit.json"),
    ...usedSources(edit).map((source) => resolve(projectRoot, source.path)),
    ...edit.overlays.map((overlay) => resolve(projectRoot, overlaySourcePath(overlay))),
  ];
  const captions = resolve(projectRoot, "captions.json");
  if (existsSync(captions)) inputs.push(captions);
  for (const item of edit.audio?.bgms ?? (edit.audio?.bgm ? [edit.audio.bgm] : [])) {
    const bgm = audioPath(item);
    if (bgm) inputs.push(resolve(projectRoot, bgm));
  }
  for (const value of edit.audio?.sfx ?? []) {
    const path = audioPath(value);
    if (path) inputs.push(resolve(projectRoot, path));
  }
  for (const value of [...(edit.audio?.narration ?? []), ...(edit.audio?.speech ?? [])]) {
    const path = audioPath(value);
    if (path) inputs.push(resolve(projectRoot, path));
  }
  for (const layer of edit.layers ?? []) {
    if (typeof layer?.src === "string" && layer.src !== "") inputs.push(resolve(projectRoot, layer.src));
  }
  // 色の取り込み後の edit だけを見ると、差し替え前の原本（宣言済み入力）を見落とす。
  // receipt と同じ列挙（原本 + 派生物 + bake mov）を衝突検査にも使う。
  for (const input of declaredInputs) {
    if (typeof input?.lexical_path === "string" && input.lexical_path !== "") {
      inputs.push(resolve(input.lexical_path));
    }
    if (typeof input?.absolute_path === "string" && input.absolute_path !== "") {
      inputs.push(resolve(input.absolute_path));
    }
  }
  return pathAliases(inputs);
}

function pathAliases(paths) {
  const aliases = new Set();
  const add = value => aliases.add(process.platform === "win32" ? value.toLowerCase() : value);
  for (const path of paths) {
    add(resolve(path));
    try { add(realpathSync.native(path)); } catch {}
  }
  return aliases;
}

function pathOverlapsInputs(path, inputs) {
  return [...pathAliases([path])].some(candidate => inputs.has(candidate));
}

function assertOutputPathAvailable(outputPath, inputs) {
  if (pathOverlapsInputs(outputPath, inputs)) {
    throw new RefusalError("--out must not replace an input file");
  }
}

export function ensureOutputDoesNotReplaceInput(projectRoot, edit, outputPath, declaredInputs = []) {
  assertOutputPathAvailable(outputPath, renderInputPaths(projectRoot, edit, declaredInputs));
}

function usedSources(edit) {
  const referencedIds = new Set(edit.cuts.map((cut) => cut.src));
  return edit.sources.filter((source) => referencedIds.has(source.id));
}

function positive(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}
