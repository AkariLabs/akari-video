import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const base = JSON.parse(await readFile(join(ROOT, "measure-baseline.json"), "utf8"));
const fin = JSON.parse(await readFile(join(ROOT, "measure.json"), "utf8"));
const parts = ["css3d-backface", "css3d-nested"];
const out = {
  generatedAt: new Date().toISOString(),
  frames: fin.frames,
  note: "矩形 MAD（RGB 0-255 の平均絶対差）。baseline は yuv420p 色 + baseline G、final は yuv444p 色 + final G。",
  parts: {},
};
for (const id of parts) {
  const b = base.perComponent[id];
  const f = fin.perComponent[id];
  const bf = Object.fromEntries(b.perFrame.map((row) => [row.frame, {
    OvsG: row.OvsG?.meanAbsoluteDelta,
    BvsO: row.BvsO?.meanAbsoluteDelta,
    CvsB: row.CvsB?.meanAbsoluteDelta,
    CvsG: row.CvsG?.meanAbsoluteDelta,
  }]));
  const ff = Object.fromEntries(f.perFrame.map((row) => [row.frame, {
    OvsG: row.OvsG?.meanAbsoluteDelta,
    BvsO: row.BvsO?.meanAbsoluteDelta,
    C444vsB: row.C444vsB?.meanAbsoluteDelta,
    C444vsG: row.C444vsG?.meanAbsoluteDelta,
  }]));
  const sumB = (b.max.BvsO ?? 0) + (b.max.CvsB ?? 0) + (b.max.CvsG ?? 0);
  const sumF = (f.max.BvsO ?? 0) + (f.max.C444vsB ?? 0) + (f.max.C444vsG ?? 0);
  out.parts[id] = {
    region: fin.components.find((component) => component.id === id),
    max: { baseline: { ...b.max }, final: { ...f.max } },
    perFrame: { baseline: bf, final: ff },
    identity: {
      baseline: { BvsO: b.max.BvsO, CvsB: b.max.CvsB, CvsG: b.max.CvsG, sum: Number(sumB.toFixed(4)), OvsG: b.max.OvsG },
      final: { BvsO: f.max.BvsO, C444vsB: f.max.C444vsB, C444vsG: f.max.C444vsG, sum: Number(sumF.toFixed(4)), OvsG: f.max.OvsG },
      note: "baseline の CvsG は G が C と同じ色差を持つため相加にならない（色差を二重に数える）。final は CvsG が合成器誤差だけになり、和が OvsG にほぼ一致する。",
    },
  };
}
await writeFile(join(ROOT, "breakdown.json"), `${JSON.stringify(out, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(Object.fromEntries(parts.map((id) => [id, out.parts[id].identity])), null, 1)}\n`);
