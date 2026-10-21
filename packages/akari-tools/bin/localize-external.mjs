#!/usr/bin/env node
// `akari tools localize-external <project>` — 外部 URL の参照を project 内へ取り込む。
// 書き出し・lint・プレビューはネットへ出ない方針のまま、作者が明示に実行したときだけ取得する。
import { isMainModule } from '../src/common/main-module.mjs';
import { runLocalizeExternalCli } from '../src/localize-external/cli.mjs';

export { runLocalizeExternalCli };

if (isMainModule(import.meta.url)) {
    runLocalizeExternalCli(process.argv.slice(2)).then(code => { process.exitCode = code; },
        error => { console.error(error); process.exitCode = 1; });
}
