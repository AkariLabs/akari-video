import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { readFileSync } from "node:fs";
import { lstat, mkdtemp, mkdir, readdir, readFile, realpath, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";

import {
  applyColorIntakeToEdit,
  browserProxyPathFor,
  classifyVideoColor,
  createNalPayloadHasher,
  ensureBrowserProxy,
  ensureColorIntake,
  ensureTaggedSidecar,
  isColorDerivativeFresh,
  nalPayloadSha256,
  probeVideoColor,
  taggedSidecarPathFor,
} from "../src/color-intake.mjs";

function commandExists(command) {
  const result = spawnSync(command, ["-version"], { stdio: "ignore" });
  return result.status === 0;
}

const hasFfmpeg = commandExists("ffmpeg") && commandExists("ffprobe");

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function tracksFor(...ids) {
  return [{
    id: "visual",
    lane: "visual",
    items: ids.map((id, index) => ({
      id: `cut-${index + 1}`,
      at: index * 30,
      duration: 30,
      source: { kind: "media", src: id, in: 0, out: 1 },
    })),
  }];
}

function runFfmpeg(args) {
  const result = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
}

async function makeFixture(root, name, codec) {
  const out = join(root, name);
  if (codec === "untagged") {
    // color_range だけ tv で、matrix / transfer / primaries が無い H.264。
    // ffmpeg は範囲だけを書かないので、x264 の colorprim で VUI の range を tv にする。
    runFfmpeg([
      "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
      "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-x264-params", "colorprim=bt709",
      "-g", "15", "-keyint_min", "15", "-sc_threshold", "0", out,
    ]);
  } else if (codec === "partial-601") {
    // range だけ tv で、matrix は smpte170m。primaries / transfer は無い。
    // bt709 limited を書くと matrix が書き換わり、色行列が変わる。
    runFfmpeg([
      "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
      "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-colorspace", "smpte170m", "-color_range", "tv",
      "-g", "15", "-keyint_min", "15", "-sc_threshold", "0", out,
    ]);
  } else if (codec === "fullrange") {
    // フルレンジ（pc）で、matrix / transfer / primaries が無い H.264。
    runFfmpeg([
      "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
      "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuvj420p",
      "-color_range", "pc",
      "-g", "15", "-keyint_min", "15", "-sc_threshold", "0", out,
    ]);
  } else if (codec === "unknown-range") {
    // 色タグが 1 つも無い（range も不明）H.264。
    runFfmpeg([
      "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
      "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-g", "15", "-keyint_min", "15", "-sc_threshold", "0", out,
    ]);
  } else if (codec === "hevc") {
    runFfmpeg([
      "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
      "-an", "-c:v", "libx265", "-preset", "ultrafast", "-pix_fmt", "yuv420p10le",
      "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
      "-x265-params", "log-level=error",
      "-g", "15", "-keyint_min", "15", "-sc_threshold", "0", out,
    ]);
  } else if (codec === "tagged") {
    runFfmpeg([
      "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
      "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
      "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709",
      out,
    ]);
  } else if (codec === "prores") {
    runFfmpeg([
      "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
      "-an", "-c:v", "prores_ks", "-profile:v", "2", "-pix_fmt", "yuv422p10le",
      "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
      out,
    ]);
  } else {
    throw new Error(`unknown fixture codec: ${codec}`);
  }
  return out;
}

for (const [codec, filename, intake] of [
  ["untagged", "clip.mp4", ensureTaggedSidecar],
  ["prores", "clip.mov", ensureBrowserProxy],
]) {
  test(`color intake publishes and reuses the ${codec} derivative without hard links`, {
    skip: !hasFfmpeg,
  }, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "akari-color-no-hard-links-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const input = await makeFixture(root, filename, codec);
    const out = join(root, "derived.mp4");
    t.mock.method(fs, "linkSync", () => {
      throw Object.assign(new Error("hard links are unsupported"), { code: "ENOTSUP" });
    });
    const options = { out, ffmpeg: "ffmpeg", ffprobe: "ffprobe" };

    const first = await intake(input, options);
    assert.equal(first.ok, true, first.reason);
    assert.equal(first.applied, true);
    assert.equal(first.outputPath, out);
    assert.ok((await stat(out)).size > 0);
    const marker = JSON.parse(await readFile(`${out}.json`, "utf8"));
    assert.equal(marker.output, out);
    assert.equal(marker.pending, undefined);
    assert.equal((await intake(input, options)).reason, "cached");
    assert.deepEqual((await readdir(root)).sort(), [filename, "derived.mp4", "derived.mp4.json"]);
  });
}

test("color intake preserves a file that appears before exclusive publication", {
  skip: !hasFfmpeg,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-exclusive-publish-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = await makeFixture(root, "clip.mov", "prores");
  const out = join(root, "derived.mp4");
  t.mock.method(fs, "linkSync", (_source, destination) => {
    if (destination === out) fs.writeFileSync(out, "foreign video", { flag: "wx" });
    throw Object.assign(new Error("hard links are unsupported"), { code: "ENOTSUP" });
  });
  const options = { out, ffmpeg: "ffmpeg", ffprobe: "ffprobe" };

  assert.equal((await ensureBrowserProxy(input, options)).ok, false);
  assert.equal(await readFile(out, "utf8"), "foreign video");
  await assert.rejects(stat(`${out}.json`), { code: "ENOENT" });
  const retry = await ensureBrowserProxy(input, options);
  assert.equal(retry.applied, true, retry.reason);
  assert.equal(retry.outputPath, join(root, "derived.v2.mp4"));
  assert.equal(await readFile(out, "utf8"), "foreign video");
});

