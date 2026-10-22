// noop-async ランタイムのブラウザ実装（テスト専用）。
// render() は透明な canvas を置くだけ。400 ms 後に status を "ready" にし、
// その時だけ自分の箱を 1 色で塗る。ホストの ready 待ちが無ければ空のまま撮れる。
(() => {
  const READY_DELAY_MS = 400;
  const instances = new WeakMap();
  const entry = {
    id: "noopAsync",
    selector: 'script[type="application/json"][data-akari-noop-async-scene]',
    render(container) {
      let instance = instances.get(container);
      if (!instance) {
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(container.clientWidth || 64));
        canvas.height = Math.max(1, Math.round(container.clientHeight || 64));
        canvas.dataset.akariNoopAsync = "";
        container.appendChild(canvas);
        instance = { canvas, status: "loading", timer: null };
        instance.timer = setTimeout(() => {
          const context = canvas.getContext("2d");
          context.fillStyle = "#22d3ee";
          context.fillRect(0, 0, canvas.width, canvas.height);
          instance.status = "ready";
        }, READY_DELAY_MS);
        instances.set(container, instance);
      }
      return instance.canvas;
    },
    inspect(container) {
      const instance = instances.get(container);
      return instance ? { status: instance.status } : { status: "missing" };
    },
    dispose(container) {
      const instance = instances.get(container);
      if (!instance) return;
      clearTimeout(instance.timer);
      instance.canvas.remove();
      instances.delete(container);
    },
  };
  window.akari = window.akari || {};
  window.akari.noopAsyncRuntime = entry;
  if (window.akari.runtimes) window.akari.runtimes.register(entry);
  else (window.akari.pendingRuntimes ??= []).push(entry);
})();