import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { launchElectronExport } from "../../src/runner.mjs";

const fixture = fileURLToPath(import.meta.url);
const [role, first, second] = process.argv.slice(2);

function start(role, ...args) {
  return spawn(process.execPath, [fixture, role, ...args], { stdio: ["ignore", "inherit", "inherit"] });
}

if (role === "runner") {
  const out = first;
  await launchElectronExport({ tier: 2, executable: process.execPath }, {
    projectRoot: dirname(out), out, fps: 30, width: 640, height: 360, duration: 1, frames: 30,
    onStdout: (chunk) => process.stdout.write(chunk),
  }, {
    platform: "linux", env: {}, getEffectiveUid: () => 1000,
    temporaryDirectory: () => dirname(out), exitGraceMs: Number(second),
    findXvfbRun: async () => "/usr/bin/xvfb-run",
    spawnImpl: (command, _args, options) => command === process.execPath
      ? spawn(process.execPath, ["-e", "console.error('Missing X server or $DISPLAY'); process.exitCode = 1"], options)
      : spawn(process.execPath, [fixture, "xvfb-run"], options),
  });
} else {
  // Bound the test processes' lifetimes even if the runner or test is interrupted.
  setTimeout(() => process.exit(1), 8_000);
  if (role === "xvfb-run") {
    const display = start("idle");
    start("electron", String(process.pid), String(display.pid));
  } else if (role === "electron") {
    const chromium = start("idle");
    process.stdout.write(`TREE ${first} ${second} ${process.pid} ${chromium.pid}\nPROGRESS exit code=0\n`);
  }
}