for (const [codec, filename, intake] of [
  ["untagged", "clip.mp4", ensureTaggedSidecar],
  ["prores", "clip.mov", ensureBrowserProxy],
]) {
  test(`color intake reuses the ${codec} derivative in a read-only cache`, {
    skip: !hasFfmpeg,
  }, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "akari-color-read-only-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const input = await makeFixture(root, filename, codec);
    const cacheDir = join(root, ".akari", "cache", "media");
    const options = { projectRoot: root, cacheDir, ffmpeg: "ffmpeg", ffprobe: "ffprobe" };
    const first = await intake(input, options);
    assert.equal(first.applied, true, first.reason);
    const lockError = Object.assign(new Error("read-only cache"), { code: "EROFS" });
    const mkdirSync = fs.mkdirSync;
    t.mock.method(fs, "mkdirSync", (directory, ...args) => {
      if (directory.endsWith(".intake.lock")) throw lockError;
      return mkdirSync(directory, ...args);
    });

    const cached = await intake(input, options);
    assert.equal(cached.reason, "cached");
    assert.equal(cached.outputPath, first.outputPath);
    assert.equal(cached.inputSha256, first.inputSha256);
    const forced = await intake(input, { ...options, force: true });
    assert.equal(forced.ok, false);
    assert.match(forced.reason, /read-only cache/u);
    const protectedResult = await intake(input, { ...options, protectedPaths: [first.outputPath] });
    assert.equal(protectedResult.ok, false);
    assert.match(protectedResult.reason, /read-only cache/u);
  });
}

test("classifyVideoColor: 0-c の S1〜S5 の probe を分類する", () => {
  const cases = [
    {
      label: "S1 BT.601 limited (tagged)",
      stream: { codec_name: "h264", pix_fmt: "yuv420p", color_space: "smpte170m", color_transfer: "smpte170m", color_primaries: "smpte170m", color_range: "tv" },
      expected: { tagged: true, browserDecodable: true, reason: "tagged" },
    },
    {
      label: "S2 BT.709 limited (tagged)",
      stream: { codec_name: "h264", pix_fmt: "yuv420p", color_space: "bt709", color_transfer: "bt709", color_primaries: "bt709", color_range: "tv" },
      expected: { tagged: true, browserDecodable: true, reason: "tagged" },
    },
    {
      label: "S3 untagged",
      stream: { codec_name: "h264", pix_fmt: "yuv420p" },
      expected: { tagged: false, browserDecodable: true, reason: "untagged" },
    },
    {
      label: "S4 BT.709 full",
      stream: { codec_name: "h264", pix_fmt: "yuvj420p", color_space: "bt709", color_transfer: "bt709", color_primaries: "bt709", color_range: "pc" },
      expected: { tagged: true, browserDecodable: true, reason: "tagged" },
    },
    {
      label: "S5 ProRes 422",
      stream: { codec_name: "prores", pix_fmt: "yuv422p10le", color_space: "bt709", color_transfer: "bt709", color_primaries: "bt709", color_range: "tv" },
      expected: { tagged: true, browserDecodable: false, reason: "browser-undecodable" },
    },
    {
      label: "HEVC 10bit",
      stream: { codec_name: "hevc", pix_fmt: "yuv420p10le", color_space: "bt709", color_transfer: "bt709", color_primaries: "bt709", color_range: "tv" },
      expected: { tagged: true, browserDecodable: false, reason: "browser-undecodable" },
    },
  ];
  for (const entry of cases) {
    const classified = classifyVideoColor({ streams: [entry.stream] });
    assert.equal(classified.tagged, entry.expected.tagged, entry.label);
    assert.equal(classified.browserDecodable, entry.expected.browserDecodable, entry.label);
    assert.equal(classified.reason, entry.expected.reason, entry.label);
  }
  const fromStream = classifyVideoColor({ codec_name: "h264", pix_fmt: "yuv420p" });
  assert.equal(fromStream.reason, "untagged");
  assert.equal(classifyVideoColor({ streams: [] }).reason, "no-video-stream");
});

test("classifyVideoColor: 10bit H.264 / 444 はブラウザで復号できない扱いにする", () => {
  for (const pixFmt of ["yuv420p10le", "yuv444p", "yuv422p10le"]) {
    assert.equal(classifyVideoColor({ codec_name: "h264", pix_fmt: pixFmt }).browserDecodable, false, pixFmt);
  }
});

test("tagged / proxy のサイドカー名は入力ごとに決まり、cacheDir を共有しても衝突しない", () => {
  const cacheDir = "/tmp/akari-color-cache";
  const a = taggedSidecarPathFor("/tmp/a/clip.mp4", cacheDir);
  const b = taggedSidecarPathFor("/tmp/b/clip.mp4", cacheDir);
  assert.notEqual(a, b);
  assert.match(a, /^\/tmp\/akari-color-cache\/clip\.[0-9a-f]{12}\.tagged\.mp4$/u);
  assert.match(browserProxyPathFor("/tmp/a/clip.mov", cacheDir), /clip\.[0-9a-f]{12}\.color-proxy\.mp4$/u);
});

test("ensureTaggedSidecar: VUI だけを変え、画の NAL と元ファイルは不変", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-tagged-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = await makeFixture(root, "untagged.mp4", "untagged");
  const before = sha256File(input);
  const cacheDir = join(root, ".akari", "cache", "media");
  const result = await ensureTaggedSidecar(input, { cacheDir });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.applied, true);
  assert.equal(await stat(result.outputPath).then(info => info.isFile()), true);
  const output = await probeVideoColor(result.outputPath);
  assert.equal(output.codec_name, "h264");
  assert.equal(output.pix_fmt, "yuv420p");
  assert.equal(output.color_space, "bt709");
  assert.equal(output.color_primaries, "bt709");
  assert.equal(output.color_transfer, "bt709");
  assert.equal(output.color_range, "tv");
  assert.equal(output.width, 160);
  assert.equal(output.height, 90);
  assert.equal(await nalPayloadSha256(input), await nalPayloadSha256(result.outputPath));
  assert.equal(sha256File(input), before, "元ファイルを書き換えない");

  const second = await ensureTaggedSidecar(input, { cacheDir });
  assert.equal(second.ok, true, second.reason);
  assert.equal(second.applied, false);
  assert.equal(second.reason, "cached");
  assert.equal(isColorDerivativeFresh({
    input,
    output: taggedSidecarPathFor(input, cacheDir),
  }), true);
});

