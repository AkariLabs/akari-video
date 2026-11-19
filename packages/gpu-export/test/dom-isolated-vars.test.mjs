// dom-isolated（同一オリジン iframe + 仮想時計）の断片は別文書なので、外側の
// `.akari-dom-container` に置いた CSS カスタムプロパティ（= 素材のツマミ）は継承されない。
// 分岐点の OSR は container の直下に断片を置くため `var(--accent)` が効いていた。
// ここでは srcdoc を組む純関数を直接呼び、OSR の container と同じ集合が `:root` に載ること・
// 値が style 要素を壊さないこと・params が従来どおり適用されることを固定する。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";

const SOURCE = join(import.meta.dirname, "..", "src", "page-runtime.js");

// page-runtime.js は window.akari.slotParams を params の適用に使う。実物の代わりに
// 「params の値を data-akari-slot の textContent へ入れる」最小の実装を渡す。
function fakeSlotParams() {
  return {
    renderTextSlots(root, params) {
      for (const slot of root.querySelectorAll("[data-akari-slot]")) {
        const value = params?.[slot.name];
        if (typeof value === "string") slot.textContent = value;
      }
      return root;
    },
  };
}

async function internals() {
  const source = await readFile(SOURCE, "utf8");
  const window = {
    __AKARI_GPU_CONFIG__: {},
    AkariFrameEngine: null,
    akariGpu: null,
    akari: { slotParams: fakeSlotParams() },
  };
  class FakeMessageChannel {
    constructor() {
      this.port1 = {};
      this.port2 = { postMessage() {} };
    }
  }
  // page-runtime の params 経路は DOMParser で断片を一度 parse する。ここで見たいのは
  // 「srcdoc の組み立てが params を通すこと」だけなので、1 個の data-akari-slot を差し替える
  // 最小のスタブを渡す（スロット runtime 本体は overlay-runtime のテストが持つ）。
  class FakeDomParser {
    parseFromString(html) {
      const inner = html.replace(/^<body>|<\/body>$/gu, "");
      const slots = [...inner.matchAll(/data-akari-slot="([^"]+)"/gu)]
        .map((match) => ({ name: match[1], textContent: "" }));
      return {
        body: {
          querySelectorAll: () => slots,
          get innerHTML() {
            return slots.reduce((text, slot) => (slot.textContent === ""
              ? text : text.replace(/>[^<]*</u, `>${slot.textContent}<`)), inner);
          },
        },
      };
    }
  }
  vm.runInNewContext(source, {
    window, MessageChannel: FakeMessageChannel, DOMParser: FakeDomParser,
    console, setTimeout, clearTimeout, performance,
  });
  return window.__akariGpuDomInternals;
}

const entry = (overrides = {}) => ({
  id: "vars-swatch",
  start: 0,
  duration: 1,
  html: "<div class=\"swatch\"></div>",
  ...overrides,
});

test("dom-isolated の srcdoc は OSR の container と同じカスタムプロパティを :root に置く", async () => {
  const value = await internals();
  const srcdoc = value.isolatedSrcdoc(
    entry({ vars: { "--accent": "#00ff00", "--size": "120px", "--x": "40px", "--scale": "1" } }),
    "/*clock*/", 1920, 1080,
  );
  // :root は時計より後・リセット CSS より前（断片の <style> が後から来ても負けない）。
  const rootStyle = srcdoc.indexOf(":root{");
  assert.ok(rootStyle > 0, "srcdoc carries a :root rule");
  assert.ok(rootStyle > srcdoc.indexOf("/*clock*/"), ":root comes after the virtual clock");
  assert.ok(rootStyle < srcdoc.indexOf("html,body{margin:0"), ":root comes before the reset CSS");
  for (const declaration of ["--accent:#00ff00", "--size:120px", "--x:40px", "--scale:1"]) {
    assert.ok(srcdoc.includes(declaration), `srcdoc is missing ${declaration}`);
  }
  // 断片本体は従来どおり後ろに置く（DOM の順序を変えない）。
  assert.ok(srcdoc.endsWith("<div class=\"swatch\"></div>"));
});

test("カスタムプロパティの不正名は落とし、style を壊す文字は退避する", async () => {
  const value = await internals();
  const srcdoc = value.isolatedSrcdoc(entry({
    vars: {
      "--accent": "red;}body{background:url(x)",
      "--size": "</style><script>alert(1)</script>",
      "accent": "#f00",
      "--ok": "1px",
    },
  }), "", 640, 360);
  const style = srcdoc.slice(srcdoc.indexOf("<style>:root{"), srcdoc.indexOf("}", srcdoc.indexOf("<style>:root{")) + 1);
  // 名前が `--` で始まらない宣言は載せない（:root を乗っ取られない）。
  assert.ok(!style.includes("accent:#f00;"));
  assert.ok(style.includes("--ok:1px"));
  // `}` `{` `;` は値から落とし、`</style` で style 要素を閉じさせない。
  assert.ok(!style.includes("body{"));
  assert.ok(!srcdoc.includes("</style><script>"));
  assert.ok(!style.slice(":root{".length, -1).includes(";body"));
});

test("vars を持たない entry の srcdoc は従来と同じ（時計 → リセット → 断片）", async () => {
  const value = await internals();
  const srcdoc = value.isolatedSrcdoc(entry(), "/*clock*/", 640, 360);
  assert.equal(srcdoc,
    "<script>/*clock*/</script>"
    + "<style>html,body{margin:0;padding:0;width:640px;height:360px;overflow:hidden;background:transparent}</style>"
    + "<div class=\"swatch\"></div>");
});

test("params を持つ entry は srcdoc の中で従来どおりテキストへ適用される", async () => {
  const value = await internals();
  const srcdoc = value.isolatedSrcdoc(entry({
    html: "<div class=\"caption\" data-akari-slot=\"title\">既定の文言</div>",
    params: { title: "差し込んだ文言" },
    vars: { "--accent": "#00ff00" },
  }), "", 640, 360);
  assert.ok(srcdoc.includes("差し込んだ文言"));
  assert.ok(!srcdoc.includes("既定の文言"));
  assert.ok(srcdoc.includes(":root{--accent:#00ff00}"));
});

test("iframe の中でも断片の [data-akari-active] / [data-no-timeline] ゲートが成立する", async () => {
  const source = await readFile(SOURCE, "utf8");
  // OSR のシートは #stage に data-no-timeline を、container に data-akari-active を付ける。
  // iframe では container が文書の外なので、同じ 2 つを文書要素へ写す。
  assert.ok(/documentElement\.setAttribute\("data-no-timeline", ""\)/u.test(source),
    "mount mirrors data-no-timeline into the isolated document");
  assert.ok(/contentDocument\?\.documentElement\.toggleAttribute\("data-akari-active", active\)/u.test(source),
    "seek toggles data-akari-active on the isolated document");
});

test("外側の transform は container だけに効かせ、:root へは写さない（二重に掛けない）", async () => {
  const value = await internals();
  const srcdoc = value.isolatedSrcdoc(entry({ vars: { "--accent": "#00ff00" } }), "", 640, 360);
  assert.ok(!srcdoc.includes("transform:translate"),
    ":root must not carry the container transform");
  assert.ok(!srcdoc.includes("--scale-x"),
    ":root must not invent scale vars the OSR container does not have");
});
