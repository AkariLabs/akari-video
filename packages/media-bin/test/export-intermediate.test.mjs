import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ensureColorIntake } from "../src/color-intake.mjs";

const hevc = {
  codec_name: "hevc", pix_fmt: "yuv420p10le", width: 96, height: 64, duration: 1,
  color_space: "bt2020nc", color_primaries: "bt2020", color_transfer: "smpte2084", color_range: "pc",
};
const h264 = { ...hevc, codec_name: "h264", pix_fmt: "yuvj420p" };
const linux = { platform: "linux", env: {}, proxyPolicy: "never", exportIntermediate: true };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "akari-export-intake-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const input = join(root, "source.mov");
  writeFileSync(input, "original");
  return { input, projectRoot: root, ffmpeg: "ffmpeg", ffprobe: "ffprobe" };
}

test("export intake selects video by the Linux decoder policy and allows Linux overrides", async t => {
  const { input, ...options } = fixture(t);
  for (const [platform, mode, video, expected] of [
    ["linux", "auto", hevc, "intermediate"],
    ["linux", "auto", { ...hevc, codec_name: "prores", pix_fmt: "yuv444p10le" }, "intermediate"],
    ["linux", "auto", { ...hevc, codec_name: "dnxhd", pix_fmt: "yuv422p10le" }, "intermediate"],
    ["linux", "auto", { ...hevc, codec_name: "h264" }, "intermediate"],
    ["linux", "auto", h264, "none"],
    ["linux", "always", h264, "intermediate"],
    ["linux", "never", hevc, "none"],
    ["darwin", "always", hevc, "none"],
    ["win32", "auto", hevc, "none"],
  ]) {
    const result = await ensureColorIntake(input, {
      ...linux, ...options, platform, env: { AKARI_EXPORT_INTERMEDIATE: mode },
      probeVideo: file => file === input ? video : h264,
      runFfmpegImpl: args => writeFileSync(args.at(-1), "derivative"),
    });
    assert.equal(result.action, expected, `${platform}/${mode}/${video.codec_name}/${video.pix_fmt}: ${result.reason}`);
  }
});

test("export intake preserves timing, rotation and color options, and reuses bytes and settings", async t => {
  const { input, ...options } = fixture(t);
  const commands = [];
  const run = (source = hevc) => ensureColorIntake(input, {
    ...linux, ...options,
    probeVideo: file => file === input ? source : h264,
    runFfmpegImpl: args => {
      commands.push(args);
      writeFileSync(args.at(-1), "derivative");
    },
  });
  const first = await run();
  assert.equal(first.action, "intermediate", first.reason);
  const args = commands[0];
  for (const [flag, value] of [
    ["-c:v", "libx264"], ["-crf", "12"], ["-pix_fmt", "yuv420p"], ["-fps_mode:v", "passthrough"],
    ["-enc_time_base:v", "demux"], ["-colorspace", "bt2020nc"], ["-color_primaries", "bt2020"],
    ["-color_trc", "smpte2084"], ["-color_range", "pc"], ["-c:a", "copy"],
  ]) {
    assert.equal(args[args.indexOf(flag) + 1], value, flag);
  }
  assert.ok(args.indexOf("-noautorotate") >= 0 && args.indexOf("-noautorotate") < args.indexOf("-i"));
  assert.ok(args.includes("0:a?"));
  assert.equal(args.includes("-r"), false);
  assert.equal(args.includes("-s"), false);
  assert.deepEqual(first.conversion.pixelFormatChanges, ["bit-depth"]);
  const cached = await run();
  assert.equal(cached.outputPath, first.outputPath);
  assert.equal(cached.reason, "cached");
  assert.equal(commands.length, 1);
  assert.equal(readFileSync(input, "utf8"), "original");
  const differentSettings = await run({ ...hevc, color_range: "tv" });
  assert.equal(differentSettings.action, "intermediate");
  assert.notEqual(differentSettings.outputPath, first.outputPath);
  writeFileSync(input, "modified");
  const differentInput = await run();
  assert.notEqual(differentInput.outputPath, first.outputPath);
  assert.equal(commands.length, 3);
});

function command(program, args) {
  const result = spawnSync(program, args, { encoding: "utf8", timeout: 30_000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return result.stdout;
}

function inspect(file) {
  return JSON.parse(command("ffprobe", ["-v", "error", "-show_streams", "-show_packets", "-of", "json", file]));
}

test("real HEVC conversion preserves VFR PTS, rotation, HDR color tags and two AAC tracks", async t => {
  const encoders = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8", timeout: 10_000 });
  if (!/\blibx265\b/u.test(encoders.stdout ?? "")) return t.skip("ffmpeg has no libx265 HEVC encoder");
  const { input, ...options } = fixture(t);
  const base = join(options.projectRoot, "unrotated.mp4");
  command("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=10:d=1",
    "-f", "lavfi", "-i", "sine=frequency=400:duration=1",
    "-itsoffset", "0.125", "-f", "lavfi", "-i", "sine=frequency=800:duration=0.75",
    "-map", "0:v", "-map", "1:a", "-map", "2:a",
    "-vf", "select=not(eq(n\\,2)+eq(n\\,5))", "-fps_mode:v", "vfr",
    "-c:v", "libx265", "-preset", "ultrafast", "-x265-params", "log-level=error:pools=1:frame-threads=1",
    "-pix_fmt", "yuv420p10le", "-tag:v", "hvc1", "-colorspace", "bt2020nc",
    "-color_primaries", "bt2020", "-color_trc", "smpte2084", "-color_range", "pc", "-c:a", "aac",
    base,
  ]);
  command("ffmpeg", ["-v", "error", "-y", "-display_rotation:v:0", "90", "-i", base, "-map", "0", "-c", "copy", input]);
  const original = readFileSync(input);
  const before = inspect(input);
  const result = await ensureColorIntake(input, { ...linux, ...options });
  assert.equal(result.action, "intermediate", result.reason);
  const after = inspect(result.outputPath);
  const fields = ["width", "height", "color_space", "color_primaries", "color_transfer", "color_range"];
  for (const key of fields) assert.equal(after.streams[0][key], before.streams[0][key], key);
  assert.equal(after.streams[0].codec_name, "h264");
  assert.match(after.streams[0].pix_fmt, /^yuvj?420p$/u);
  assert.equal(before.streams[0].side_data_list[0].rotation, 90);
  assert.equal(after.streams[0].side_data_list[0].rotation, 90);
  const times = (probe, index) => probe.packets.filter(p => p.stream_index === index).map(p => p.pts_time).sort();
  assert.deepEqual(times(before, 0), ["0.000000", "0.100000", "0.300000", "0.400000", "0.600000", "0.700000", "0.800000", "0.900000"]);
  assert.deepEqual(times(after, 0), times(before, 0));
  assert.equal(after.streams[0].duration, before.streams[0].duration);
  assert.equal(after.streams.length, 3);
  for (const index of [1, 2]) {
    assert.equal(after.streams[index].codec_name, "aac");
    assert.deepEqual(times(after, index), times(before, index));
  }
  assert.deepEqual(readFileSync(input), original);
  const cached = await ensureColorIntake(input, { ...linux, ...options });
  assert.equal(cached.reason, "cached");
  assert.equal(cached.outputPath, result.outputPath);
});
