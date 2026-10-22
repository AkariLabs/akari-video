// receipt から絶対パスを消す（契約 §3）。`<public>` / `<evidence>` / `<wt-44>` / `<fixture>` / `<home>` に置換する。
// 置換は長いパスから先に当てる（evidence ディレクトリは public の下にあるため）。
import { readFile, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(ROOT, "../../../..");
const HOME = homedir();
const replacements = [
  [join(ROOT, "fixture-work", "wt-44"), "<wt-44>"],
  [join(ROOT, "fixture-work"), "<fixture>"],
  [ROOT, "<evidence>"],
  [REPO, "<public>"],
  [HOME, "<home>"],
];
for (const name of await readdir(join(ROOT, "receipts"))) {
  if (!name.endsWith(".json")) continue;
  const path = join(ROOT, "receipts", name);
  let text = await readFile(path, "utf8");
  const before = text;
  for (const [from, to] of replacements) text = text.split(from).join(to);
  if (text !== before) await writeFile(path, text);
  process.stdout.write(`${name}: ${text === before ? "clean" : "sanitized"}\n`);
}
