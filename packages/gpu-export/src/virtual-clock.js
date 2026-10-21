// 仮想時計（DOM 層の dom-isolated 断片専用）。
//
// 断片は同一オリジンの `<iframe srcdoc>` の中だけで動かし、その window の
// requestAnimationFrame / setTimeout / setInterval / performance.now / Date.now / new Date() を
// 断片のどの script よりも先に差し替える。page-runtime.js 自身の settle は実 rAF と実
// performance.now を使い続ける（iframe の window は別なので干渉しない）。
//
// seek(ms) は現在時刻から 1/fps 刻みで単調に進み、各刻みで「期限の来たタイマー → rAF
// コールバック(t)」の順に発火する。巻き戻しはできない: 小さい t は rewinds に数えて何もしない
// （ページ側が stats().rewinds の増分を receipt の警告にする）。
//
// installVirtualClock は Node のテストから直接呼べるよう、外部スコープを参照しない自己完結の
// 関数にしておく。virtualClockScript() はその関数を srcdoc へ貼る文字列にする。
export function installVirtualClock(targetWindow, options = {}) {
  const fps = Number(options?.fps) > 0 ? Number(options.fps) : 30;
  const stepMs = 1000 / fps;
  const EPOCH = 1_700_000_000_000;
  const ERROR_LIMIT = 20;
  const now = 0;
  let nowMs = now;
  let rafSeq = 0;
  let timerSeq = 0;
  let rewinds = 0;
  const rafs = new Map();
  const timers = new Map();
  const fired = { raf: 0, timeout: 0, interval: 0 };
  const errors = [];

  const realDate = targetWindow.Date;
  const performanceObject = targetWindow.performance;

  targetWindow.requestAnimationFrame = (callback) => {
    const id = ++rafSeq;
    rafs.set(id, callback);
    return id;
  };
  targetWindow.cancelAnimationFrame = (id) => { rafs.delete(id); };

  targetWindow.setTimeout = (callback, delay = 0, ...args) => {
    const id = ++timerSeq;
    timers.set(id, {
      at: nowMs + Math.max(0, Number(delay) || 0), callback, args, interval: null, seq: id,
    });
    return id;
  };
  targetWindow.setInterval = (callback, delay = 0, ...args) => {
    const id = ++timerSeq;
    const interval = Math.max(1, Number(delay) || 0);
    timers.set(id, { at: nowMs + interval, callback, args, interval, seq: id });
    return id;
  };
  targetWindow.clearTimeout = (id) => { timers.delete(id); };
  targetWindow.clearInterval = (id) => { timers.delete(id); };

  const virtualNow = () => nowMs;
  if (performanceObject) {
    try { performanceObject.now = virtualNow; } catch {}
    if (performanceObject.now !== virtualNow) {
      try {
        Object.defineProperty(performanceObject, "now", {
          configurable: true, enumerable: true, get: () => virtualNow,
        });
      } catch {}
    }
  }

  class VirtualDate extends realDate {
    constructor(...args) {
      if (args.length === 0) super(EPOCH + nowMs);
      else super(...args);
    }
    static now() { return EPOCH + nowMs; }
  }
  targetWindow.Date = VirtualDate;

  const recordError = (error) => {
    if (errors.length >= ERROR_LIMIT) return;
    errors.push(String(error?.stack ?? error));
  };
  // 断片の load 時に走る script の例外も receipt に残す（invoke の catch はタイマー/rAF 用）。
  try {
    targetWindow.addEventListener?.("error", (event) => {
      recordError(event?.error ?? event?.message ?? "window error");
    });
    targetWindow.addEventListener?.("unhandledrejection", (event) => {
      recordError(event?.reason ?? "unhandled rejection");
    });
  } catch {}

  const invoke = (callback, args) => {
    try {
      if (typeof callback === "function") callback(...args);
      else targetWindow.eval(String(callback));
    } catch (error) {
      recordError(error);
    }
  };

  const runTimersDue = () => {
    for (let guard = 0; guard < 100_000; guard += 1) {
      let next = null;
      for (const timer of timers.values()) {
        if (timer.at > nowMs) continue;
        if (!next || timer.at < next.at || (timer.at === next.at && timer.seq < next.seq)) next = timer;
      }
      if (!next) return;
      if (next.interval) {
        next.at += next.interval;
        fired.interval += 1;
      } else {
        timers.delete(next.seq);
        fired.timeout += 1;
      }
      invoke(next.callback, next.args);
    }
  };

  const fireAnimationFrame = () => {
    const batch = [...rafs.values()];
    rafs.clear();
    for (const callback of batch) {
      fired.raf += 1;
      invoke(callback, [nowMs]);
    }
  };

  const stats = () => ({
    now: nowMs,
    rewinds,
    errors: [...errors],
    fired: { ...fired },
    rafPending: rafs.size,
    timersPending: timers.size,
  });

  targetWindow.__akariClock = {
    seek(targetMs) {
      const target = Math.max(0, Number(targetMs) || 0);
      if (target < nowMs) {
        rewinds += 1;
        return stats();
      }
      while (nowMs + stepMs < target - 1e-6) {
        nowMs += stepMs;
        runTimersDue();
        fireAnimationFrame();
      }
      nowMs = target;
      runTimersDue();
      fireAnimationFrame();
      return stats();
    },
    now: virtualNow,
    stats,
  };
  return targetWindow.__akariClock;
}

export function virtualClockScript({ fps = 30 } = {}) {
  const resolvedFps = Number(fps) > 0 ? Number(fps) : 30;
  return `(${installVirtualClock.toString()})(window, ${JSON.stringify({ fps: resolvedFps })});`;
}
