#!/usr/bin/env node
// 1 枚の HTML（dist/index.html）にまとめる。アーティファクトとしてそのまま公開できる。
import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const here = name => fileURLToPath(new URL(name, import.meta.url));
const read = name => readFile(here(name), 'utf8');

/** Node 専用の文言カタログの読み込みと、大きい edit-store の入口を、使う分だけのブラウザ版に差し替える。 */
const browserEntries = {
  name: 'browser-entries',
  setup(builder) {
    builder.onResolve({ filter: /\/edit-store\/lib\/index\.js$/u }, () => ({ path: here('src/edit-kernel.mjs') }));
    builder.onResolve({ filter: /\/i18n\/index\.mjs$/u }, () => ({ path: here('src/i18n.mjs') }));
  },
};

const { outputFiles } = await build({
  entryPoints: [here('src/main.mjs')],
  bundle: true, format: 'esm', target: 'es2022', charset: 'utf8', legalComments: 'none',
  loader: { '.html': 'text' }, plugins: [browserEntries], external: ['mediabunny', '@mediabunny/aac-encoder'], write: false,
});
const script = outputFiles[0].text.replaceAll('</script', '<\\/script');
const css = await read('src/editor.css');
const html = (await read('src/index.html'))
  .replace('/* editor.css */', () => css)
  .replace('/* main.mjs */', () => script);
await mkdir(here('dist'), { recursive: true });
await writeFile(here('dist/index.html'), html);
console.log(`dist/index.html ${(html.length / 1024).toFixed(0)} KB`);
