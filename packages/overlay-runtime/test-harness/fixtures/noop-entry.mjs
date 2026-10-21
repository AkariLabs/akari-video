// テスト専用の新ランタイム。製品の runtimes 配列には入らない。
// 契約 docs/contract-2026-10-21-part-runtime-v0.md 末尾の「ランタイムの足し方」の実例。
import { runtimes } from "../../runtimes.mjs";

export const noopEntry = {
  id: "noop",
  declaration: { attr: "data-akari-noop-scene" },
  browserGlobal: "noopRuntime",
  scripts: [{ path: "test-harness/fixtures/noop-runtime.js" }],
  capabilities: {
    alpha: "premultiplied",
    determinism: "bitwise",
    readback: "none",
    audio: "none",
    size: "declared-box",
    time: "continuous",
  },
  ready: "sync",
  host: null,
  accepts: () => ({ ok: true }),
  classify: () => ({ classification: "noop", reason: "noop-scene" }),
};

/** 表へ noop を足した配列。呼び出し側が withRuntimes で差し替えて使う。 */
export function withNoopRuntime() {
  return [...runtimes, noopEntry];
}
