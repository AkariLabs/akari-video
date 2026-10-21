// Station 4-b の実機（Electron なし）: Station 5-b の 11 部品 fixture に edit-lint を当て、
// 予告が receipt（R1）の provenance.bake と id 集合で一致することを assert する。
// render-cut は走らせない（予告だけ）。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../../../..");
const receipt = JSON.parse(await readFile(join(
  repo,
  "packages/gpu-export/evidence/2026-10-21-part-bake-cache/receipts/R1.json",
), "utf8"));
const station5b = JSON.parse(await readFile(join(here, "station5b.lint.json"), "utf8"));
const external = JSON.parse(await readFile(join(here, "station5b-external.lint.json"), "utf8"));

const expected = ["css3d-static", "css3d-nested", "css3d-backface", "video-part"].sort();
const receiptIds = (receipt.provenance.bake ?? []).map((bake) => String(bake.overlayId)).sort();

assert.equal(receipt.provenance.engine, "gpu", "Station 5-b receipt must be a gpu export");
assert.deepEqual(receiptIds, expected, "Station 5-b receipt bake ids changed");
assert.equal(station5b.verdict, "pass");
assert.equal(station5b.exportGate.engine, "gpu");
assert.deepEqual([...station5b.exportGate.bake.candidates].sort(), receiptIds,
  "edit-lint bake prediction must equal the receipt's provenance.bake id set");
assert.equal(station5b.exportGate.bake.candidates.length, 4);
const degraded = station5b.findings.filter((finding) => finding.check === "v2.export-part-degraded");
assert.deepEqual(degraded.map((finding) => finding.details.id).sort(), receiptIds);
assert.ok(degraded.every((finding) => finding.details.outcome === "bake" && finding.severity === "warning"));

assert.equal(external.verdict, "pass");
assert.equal(external.exportGate.engine, "osr");
assert.equal(external.exportGate.line, "engine: osr（理由: 外部 URL external-url）");
assert.ok(external.exportGate.bake.blocked.some((entry) =>
  entry.id === "external-url" && entry.conditions.includes("absolute-external-url")));
assert.ok(external.findings.some((finding) =>
  finding.check === "v2.export-engine" && finding.severity === "info" && /外部 URL external-url/u.test(finding.message)));

process.stdout.write(`OK: gpu bake ${receiptIds.length} (${receiptIds.join(", ")}) == receipt R1\n`);
process.stdout.write("OK: external URL predicts osr (外部 URL external-url)\n");
