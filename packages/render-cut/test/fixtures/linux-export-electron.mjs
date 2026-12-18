import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { appendFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { parseElectronArguments } from "../../../osr-export/src/electron-main.mjs";
import { resolveMemoryBudget } from "../../../osr-export/src/memory.mjs";

Object.defineProperty(process, "platform", { value: "linux" });
Object.defineProperty(process, "geteuid", { value: () => 1000 });
const realSpawn = childProcess.spawn;
childProcess.spawn = (command, args, options) => {
  if (command !== process.env.AKARI_OSR_ELECTRON) return realSpawn(command, args, options);
  const mainIndex = args.indexOf("--akari-main");
  const gpu = mainIndex !== -1 && args[mainIndex + 1] === "packages/gpu-export/src/electron-main.mjs";
  appendFileSync(process.env.AKARI_TEST_ELECTRON_CALLS, JSON.stringify({ gpu, args }) + "\n");
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  setImmediate(() => {
    if (gpu) {
      child.emit("close", null, "SIGSEGV");
      return;
    }
    try {
      const { out, width, height, fps, frames, soft } = parseElectronArguments(args);
      childProcess.execFileSync(process.env.FFMPEG, [
        "-v", "error", "-f", "lavfi", "-i", `testsrc2=size=${width}x${height}:rate=${fps}`,
        "-frames:v", String(frames), "-c:v", "libx264", "-pix_fmt", "yuv420p", out,
      ]);
      const memory = resolveMemoryBudget({ soft, width, height, env: {} });
      writeFileSync(join(dirname(out), "run.json"), JSON.stringify({
        status: "completed", memory,
      }));
      child.emit("close", 0, null);
    } catch (error) {
      child.emit("error", error);
    }
  });
  return child;
};
syncBuiltinESMExports();
