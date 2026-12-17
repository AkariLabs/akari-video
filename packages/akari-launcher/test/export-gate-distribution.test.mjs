import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const REAL_REPO_ROOT = resolve(import.meta.dirname, "../../..");
const LAUNCHER_ROOT = join(REAL_REPO_ROOT, "packages", "akari-launcher");
const PREPACK = join(LAUNCHER_ROOT, "scripts", "prepack.mjs");
const FIXTURE_PROJECT = join(REAL_REPO_ROOT, "packages", "render-cut", "test", "fixtures", "part-bake", "project");

// 配布版（prepack の vendor）の edit-lint でも、書き出しの予告が skipped にならず
// `engine: gpu（ベイク N 件 …）` を出すことを確かめる（契約 §6 / Station 4-c）。
test("the vendored edit-lint predicts the GPU bake instead of skipping the export gate", async () => {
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

    const project = join(temporary, "project");
    await cp(FIXTURE_PROJECT, project, { recursive: true });
    const lint = run(process.execPath, [
      join(packageRoot, "vendor", "packages", "edit-lint", "bin", "edit-lint.mjs"),
      project,
      "--json",
      "--no-reports",
    ], temporary, { AKARI_LANG: "ja", AKARI_GPU_PART_BAKE: "1" });
    assert.equal(lint.status, 0, lint.stderr || lint.stdout);

    const result = JSON.parse(lint.stdout);
    assert.deepEqual(
      result.skipped.filter((entry) => entry.check === "export-gate"),
      [],
      "the vendored export gate must not be skipped",
    );
    assert.ok(result.exportGate, "exportGate is present in the vendored lint JSON");
    assert.equal(result.exportGate.engine, "gpu");
    assert.deepEqual(result.exportGate.bake.candidates, ["backface"]);
    assert.equal(result.exportGate.line, "engine: gpu（ベイク 1 件: backface）");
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
