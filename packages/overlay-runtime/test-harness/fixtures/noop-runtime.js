// noop ランタイムのブラウザ実装。1 枚の透明 canvas を返すだけ（テスト専用）。
(() => {
  const entry = {
    id: "noop",
    selector: 'script[type="application/json"][data-akari-noop-scene]',
    render(container) {
      let canvas = container.querySelector("canvas[data-akari-noop]");
      if (!canvas) {
        canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        canvas.dataset.akariNoop = "";
        container.appendChild(canvas);
      }
      const context = canvas.getContext("2d");
      context.clearRect(0, 0, 1, 1);
    },
    inspect: () => ({ status: "ready" }),
    dispose(container) {
      container.querySelector("canvas[data-akari-noop]")?.remove();
    },
  };
  window.akari = window.akari || {};
  window.akari.noopRuntime = entry;
  if (window.akari.runtimes) window.akari.runtimes.register(entry);
  else (window.akari.pendingRuntimes ??= []).push(entry);
})();