test("ensureTaggedSidecar: 既にタグ付き / H.264 以外は何もしない", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-tagged-skip-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheDir = join(root, ".akari", "cache", "media");
  const tagged = await makeFixture(root, "tagged.mp4", "tagged");
  const taggedResult = await ensureTaggedSidecar(tagged, { cacheDir });
  assert.equal(taggedResult.ok, true, taggedResult.reason);
  assert.equal(taggedResult.applied, false);
  assert.equal(taggedResult.reason, "already-tagged");
  assert.equal(await stat(taggedResult.outputPath).catch(() => null), null);

  const prores = await makeFixture(root, "prores.mov", "prores");
  const proresResult = await ensureTaggedSidecar(prores, { cacheDir });
  assert.equal(proresResult.ok, true, proresResult.reason);
  assert.equal(proresResult.applied, false);
  assert.equal(proresResult.reason, "not-h264");
});

test("ensureBrowserProxy: ProRes から H.264 yuv420p BT.709 limited を作る", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-proxy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = await makeFixture(root, "prores.mov", "prores");
  const before = sha256File(input);
  const cacheDir = join(root, ".akari", "cache", "media");
  const result = await ensureBrowserProxy(input, { cacheDir });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.applied, true);
  const output = await probeVideoColor(result.outputPath);
  assert.equal(output.codec_name, "h264");
  assert.equal(output.pix_fmt, "yuv420p");
  assert.equal(output.color_space, "bt709");
  assert.equal(output.color_range, "tv");
  assert.equal(output.width, 160);
  assert.equal(output.height, 90);
  assert.equal(sha256File(input), before, "元ファイルを書き換えない");

  const second = await ensureBrowserProxy(input, { cacheDir });
  assert.equal(second.applied, false);
  assert.equal(second.reason, "cached");

  const decode = spawnSync("ffmpeg", ["-v", "error", "-i", result.outputPath, "-frames:v", "1", "-f", "null", "-"], { encoding: "utf8" });
  assert.equal(decode.status, 0, decode.stderr);
});

test("ensureColorIntake: タグなし H.264 は tagged、ProRes は proxy を選ぶ", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-intake-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheDir = join(root, ".akari", "cache", "media");
  const untagged = await makeFixture(root, "untagged.mp4", "untagged");
  const tagged = await makeFixture(root, "tagged.mp4", "tagged");
  const prores = await makeFixture(root, "prores.mov", "prores");
  assert.equal((await ensureColorIntake(untagged, { cacheDir })).action, "tagged");
  assert.equal((await ensureColorIntake(prores, { cacheDir })).action, "proxy");
  const noop = await ensureColorIntake(tagged, { cacheDir });
  assert.equal(noop.action, "none");
  assert.equal(noop.applied, false);
});

test("applyColorIntakeToEdit: sources[].path を差し替え、既存 proxy と画像は触らない", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-edit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "assets"), { recursive: true });
  await makeFixture(root, join("assets", "untagged.mp4"), "untagged");
  await makeFixture(root, join("assets", "tagged.mp4"), "tagged");
  await makeFixture(root, join("assets", "prores.mov"), "prores");
  await writeFile(join(root, "assets", "still.png"), "not really a png");
  const edit = {
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [
      { id: "u", path: "assets/untagged.mp4" },
      { id: "t", path: "assets/tagged.mp4" },
      { id: "p", path: "assets/prores.mov" },
      { id: "declared", path: "assets/tagged.mp4", proxy: "assets/tagged.mp4" },
      { id: "still", path: "assets/still.png" },
    ],
    tracks: tracksFor("u", "t", "p", "declared", "still"),
  };
  const result = await applyColorIntakeToEdit(edit, { projectRoot: root });
  const byId = new Map(result.results.map(entry => [entry.id, entry]));
  assert.equal(byId.get("u").action, "tagged");
  assert.equal(byId.get("p").action, "proxy");
  assert.equal(byId.get("t").action, "none");
  assert.equal(byId.get("declared").reason, "declared-proxy");
  assert.equal(byId.get("still").reason, "still-image");
  const sources = new Map(result.edit.sources.map(source => [source.id, source]));
  assert.match(sources.get("u").path, /^\.akari\/cache\/media\/untagged\.[0-9a-f]{12}\.tagged\.mp4$/u);
  assert.match(sources.get("p").path, /^\.akari\/cache\/media\/prores\.[0-9a-f]{12}\.color-proxy\.mp4$/u);
  assert.equal(sources.get("t").path, "assets/tagged.mp4");
  assert.equal(sources.get("declared").path, "assets/tagged.mp4");
  assert.equal(sources.get("declared").proxy, "assets/tagged.mp4");
  assert.equal(edit.sources[0].path, "assets/untagged.mp4", "元の edit は変更しない");
  assert.deepEqual(byId.get("u").role, "media-tagged:u");
  assert.deepEqual(byId.get("p").role, "proxy:p");
});

test("applyColorIntakeToEdit: 失敗しても元のパスを残して warning にする", async () => {
  const result = await applyColorIntakeToEdit({
    version: 2,
    output: { width: 64, height: 64, fps: 30 },
    sources: [{ id: "broken", path: "missing.mp4" }],
    tracks: tracksFor("broken"),
  }, {
    projectRoot: "/tmp/akari-color-missing",
    ensure: async () => ({ ok: false, applied: false, skipped: false, reason: "boom", input: "/tmp/akari-color-missing/missing.mp4", outputPath: "/tmp/akari-color-missing/missing.mp4" }),
  });
  assert.equal(result.edit.sources[0].path, "missing.mp4");
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /boom/u);
});

