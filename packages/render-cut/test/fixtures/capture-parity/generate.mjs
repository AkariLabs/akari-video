import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export async function generateCaptureFixture(projectRoot, { ffmpeg = "ffmpeg" } = {}) {
  const root = resolve(projectRoot);
  const media = join(root, "media");
  await mkdir(join(root, ".akari"), { recursive: true });
  await mkdir(media, { recursive: true });
  await writeFile(join(root, ".akari", "lint.json"), '{"version":1,"verdict":"pass"}\n', "utf8");
  run(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
    "-f", "lavfi", "-i", "color=c=0xc62828:s=320x180:r=10:d=4",
    "-f", "lavfi", "-i", "color=c=0x1565c0:s=320x180:r=10:d=4",
    "-f", "lavfi", "-i", "color=c=0x2e7d32:s=320x180:r=10:d=4",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=12",
    "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
    "-map", "[v]", "-map", "3:a:0", "-c:v", "libx264", "-pix_fmt", "yuv420p",
    "-g", "10", "-bf", "0", "-c:a", "aac", "-shortest", join(media, "source.mp4"),
  ]);
  run(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
    "-f", "lavfi", "-i", "color=c=0xffc107:s=96x54:r=10:d=12",
    "-vf", "drawbox=x=8:y=8:w=80:h=38:color=0x212121:t=5",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "10", "-bf", "0",
    join(media, "layer.mp4"),
  ]);
}

export async function generateFrozenCutFixture(projectRoot, {
  extension = "mov", encoder = "libx264", audio = "aac", partialColorTags = false,
} = {}) {
  const topPath = `assets/top.${extension}`;
  await mkdir(join(projectRoot, "assets"), { recursive: true });
  const bt709 = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"];
  const topColor = partialColorTags ? ["-x264-params", "colorprim=bt709"] : bt709;
  for (const [file, videoCodec, audioCodec, duration, color] of [
    ["assets/base.mp4", "libx264", "aac", 2, bt709],
    [topPath, encoder, audio, 1, topColor],
  ]) {
    run("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
      "-f", "lavfi", "-i", `testsrc2=s=160x90:r=30:d=${duration}`,
      "-f", "lavfi", "-i", `sine=duration=${duration}`,
      "-c:v", videoCodec, "-c:a", audioCodec, "-pix_fmt", "yuv420p", ...color,
      ...(videoCodec === "libx265" ? ["-tag:v", "hvc1", "-x265-params", "log-level=error:pools=1:frame-threads=1"] : []),
      join(projectRoot, file),
    ]);
  }
  const edit = {
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [{ id: "base", path: "assets/base.mp4" }, { id: "top", path: topPath }],
    tracks: [{
      id: "v1", lane: "visual", items: [{
        id: "base-cut", at: 0, duration: 60,
        source: { kind: "media", src: "base", in: 0, out: 1.5, freeze: { at_sec: 0.5, duration_sec: 0.5 } },
      }],
    }, {
      id: "v2", lane: "visual", items: [{
        id: "top-layer", at: 30, duration: 15,
        source: { kind: "media", src: "top", in: 0, out: 0.5 },
      }],
    }],
  };
  await writeFile(join(projectRoot, "edit.json"), JSON.stringify(edit));
  return edit;
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 60_000 });
  if (result.error || result.status !== 0) {
    throw result.error ?? new Error(result.stderr || `${command} exited ${result.status}`);
  }
}
