import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";

import { applyColorIntakeToEdit, ensureColorIntake, probeVideoColor } from "../src/color-intake.mjs";

const hevc = {
  codec_name: "hevc", pix_fmt: "yuv420p10le", width: 96, height: 64, duration: 1, nb_frames: "10",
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

for (const [platform, mode, video, convert] of [
  ["linux", "auto", hevc, true],
  ["linux", "auto", { ...hevc, codec_name: "prores", pix_fmt: "yuv444p10le" }, true],
  ["linux", "auto", { ...hevc, codec_name: "dnxhd", pix_fmt: "yuv422p10le" }, true],
  ["linux", "auto", { ...hevc, codec_name: "h264" }, true],
  ["linux", "auto", h264, false],
  ["linux", "always", h264, true],
  ["linux", "never", hevc, false],
  ["darwin", "always", hevc, false],
  ["win32", "always", hevc, false],
]) {
  test(`export intake ${platform}/${mode}/${video.codec_name}/${video.pix_fmt}`, async t => {
    const { input, ...options } = fixture(t);
    const commands = [];
    const probedOutputs = [];
    const result = await ensureColorIntake(input, {
      ...linux, ...options, platform, env: { AKARI_EXPORT_INTERMEDIATE: mode },
      probeVideo: file => {
        if (file === input) return video;
        assert.equal(readFileSync(file, "utf8"), "derivative");
        probedOutputs.push(h264);
        return h264;
      },
      runFfmpegImpl: args => {
        commands.push(args);
        writeFileSync(args.at(-1), "derivative");
      },
    });
    assert.equal(result.ok, true, result.reason);
    assert.equal(result.action, convert ? "intermediate" : "none");
    assert.equal(commands.length, Number(convert));
    assert.equal(probedOutputs.length, Number(convert));
    if (convert) {
      const [args] = commands;
      assert.equal(args[args.indexOf("-c:v") + 1], "libx264");
      assert.equal(args[args.indexOf("-pix_fmt") + 1], "yuv420p");
      assert.match(result.outputPath, /\.export-intermediate\.mp4$/u);
      assert.equal(readFileSync(result.outputPath, "utf8"), "derivative");
    } else {
      assert.equal(result.outputPath, input);
    }
  });
}

test("export intake preserves timing, rotation and color options, and reuses bytes and settings", async t => {
  const { input, ...options } = fixture(t);
  const commands = [];
  const run = (source = hevc) => ensureColorIntake(input, {
    ...linux, ...options,
    probeVideo: file => file === input ? source : { ...h264, color_range: source.color_range },
    runFfmpegImpl: args => {
      commands.push(args);
      writeFileSync(args.at(-1), "derivative");
    },
  });
  const first = await run();
  assert.equal(first.ok, true, first.reason);
  assert.equal(first.action, "intermediate");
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
  assert.equal(cached.ok, true, cached.reason);
  assert.deepEqual(cached.conversion, first.conversion);
  assert.equal(cached.reason, "cached");
  assert.equal(commands.length, 1);
  assert.equal(readFileSync(input, "utf8"), "original");
  const differentSettings = await run({ ...hevc, color_range: "tv" });
  assert.equal(differentSettings.ok, true, differentSettings.reason);
  assert.equal(differentSettings.action, "intermediate");
  assert.notEqual(differentSettings.outputPath, first.outputPath);
  writeFileSync(input, "modified");
  const differentInput = await run();
  assert.equal(differentInput.ok, true, differentInput.reason);
  assert.notEqual(differentInput.outputPath, first.outputPath);
  assert.equal(commands.length, 3);
});

const hasMediaTools = ["ffmpeg", "ffprobe"].every(command =>
  spawnSync(command, ["-version"], { stdio: "ignore", timeout: 10_000 }).status === 0
);
const mediaOnly = { skip: !hasMediaTools && "ffmpeg/ffprobe are required" };

function command(program, args) {
  const result = spawnSync(program, args, { encoding: "utf8", timeout: 30_000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return result.stdout;
}

function inspect(file) {
  return JSON.parse(command("ffprobe", ["-v", "error", "-show_streams", "-show_packets", "-of", "json", file]));
}

for (const [name, inputDuration, outputDuration, inputContainer, outputContainer, outputFrames] of [
  ["30 fps phone recording with a 3.333 ms difference", "8.931667", "8.935", "8.931667", "8.935", "269"],
  ["one frame of duration and count difference", "9", "9.033333", "9", "9.034", "271"],
  ["no source stream duration and differing container durations", undefined, "9", "9.100", "9.004", "270"],
]) {
  test(`export intermediate accepts ${name}`, async t => {
    const { input, ...options } = fixture(t);
    let encodes = 0;
    const run = () => ensureColorIntake(input, {
      ...linux, ...options,
      probeVideo: (file, probeOptions) => probeVideoColor(file, {
        ...probeOptions,
        spawnImpl: () => {
          const original = file === input;
          return { status: 0, stdout: JSON.stringify({
            streams: [
              { ...(original ? hevc : h264), codec_type: "video",
                duration: original ? inputDuration : outputDuration, nb_frames: original ? "270" : outputFrames,
                avg_frame_rate: "30/1", r_frame_rate: "30/1", time_base: "1/30000" },
              { codec_name: "aac", codec_type: "audio" },
            ],
            format: { duration: original ? inputContainer : outputContainer },
          }) };
        },
      }),
      runFfmpegImpl: args => { encodes += 1; writeFileSync(args.at(-1), "derivative"); },
    });
    const first = await run();
    assert.equal(first.ok, true, first.reason);
    const cached = await run();
    assert.equal(cached.reason, "cached");
    assert.equal(cached.outputPath, first.outputPath);
    assert.equal(encodes, 1);
  });
}

test("real HEVC with an irregular final frame interval and longer AAC passes export intake", mediaOnly, async t => {
  const encoders = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8", timeout: 10_000 });
  if (!/\blibx265\b/u.test(encoders.stdout ?? "")) return t.skip("ffmpeg has no libx265 HEVC encoder");
  const { input, ...options } = fixture(t);
  command("ffmpeg", [
    "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=30:d=0.6",
    "-f", "lavfi", "-i", "sine=frequency=400:duration=0.609",
    "-map", "0:v", "-map", "1:a",
    "-vf", "select=not(eq(n\\,3)+eq(n\\,15)+eq(n\\,16))", "-fps_mode:v", "vfr",
    "-c:v", "libx265", "-x265-params", "log-level=error:pools=1:frame-threads=1",
    "-pix_fmt", "yuv420p", "-tag:v", "hvc1", "-c:a", "aac", input,
  ]);
  const before = inspect(input);
  const [video, audio] = before.streams;
  const videoPts = probe => probe.packets.filter(packet => packet.stream_index === 0)
    .map(packet => Number(packet.pts_time)).sort((a, b) => a - b);
  assert.ok(videoPts(before).at(-1) - videoPts(before).at(-2) > 2 / 30);
  assert.ok(audio.duration - video.duration > 0 && audio.duration - video.duration < 0.1);
  const result = await ensureColorIntake(input, { ...linux, ...options });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.action, "intermediate");
  assert.equal(result.conversion.audio, "copy");
  const after = inspect(result.outputPath);
  assert.equal(after.streams[0].codec_name, "h264");
  assert.equal(after.streams[1].codec_name, "aac");
  assert.deepEqual(videoPts(after), videoPts(before));
  assert.equal(after.streams[1].duration, audio.duration);
  const cached = await ensureColorIntake(input, { ...linux, ...options });
  assert.equal(cached.reason, "cached");
  assert.equal(cached.outputPath, result.outputPath);
});

test("real HEVC conversion preserves VFR PTS, rotation, HDR color tags and two AAC tracks", mediaOnly, async t => {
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
    "-c:v", "libx265", "-preset", "ultrafast",
    "-x265-params", "log-level=error:pools=1:frame-threads=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc",
    "-pix_fmt", "yuv420p10le", "-tag:v", "hvc1", "-colorspace", "bt2020nc",
    "-color_primaries", "bt2020", "-color_trc", "smpte2084", "-color_range", "pc", "-c:a", "aac",
    base,
  ]);
  command("ffmpeg", ["-v", "error", "-y", "-display_rotation:v:0", "90", "-i", base, "-map", "0", "-c", "copy", input]);
  const original = readFileSync(input);
  const before = inspect(input);
  assert.equal(before.streams[0].color_space, "bt2020nc");
  assert.equal(before.streams[0].color_primaries, "bt2020");
  assert.equal(before.streams[0].color_transfer, "smpte2084");
  assert.equal(before.streams[0].color_range, "pc");
  const result = await ensureColorIntake(input, { ...linux, ...options });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.action, "intermediate");
  assert.equal(result.conversion.audio, "copy");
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
  assert.deepEqual(cached.conversion, result.conversion);
});