test("ensureColorIntake: 実体が無い / 音声だけ は no-op（warning を出さない）", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-noop-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheDir = join(root, ".akari", "cache", "media");
  const missing = await ensureColorIntake(join(root, "missing.mp4"), { cacheDir });
  assert.equal(missing.ok, true);
  assert.equal(missing.action, "none");
  assert.equal(missing.reason, "missing-input");

  const audio = join(root, "tone.wav");
  runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", "-c:a", "pcm_s16le", audio]);
  const noVideo = await ensureColorIntake(audio, { cacheDir });
  assert.equal(noVideo.ok, true);
  assert.equal(noVideo.action, "none");
  assert.equal(noVideo.reason, "no-video-stream");
});

test("applyColorIntakeToEdit: target=proxy は path を変えず proxy に派生物を入れる", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-proxy-target-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "assets"), { recursive: true });
  await makeFixture(root, join("assets", "untagged.mp4"), "untagged");
  const edit = {
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [{ id: "u", path: "assets/untagged.mp4" }],
    tracks: tracksFor("u"),
  };
  const result = await applyColorIntakeToEdit(edit, { projectRoot: root, target: "proxy" });
  assert.equal(result.edit.sources[0].path, "assets/untagged.mp4");
  assert.match(result.edit.sources[0].proxy, /^\.akari\/cache\/media\/untagged\.[0-9a-f]{12}\.tagged\.mp4$/u);
  assert.equal(edit.sources[0].proxy, undefined);
});

// E2: video_full_range_flag は元の range を保つ。pc / 不明には limited の印を書かない。
test("ensureTaggedSidecar: フルレンジと range 不明の H.264 には limited を書かない", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-range-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheDir = join(root, ".akari", "cache", "media");
  const full = await makeFixture(root, "fullrange.mp4", "fullrange");
  const unknown = await makeFixture(root, "unknown.mp4", "unknown-range");
  assert.equal((await probeVideoColor(full)).color_range, "pc");
  assert.equal((await probeVideoColor(unknown)).color_range, undefined);

  const fullResult = await ensureTaggedSidecar(full, { cacheDir });
  assert.equal(fullResult.ok, true, fullResult.reason);
  assert.equal(fullResult.applied, false);
  assert.equal(fullResult.reason, "range-not-limited");
  assert.equal(await stat(fullResult.outputPath).catch(() => null), null);

  const unknownResult = await ensureTaggedSidecar(unknown, { cacheDir });
  assert.equal(unknownResult.ok, true, unknownResult.reason);
  assert.equal(unknownResult.applied, false);
  assert.equal(unknownResult.reason, "range-unknown");
  assert.equal(await stat(unknownResult.outputPath).catch(() => null), null);
});

// N3: 部分タグの H.264 は、既にある matrix / primaries / transfer が bt709 と食い違うなら
// サイドカーを作らない（range が tv でも bt709 を書くと色行列が書き換わる）。
test("ensureTaggedSidecar: bt709 と食い違う部分タグには何も書かない", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-partial-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheDir = join(root, ".akari", "cache", "media");
  const partial = await makeFixture(root, "partial.mp4", "partial-601");
  const probed = await probeVideoColor(partial);
  assert.equal(probed.color_space, "smpte170m");
  assert.equal(probed.color_primaries, undefined);
  assert.equal(probed.color_transfer, undefined);
  assert.equal(probed.color_range, "tv");

  const result = await ensureTaggedSidecar(partial, { cacheDir });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.applied, false);
  assert.equal(result.reason, "color-tags-conflict");
  assert.equal(await stat(result.outputPath).catch(() => null), null);
});

// E1: 書き出しは proxy に差し替えない。HEVC / ProRes は元素材のまま、タグ付き H.264
// サイドカーだけを許す。
test("applyColorIntakeToEdit: proxyPolicy=never は HEVC / ProRes を元素材のまま残す", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 180_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-export-policy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "assets"), { recursive: true });
  await makeFixture(root, join("assets", "untagged.mp4"), "untagged");
  await makeFixture(root, join("assets", "prores.mov"), "prores");
  await makeFixture(root, join("assets", "hevc.mp4"), "hevc");
  await makeFixture(root, join("assets", "fullrange.mp4"), "fullrange");
  const edit = {
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [
      { id: "u", path: "assets/untagged.mp4" },
      { id: "p", path: "assets/prores.mov" },
      { id: "h", path: "assets/hevc.mp4" },
      { id: "f", path: "assets/fullrange.mp4" },
    ],
    tracks: tracksFor("u", "p", "h", "f"),
  };
  const result = await applyColorIntakeToEdit(edit, { projectRoot: root, proxyPolicy: "never" });
  const byId = new Map(result.results.map(entry => [entry.id, entry]));
  assert.equal(byId.get("u").action, "tagged");
  assert.equal(byId.get("p").action, "none");
  assert.equal(byId.get("p").reason, "proxy-disabled");
  assert.equal(byId.get("h").action, "none");
  assert.equal(byId.get("h").reason, "proxy-disabled");
  // range 不明の素材に limited の印を書かない（E2）。
  assert.equal(byId.get("f").action, "none");
  assert.equal(byId.get("f").reason, "range-not-limited");
  const sources = new Map(result.edit.sources.map(source => [source.id, source]));
  assert.match(sources.get("u").path, /\.tagged\.mp4$/u);
  assert.equal(sources.get("p").path, "assets/prores.mov");
  assert.equal(sources.get("h").path, "assets/hevc.mp4");
  assert.equal(sources.get("f").path, "assets/fullrange.mp4");
  assert.equal([...byId.values()].some(entry => entry.role === "proxy:p" || entry.role === "proxy:h"), false);
});

