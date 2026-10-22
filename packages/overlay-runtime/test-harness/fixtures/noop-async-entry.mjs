// テスト専用の非同期 ready ランタイム。製品の runtimes 配列には入らない。
// 契約 docs/contract-2026-10-21-part-runtime-v0.md §8 の noop の async 版。
// 400 ms 後にだけ inspect().status が "ready" になり、ready 後だけ自分の箱を塗る。
// ホストが表の ready を読んで待てば塗られ、待たなければ空のコマが撮れる。
import { runtimes } from "../../runtimes.mjs";

export const noopAsyncEntry = {
  id: "noopAsync",
  declaration: { attr: "data-akari-noop-async-scene" },
  browserGlobal: "noopAsyncRuntime",
  scripts: [{ path: "test-harness/fixtures/noop-async-runtime.js" }],
  capabilities: {
    alpha: "premultiplied",
    determinism: "bitwise",
    readback: "none",
    audio: "none",
    size: "declared-box",
    time: "continuous",
  },
  ready: "async",
  host: null,
  accepts: () => ({ ok: true }),
  classify: () => ({ classification: "noopAsync", reason: "noop-async-scene" }),
};

/**
 * 表へ noop-async を足した配列。`ready: "sync"` に偽装すると「待たないと空」を
 * 同じ fixture で示せる（ホストの待ちが効いている証明）。
 */
export function withNoopAsyncRuntime({ ready = "async" } = {}) {
  return [...runtimes, { ...noopAsyncEntry, ready }];
}