test("an invalid cached intermediate is regenerated after probing", async t => {
  const { input, ...options } = fixture(t);
  let encodes = 0;
  let corrupted;
  let cacheProbes = 0;
  const run = () => ensureColorIntake(input, {
    ...linux, ...options,
    probeVideo: file => {
      if (file === input) return hevc;
      if (file === corrupted) {
        cacheProbes += 1;
        return { ...h264, width: 80 };
      }
      return h264;
    },
    runFfmpegImpl: args => { encodes += 1; writeFileSync(args.at(-1), "valid"); },
  });
  const first = await run();
  assert.equal(first.ok, true, first.reason);
  corrupted = first.outputPath;
  const repaired = await run();
  assert.equal(repaired.ok, true, repaired.reason);
  assert.equal(repaired.applied, true);
  assert.equal(repaired.outputPath, first.outputPath);
  assert.equal(encodes, 2);
  assert.ok(cacheProbes > 0);
  assert.equal(readFileSync(repaired.outputPath, "utf8"), "valid");
});

test("Linux export never transcodes a source used only in an audio lane", async t => {
  const { input, projectRoot } = fixture(t);
  const edit = {
    version: 2,
    sources: [{ id: "audio", path: input }],
    tracks: [{ lane: "audio", items: [{ source: { kind: "media", src: "audio" } }] }],
  };
  let probes = 0;
  const result = await applyColorIntakeToEdit(edit, {
    ...linux, projectRoot,
    ensure: async () => { probes += 1; return { ok: true, action: "none" }; },
  });
  assert.equal(probes, 0);
  assert.deepEqual(result.edit, edit);
});