test("applyColorIntakeToEdit: proxyPolicy=probe-aware は HEVC を元素材のまま codec プローブへ渡す", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 180_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-probe-policy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "assets"), { recursive: true });
  await makeFixture(root, join("assets", "untagged.mp4"), "untagged");
  await makeFixture(root, join("assets", "prores.mov"), "prores");
  await makeFixture(root, join("assets", "hevc.mp4"), "hevc");
  const edit = {
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [
      { id: "u", path: "assets/untagged.mp4" },
      { id: "p", path: "assets/prores.mov" },
      { id: "h", path: "assets/hevc.mp4" },
    ],
    tracks: tracksFor("u", "p", "h"),
  };
  const result = await applyColorIntakeToEdit(edit, { projectRoot: root, target: "proxy", proxyPolicy: "probe-aware" });
  const byId = new Map(result.results.map(entry => [entry.id, entry]));
  assert.equal(byId.get("h").action, "none");
  assert.equal(byId.get("h").reason, "delegated-to-codec-probe");
  assert.equal(byId.get("p").action, "proxy", "分岐点で proxy 経路だった形式は従来どおり");
  const sources = new Map(result.edit.sources.map(source => [source.id, source]));
  assert.equal(sources.get("h").proxy, undefined);
  assert.match(sources.get("u").proxy, /\.tagged\.mp4$/u);
  assert.match(sources.get("p").proxy, /\.color-proxy\.mp4$/u);
});

// E8: 512MB を超える入力でも maxBuffer で落ちないよう、NAL はストリームで hash する。
// start code が chunk 境界をまたいでも同じ値になることを固定する。
test("createNalPayloadHasher: chunk 境界をまたぐ start code でも同じ NAL 列を hash する", () => {
  const nal = (type, bytes) => Buffer.concat([Buffer.from([0, 0, 0, 1, type]), Buffer.from(bytes)]);
  const sps = nal(0x67, [1, 2, 3]);
  const pps = nal(0x68, [4, 5]);
  const idr = Buffer.concat([Buffer.from([0, 0, 1, 0x65]), Buffer.from([9, 8, 7, 6])]);
  const slice = Buffer.concat([Buffer.from([0, 0, 1, 0x41]), Buffer.from([5, 4, 3])]);
  const stream = Buffer.concat([sps, pps, idr, slice]);
  const expectedHash = createHash("sha256");
  for (const part of [idr.subarray(3), slice.subarray(3)]) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(part.length, 0);
    expectedHash.update(length);
    expectedHash.update(part);
  }
  const expected = expectedHash.digest("hex");
  for (const size of [1, 2, 3, 4, 5, 7, stream.length]) {
    const hasher = createNalPayloadHasher();
    for (let offset = 0; offset < stream.length; offset += size) {
      hasher.update(stream.subarray(offset, offset + size));
    }
    assert.equal(hasher.digest(), expected, `chunk size ${size}`);
  }
});

test("B13: キャッシュ保存先がプロジェクト外を指すと色取り込みをせず元のパスで続ける", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-unsafe-cache-"));
  const outside = await mkdtemp(join(tmpdir(), "akari-color-outside-cache-"));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });
  const input = await makeFixture(root, "untagged.mp4", "untagged");
  await mkdir(join(root, ".akari", "cache"), { recursive: true });
  await symlink(outside, join(root, ".akari", "cache", "media"));
  const edit = {
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [{ id: "u", path: "untagged.mp4" }],
    tracks: tracksFor("u"),
  };
  const ensured = [];
  const intake = await applyColorIntakeToEdit(edit, {
    projectRoot: root,
    ensure: async (...args) => {
      ensured.push(args);
      return {
        ok: true, action: "tagged", applied: true, skipped: false, input: args[0],
        originalPath: null, outputPath: join(root, ".akari", "cache", "media", "fake.tagged.mp4"),
        inputSha256: null, reason: null, classification: null, elapsedMs: 0,
      };
    },
  });
  assert.deepEqual(ensured, [], "unsafe cache must stop before ensure/probe/convert");
  assert.equal(intake.warnings.length, 1, JSON.stringify(intake.warnings));
  assert.match(intake.warnings[0], /キャッシュ保存先/u);
  assert.equal(intake.edit.sources[0].path, "untagged.mp4");
  assert.deepEqual(await readdir(outside), []);

  const direct = await ensureTaggedSidecar(input, { cacheDir: join(root, ".akari", "cache", "media") });
  assert.equal(direct.ok, false);
  assert.match(direct.reason, /キャッシュ保存先/u);
  assert.deepEqual(await readdir(outside), []);

  // 途中要素がディレクトリでない（.akari/cache が通常ファイル）場合も止める。
  const root2 = await mkdtemp(join(tmpdir(), "akari-color-cache-file-"));
  t.after(() => rm(root2, { recursive: true, force: true }));
  const input2 = await makeFixture(root2, "untagged.mp4", "untagged");
  await mkdir(join(root2, ".akari"), { recursive: true });
  await writeFile(join(root2, ".akari", "cache"), "not-a-directory");
  const direct2 = await ensureTaggedSidecar(input2, { cacheDir: join(root2, ".akari", "cache", "media") });
  assert.equal(direct2.ok, false);
  assert.match(direct2.reason, /キャッシュ保存先/u);
  await assert.rejects(stat(join(root2, ".akari", "cache", "media")), { code: "ENOTDIR" });
});

