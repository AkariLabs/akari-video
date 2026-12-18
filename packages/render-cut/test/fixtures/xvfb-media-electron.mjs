import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";

import { startStaticServer } from "../../../osr-export/src/static-server.mjs";

const args = process.argv.slice(2);

if (args[0] === "-a") {
  const [, executable, ...electronArgs] = args;
  const child = spawnSync(executable, electronArgs, { stdio: "inherit", timeout: 5_000 });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} else if (args.includes("--ozone-platform=headless")) {
  console.error("Missing X server or $DISPLAY");
  process.exitCode = 1;
} else {
  const projectRoot = args[args.indexOf("--render") + 1];
  const out = args[args.indexOf("--out") + 1];
  const server = await startStaticServer({ projectRoot, pageHtml: "", overlaySheetHtml: "" });
  try {
    const res = await fetch(new URL("media/assets/broll/intro/clip.mp4", server.url), {
      headers: { Range: "bytes=0-7" }, signal: AbortSignal.timeout(3_000),
    });
    await writeFile(out, JSON.stringify({
      ppid: process.ppid,
      referencePid: process.env.AKARI_RENDER_MEDIA_REFERENCES_PID ?? null,
      status: res.status,
      contentRange: res.headers.get("Content-Range"),
      bytes: [...new Uint8Array(await res.arrayBuffer())],
    }));
  } finally {
    await server.close();
  }
}