test("real RGB H.264 becomes full-range BT.709 matrix YUV with source primaries and transfer", mediaOnly, async t => {
  const { input, ...options } = fixture(t);
  command("ffmpeg", [
    "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=96x64:r=10:d=0.4",
    "-c:v", "libx264rgb", "-pix_fmt", "bgr24", "-x264-params", "colorprim=bt2020:transfer=smpte2084", input,
  ]);
  const source = inspect(input).streams[0];
  assert.equal(source.pix_fmt, "gbrp");
  assert.equal(source.color_primaries, "bt2020");
  assert.equal(source.color_transfer, "smpte2084");
  const result = await ensureColorIntake(input, { ...linux, ...options });
  assert.equal(result.ok, true, result.reason);
  const video = inspect(result.outputPath).streams[0];
  assert.equal(video.codec_name, "h264");
  assert.match(video.pix_fmt, /^yuvj?420p$/u);
  assert.equal(video.color_space, "bt709");
  assert.equal(video.color_range, "pc");
  assert.equal(video.color_primaries, source.color_primaries);
  assert.equal(video.color_transfer, source.color_transfer);
});

test("real odd-sized H.264 fails before encoding with dimensions and a remedy", mediaOnly, async t => {
  const { input, ...options } = fixture(t);
  command("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=97x65:r=10:d=0.4",
    "-c:v", "libx264", "-pix_fmt", "yuv444p", input]);
  let encodes = 0;
  const result = await ensureColorIntake(input, { ...linux, ...options, runFfmpegImpl: () => { encodes += 1; } });
  assert.equal(result.ok, false);
  assert.equal(result.failure, "oddDimensions");
  assert.match(result.reason, /97.*65/u);
  assert.equal(encodes, 0);
});