test("B15: 壊れたシンボリックリンクや通常ファイルのロックでも止まらず、警告して元のパスで続ける", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-broken-lock-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = await makeFixture(root, "untagged.mp4", "untagged");
  const cacheDir = join(root, ".akari", "cache", "media");
  const fileCacheDir = join(root, ".akari", "cache", "media-file");
  await mkdir(cacheDir, { recursive: true });
  await mkdir(fileCacheDir, { recursive: true });
  const output = taggedSidecarPathFor(input, cacheDir);
  const lockPath = `${output}.intake.lock`;
  await symlink(join(root, "missing-lock-target"), lockPath, "dir");
  const fileOutput = taggedSidecarPathFor(input, fileCacheDir);
  const fileLockPath = `${fileOutput}.intake.lock`;
  await writeFile(fileLockPath, "not-a-directory");
  const edit = {
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [{ id: "u", path: "untagged.mp4" }],
    tracks: tracksFor("u"),
  };
  const moduleUrl = new URL("../src/color-intake.mjs", import.meta.url).href;
  const script = `
    import { applyColorIntakeToEdit, ensureTaggedSidecar } from ${JSON.stringify(moduleUrl)};
    const input = ${JSON.stringify(input)};
    const root = ${JSON.stringify(root)};
    const ensureResult = await ensureTaggedSidecar(input, { cacheDir: ${JSON.stringify(cacheDir)} });
    const fileResult = await ensureTaggedSidecar(input, { cacheDir: ${JSON.stringify(fileCacheDir)} });
    const intake = await applyColorIntakeToEdit(${JSON.stringify(edit)}, {
      projectRoot: root,
      cacheDir: ${JSON.stringify(cacheDir)},
    });
    console.log(JSON.stringify({
      ok: ensureResult.ok,
      reason: ensureResult.reason,
      fileOk: fileResult.ok,
      fileReason: fileResult.reason,
      path: intake.edit.sources[0].path,
      warnings: intake.warnings,
    }));
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 15_000,
    killSignal: "SIGKILL",
  });
  assert.equal(result.error, undefined, `child did not finish in time: ${result.error?.message ?? ""}`);
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout.trim().split("\n").at(-1));
  assert.equal(parsed.ok, false);
  assert.match(parsed.reason, /ロック|lock/u);
  assert.match(parsed.reason, /シンボリック|ディレクトリ/u);
  assert.equal(parsed.fileOk, false);
  assert.match(parsed.fileReason, /ロック|lock/u);
  assert.match(parsed.fileReason, /シンボリック|ディレクトリ/u);
  assert.equal(parsed.path, "untagged.mp4");
  assert.equal(parsed.warnings.length, 1);
  assert.match(parsed.warnings[0], /ロック|lock/u);
  assert.equal((await lstat(lockPath)).isSymbolicLink(), true);
  await assert.rejects(stat(output), { code: "ENOENT" });
  await assert.rejects(stat(fileOutput), { code: "ENOENT" });
});

test("非 blocker 1: collectUsedSourceIds は item.mask と regions[].maskRef も使用 source に含める", async () => {
  const ensured = [];
  const edit = {
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [
      { id: "main", path: "main.mp4" },
      { id: "mask", path: "mask.mp4" },
      { id: "region-mask", path: "region-mask.mp4" },
      { id: "unused", path: "unused.mp4" },
    ],
    tracks: [{
      id: "v1",
      lane: "visual",
      items: [{
        id: "cut-1", at: 0, duration: 30,
        source: { kind: "media", src: "main", in: 0, out: 1 },
        mask: "mask",
        regions: [{ id: "r1", maskRef: "region-mask" }],
      }],
    }],
  };
  const result = await applyColorIntakeToEdit(edit, {
    projectRoot: "/",
    ensure: async (input) => {
      ensured.push(input);
      return {
        ok: true, action: "none", applied: false, skipped: true, input, originalPath: null,
        outputPath: input, inputSha256: null, reason: "spy", classification: null, elapsedMs: 0,
      };
    },
  });
  assert.deepEqual(result.results.map(entry => entry.id), ["main", "mask", "region-mask"]);
  assert.equal(ensured.length, 3);
});

test("B14: リンク経由のプロジェクト root でも色取り込みのキャッシュ検査が誤拒否しない", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const base = await mkdtemp(join(tmpdir(), "akari-color-link-root-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const projectRoot = join(base, "project");
  const linkedRoot = join(base, "link");
  await mkdir(join(projectRoot, "footage"), { recursive: true });
  await symlink(projectRoot, linkedRoot, "dir");
  await makeFixture(projectRoot, join("footage", "untagged.mp4"), "untagged");
  const edit = {
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [{ id: "u", path: "footage/untagged.mp4" }],
    tracks: tracksFor("u"),
  };

  // 字句 root 配下のキャッシュ（従来の既定）。
  const lexical = await applyColorIntakeToEdit(edit, { projectRoot: linkedRoot });
  assert.equal(lexical.warnings.length, 0, JSON.stringify(lexical.warnings));
  assert.equal(lexical.results[0].action, "tagged");
  assert.match(lexical.edit.sources[0].path, /^\.akari\/cache\/media\/untagged\.[0-9a-f]{12}\.tagged\.mp4$/u);

  // 実体 root 配下のキャッシュを明示しても同じ判定になる。
  const realCacheDir = join(await realpath(projectRoot), ".akari", "cache", "media");
  const real = await applyColorIntakeToEdit(edit, {
    projectRoot: linkedRoot,
    cacheDir: realCacheDir,
  });
  assert.equal(real.warnings.length, 0, JSON.stringify(real.warnings));
  assert.equal(real.results[0].action, "tagged");
  assert.match(real.edit.sources[0].path, /^\.akari\/cache\/media\/untagged\.[0-9a-f]{12}\.tagged\.mp4$/u);
  assert.ok((await stat(join(projectRoot, real.edit.sources[0].path))).isFile());
});

test("派生物やメタデータが FIFO のときは読まずに取り込みを見送り、元の素材で続ける", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 60_000,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-fifo-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = await makeFixture(root, "untagged.mp4", "untagged");
  const prores = await makeFixture(root, "prores.mov", "prores");
  const cacheDirA = join(root, ".akari", "cache", "media-a");
  const cacheDirB = join(root, ".akari", "cache", "media-b");
  const cacheDirC = join(root, ".akari", "cache", "media-c");
  await mkdir(cacheDirA, { recursive: true });
  await mkdir(cacheDirB, { recursive: true });
  await mkdir(cacheDirC, { recursive: true });
  const outputA = taggedSidecarPathFor(input, cacheDirA);
  const outputB = taggedSidecarPathFor(input, cacheDirB);
  const outputC = browserProxyPathFor(prores, cacheDirC);
  await writeFile(outputA, "existing-derivative");
  await writeFile(outputC, "existing-proxy");
  const metaFifo = `${outputA}.json`;
  const derivativeFifo = outputB;
  const proxyMetaFifo = `${outputC}.json`;
  const fifoA = spawnSync("mkfifo", [metaFifo], { encoding: "utf8" });
  if (fifoA.error || fifoA.status !== 0) {
    t.skip(`mkfifo が使えない環境です: ${fifoA.error?.message ?? fifoA.stderr}`);
    return;
  }
  const fifoB = spawnSync("mkfifo", [derivativeFifo], { encoding: "utf8" });
  assert.equal(fifoB.status, 0, fifoB.error?.message ?? fifoB.stderr);
  const fifoC = spawnSync("mkfifo", [proxyMetaFifo], { encoding: "utf8" });
  assert.equal(fifoC.status, 0, fifoC.error?.message ?? fifoC.stderr);

  const moduleUrl = new URL("../src/color-intake.mjs", import.meta.url).href;
  const script = `
    import { applyColorIntakeToEdit, ensureBrowserProxy, ensureTaggedSidecar, isColorDerivativeFresh } from ${JSON.stringify(moduleUrl)};
    const input = ${JSON.stringify(input)};
    const prores = ${JSON.stringify(prores)};
    const cacheDirA = ${JSON.stringify(cacheDirA)};
    const cacheDirB = ${JSON.stringify(cacheDirB)};
    const cacheDirC = ${JSON.stringify(cacheDirC)};
    const outputA = ${JSON.stringify(outputA)};
    const outputB = ${JSON.stringify(outputB)};
    const freshMetaFifo = isColorDerivativeFresh({ input, output: outputA });
    const freshDerivativeFifo = isColorDerivativeFresh({ input, output: outputB });
    const directMetaFifo = await ensureTaggedSidecar(input, { cacheDir: cacheDirA });
    const directDerivativeFifo = await ensureTaggedSidecar(input, { cacheDir: cacheDirB });
    const directProxyMetaFifo = await ensureBrowserProxy(prores, { cacheDir: cacheDirC });
    const intake = await applyColorIntakeToEdit({ version: 1, source: { path: "untagged.mp4" } }, {
      projectRoot: ${JSON.stringify(root)},
      cacheDir: cacheDirA,
    });
    console.log(JSON.stringify({
      freshMetaFifo,
      freshDerivativeFifo,
      metaOk: directMetaFifo.ok,
      metaReason: directMetaFifo.reason,
      derivativeOk: directDerivativeFifo.ok,
      derivativeReason: directDerivativeFifo.reason,
      proxyMetaOk: directProxyMetaFifo.ok,
      proxyMetaReason: directProxyMetaFifo.reason,
      path: intake.edit.source.path,
      warnings: intake.warnings,
    }));
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 15_000,
    killSignal: "SIGKILL",
  });
  assert.equal(result.error, undefined, `child did not finish in time: ${result.error?.message ?? ""}`);
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout.trim().split("\n").at(-1));
  assert.equal(parsed.freshMetaFifo, false);
  assert.equal(parsed.freshDerivativeFifo, false);
  assert.equal(parsed.metaOk, false);
  assert.match(parsed.metaReason, /通常ファイル|シンボリック|メタデータ/u);
  assert.equal(parsed.derivativeOk, false);
  assert.match(parsed.derivativeReason, /通常ファイル|シンボリック|派生物/u);
  assert.equal(parsed.proxyMetaOk, false);
  assert.match(parsed.proxyMetaReason, /通常ファイル|シンボリック|メタデータ/u);
  assert.equal(parsed.path, "untagged.mp4");
  assert.equal(parsed.warnings.length, 1);
  assert.match(parsed.warnings[0], /元の素材/u);
  assert.equal((await lstat(metaFifo)).isFIFO(), true);
  assert.equal((await lstat(derivativeFifo)).isFIFO(), true);
  assert.equal((await lstat(proxyMetaFifo)).isFIFO(), true);
  assert.equal(await readFile(outputA, "utf8"), "existing-derivative");
  assert.equal(await readFile(outputC, "utf8"), "existing-proxy");
});

