// noop-async fixture の単体: mount → 400 ms → ready。ready 後だけ自分の箱を 1 色で塗る。
// ホスト（page-runtime / preview app.js）が表の ready: "async" を待つ前提のランタイム。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("./fixtures/noop-async-runtime.js", import.meta.url), "utf8");

function loadRuntime() {
  const fills = [];
  const canvas = {
    width: 0, height: 0, dataset: {},
    getContext() {
      return {
        set fillStyle(value) { this._fillStyle = value; },
        get fillStyle() { return this._fillStyle; },
        fillRect(x, y, width, height) { fills.push({ color: this._fillStyle, x, y, width, height }); },
      };
    },
    remove() { this.removed = true; },
  };
  let appended = null;
  const container = {
    clientWidth: 96,
    clientHeight: 54,
    appendChild(node) { appended = node; node.parent = this; },
  };
  const document = { createElement() { return canvas; } };
  const window = { akari: {} };
  vm.runInNewContext(source, { window, document, setTimeout, clearTimeout });
  return { runtime: window.akari.noopAsyncRuntime, container, canvas, fills, appended: () => appended };
}

test("noop-async: mount は loading で、400 ms 後に ready + 1 色で塗る", async () => {
  const { runtime, container, canvas, fills, appended } = loadRuntime();
  assert.equal(runtime.id, "noopAsync");
  assert.equal(runtime.inspect(container).status, "missing");

  const returned = runtime.render(container, 0);
  assert.equal(returned, canvas);
  assert.equal(appended(), canvas);
  assert.equal(canvas.width, 96);
  assert.equal(canvas.height, 54);
  assert.equal(runtime.inspect(container).status, "loading");
  assert.deepEqual(fills, [], "ready 前は塗らない");

  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.equal(runtime.inspect(container).status, "ready");
  assert.deepEqual(fills, [{ color: "#22d3ee", x: 0, y: 0, width: 96, height: 54 }]);

  // 2 回目の render は同じ canvas を返し、タイマーを増やさない。
  assert.equal(runtime.render(container, 0), canvas);
  assert.equal(fills.length, 1);

  runtime.dispose(container);
  assert.equal(canvas.removed, true);
  assert.equal(runtime.inspect(container).status, "missing");
});