test("injected odd dimensions are rejected before encoding", async t => {
  const { input, ...options } = fixture(t);
  const result = await ensureColorIntake(input, {
    ...linux, ...options,
    probeVideo: () => ({ ...hevc, width: 97, height: 65 }),
    runFfmpegImpl: () => assert.fail("odd dimensions reached the encoder"),
  });
  assert.equal(result.ok, false);
  assert.equal(result.failure, "oddDimensions");
  assert.match(result.reason, /97.*65.*even/u);
});

test("counts source frames at generation when the container has no frame count", async t => {
  const { input, ...options } = fixture(t);
  let counts = 0;
  const result = await ensureColorIntake(input, {
    ...linux, ...options,
    probeVideo: (file, { countFrames }) => {
      if (file !== input) return { ...h264, nb_frames: "8" };
      if (countFrames) counts += 1;
      return { ...hevc, nb_frames: "N/A", ...(countFrames ? { nb_read_frames: "10" } : {}) };
    },
    runFfmpegImpl: args => writeFileSync(args.at(-1), "derivative"),
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /nb_frames.*expected 10, got 8, tolerance 1/u);
  assert.equal(counts, 1);
});

test("cache retains the applied ALAC fallback and rotation remux settings", async t => {
  const { input, ...options } = fixture(t);
  const source = { ...hevc, tags: { rotate: "90" }, audioStreams: 1 };
  const commands = [];
  const rotated = { ...h264, tags: { rotate: "90" }, audioStreams: 1 };
  const run = () => ensureColorIntake(input, {
    ...linux, ...options,
    probeVideo: file => file === input ? source : basename(file) === "intermediate.mp4"
      ? { ...h264, audioStreams: 1 } : rotated,
    runFfmpegImpl: args => {
      commands.push(args);
      if (args[args.indexOf("-c:a") + 1] === "copy" && args.includes("-c:a")) {
        throw new Error("Could not find tag for codec pcm_s16le in stream #1, codec not currently supported in container");
      }
      writeFileSync(args.at(-1), "derivative");
    },
  });
  const converted = await run();
  assert.equal(converted.ok, true, converted.reason);
  assert.equal(converted.conversion.audio, "alac");
  assert.deepEqual(converted.conversion.outputArgs.slice(-2), ["-c:a", "alac"]);
  assert.deepEqual(converted.conversion.rotationRemuxArgs.slice(0, 3), ["-copyts", "-display_rotation:v:0", "90"]);
  const cached = await run();
  assert.equal(cached.ok, true, cached.reason);
  assert.equal(cached.reason, "cached");
  assert.deepEqual(cached.conversion, converted.conversion);
  assert.equal(commands.length, 3);
});

for (const [field, invalid] of [
  ["duration", 0.75], ["nb_frames", "12"], ["color_space", "bt709"],
  ["color_primaries", "bt709"], ["color_transfer", "bt709"], ["color_range", "tv"],
]) {
  test(`rejects an export intermediate with mismatched ${field}`, async t => {
    const { input, ...options } = fixture(t);
    const timing = { duration: 1, nb_frames: "10", time_base: "1/1000", avg_frame_rate: "10/1", r_frame_rate: "10/1" };
    const result = await ensureColorIntake(input, {
      ...linux, ...options,
      probeVideo: file => file === input ? { ...hevc, ...timing } : { ...h264, ...timing, [field]: invalid },
      runFfmpegImpl: args => writeFileSync(args.at(-1), "derivative"),
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, new RegExp(field, "u"));
    if (field === "duration") assert.match(result.reason, /expected 1, got 0\.75, tolerance 0\.10\d+ s/u);
    if (field === "nb_frames") assert.match(result.reason, /expected 10, got 12, tolerance 1/u);
    assert.equal(readFileSync(input, "utf8"), "original");
  });
}