test("シンボリックリンクの派生物・メタデータは使わず、リンク先も変更しない", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-symlink-terminal-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = await makeFixture(root, "untagged.mp4", "untagged");
  const cacheDir = join(root, ".akari", "cache", "media");
  await mkdir(cacheDir, { recursive: true });
  const output = taggedSidecarPathFor(input, cacheDir);

  // メタデータが外向きのシンボリックリンク。
  await writeFile(output, "existing-derivative");
  const outsideMeta = join(root, "outside-meta.json");
  const outsideMetaText = JSON.stringify({ cache_version: "color-intake-v1", kind: "tagged", input, output });
  await writeFile(outsideMeta, outsideMetaText);
  await symlink(outsideMeta, `${output}.json`);
  const metaResult = await ensureTaggedSidecar(input, { cacheDir });
  assert.equal(metaResult.ok, false);
  assert.match(metaResult.reason, /通常ファイル|シンボリック|メタデータ/u);
  assert.equal(await readFile(outsideMeta, "utf8"), outsideMetaText);
  assert.equal(await readFile(output, "utf8"), "existing-derivative");

  // 派生物が外向きのシンボリックリンク。
  await rm(`${output}.json`, { force: true });
  await rm(output, { force: true });
  const outsideDerivative = join(root, "outside-derivative.mp4");
  await writeFile(outsideDerivative, "keep-outside-bytes");
  await symlink(outsideDerivative, output);
  const derivativeResult = await ensureTaggedSidecar(input, { cacheDir });
  assert.equal(derivativeResult.ok, false);
  assert.match(derivativeResult.reason, /通常ファイル|シンボリック|派生物/u);
  assert.equal(await readFile(outsideDerivative, "utf8"), "keep-outside-bytes");
  assert.equal((await lstat(output)).isSymbolicLink(), true);
});

