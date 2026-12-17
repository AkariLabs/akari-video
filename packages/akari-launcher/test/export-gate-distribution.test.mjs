import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access, cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const REAL_REPO_ROOT = resolve(import.meta.dirname, "../../..");
const LAUNCHER_ROOT = join(REAL_REPO_ROOT, "packages", "akari-launcher");
const PREPACK = join(LAUNCHER_ROOT, "scripts", "prepack.mjs");
const FIXTURE_PROJECT = join(REAL_REPO_ROOT, "packages", "render-cut", "test", "fixtures", "part-bake", "project");

// 配布版（prepack の vendor）でも、画面モードに応じた予告と GPU の部品診断を返す。
test("the vendored edit-lint diagnoses GPU bake candidates and respects Linux display mode", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "akari-export-gate-distribution-"));
  try {
    // npm tarball と同じ形: <package>/src は launcher 自身のソース、<package>/vendor は prepack。
    // asset-resolver は vendor から <package>/src へフォールバックするので両方を置く。
    const packageRoot = join(temporary, "package");
    await mkdir(packageRoot, { recursive: true });
    for (const entry of ["bin", "src", "package.json", "README.md"]) {
      await cp(join(LAUNCHER_ROOT, entry), join(packageRoot, entry), { recursive: true });
    }
    const prepacked = run(process.execPath, [
      PREPACK,
      "--vendor-root",
      join(packageRoot, "vendor"),
    ], REAL_REPO_ROOT);
    assert.equal(prepacked.status, 0, prepacked.stderr || prepacked.stdout);
    await assert.rejects(access(join(packageRoot, "vendor", "packages", "gpu-export", "src", "runner.mjs")), {
      code: "ENOENT",
    });

    const project = join(temporary, "project");
    await cp(FIXTURE_PROJECT, project, { recursive: true });
    const args = [
      "--import", 'data:text/javascript,Object.defineProperty(process,"platform",{value:"linux"})',
      join(packageRoot, "vendor", "packages", "edit-lint", "bin", "edit-lint.mjs"),
      project,
      "--json",
      "--no-reports",
    ];
    for (const [display, mode, engine] of [
      [":1", undefined, "gpu"],
      [undefined, undefined, "osr"],
      [":1", "headless", "osr"],
      [undefined, "none", "gpu"],
    ]) {
      const lint = run(process.execPath, args, temporary, {
        AKARI_LANG: "ja", AKARI_GPU_PART_BAKE: "1",
        DISPLAY: display, WAYLAND_DISPLAY: undefined, AKARI_EXPORT_LINUX_DISPLAY: mode,
      });
      assert.equal(lint.status, 0, lint.stderr || lint.stdout);
      const result = JSON.parse(lint.stdout);
      assert.deepEqual(result.skipped.filter((entry) => entry.check === "export-gate"), []);
      assert.equal(result.exportGate.engine, engine, JSON.stringify({ display, mode }));
      assert.deepEqual(result.exportGate.bake.candidates, ["backface"]);
      assert.deepEqual(result.exportGate.entries.map((entry) => entry.id), ["backface"]);
      if (engine === "gpu") {
        assert.equal(result.exportGate.line, "engine: gpu（ベイク 1 件: backface）");
      } else {
        assert.equal(result.exportGate.engineReason, "linux-headless");
        assert.equal(result.exportGate.line, "engine: osr（理由: linux-headless）");
      }
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

function run(executable, argumentsList, cwd, env = {}) {
  return spawnSync(executable, argumentsList, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", ...env },
  });
}
