// coverage（lab/osr-exit-coverage 27 ケース）の 39 / 43 / 44 / 45 を 1 表にまとめる。
//
//   node scripts/build-coverage.mjs [--lab-copy <fixture-work/osr-exit-coverage>]
//
// 入力: <lab copy>/evidence/results-electron-{39,43,44,45}.json（44 は今回の実測、45 は Station 9 の実測）
// 出力: coverage/ に results-electron-44.json（絶対パスの置換つき）・table-39-43-44-45.json / .md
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
  "44.4.5": await read("results-electron-44.json"),
  "45.0.0": await read("results-electron-45.json"),
};

const order = reports["39.8.7"].rows.map((row) => row.id);
const sameOrder = (report) => report.rows.map((row) => row.id).join(",") === order.join(",");
const rows = order.map((id) => {
  const row = (version) => reports[version].rows.find((entry) => entry.id === id) ?? null;
  const record = (entry) => entry === null ? null : {
    verdict: entry.verdict,
    madFull: entry.drawVsOsr?.madFull ?? null,
    madRegion: entry.drawVsOsr?.madRegion ?? null,
    regionDiffRatio: entry.drawVsOsr?.diffRatioRegion ?? null,
    crossProcessShaEqual: entry.determinism?.crossProcess?.identicalSha ?? null,
    note: entry.note || "",
  };
  const r39 = record(row("39.8.7"));
  const r44 = record(row("44.4.5"));
  return {
    id,
    group: row("44.4.5")?.group ?? row("39.8.7")?.group ?? null,
    electron39: r39,
    electron43: record(row("43.1.1")),
    electron44: r44,
    electron45: record(row("45.0.0")),
    changed44: changed(r39, r44),
    changed44vs45: changed(r44, record(row("45.0.0"))),
  };
});

function changed(before, after) {
  if (before === null || after === null) return null;
  if (before.verdict === after.verdict) return "same-verdict";
  return `${before.verdict} -> ${after.verdict}`;
}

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
};
await writeFile(join(out, "table-39-43-44-45.json"), `${JSON.stringify(sanitize(table), null, 2)}\n`);
await writeFile(join(out, "results-electron-44.json"), `${JSON.stringify(sanitize(reports["44.4.5"]), null, 2)}\n`);
await writeFile(join(out, "table-39-43-44-45.md"), renderMarkdown(table));
process.stdout.write(`${JSON.stringify({
  counts: table.counts,
  changed44: rows.filter((row) => row.changed44 && row.changed44 !== "same-verdict").map((row) => ({ id: row.id, change: row.changed44 })),
  changed44vs45: rows.filter((row) => row.changed44vs45 && row.changed44vs45 !== "same-verdict").map((row) => ({ id: row.id, change: row.changed44vs45 })),
}, null, 1)}\n`);

function countVerdicts(list) {
  const counts = {};
  for (const row of list) counts[row.verdict] = (counts[row.verdict] ?? 0) + 1;
  return counts;
}

function renderMarkdown(value) {
  const lines = [
    "| ケース | 39.8.7 | 44.4.5 | 45.0.0 | 43.1.1 | MAD 全画面 39 / 44 / 45 |",
    "|---|---|---|---|---|---|",
  ];
  for (const row of value.rows) {
    const cell = (entry) => entry === null ? "—" : `${entry.verdict}${entry.verdict !== "same" ? `（${(entry.regionDiffRatio ?? 0) * 100 > 0 ? `${((entry.regionDiffRatio ?? 0) * 100).toFixed(1)}%` : "—"}）` : ""}`;
    lines.push(`| ${row.id} | ${cell(row.electron39)} | **${cell(row.electron44)}** | ${cell(row.electron45)} | ${cell(row.electron43)} | ${row.electron39?.madFull ?? "—"} / ${row.electron44?.madFull ?? "—"} / ${row.electron45?.madFull ?? "—"} |`);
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
