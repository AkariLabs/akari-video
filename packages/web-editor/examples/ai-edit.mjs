#!/usr/bin/env node
/**
 * AI 役のスクリプトの例。画面と同じ共通 API から、同じ編集データを変える。
 *
 *   node examples/ai-edit.mjs --url http://127.0.0.1:4580 --name "Claude" \
 *     '[{"type":"trim","id":"cut-1","duration":90}]'
 *
 * --base <版> を付けると、その版を前提に保存する（古ければ競合になり、何も書かない）。
 * 鍵を設定したサーバーには、環境変数 AKARI_WEB_EDITOR_TOKEN を渡す。
 */
import { parseArgs } from 'node:util';
import { AkariClient } from '../src/client/api-client.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:4580' },
    name: { type: 'string', default: 'AI' },
    base: { type: 'string' },
  },
});
const client = new AkariClient({
  url: values.url, token: process.env.AKARI_WEB_EDITOR_TOKEN, actor: { kind: 'ai', name: values.name },
});

try {
  const { revision, view } = await client.project();
  if (!positionals.length) {
    console.log(JSON.stringify({ revision, view }, null, 2));
  } else {
    const result = await client.operate(values.base ?? revision, JSON.parse(positionals[0]));
    console.log(JSON.stringify({
      revision: result.revision, changed: result.changed, createdIds: result.createdIds,
      durationFrames: result.project.view.durationFrames,
    }, null, 2));
  }
} catch (error) {
  console.error(JSON.stringify({ error: error.message, code: error.code, revision: error.revision }));
  process.exitCode = error.code === 'conflict' ? 3 : 1;
}
