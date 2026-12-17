(function () {
  "use strict";

  const config = window.__AKARI_OSR_CONFIG__;
  const FE = window.AkariFrameEngine;
  const warnings = [];
  const captionAnimatorWarnings = new Set();
  const pools = new Map();
  const lookahead = new Map();
  const images = new Map();

  function warn(message, detail) {
    if (detail?.code === "long-gop" && config.messages?.longGop) {
      message = config.messages.longGop
        .replaceAll("{id}", String(detail.id))
        .replaceAll("{gopSeconds}", Number(detail.gopSeconds).toFixed(3));
    }
    warnings.push(String(message));
    console.warn("[akari-osr]", message);
  }

  function mediaUrl(value) {
    return "/media/" + String(value).replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/");
  }

  function resolvedItemAdjust(item, adjustLutCubeTexts) {
    const adjust = item?.adjust;
    if (!adjust || typeof adjust !== "object" || adjust.lut == null || adjust.sections?.lut === false) return item;
    const ref = adjust.lut?.lut;
    if (typeof ref !== "string") return item;
    const cubeText = adjustLutCubeTexts?.[String(item.id)];
    return {
      ...item,
      adjust: {
        ...adjust,
        lut: typeof cubeText === "string"
          ? { ...adjust.lut, lut: FE.parseCube(cubeText) }
          : null,
      },
    };
  }

  function normalizedCuts(edit, adjustLutCubeTexts = {}) {
    const cuts = Array.isArray(edit.cuts) ? edit.cuts : [];
    const cursorByTrack = new Map();
    return cuts.map((cut, index) => {
      const copy = Object.assign({}, cut);
      // Derived placements in the main chain stay sequential for freeze and transitions.
      // Keep only an actual gap beyond that chain's cursor (including its leading gap).
      // 2 本目以降の visual トラック（track >= 1）は at / track を保持して絶対配置する。外すと
      // 直列に連結されて出力尺の外へ押し出され、無言で消える（issue #31）。前後関係は
      // frame-engine の既定 trackZ（番号が大きいトラックが前面）。
      const track = Number.isInteger(cut.track) && cut.track > 0 ? cut.track : 0;
      const cursor = cursorByTrack.get(track) ?? 0;
      const explicitAt = Number.isFinite(cut.at) && cut.at >= 0 ? Number(cut.at) : null;
      const hasGap = explicitAt !== null && explicitAt > cursor + 1e-6;
      const hold = cut.transitionHold?.headSeconds;
      const hasHold = typeof hold === "number" && Number.isFinite(hold) && hold > 0;
      const at = hasGap || (hasHold && explicitAt !== null) ? explicitAt : cursor;
      const speed = Number.isFinite(cut.speed) && cut.speed > 0 ? cut.speed : 1;
      const freeze = Number.isFinite(cut.freeze?.duration_sec) && cut.freeze.duration_sec > 0
        ? cut.freeze.duration_sec : 0;
      const transition = cut.transition_out || cut.transitionOut;
      const overlap = Number.isFinite(transition?.duration) && transition.duration > 0
        ? transition.duration : 0;
      cursorByTrack.set(track, at + (Number(cut.out) - Number(cut.in)) / speed + freeze - overlap);
      delete copy.at;
      delete copy.track;
      if (track > 0) {
        copy.track = track;
        if (explicitAt !== null) copy.at = explicitAt;
      } else if (hasGap || (hasHold && explicitAt !== null)) {
        copy.at = explicitAt;
      }
      copy.src = cut.src || (Array.isArray(edit.sources) ? edit.sources[0] && edit.sources[0].id : "default") || "default";
      copy.in = Number(cut.in || 0);
      copy.out = Number(cut.out ?? cut.in ?? 0);
      copy.transition_out = cut.transition_out || cut.transitionOut;
      copy.id = cut.id || "cut-" + index;
      return resolvedItemAdjust(copy, adjustLutCubeTexts);
    });
  }

  function isImage(value) {
    return /\.(png|jpe?g|webp|bmp|gif)(?:$|[?#])/i.test(value);
  }

  class OsrFrameEngineRuntime {
    constructor() {
      this.canvas = document.getElementById("akari-engine");
      // ベイク（契約 §14）の透明ページは engine を持たない。無いときは合成器を作らず、
      // renderAt も何もしない（ページは overlay 1 つだけを描く）。
      if (!this.canvas) {
        this.compositor = { dispose() {} };
        this.output = { width: config.width, height: config.height, colorSpace: "bt709-limited", look: null };
        return;
      }
      const baseCompositor = new FE.WebGL2Compositor(this.canvas, { synchronization: "flush", uploadPath: "direct" });
      if (config.mediaPlaneSummary) {
        const planes = new Map([...document.querySelectorAll(".akari-media-plane")].map(canvas => [Number(canvas.dataset.akariMediaPlane), {
          canvas,
          compositor: new FE.WebGL2Compositor(canvas, { synchronization: "flush", uploadPath: "direct", transparent: true }),
        }]));
        this.compositor = {
          kind: "webgl2",
          get uploadPath() {
            return [...planes.values()].some(plane => plane.compositor.uploadPath === "copyTo")
              ? "copyTo" : baseCompositor.uploadPath;
          },
          async compose(baseFrames, layerFrames, output, metrics, plan) {
            const bands = window.__akariPartitionMediaPlanes(plan, config.mediaPlaneSummary);
            const used = new Set(bands.map(band => band.key));
            for (const [key, plane] of planes) plane.canvas.style.visibility = used.has(key) ? "visible" : "hidden";
            let surface;
            for (const band of bands) {
              const bandPlan = { ...plan,
                base: band.baseIndices.map(index => plan.base[index]),
                layers: band.entries.map(entry => entry.spec),
              };
              const bandBase = band.baseIndices.map(index => baseFrames[index]);
              const bandLayers = band.entries.map(entry => entry.baseIndex !== undefined
                ? { color: baseFrames[entry.baseIndex] } : layerFrames[entry.layerIndex]);
              if (band.key === 0) {
                surface = await baseCompositor.compose(bandBase, bandLayers, output, metrics, bandPlan);
              } else {
                const upper = await planes.get(band.key).compositor.compose(bandBase, bandLayers, output, metrics, bandPlan);
                upper.close();
              }
            }
            return surface;
          },
          dispose() {
            baseCompositor.dispose();
            for (const plane of planes.values()) plane.compositor.dispose();
          },
        };
      } else {
        this.compositor = baseCompositor;
      }
      this.metrics = new FE.FrameMetrics();
      const cuts = normalizedCuts(config.edit, config.adjustLutCubeTexts);
      const urls = new Map();
      if (Array.isArray(config.edit.sources)) {
        for (const source of config.edit.sources) {
          // Final export and export QA must decode the original, never the preview proxy.
          if (source && source.id && source.path) urls.set(String(source.id), mediaUrl(source.path));
        }
      } else if (config.edit.source && config.edit.source.path) {
        urls.set("default", mediaUrl(config.edit.source.path));
      }
      const engineLayers = (Array.isArray(config.edit.layers) ? config.edit.layers : [])
        .map((layer) => resolvedItemAdjust(layer, config.adjustLutCubeTexts))
        .map((layer) => {
        if (layer?.kind !== "filter" || layer?.filter?.type !== "lut") return layer;
        if (typeof layer.filter.cubeText !== "string") return layer;
        return {
          ...layer,
          filter: {
            type: "lut",
            lut: FE.parseCube(layer.filter.cubeText),
            intensity: Math.max(0, Math.min(1, Number(layer.filter.intensity ?? 1))),
          },
        };
      });
      for (const layer of engineLayers) {
        if (!layer || !layer.src) continue;
        urls.set(String(layer.src), mediaUrl(layer.src));
        if (layer.mask) urls.set(String(layer.mask), mediaUrl(layer.mask));
      }
      const videoSources = new Map();
      for (const [id, url] of urls) {
        if (isImage(url)) {
          const image = new FE.CachedStillImageSource(url);
          images.set(id, image);
          continue;
        }
        const pool = new FE.ClipSessionPool(id, url, { onWarning: warn });
        // capacity 1: sequential export never re-reads past frames, and every cached frame is a
        // decoder-backed clone that pins a decoder output surface; holding 12 starved the decoder
        // (10 s watchdog -> decoder recreate, 0.73 fps; issue #28). 1 keeps an LRU hit for freezes.
        const source = new FE.LookaheadFrameSource(pool, { fps: config.fps, capacity: 1 });
        pools.set(id, pool);
        lookahead.set(id, source);
        videoSources.set(id, source);
      }
      this.sources = new Map([...videoSources, ...images]);
      // GPU 経路と同じ規律: 書き出しは厳密に前方順なので、plan から外れたカットのデコーダ
      // セッションは捨てる。カット本数ぶん積み上げると長尺で RSS が hard stop に当たる
      // （issue #52。#28 の再発予防でもある）
      this.fps = Number(config.fps) > 0 ? Number(config.fps) : 30;
      this.reaper = new FE.StreamReaper(lookahead.values(), { graceFrames: Math.max(1, Math.round(this.fps)) });
      this.decoderSessions = { live: 0, released: 0 };
      // 全体 OSR（--storyboard の退避を含む）でも GPU 側と同じ仮枠カードを描く（N4）。
      const placeholderText = config.messages?.placeholderCard ?? {
        defaultName: "Placeholder",
        replaceHint: "Placeholder — add media to replace this card",
      };
      this.timeline = FE.buildResolvedTimelinePlan(cuts, {
        fps: config.fps,
        layers: engineLayers,
        placeholders: typeof FE.collectPlanPlaceholderCards === "function"
          ? FE.collectPlanPlaceholderCards(config.edit.tracks, config.fps) : [],
        placeholderText,
        onWarning: warn,
      });
      const look = config.look && typeof config.look.cubeText === "string"
        ? { lut: FE.parseCube(config.look.cubeText), intensity: Math.max(0, Math.min(1, Number(config.look.intensity ?? 1))) }
        : null;
      this.output = { width: config.width, height: config.height, colorSpace: "bt709-limited", look };
    }

    async renderAt(seconds) {
      if (!this.canvas) return;
      const clamped = Math.max(0, Math.min(Number(seconds) || 0, this.timeline.totalDuration));
      const plan = FE.evaluationPlanFromResolvedTimeline(this.timeline, Math.round(clamped * 1e6), this.sources, this.output);
      const reaped = this.reaper.reap(plan, Math.round(clamped * this.fps));
      this.decoderSessions = { live: reaped.liveStreams, released: this.reaper.released() };
      if (!config.mediaPlaneSummary && plan.base.length === 0 && plan.layers.length === 0) {
        const context = this.canvas.getContext("webgl2");
        if (context) {
          context.clearColor(0, 0, 0, 1);
          context.clear(context.COLOR_BUFFER_BIT);
        }
        return;
      }
      let frame;
      try {
        frame = await FE.evaluateFrame(plan, {
          compositor: this.compositor,
          metrics: this.metrics,
          // GPU 経路（gpu-export/src/page-runtime.js）と同じく、書き出しでは層を黙って抜かない。
          onLayerFailure(layerId, error) {
            const reason = error && error.message ? error.message : String(error);
            throw new Error(`layer ${layerId} を描けないため書き出しを中止します（層を抜いた出力は作りません）: ${reason}`);
          },
        });
      } finally {
        frame && frame.close();
      }
    }

    dispose() {
      for (const source of lookahead.values()) source.clear();
      for (const source of images.values()) source.destroy();
      for (const pool of pools.values()) pool.destroy();
      this.compositor.dispose();
    }
  }

  function animationFrames(count) {
    return new Promise((resolve) => {
      const next = (remaining) => remaining <= 0 ? resolve() : requestAnimationFrame(() => next(remaining - 1));
      next(count);
    });
  }

  const overlayFrame = document.getElementById("akari-overlays");
  const overlayFrames = [...(document.querySelectorAll?.(".akari-overlay-frame") ?? [])];
  const activeOverlayFrames = overlayFrames.length ? overlayFrames : overlayFrame ? [overlayFrame] : [];
  const stampRow = document.getElementById("akari-stamp");
  let engineRuntime;

  // 3D ランタイムは iframe の中で `[akari-three]` 付きの警告を出す。run.json の warnings へ
  // 1 回ずつ載せるため、シートが溜めた警告を取り出す（ready より前の分もここで拾える）。
  // 文言はそのまま（既存の警告の形を変えない）。
  const threeWarningMessages = new Set();
  function collectThreeWarnings() {
    for (const frame of activeOverlayFrames) {
      try {
        const queued = frame.contentWindow?.akari?.threeRuntime?.drainWarnings?.();
        for (const message of Array.isArray(queued) ? queued : []) {
          if (threeWarningMessages.has(message)) continue;
          threeWarningMessages.add(message);
          warnings.push(message);
        }
      } catch { /* An inaccessible iframe must not stop the export. */ }
    }
  }

  function warnCaptionAnimatorOnce(code, message) {
    if (captionAnimatorWarnings.has(code)) return;
    captionAnimatorWarnings.add(code);
    warn(`${code}: ${message}`);
  }

  function applyCaptionAnimators(seconds) {
    if (!config.captionAnimators) return;
    const roots = new Map(activeOverlayFrames.flatMap(frame =>
      Array.from(frame.contentDocument.querySelectorAll("[data-overlay-id]"),
        root => [root.getAttribute("data-overlay-id"), root])));
    for (const [id, declaration] of Object.entries(config.captionAnimators)) {
      if (seconds < declaration.start || seconds >= declaration.start + declaration.duration) continue;
      const root = roots.get(id);
      if (!root) {
        warnCaptionAnimatorOnce("animator.missing-overlay", `caption overlay ${id} was not found`);
        continue;
      }
      FE.applyCaptionAnimatorDom(root, {
        animators: declaration.animator,
        keyframes: declaration.keyframes,
        cueLocalSeconds: seconds - declaration.start,
        cueDurationSec: declaration.duration,
        // 袋 item の点は cue が切り替わってもリセットしない。
        keyframeOffsetSeconds: declaration.start - (declaration.animatorStart ?? declaration.start),
        fps: config.fps,
        outputWidth: config.width,
        warn: warnCaptionAnimatorOnce,
      });
    }
  }

  window.__akariReady = (async () => {
    await document.fonts.ready;
    await Promise.all(activeOverlayFrames.map(frame => new Promise((resolve) => {
      if (frame.contentDocument && frame.contentDocument.readyState === "complete") resolve();
      else frame.addEventListener("load", resolve, { once: true });
    })));
    await Promise.all(activeOverlayFrames.map(frame => frame.contentWindow.__akariReady));
    // シートの ready で最初の描画が終わっているので、そこまでの警告を回収する。
    collectThreeWarnings();
    engineRuntime = new OsrFrameEngineRuntime();
    await engineRuntime.renderAt(0);
    await engineRuntime.renderAt(0);
    if (config.captionAnimators) {
      await Promise.all(activeOverlayFrames.map(frame => frame.contentWindow.__akariSeek(0)));
      applyCaptionAnimators(0);
    }
    await animationFrames(2);
    return true;
  })();

  window.__akariSeek = async function (seconds, frameNumber) {
    await window.__akariReady;
    await engineRuntime.renderAt(seconds);
    const results = await Promise.all(activeOverlayFrames.map(frame => frame.contentWindow.__akariSeek(seconds)));
    // シークの描画で出た警告（地形の視野外など）を回収する。
    collectThreeWarnings();
    applyCaptionAnimators(seconds);
    // ベイク（契約 §14）は stamp 行を持たない。既定の OSR ページは必ず stamp 行を持つので
    // このガードは通常経路の挙動を変えない（null のときだけ書き込みを飛ばす）。
    if (stampRow) stampRow.style.backgroundColor = window.__akariEncodeStamp(frameNumber).css;
    await animationFrames(2);
    return {
      warnings: warnings.concat(results.flatMap(result => result && Array.isArray(result.warnings) ? result.warnings : [])),
      // RSS はデコーダセッション数に比例して伸びる（issue #28 / #52）。run.json の memory へ運ぶ
      decoderSessions: engineRuntime.decoderSessions,
    };
  };

  window.__akariSettle = async function () {
    await animationFrames(2);
  };

  window.__akariStampDiagnostics = function (seconds) {
    const overlays = [];
    for (const frame of activeOverlayFrames) {
      try {
        const blend = frame.dataset?.blend ?? "normal";
        const roots = frame.contentDocument.querySelectorAll("[data-overlay-id]");
        for (const root of roots) {
          try {
            const start = Number(root.getAttribute("data-start"));
            const duration = Number(root.getAttribute("data-duration"));
            const timed = root.hasAttribute("data-start") && root.hasAttribute("data-duration")
              && Number.isFinite(start) && Number.isFinite(duration)
              && start <= seconds && seconds < start + duration;
            if (!timed && !root.hasAttribute("data-akari-active")) continue;
            const cssFeatures = new Set();
            // Match gpu-export eligibility's advanced-css conditions without importing its dependent module.
            const elements = [root, ...root.querySelectorAll("*")];
            for (const element of elements.slice(0, 4_000)) {
              try {
                const style = frame.contentWindow.getComputedStyle(element);
                const blendMode = style.getPropertyValue("mix-blend-mode");
                if (blendMode && blendMode !== "normal") cssFeatures.add(`mix-blend-mode: ${blendMode}`);
                const filter = style.getPropertyValue("filter");
                if (filter && filter !== "none") cssFeatures.add("filter");
                const backdropFilter = style.getPropertyValue("backdrop-filter");
                if (backdropFilter && backdropFilter !== "none") cssFeatures.add("backdrop-filter");
                if (["mask-image", "-webkit-mask-image"].some((name) => {
                  const value = style.getPropertyValue(name);
                  return value && value !== "none";
                })) cssFeatures.add("mask");
                const clipPath = style.getPropertyValue("clip-path");
                if (clipPath && clipPath !== "none") cssFeatures.add("clip-path");
              } catch { /* Inaccessible or detached element. */ }
            }
            if (root.querySelector("script[data-akari-3d-scene], canvas")) cssFeatures.add("3d-scene");
            overlays.push({ id: root.getAttribute("data-overlay-id"), blend, cssFeatures: [...cssFeatures].slice(0, 8) });
          } catch { /* An invalid overlay must not prevent reporting its siblings. */ }
        }
      } catch { /* An inaccessible iframe must not hide other diagnostics. */ }
    }
    return { overlays };
  };

  window.addEventListener("beforeunload", () => engineRuntime && engineRuntime.dispose(), { once: true });
})();
