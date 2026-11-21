// 生の receipt（`fixture-work/receipts/`・gitignore 済み）から絶対パスを落として
// `receipts/*.json` を作る。公開リポに `/Users/...` や内部の作業場所を残さない。
//
//   node scripts/sanitize.mjs
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RAW = join(ROOT, 'fixture-work', 'receipts');
const OUT = join(ROOT, 'receipts');
const REPO = resolve(ROOT, '../../../..');
const PROJECT = join(ROOT, 'project');
const HOME = process.env.HOME ?? '';

const rules = [
  [PROJECT, '<project>'],
  [REPO, '<repo>'],
  [HOME, '<home>'],
];

await mkdir(OUT, { recursive: true });
for (const name of await readdir(RAW)) {
  if (!name.endsWith('.json')) continue;
  let text = await readFile(join(RAW, name), 'utf8');
  for (const [from, to] of rules) {
    if (from) text = text.replaceAll(from, to);
  }
  // 置換漏れ（別の絶対パス）があれば落とす。混ざったままコミットしない。
  const leaked = text.match(/\/Users\/[^"\s]+/gu);
  if (leaked) throw new Error(`${name} still contains absolute paths: ${leaked.slice(0, 3).join(', ')}`);
  await writeFile(join(OUT, name), text.endsWith('\n') ? text : `${text}\n`);
  process.stdout.write(`sanitized ${name}\n`);
}