test("古い非空ロックは中身ごと消さず、取り込みを見送って元のパスで続ける", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-nonempty-lock-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = await makeFixture(root, "untagged.mp4", "untagged");
  const cacheDir = join(root, ".akari", "cache", "media");
  await mkdir(cacheDir, { recursive: true });
  const output = taggedSidecarPathFor(input, cacheDir);
  const lockPath = `${output}.intake.lock`;
  await mkdir(lockPath, { recursive: true });
  const kept = join(lockPath, "important.txt");
  await writeFile(kept, "do-not-delete");
  const past = new Date(Date.now() - 60 * 60 * 1000);
  await utimes(lockPath, past, past);

  const edit = {
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [{ id: "u", path: "untagged.mp4" }],
    tracks: tracksFor("u"),
  };
  const intake = await applyColorIntakeToEdit(edit, { projectRoot: root, cacheDir });
  assert.equal(intake.warnings.length, 1, JSON.stringify(intake.warnings));
  assert.match(intake.warnings[0], /ロック|lock/u);
  assert.match(intake.warnings[0], /元の素材/u);
  assert.equal(intake.edit.sources[0].path, "untagged.mp4");
  assert.equal(intake.results[0].ok, false);
  assert.equal((await lstat(lockPath)).isDirectory(), true);
  assert.equal(await readFile(kept, "utf8"), "do-not-delete");
  await assert.rejects(stat(output), { code: "ENOENT" });
});

test("古い空ロックは回収して取り込みを続ける", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-empty-lock-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = await makeFixture(root, "untagged.mp4", "untagged");
  const cacheDir = join(root, ".akari", "cache", "media");
  await mkdir(cacheDir, { recursive: true });
  const output = taggedSidecarPathFor(input, cacheDir);
  const lockPath = `${output}.intake.lock`;
  await mkdir(lockPath, { recursive: true });
  const past = new Date(Date.now() - 60 * 60 * 1000);
  await utimes(lockPath, past, past);

  const result = await ensureTaggedSidecar(input, { cacheDir });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.applied, true);
  assert.ok((await stat(output)).isFile());
  await assert.rejects(lstat(lockPath), { code: "ENOENT" });
});

test("別プロセスが保持する正当なロックを待って完了する", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "akari-color-wait-lock-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = await makeFixture(root, "untagged.mp4", "untagged");
  const cacheDir = join(root, ".akari", "cache", "media");
  await mkdir(cacheDir, { recursive: true });
  const output = taggedSidecarPathFor(input, cacheDir);
  const lockPath = `${output}.intake.lock`;
  await mkdir(lockPath, { recursive: true });

  const child = spawn(process.execPath, ["-e", `
    const fs = require("node:fs");
    setTimeout(() => { try { fs.rmdirSync(${JSON.stringify(lockPath)}); } catch {} }, 400);
  `], { stdio: "ignore" });
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));

  const result = await ensureTaggedSidecar(input, { cacheDir });
  const exit = await exited;

  assert.equal(exit.code, 0, `child exit: ${JSON.stringify(exit)}`);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.applied, true);
  assert.ok((await stat(output)).isFile());
});

for (const [codec, extension, pathFor] of [
  ["untagged", "mp4", taggedSidecarPathFor],
  ["prores", "mov", browserProxyPathFor],
]) {
  for (const collision of ["declared MP4", "undeclared JSON"]) {
    test(`color intake preserves a ${collision} in the ${codec} destination pair`, {
      skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
    }, async (t) => {
      const root = await realpath(await mkdtemp(join(tmpdir(), "akari-color-owned-target-")));
      t.after(() => rm(root, { recursive: true, force: true }));
      const input = await makeFixture(root, `source.${extension}`, codec);
      const cacheDir = join(root, ".akari", "cache", "media");
      const footage = join(root, "footage");
      await mkdir(footage);
      await mkdir(join(root, ".akari", "cache"), { recursive: true });
      await symlink(footage, cacheDir, "dir");
      const output = pathFor(input, cacheDir);
      const realOutput = pathFor(input, footage);
      const isMedia = collision === "declared MP4";
      const occupied = isMedia ? realOutput : `${realOutput}.json`;
      if (isMedia) {
        await makeFixture(footage, basename(realOutput), "tagged");
      } else {
        await writeFile(occupied, '{"keyframes":[]}\n');
      }
      const before = sha256File(occupied);
      const edit = {
        sources: [{ id: "source", path: `source.${extension}` },
          ...(isMedia ? [{ id: "original", path: `footage/${basename(realOutput)}` }] : [])],
      };
      const first = await applyColorIntakeToEdit(edit, { projectRoot: root });
      assert.deepEqual(first.warnings, []);
      assert.equal(sha256File(occupied), before);
      assert.notEqual(first.results[0].outputPath, output);
      assert.match(first.results[0].outputPath, /\.v2\.mp4$/u);
      const marker = JSON.parse(await readFile(`${first.results[0].outputPath}.json`, "utf8"));
      assert.equal(marker.input, input);
      const second = await applyColorIntakeToEdit(edit, { projectRoot: root });
      assert.deepEqual(second.edit, first.edit);
      assert.equal(second.results[0].reason, "cached");
    });
  }
}

test("color intake protects a previously owned derivative once it is declared as input", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
}, async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "akari-color-declared-owned-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = await makeFixture(root, "source.mp4", "untagged");
  const first = await ensureTaggedSidecar(input, { projectRoot: root });
  assert.equal(first.applied, true, first.reason);
  await symlink(first.outputPath, join(root, "declared.mp4"));
  const markerPath = `${first.outputPath}.json`;
  const original = await readFile(first.outputPath);
  const marker = await readFile(markerPath);

  const edit = {
    sources: [{ id: "source", path: "source.mp4" }, { id: "declared", path: "declared.mp4" }],
    tracks: tracksFor("source", "declared"),
  };
  const result = await applyColorIntakeToEdit(edit, { projectRoot: root, force: true });
  assert.deepEqual(result.warnings, []);
  assert.match(result.results[0].outputPath, /\.v2\.mp4$/u);
  assert.deepEqual(await readFile(first.outputPath), original);
  assert.deepEqual(await readFile(markerPath), marker);
  assert.equal(result.edit.sources[1].path, "declared.mp4");
});
