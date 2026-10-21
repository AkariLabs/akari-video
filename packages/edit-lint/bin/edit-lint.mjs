#!/usr/bin/env node

import { runCli } from "../src/edit-lint.mjs";

// 書き出し前の門は render-cut の判定をそのまま使う（契約 §6 / §14）。ライブラリ本体
// （src/edit-lint.mjs）にパッケージ外の知識を持たせないため、結線は CLI の入口でだけ行う。
// 同梱版の launcher では render-cut の export-gate が無いことがあるので、その場合は
// lintProject 側が skipped に「export gate is unavailable」を残して従来どおり検査を続ける。
const exportGateLoader = async (context) => {
  const { predictExportEngine } = await import("../../render-cut/src/export-gate.mjs");
  return predictExportEngine(context);
};

const exitCode = await runCli(process.argv.slice(2), console, { exportGateLoader });
process.exitCode = exitCode;
