// coverage（lab/osr-exit-coverage 27 ケース）の 39 / 43 / 45 を 1 表にまとめる。
//
//   node scripts/build-coverage.mjs [--lab-copy <fixture-work/osr-exit-coverage>]
//
// 入力: <lab copy>/evidence/results-electron-{39,43,45}.json（45 は今回の実測）と
//       results-electron-45-plainflags*.json（canvas の切り分け用）
// 出力: coverage/ に results-electron-45.json（絶対パスの置換つき）・table-39-43-45.json / .md
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
let labCopy = join(ROOT, "fixture-work", "osr-exit-coverage");
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--lab-copy") labCopy = resolve(args[++index] ?? "");
  else throw new Error(`unknown argument: ${args[index]}`);
}
const evidence = join(labCopy, "evidence");
const out = join(ROOT, "coverage");
await mkdir(out, { recursive: true });

const read = async (file) => JSON.parse(await readFile(join(evidence, file), "utf8"));
const reports = {
  "39.8.7": await read("results-electron-39.json"),
  "43.1.1": await read("results-electron-43.json"),
  "45.0.0": await read("results-electron-45.json"),
};
const variants = {
  "45.0.0-plainflags": await read("results-electron-45-plainflags.json"),
  "45.0.0-drawable": await read("results-electron-45-plainflags-drawattr-drawable.json"),
};

const order = reports["39.8.7"].rows.map((row) => row.id);
const sameOrder = (report) => report.rows.map((row) => row.id).join(",") === order.join(",");
const rows = order.map((id) => {
  const row = (version) => reports[version].rows.find((entry) => entry.id === id) ?? null;
  const r39 = row("39.8.7");
  const r43 = row("43.1.1");
  const r45 = row("45.0.0");
  const record = (entry) => entry === null ? null : {
    verdict: entry.verdict,
    madFull: entry.drawVsOsr?.madFull ?? null,
    madRegion: entry.drawVsOsr?.madRegion ?? null,
    regionDiffRatio: entry.drawVsOsr?.diffRatioRegion ?? null,
    crossProcessShaEqual: entry.determinism?.crossProcess?.identicalSha ?? null,
    note: entry.note || "",
  };
  return {
    id,
    group: r45?.group ?? r39?.group ?? null,
    electron39: record(r39),
    electron43: record(r43),
    electron45: record(r45),
    changed45: changed(record(r39), record(r45)),
  };
});

function changed(before, after) {
  if (before === null || after === null) return null;
  if (before.verdict === after.verdict) return "same-verdict";
  return `${before.verdict} -> ${after.verdict}`;
}

const variantRows = Object.fromEntries(Object.entries(variants).map(([name, report]) => [name, report.rows.map((row) => ({
  id: row.id, verdict: row.verdict, madFull: row.drawVsOsr?.madFull ?? null, regionDiffRatio: row.drawVsOsr?.diffRatioRegion ?? null, note: row.note || "",
}))]));

const table = {
  generatedAt: new Date().toISOString(),
  source: "lab/osr-exit-coverage（27 ケース・t=1.2 s・drawElementImage vs OSR paint）",
  versions: Object.fromEntries(Object.entries(reports).map(([version, report]) => [version, {
    electron: report.electron ?? null,
    api: report.api ?? null,
    environment: report.environment ?? null,
    updatedAt: report.updatedAt ?? null,
    caseCount: report.rows.length,
    caseOrderMatches39: sameOrder(report),
  }])),
  counts: Object.fromEntries(Object.entries(reports).map(([version, report]) => [version, countVerdicts(report.rows)])),
  rows,
  variants: variantRows,
};
await writeFile(join(out, "table-39-43-45.json"), `${JSON.stringify(sanitize(table), null, 2)}\n`);
await writeFile(join(out, "results-electron-45.json"), `${JSON.stringify(sanitize(reports["45.0.0"]), null, 2)}\n`);
await writeFile(join(out, "table-39-43-45.md"), renderMarkdown(table));
process.stdout.write(`${JSON.stringify({ counts: table.counts, changed: rows.filter((row) => row.changed45 && row.changed45 !== "same-verdict").map((row) => ({ id: row.id, change: row.changed45 })) }, null, 1)}\n`);

function countVerdicts(list) {
  const counts = {};
  for (const row of list) counts[row.verdict] = (counts[row.verdict] ?? 0) + 1;
  return counts;
}

function renderMarkdown(value) {
  const lines = [
    "| ケース | 39.8.7 | 45.0.0 | 43.1.1 | MAD 全画面 39 / 45 | 領域差 39 / 45 |",
    "|---|---|---|---|---:|---:|",
  ];
  for (const row of value.rows) {
    const cell = (entry) => entry === null ? "—" : `${entry.verdict}${entry.verdict !== "same" ? `（${(entry.regionDiffRatio ?? 0) * 100 > 0 ? `${((entry.regionDiffRatio ?? 0) * 100).toFixed(1)}%` : "—"}）` : ""}`;
    lines.push(`| ${row.id} | ${cell(row.electron39)} | **${cell(row.electron45)}** | ${cell(row.electron43)} | ${row.electron39?.madFull ?? "—"} / ${row.electron45?.madFull ?? "—"} | ${row.electron39?.regionDiffRatio === null ? "—" : `${((row.electron39?.regionDiffRatio ?? 0) * 100).toFixed(1)}%`} / ${row.electron45?.regionDiffRatio === null ? "—" : `${((row.electron45?.regionDiffRatio ?? 0) * 100).toFixed(1)}%`} |`);
  }
  return `${lines.join("\n")}\n`;
}

function sanitize(value) {
  const text = JSON.stringify(value, null, 2)
    .split(join(ROOT, "fixture-work", "osr-exit-coverage")).join("<fixture>/osr-exit-coverage")
    .split(ROOT).join("<evidence>")
    .split(dirname(ROOT)).join("<public>")
    .split(homedir()).join("<home>");
  return JSON.parse(text);
}
