(function () {
  "use strict";

  const pageConfig = window.__AKARI_GPU_CONFIG__;
  const FE = window.AkariFrameEngine;
  const bridge = window.akariGpu;
  const warnings = [];
  let activeEngine = null;
  let activeConfig = null;
  const captionAnimatorWarnings = new Set();
  const pools = new Map();
  const lookahead = new Map();
  const images = new Map();
  const captionFontCheckCache = new Map();
  let captionEncodedFontPromise = null;
  const captionEncodedFonts = new Map();

  const CAPTION_MEASURE_MAX_ATTEMPTS = 32;
  const CAPTION_MEASURE_UNSTABLE_REASON = "caption-measure-unstable";
  const HEVC_UNSUPPORTED_REASON = "hevc-unsupported";
  const CAPTION_MEASURE_DIFF_LIMIT = 20;
  const CAPTION_MEASURE_DIFF_MARKER = "AKARI_CAPTION_MEASURE_DIFFS:";
  const GPU_DIAGNOSTICS_MARKER = "AKARI_GPU_DIAGNOSTICS:";
  const THREE_ERROR_MARKER = "AKARI_THREE_ERROR:";
  const CAPTION_RECT_KEYS = ["x", "y", "width", "height", "right", "bottom"];
  const CAPTION_BATCH_MAX_UNITS = 8;
  const CAPTION_BATCH_MAX_HEIGHT_PX = 4096;
  const CAPTION_PREFETCH_MAX_BYTES = 256 * 1024 * 1024;
  const CAPTION_FONT_PLACEHOLDER = "/caption-font.ttf";
  const CAPTION_FONT_URL = /\/caption-font(?:\.ttf|s\/[A-Za-z0-9/_%.+-]+)/gu;
  const CAPTION_MEASURE_ROOT_CLASS = "akari-measure-root";

  const macrotaskResolvers = [];
  const macrotaskChannel = new MessageChannel();
  macrotaskChannel.port1.onmessage = () => macrotaskResolvers.shift()?.();

  function yieldMacrotask() {
    return new Promise((resolve) => {
      macrotaskResolvers.push(resolve);
      macrotaskChannel.port2.postMessage(0);
    });
  }

  async function waitForEncoderQueueBelow(encoder, limit) {
    if (typeof encoder.waitForQueueBelow === "function") {
      await encoder.waitForQueueBelow(limit);
      return;
    }
    while (encoder.encodeQueueSize > limit) await yieldMacrotask();
  }

  function warn(message, detail) {
    if (detail?.code === "long-gop" && pageConfig.messages?.longGop) {
      message = pageConfig.messages.longGop
        .replaceAll("{id}", String(detail.id))
        .replaceAll("{gopSeconds}", Number(detail.gopSeconds).toFixed(3));
    }
    warnings.push(String(message));
    console.warn("[akari-gpu]", message);
  }

  function describeRunError(error) {
    if (error instanceof Error) {
      const causes = [];
      const seen = new Set([error]);
      let cause = error.cause;
      while (cause !== undefined && causes.length < 5 && !seen.has(cause)) {
        seen.add(cause);
        causes.push(cause instanceof Error ? `${cause.name}: ${cause.message}` : describeRunError(cause));
        cause = cause && typeof cause === "object" ? cause.cause : undefined;
      }
      return [error.message, ...causes.map((value) => `caused by: ${value}`)].join("\n");
    }
    if (error && typeof error === "object") {
      let json;
      try { json = JSON.stringify(error); } catch { json = "[unserializable object]"; }
      const fields = ["name", "message", "reason", "code", "stack"]
        .filter((key) => error[key] !== undefined).map((key) => `${key}: ${String(error[key])}`);
      return [...fields, (json ?? "[unserializable object]").slice(0, 2048)].join("; ").replaceAll("[object Object]", "[unserializable object]");
    }
    return String(error);
  }

  function decoderRecord(config, engine) {
    const summary = engine?.prefetchSummary();
    return {
      stallMs: config?.decoder?.stallMs ?? 2_000,
      recoveryAttempts: config?.decoder?.recoveryAttempts ?? 1,
      tickTimeoutMs: config?.decoder?.tickTimeoutMs ?? 10_000,
      recoveries: summary?.decoderRecoveries ?? 0,
      recoveryFailures: summary?.decoderRecoveryFailures ?? 0,
    };
  }

  function collectRendererInfo(canvas) {
    const gl = canvas.getContext("webgl2");
    if (!gl) return null;
    try {
      const extension = gl.getExtension("WEBGL_debug_renderer_info");
      if (!extension) return null;
      const vendor = gl.getParameter(extension.UNMASKED_VENDOR_WEBGL);
      const renderer = gl.getParameter(extension.UNMASKED_RENDERER_WEBGL);
      return typeof vendor === "string" && typeof renderer === "string" ? { vendor, renderer } : null;
    } catch {
      return null;
    }
  }

  // unsupported の診断用: 実際に probe した codec 文字列（level 導出後）と解像度・fps・ビットレートを添える。
  // level 導出が throw する寸法（Level 6.2 超）でもここは診断文なので落とさない。
  function describeEncoderTarget(config) {
    const width = config.outputWidth ?? config.width;
    const height = config.outputHeight ?? config.height;
    let codec = config.codec === "hevc" ? "hvc1.?" : "avc1.?";
    try {
      if (config.codec === "hevc" && typeof FE.hevcEncoderCodecString === "function") {
        codec = FE.hevcEncoderCodecString({ width, height, fps: config.fps });
      } else if (typeof FE.h264CodecString === "function") {
        codec = FE.h264CodecString({ width, height, fps: config.fps, bitrate: config.bitrate });
      }
    } catch (error) {
      codec = `no-level: ${error?.message ?? error}`;
    }
    return `${codec} ${width}x${height}@${config.fps}fps ${config.bitrate}bps`;
  }

  async function collectEncoderSupport(config) {
    const base = {
      width: config.outputWidth ?? config.width,
      height: config.outputHeight ?? config.height,
      fps: config.fps,
      bitrate: config.bitrate,
      codec: config.codec ?? "h264",
    };
    const probe = async (hardwareAcceleration) => {
      try {
        return await FE.WebCodecsH264Encoder.isSupported({ ...base, hardwareAcceleration });
      } catch {
        return false;
      }
    };
    const [hardware, software] = await Promise.all([
      probe("prefer-hardware"),
      probe("prefer-software"),
    ]);
    return { "prefer-hardware": hardware, "prefer-software": software };
  }

  function scaleSurfaceForEncode(finalCanvas, config, reusableCanvas = null) {
    const width = config.outputWidth ?? config.width;
    const height = config.outputHeight ?? config.height;
    if (width === config.width && height === config.height) return finalCanvas;
    const scaled = reusableCanvas ?? new OffscreenCanvas(width, height);
    if (scaled.width !== width) scaled.width = width;
    if (scaled.height !== height) scaled.height = height;
    const context = scaled.getContext("2d");
    if (!context) throw new Error("GPU output scale requires an OffscreenCanvas 2D context");
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.clearRect(0, 0, width, height);
    context.drawImage(finalCanvas, 0, 0, width, height);
    return scaled;
  }

  const LUMA_BLOCK_SIZE = 16;

  class CanvasLumaReducer {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.blocksX = Math.ceil(width / LUMA_BLOCK_SIZE);
      this.blocksY = Math.ceil(height / LUMA_BLOCK_SIZE);
      this.blockCount = this.blocksX * this.blocksY;
      this.canvas = new OffscreenCanvas(1, 1);
      this.contextLost = false;
      this.onContextLost = () => { this.contextLost = true; };
      this.canvas.addEventListener("webglcontextlost", this.onContextLost);
      this.gl = this.canvas.getContext("webgl2");
      if (!this.gl) throw new Error("WebGL2 luma reduction is unavailable");
      const gl = this.gl;
      const vertex = compileShader(gl, gl.VERTEX_SHADER, `#version 300 es
        precision highp float;
        precision highp int;
        uniform sampler2D u_source;
        uniform ivec2 u_size;
        uniform int u_blocks_x;
        out vec2 v_min_max;
        void main() {
          int block_x = gl_VertexID % u_blocks_x;
          int block_y = gl_VertexID / u_blocks_x;
          ivec2 origin = ivec2(block_x, block_y) * ${LUMA_BLOCK_SIZE};
          float ymin = 255.0;
          float ymax = 0.0;
          for (int y = 0; y < ${LUMA_BLOCK_SIZE}; y++) {
            for (int x = 0; x < ${LUMA_BLOCK_SIZE}; x++) {
              ivec2 point = origin + ivec2(x, y);
              if (point.x < u_size.x && point.y < u_size.y) {
                vec3 rgb = texelFetch(u_source, point, 0).rgb;
                float value = 16.0 + 219.0 * dot(rgb, vec3(0.2126, 0.7152, 0.0722));
                ymin = min(ymin, value);
                ymax = max(ymax, value);
              }
            }
          }
          v_min_max = vec2(ymin, ymax);
          gl_Position = vec4(0.0);
        }
      `);
      const fragment = compileShader(gl, gl.FRAGMENT_SHADER, `#version 300 es
        precision highp float;
        out vec4 color;
        void main() { color = vec4(0.0); }
      `);
      this.program = gl.createProgram();
      gl.attachShader(this.program, vertex);
      gl.attachShader(this.program, fragment);
      gl.transformFeedbackVaryings(this.program, ["v_min_max"], gl.INTERLEAVED_ATTRIBS);
      gl.linkProgram(this.program);
      gl.deleteShader(vertex);
      gl.deleteShader(fragment);
      if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) {
        throw new Error(`luma reduction link failed: ${gl.getProgramInfoLog(this.program) ?? "unknown"}`);
      }
      this.uniforms = {
        source: gl.getUniformLocation(this.program, "u_source"),
        size: gl.getUniformLocation(this.program, "u_size"),
        blocksX: gl.getUniformLocation(this.program, "u_blocks_x"),
      };
      this.texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      this.buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, this.blockCount * 2 * Float32Array.BYTES_PER_ELEMENT, gl.STREAM_READ);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      this.values = new Float32Array(this.blockCount * 2);
      this.pending = null;
      this.ymin = [];
      this.ymax = [];
      this.captureCount = 0;
      this.resolveCount = 0;
    }

    capture(frameNumber, sourceCanvas) {
      if (this.pending) this.resolvePending();
      const gl = this.gl;
      this.assertContextAvailable("capture");
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
      gl.useProgram(this.program);
      gl.uniform1i(this.uniforms.source, 0);
      gl.uniform2i(this.uniforms.size, this.width, this.height);
      gl.uniform1i(this.uniforms.blocksX, this.blocksX);
      // A transform-feedback output must not remain bound to ARRAY_BUFFER while drawing.
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, this.buffer);
      gl.enable(gl.RASTERIZER_DISCARD);
      gl.beginTransformFeedback(gl.POINTS);
      gl.drawArrays(gl.POINTS, 0, this.blockCount);
      gl.endTransformFeedback();
      gl.disable(gl.RASTERIZER_DISCARD);
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
      gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, null);
      this.pending = { frameNumber, sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) };
      gl.flush();
      if (this.captureCount === 0) this.assertNoGlError("first capture");
      this.captureCount += 1;
    }

    resolvePending() {
      const pending = this.pending;
      if (!pending) return;
      const gl = this.gl;
      this.assertContextAvailable("resolve");
      const wait = gl.clientWaitSync(pending.sync, 0, 0);
      if (wait === gl.WAIT_FAILED) throw new Error("luma reduction fence wait failed");
      if (wait === gl.TIMEOUT_EXPIRED) gl.flush();
      try {
        // The indexed transform-feedback binding was cleared after draw; bind only for this read.
        gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
        gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, null);
        gl.bindBuffer(gl.COPY_READ_BUFFER, this.buffer);
        gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, this.values);
      } finally {
        gl.bindBuffer(gl.COPY_READ_BUFFER, null);
        gl.deleteSync(pending.sync);
        this.pending = null;
      }
      if (this.resolveCount === 0) this.assertNoGlError("first resolve");
      else this.assertContextAvailable("resolve read");
      this.resolveCount += 1;
      let ymin = 255;
      let ymax = 0;
      for (let index = 0; index < this.values.length; index += 2) {
        ymin = Math.min(ymin, this.values[index]);
        ymax = Math.max(ymax, this.values[index + 1]);
      }
      this.ymin[pending.frameNumber] = clampByte(Math.round(ymin));
      this.ymax[pending.frameNumber] = clampByte(Math.round(ymax));
    }

    finish(expectedFrames) {
      this.resolvePending();
      if (this.ymin.length !== expectedFrames || this.ymax.length !== expectedFrames
        || this.ymin.some((value) => !Number.isInteger(value))
        || this.ymax.some((value) => !Number.isInteger(value))) {
        throw new Error(`luma reduction frame mismatch: expected ${expectedFrames}, got ${this.ymin.length}`);
      }
      this.assertNoGlError("finish");
      return { ymin: this.ymin, ymax: this.ymax };
    }

    dispose() {
      this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
      if (!this.gl.isContextLost()) {
        if (this.pending?.sync) this.gl.deleteSync(this.pending.sync);
        this.gl.bindBufferBase(this.gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
        this.gl.bindBuffer(this.gl.TRANSFORM_FEEDBACK_BUFFER, null);
        this.gl.bindBuffer(this.gl.ARRAY_BUFFER, null);
        this.gl.bindBuffer(this.gl.COPY_READ_BUFFER, null);
        this.gl.deleteBuffer(this.buffer);
        this.gl.deleteTexture(this.texture);
        this.gl.deleteProgram(this.program);
      }
      this.pending = null;
    }

    assertContextAvailable(stage) {
      const gl = this.gl;
      if (this.contextLost || gl.isContextLost()) throw new Error(`luma reduction context lost during ${stage}`);
    }

    assertNoGlError(stage) {
      const gl = this.gl;
      this.assertContextAvailable(stage);
      const error = gl.getError();
      if (error !== gl.NO_ERROR) throw new Error(`luma reduction GL error 0x${error.toString(16)} after ${stage}`);
    }
  }

  function compileShader(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const message = gl.getShaderInfoLog(shader) ?? "unknown";
      gl.deleteShader(shader);
      throw new Error(`luma reduction shader failed: ${message}`);
    }
    return shader;
  }

  function clampByte(value) {
    return Math.max(0, Math.min(255, value));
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
    const cursorByTrack = new Map();
    return (Array.isArray(edit.cuts) ? edit.cuts : []).map((cut, index) => {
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

  class GpuFrameEngineRuntime {
    constructor(config) {
      this.canvas = document.getElementById("akari-engine");
      const baseCompositor = new FE.WebGL2Compositor(this.canvas, { synchronization: "flush", uploadPath: "direct" });
      this.mediaPlanes = new Map();
      this.activeMediaBands = new Set();
      if (config.mediaPlanes && config.mediaPlanes.bands.length > 1) {
        this.mediaPlanes = new Map([...document.querySelectorAll(".akari-media-plane")].map(canvas => [Number(canvas.dataset.akariMediaPlane), {
          canvas,
          compositor: new FE.WebGL2Compositor(canvas, { synchronization: "flush", uploadPath: "direct", transparent: true }),
        }]));
        const planes = this.mediaPlanes;
        const runtime = this;
        this.compositor = {
          kind: "webgl2",
          get uploadPath() {
            return [...planes.values()].some(plane => plane.compositor.uploadPath === "copyTo")
              ? "copyTo" : baseCompositor.uploadPath;
          },
          async compose(baseFrames, layerFrames, output, metrics, plan) {
            const bands = window.__akariPartitionMediaPlanes(plan, config.mediaPlanes.summary);
            runtime.activeMediaBands = new Set(bands.map(band => band.key));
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
                const plane = planes.get(band.key);
                if (!plane) throw new Error(`media plane ${band.key} is missing`);
                const upper = await plane.compositor.compose(bandBase, bandLayers, output, metrics, bandPlan);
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
        if (!urls.has(String(layer.src))) urls.set(String(layer.src), mediaUrl(layer.src));
        if (layer.mask && !urls.has(String(layer.mask))) urls.set(String(layer.mask), mediaUrl(layer.mask));
      }
      const videoSources = new Map();
      for (const [id, url] of urls) {
        if (isImage(url)) {
          const image = new FE.CachedStillImageSource(url);
          images.set(id, image);
        } else {
          const pool = new FE.ClipSessionPool(id, url, {
            onWarning: warn,
            ...(config.decoder ? {
              tickTimeoutMs: config.decoder.tickTimeoutMs,
              decoderStallMs: config.decoder.stallMs,
              decoderRecoveryAttempts: config.decoder.recoveryAttempts,
              decoderRecoveryBackoffMs: config.decoder.recoveryBackoffMs,
            } : {}),
          });
          // capacity 1: sequential export never re-reads past frames, and every cached frame is a
          // decoder-backed clone that pins a decoder output surface; holding 12 starved the decoder
          // (10 s watchdog -> decoder recreate, 0.73 fps; issue #28). 1 keeps an LRU hit for freezes.
          const source = new FE.LookaheadFrameSource(pool, { fps: config.fps, capacity: 1 });
          pools.set(id, pool);
          lookahead.set(id, source);
          videoSources.set(id, source);
        }
      }
      this.sources = new Map([...videoSources, ...images]);
      // 書き出しは厳密に前方順なので、plan から外れたカットのデコーダセッションは捨ててよい。
      // 捨てないとカット本数ぶんのセッションが最後まで積み上がり、長尺で RSS が hard stop に
      // 当たって成果物ゼロで終わる（issue #52）。grace は 1 秒 — トランジションの送出側は
      // plan に載るので 0 でも壊れないが、数フレームだけ間の空く層で fork をやり直さないため。
      this.fps = Number(config.fps) > 0 ? Number(config.fps) : 30;
      this.reaper = new FE.StreamReaper(lookahead.values(), { graceFrames: Math.max(1, Math.round(this.fps)) });
      this.decoderSessions = { live: 0, released: 0 };
      this.timeline = FE.buildResolvedTimelinePlan(normalizedCuts(config.edit, config.adjustLutCubeTexts), {
        fps: config.fps,
        layers: engineLayers,
        placeholders: typeof FE.collectPlanPlaceholderCards === "function"
          ? FE.collectPlanPlaceholderCards(config.edit.tracks, config.fps) : [],
        placeholderText: config.messages?.placeholderCard,
        onWarning: warn,
      });
      const look = config.look && typeof config.look.cubeText === "string"
        ? { lut: FE.parseCube(config.look.cubeText), intensity: Math.max(0, Math.min(1, Number(config.look.intensity ?? 1))) }
        : null;
      this.output = { width: config.width, height: config.height, colorSpace: "bt709-limited", look };
    }

    async frameAt(seconds) {
      const clamped = Math.max(0, Math.min(Number(seconds) || 0, this.timeline.totalDuration));
      const plan = FE.evaluationPlanFromResolvedTimeline(this.timeline, Math.round(clamped * 1e6), this.sources, this.output);
      // 新しい decode が始まる前に空ける（評価の後ろに置くと、解放したいフレームと新しい
      // フレームが同時に生きる瞬間ができる）
      const reaped = this.reaper.reap(plan, Math.round(clamped * this.fps));
      this.decoderSessions = { live: reaped.liveStreams, released: this.reaper.released() };
      return FE.evaluateFrame(plan, {
        compositor: this.compositor,
        metrics: this.metrics,
        // frame-engine は層 1 枚の準備失敗（画像 404・decode 失敗など）をその層だけ抜いて続行する。
        // プレビューにはそれが正しいが、書き出しで黙って抜くと写真の無い MP4 が completed になる
        // （run.json の skippedLayers にしか残らない）。書き出しは層 id と原因を載せてここで止める。
        onLayerFailure(layerId, error) {
          const reason = error && error.message ? error.message : String(error);
          // OSR へ逃がす理由（FALLBACK_REASONS）には含めない: 入力の不備なので OSR でも同じく描けない。
          throw new Error(`layer ${layerId} を描けないため書き出しを中止します（層を抜いた出力は作りません）: ${reason}`);
        },
      });
    }

    prefetchSummary() {
      return this.disposedPrefetchSummary ?? FE.summarizePrefetchStats(
        [...pools.values()].map((pool) => pool.rangeFetchStats()).filter(Boolean),
      );
    }

    dispose() {
      this.disposedPrefetchSummary = this.prefetchSummary();
      for (const source of lookahead.values()) source.clear();
      for (const source of images.values()) source.destroy();
      for (const pool of pools.values()) pool.destroy();
      this.compositor.dispose();
    }
  }

  function serializeHtmlToXhtml(html) {
    const documentValue = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
    return new XMLSerializer().serializeToString(documentValue.body)
      .replace(/^<body[^>]*>/u, "")
      .replace(/<\/body>$/u, "");
  }

  // CSS 変数は SVG foreignObject の style="..." 属性へ文字列連結で埋まるので、XML 属性を壊す
  // 4 文字（& " < >）を実体参照にする。legacy の rasterize.mjs escapeAttribute と同じ規律。
  // 例: font_family の "Noto Sans JP" の二重引用符は、素通しすると属性を閉じて SVG 全体が
  // parsererror になり、解像度に関係なく書き出しが失敗する。
  function escapeAttributeValue(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll('"', "&quot;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
  }

  function varsCss(vars) {
    return Object.entries(vars || {})
      .filter(([name]) => /^--[a-z0-9_-]+$/i.test(name))
      .map(([name, value]) => `${name}:${escapeAttributeValue(String(value).replace(/[;{}]/g, ""))}`)
      .join(";");
  }

  // Same declarations as varsCss, but for a CSSOM write (element.style.cssText). The XML entity
  // escaping in varsCss is right only inside a serialized style="..." attribute; in cssText it turns
  // `"AKARI Noto Sans"` into `&quot;AKARI Noto Sans&quot;`, an invalid font-family, so the measure
  // root laid out with a fallback font while the raster used the real one (stroke/fill drift).
  function varsCssText(vars) {
    return Object.entries(vars || {})
      .filter(([name]) => /^--[a-z0-9_-]+$/i.test(name))
      .map(([name, value]) => `${name}:${String(value).replace(/[;{}]/g, "")}`)
      .join(";");
  }

  function dedupeFontSample(text) {
    const sample = [...new Set(Array.from(text || ""))].join("");
    return sample || "字幕";
  }

  // source.params を data-akari-slot へ注入する（issue #32）。legacy の rasterize.mjs と同じ
  // window.akari.slotParams.renderTextSlots を通し、params の無い断片は文字列をそのまま返す
  // （params 無しの経路のバイト同一性を保つ）。runtime が無いのに params があるのは page-builder の
  // 取りこぼしなので、黙って既定文言を焼かず fail-closed にする。
  function applyTextSlotParams(html, params) {
    if (!params || typeof params !== "object" || Array.isArray(params) || Object.keys(params).length === 0) return html;
    const slotParams = window.akari && window.akari.slotParams;
    if (!slotParams || typeof slotParams.renderTextSlots !== "function") {
      throw new Error("text slot params were declared but the slot-params runtime is not loaded");
    }
    const documentValue = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
    return slotParams.renderTextSlots(documentValue.body, params).innerHTML;
  }

  function foreignObjectSvg(html, width, height, extraCss, vars) {
    const xhtml = serializeHtmlToXhtml(html);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <foreignObject width="100%" height="100%">
        <div xmlns="http://www.w3.org/1999/xhtml" class="akari-sprite-root" style="position:relative;width:${width}px;height:${height}px;overflow:visible;background:transparent;container-type:size;transform:translate(var(--x, 0px), var(--y, 0px)) rotate(var(--rotate, 0deg)) scale(var(--scale-x, var(--scale, 1)), var(--scale-y, var(--scale, 1)));transform-origin:center;${varsCss(vars)}">
          <style>html,body{margin:0;width:100%;height:100%;overflow:hidden}*{box-sizing:border-box}${extraCss}</style>${xhtml}
        </div>
      </foreignObject>
    </svg>`;
  }

  async function rasterizeSprite(value, config) {
    const settled = value.motion?.in?.duration_sec ?? value.motion?.in?.durationSec ?? 0.18;
    const css = `.akari-sprite-root,.akari-sprite-root *{animation-play-state:paused!important;animation-delay:-${Math.max(0, Number(settled) || 0)}s!important}`;
    const svg = foreignObjectSvg(applyTextSlotParams(value.html, value.params), config.width, config.height, css, value.vars);
    const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
    const parserError = parsed.querySelector("parsererror");
    if (parserError) throw new Error(`sprite ${value.id} SVG parsererror: ${parserError.textContent}`);
    const image = new Image();
    image.decoding = "sync";
    const loaded = new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error(`sprite ${value.id} image load failed`));
    });
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await loaded;
    if (image.naturalWidth === 0 || image.naturalHeight === 0) throw new Error(`sprite ${value.id} decoded empty`);
    const canvas = document.createElement("canvas");
    canvas.width = config.width;
    canvas.height = config.height;
    const context = canvas.getContext("2d", { alpha: true });
    if (!context) throw new Error("sprite 2D canvas is unavailable");
    context.clearRect(0, 0, config.width, config.height);
    context.drawImage(image, 0, 0, config.width, config.height);
    return canvas;
  }

  const CAPTION_WORD_FREEZE_CSS = `
    .akari-caption__tok--karaoke{animation:none!important}
    .akari-caption__tok--karaoke-smooth::after{display:none!important}
    .akari-caption__tok--pop{animation:none!important}
    .akari-caption__tok--reveal-word{animation:none!important;opacity:1!important}
    .akari-caption__emphasis-char{animation:none!important;opacity:1!important}
    .akari-caption__tok--size-pulse{animation:none!important}
    .akari-caption__reveal-group{animation:none!important;opacity:1!important}`;
  // Text animation is sampled by captionMotionAt. Bake only the plate's unanimated
  // appearance; otherwise paused animations can leave a transform in the texture.
  const CAPTION_MOTION_FREEZE_CSS = `.akari-caption__plate{animation:none!important}`
    + `.akari-caption__type-char{animation:none!important;opacity:1!important}`;

  function captionHtmlWithUnitMarkers(html, animators) {
    if (!html.includes("akari-caption__reveal-group") && !animators?.length) return html;
    const parsed = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
    // Plain compatibility HTML has no word spans. Add them only to the animator raster.
    if (animators?.length && !parsed.body.querySelector(".akari-caption__tok")) {
      for (const line of parsed.body.querySelectorAll(".akari-caption__line")) {
        const words = new Intl.Segmenter(undefined, { granularity: "word" }).segment(line.textContent);
        line.replaceChildren(...Array.from(words, ({ segment }) => {
          const span = parsed.createElement("span");
          span.className = "akari-caption__tok";
          span.textContent = segment;
          return span;
        }));
      }
    }
    for (const [index, group] of [...parsed.body.querySelectorAll(".akari-caption__reveal-group")].entries()) {
      group.setAttribute("data-akari-unit", String(index));
    }
    return parsed.body.innerHTML;
  }

  function captionUnitCss(unitIndex) {
    return unitIndex === null ? "" : `
      .akari-caption__reveal-group[data-akari-unit]:not([data-akari-unit="${unitIndex}"]){visibility:hidden!important}`;
  }

  function captionRoot(value, config, html, extraCss) {
    const root = document.createElement("div");
    root.className = CAPTION_MEASURE_ROOT_CLASS;
    root.style.cssText = `position:fixed;left:0;top:0;width:${config.width}px;height:${config.height}px;overflow:hidden;`
      + `background:transparent;container-type:size;visibility:hidden;pointer-events:none;${varsCssText(value.vars)}`;
    root.innerHTML = `<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}${extraCss}</style>${html}`;
    document.body.appendChild(root);
    return root;
  }

  // SVG foreignObject does not run the phase script in a caption fragment. Resolve
  // the same line coordinates in the measured DOM before serializing the texture.
  function captionRichPhaseHtml(value, config, html, extraCss) {
    const root = captionRoot(value, config, html, extraCss);
    try {
      const caption = root.querySelector('.akari-caption--rich');
      if (caption) {
        const fillType = caption.getAttribute('data-rich-fill-type');
        const gradient = fillType === 'gradient';
        const pattern = fillType === 'pattern';
        const patternGradient = pattern && caption.getAttribute('data-rich-pattern-bg') === 'gradient';
        const patternId = caption.getAttribute('data-rich-pattern-id');
        const thunder = patternId === 'thunder';
        const fragmentPattern = pattern && (patternId === 'diamond' || patternId === 'dot' || patternId === 'gingham');
        for (const line of caption.querySelectorAll('.akari-caption__line,.akari-caption__resolved-line')) {
          const lineRect = line.getBoundingClientRect();
          for (const fill of line.querySelectorAll('.akari-caption__rich-fill')) {
            const rect = fill.getBoundingClientRect();
            const x = Number((lineRect.left - rect.left).toFixed(3));
            const y = Number((lineRect.top - rect.top).toFixed(3));
            const patternPosition = `${Number((x + (thunder ? 4 : 0)).toFixed(3))}px ${Number((y + (thunder ? 2 : 0)).toFixed(3))}px`;
            if (fragmentPattern) {
              const position = `${x}px ${y}px`;
              const sizes = getComputedStyle(fill).backgroundSize.split(',').map(part => part.trim());
              const halfTile = Number.parseFloat(sizes[0]) / 2;
              const positions = patternId === 'diamond' ? [position, position, position, position]
                : patternId === 'dot' ? [position, `${Number((x + halfTile).toFixed(3))}px ${Number((y + halfTile).toFixed(3))}px`, position]
                  : [position, position, position];
              fill.style.setProperty('--caption-rich-fill-position', positions.join(', '));
              const lineSize = `${Number(lineRect.width.toFixed(3))}px ${Number(lineRect.height.toFixed(3))}px`;
              fill.style.setProperty('--caption-rich-fill-size', sizes.map(size => size === '100% 100%' ? lineSize : size).join(', '));
              continue;
            }
            fill.style.setProperty('--caption-rich-fill-position', patternGradient
              ? `${patternPosition}, ${x}px ${y}px`
              : pattern ? patternPosition : `${x}px ${y}px`);
            if (gradient) fill.style.setProperty('--caption-rich-fill-size',
              `${Number(lineRect.width.toFixed(3))}px ${Number(lineRect.height.toFixed(3))}px`);
            if (patternGradient) {
              const tile = getComputedStyle(fill).backgroundSize.split(',')[0];
              fill.style.setProperty('--caption-rich-fill-size',
                `${tile}, ${Number(lineRect.width.toFixed(3))}px ${Number(lineRect.height.toFixed(3))}px`);
            }
          }
        }
      }
      window.__akariCaptionOutlineRuntime.bake(root);
      root.querySelector('style')?.remove();
      root.querySelectorAll('script[data-akari-rich-phase]').forEach(script => script.remove());
      return root.innerHTML;
    } finally {
      root.remove();
    }
  }

  function captionMeasurementKey(value, config, html, cssVariants, unitIndex) {
    return JSON.stringify([
      config.width,
      config.height,
      varsCss(value.vars),
      html,
      unitIndex,
      cssVariants,
    ]);
  }

  function relativeRect(rect, origin) {
    return {
      x: rect.left - origin.left,
      y: rect.top - origin.top,
      width: rect.width,
      height: rect.height,
      right: rect.right - origin.left,
      bottom: rect.bottom - origin.top,
    };
  }

  function expandedCaptionRunRect(rect, rawOutset, rawRotation) {
    const outset = Number.isFinite(rawOutset) ? Math.max(0, rawOutset) : 0;
    const angle = (Number.isFinite(rawRotation) ? rawRotation : 0) * Math.PI / 180;
    const width = Math.abs((rect.width + 2 * outset) * Math.cos(angle))
      + Math.abs((rect.height + 2 * outset) * Math.sin(angle));
    const height = Math.abs((rect.height + 2 * outset) * Math.cos(angle))
      + Math.abs((rect.width + 2 * outset) * Math.sin(angle));
    return { x: rect.x + (rect.width - width) / 2,
      y: rect.y + (rect.height - height) / 2,
      width, height };
  }

  function measureCaptionRunEffectRects(unitElement, origin) {
    return [...unitElement.querySelectorAll('.akari-caption__run-frag')]
      .flatMap(fragment => [...fragment.getClientRects()].map(rect =>
        expandedCaptionRunRect(relativeRect(rect, origin),
          Number(fragment.getAttribute('data-akari-ink-outset')),
          Number(fragment.getAttribute('data-akari-ink-rotate')))));
  }

  function tokenRole(element) {
    if (element.classList.contains("akari-caption__emphasis-char")) return "emphasis-bang";
    if (element.classList.contains("akari-caption__tok--size-pulse")) return "emphasis-pulse";
    if (element.classList.contains("akari-caption__tok--karaoke")) return "karaoke";
    if (element.classList.contains("akari-caption__tok--karaoke-smooth")) return "karaoke-smooth";
    if (element.classList.contains("akari-caption__tok--pop")) return "pop";
    if (element.classList.contains("akari-caption__tok--reveal-word")) return "reveal-word";
    return "plain";
  }

  function tokenStyle(element, role) {
    if (role === "karaoke" || role === "karaoke-smooth" || role === "pop" || role === "reveal-word") return role;
    const token = element.closest(".akari-caption__tok") ?? element;
    for (const style of [
      "one-char-bang", "one-char-jumble", "size-pulse", "color-accent", "color-only",
      "outline-bold", "danger", "positive", "highlight",
    ]) {
      if (token.classList.contains(`akari-caption__tok--${style}`)) return style;
    }
    return null;
  }

  function cssSeconds(element, property, fallback) {
    const value = Number.parseFloat(element.style.getPropertyValue(property).replace(/s$/u, ""));
    return Number.isFinite(value) ? value : fallback;
  }

  function tokenTiming(element, role, emPx) {
    if (role === "plain") return null;
    if (role === "karaoke" || role === "karaoke-smooth") return {
      role, delaySec: cssSeconds(element, "--akari-tok-delay", 0),
      durationSec: cssSeconds(element, "--akari-tok-dur", 0.2), emPx,
    };
    if (role === "pop") return {
      role, delaySec: cssSeconds(element, "--akari-tok-delay", 0), durationSec: 0.2, emPx,
    };
    if (role === "reveal-word") return {
      role, delaySec: cssSeconds(element, "--akari-tok-delay", 0), durationSec: 0.01, emPx,
    };
    return {
      role,
      delaySec: cssSeconds(element, "--akari-emphasis-delay", 0),
      durationSec: cssSeconds(element, "--akari-emphasis-dur", role === "emphasis-bang" ? 0.1 : 0.2),
      emPx,
    };
  }

  function measureCaptionUnit(root, unitIndex) {
    const origin = root.getBoundingClientRect();
    const groups = [...root.querySelectorAll(".akari-caption__reveal-group")];
    const unitElement = groups.length > 0 ? groups[unitIndex] : root;
    if (!unitElement) throw new Error(`caption reveal unit is missing: ${unitIndex}`);
    const typographyElement = groups.length > 0
      ? unitElement
      : unitElement.querySelector(".akari-caption") ?? unitElement;
    const emPx = Number.parseFloat(getComputedStyle(typographyElement).fontSize) || 0;
    const chars = [...unitElement.querySelectorAll(".akari-caption__char")];
    const words = [...root.querySelectorAll(".akari-caption__tok")];
    const elements = chars.length ? chars : [...unitElement.querySelectorAll(".akari-caption__tok, .akari-caption__emphasis-char")]
      .filter((element) => !(element.classList.contains("akari-caption__tok")
        && element.querySelector(".akari-caption__emphasis-char")));
    const tokens = elements.flatMap((element, tokenIndex) => {
      const parent = chars.length ? element.closest(".akari-caption__emphasis-char, .akari-caption__tok") : element;
      const role = tokenRole(parent);
      const line = element.closest(".akari-caption__line");
      const lineIndex = line ? [...unitElement.querySelectorAll(".akari-caption__line")].indexOf(line) : 0;
      const fillRects = chars.length && role === "karaoke-smooth" ? [...parent.getClientRects()] : [];
      return [...element.getClientRects()].map((rect, rectIndex) => {
        const fillRect = fillRects.find((fill) => fill.top < rect.bottom && fill.bottom > rect.top);
        return {
          tokenIndex: chars.length ? Number(element.getAttribute("data-akari-char")) : tokenIndex,
          ...(chars.length ? {
            charIndex: Number(element.getAttribute("data-akari-char")),
            wordIndex: words.indexOf(element.closest(".akari-caption__tok")),
          } : {}),
          rectIndex,
          role,
          style: tokenStyle(parent, role),
          timing: tokenTiming(parent, role, emPx),
          rect: relativeRect(rect, origin),
          ...(fillRect ? { fillRect: relativeRect(fillRect, origin) } : {}),
          lineIndex: Math.max(0, lineIndex),
        };
      });
    });
    const lines = [...unitElement.querySelectorAll(".akari-caption__line")]
      .map((line) => relativeRect(line.getBoundingClientRect(), origin));
    const block = unitElement.querySelector('.akari-caption__block');
    const runRects = [...unitElement.querySelectorAll('.akari-caption__run')]
      .filter(run => typeof run.getBoundingClientRect === 'function')
      .map(run => relativeRect(run.getBoundingClientRect(), origin));
    const runEffectRects = measureCaptionRunEffectRects(unitElement, origin);
    const inkRects = [...(block ? [relativeRect(block.getBoundingClientRect(), origin)] : lines),
      ...runRects, ...runEffectRects];
    const ink = inkRects.length ? {
      x: Math.min(...inkRects.map(rect => rect.x)),
      y: Math.min(...inkRects.map(rect => rect.y)),
      width: Math.max(...inkRects.map(rect => rect.x + rect.width)) - Math.min(...inkRects.map(rect => rect.x)),
      height: Math.max(...inkRects.map(rect => rect.y + rect.height)) - Math.min(...inkRects.map(rect => rect.y)),
    } : null;
    const typeChars = [...unitElement.querySelectorAll(".akari-caption__type-char")]
      .filter((char) => !char.parentElement?.closest?.('.akari-caption__type-char'))
      .map((char) => [...char.getClientRects()].map((rect) => relativeRect(rect, origin)));
    const plateElement = root.querySelector(".akari-caption__plate");
    const plate = plateElement ? relativeRect(plateElement.getBoundingClientRect(), origin) : null;
    const plateStyle = plateElement ? getComputedStyle(plateElement) : null;
    const plateEmPx = plateStyle ? Number.parseFloat(plateStyle.fontSize) || emPx : emPx;
    // getBoundingClientRect includes scale; the SVG needs the unscaled used width
    // to keep max-content vertical plates centered on the measured box.
    const plateLayoutWidthPx = plateStyle ? Number.parseFloat(plateStyle.width) : null;
    const revealDelay = groups.length > 0 ? cssSeconds(unitElement, "--akari-reveal-delay", 0) : 0;
    const revealDuration = groups.length > 0 ? cssSeconds(unitElement, "--akari-reveal-dur", 0.2) : 0;
    const wordCount = unitElement.querySelectorAll(".akari-caption__tok").length;
    return { tokens, lines, ink, typeChars, plate, ...(plateElement ? { plateEmPx, plateLayoutWidthPx } : {}), emPx, wordCount,
      reveal: groups.length > 0, revealDelay, revealDuration };
  }

  function compareCaptionLayouts(left, right, id) {
    if (left.tokens.length !== right.tokens.length) throw new Error(`caption ${id} layout token count mismatch`);
    let maximum = 0;
    for (let index = 0; index < left.tokens.length; index += 1) {
      const a = left.tokens[index].rect;
      const b = right.tokens[index].rect;
      for (const key of ["x", "y", "width", "height"]) maximum = Math.max(maximum, Math.abs(a[key] - b[key]));
    }
    if (maximum > 0.01) throw new Error(`caption ${id} two-raster layout mismatch: ${maximum}px`);
    return maximum;
  }

  async function loadCaptionFontForMeasurement(id, fontDeclaration, fontSample) {
    try {
      await document.fonts.load(fontDeclaration, fontSample);
    } catch (error) {
      // Chromium returns a DOMException for a rejected @font-face fetch. Across the
      // Electron IPC boundary that exception can become {}, then "[object Object]".
      throw new Error(`caption ${id} font load failed (${fontDeclaration}): ${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`);
    }
  }

  async function measureCaptionVariants(value, config, html, cssVariants, unitIndex, startupMetrics) {
    const contentKey = captionMeasurementKey(value, config, html, cssVariants, unitIndex);
    if (startupMetrics.measure.distinctKeys.has(contentKey)) startupMetrics.measure.duplicatePasses += 1;
    else startupMetrics.measure.distinctKeys.add(contentKey);
    const passStarted = performance.now();
    const rootStarted = performance.now();
    const root = captionRoot(value, config, html, cssVariants[0]);
    startupMetrics.measure.rootMs += performance.now() - rootStarted;
    try {
      const styleElement = root.querySelector("style");
      if (!styleElement) throw new Error(`caption ${value.id} measurement style is missing`);
      const typography = root.querySelector(".akari-caption");
      let fontDeclaration = null;
      let fontSample = "字幕";
      if (typography && typeof document.fonts.load === "function") {
        const computed = getComputedStyle(typography);
        fontDeclaration = `${computed.fontStyle} ${computed.fontWeight} ${computed.fontSize} ${computed.fontFamily}`;
        fontSample = dedupeFontSample(typography.textContent);
        const fontLoadStarted = performance.now();
        await loadCaptionFontForMeasurement(value.id, fontDeclaration, fontSample);
        startupMetrics.measure.fontWaitMs += performance.now() - fontLoadStarted;
      }
      const fontReadyStarted = performance.now();
      await document.fonts.ready;
      startupMetrics.measure.fontWaitMs += performance.now() - fontReadyStarted;
      if (fontDeclaration !== null) {
        const fontCheckKey = `${fontDeclaration}\0${fontSample}`;
        if (!captionFontCheckCache.has(fontCheckKey)) {
          if (!document.fonts.check(fontDeclaration, fontSample)) {
            throw new Error(`caption ${value.id} font is not ready for measurement`);
          }
          captionFontCheckCache.set(fontCheckKey, true);
        }
      }
      const measurements = [];
      for (const css of cssVariants) {
        const layoutStarted = performance.now();
        styleElement.textContent = `html,body{margin:0;width:100%;height:100%;overflow:hidden}${css}`;
        void root.getBoundingClientRect();
        startupMetrics.measure.variantMeasurements += 1;
        measurements.push(measureCaptionUnit(root, unitIndex));
        startupMetrics.measure.layoutMs += performance.now() - layoutStarted;
      }
      return measurements;
    } finally {
      const rootRemoveStarted = performance.now();
      root.remove();
      startupMetrics.measure.rootMs += performance.now() - rootRemoveStarted;
      startupMetrics.measure.passMs.push(performance.now() - passStarted);
    }
  }

  function captionMeasurementVariantsEqual(left, right) {
    return left.length === right.length
      && left.every((measurement, index) => FE.captionMeasurementsEqual(measurement, right[index]));
  }

  function captionMeasureFaultMatches(fault, id) {
    return fault === "all" || id.startsWith(fault);
  }

  function captionMeasurementVariantsDiff(left, right, context = {}) {
    const differences = [];
    const add = (location, field, previous, current) => {
      if (previous === current) return;
      differences.push({
        cueId: context.cueId ?? null,
        unitIndex: context.unitIndex ?? null,
        variantIndex: location.variantIndex ?? null,
        tokenIndex: location.tokenIndex ?? null,
        rectIndex: location.rectIndex ?? null,
        role: location.role ?? "measurement",
        field,
        previous: serializableMeasurementValue(previous),
        current: serializableMeasurementValue(current),
        delta: typeof previous === "number" && typeof current === "number" ? current - previous : null,
      });
    };
    const diffRect = (previous, current, location) => {
      for (const key of CAPTION_RECT_KEYS) add(location, key, previous[key], current[key]);
    };
    const diffMeasurement = (previous, current, variantIndex) => {
      const measurement = { variantIndex, role: "measurement" };
      add(measurement, "tokens.length", previous.tokens.length, current.tokens.length);
      add(measurement, "lines.length", previous.lines.length, current.lines.length);
      for (const field of ["emPx", "wordCount", "reveal", "revealDelay", "revealDuration"]) {
        add(measurement, field, previous[field], current[field]);
      }
      if (previous.plate === null || previous.plate === undefined
          || current.plate === null || current.plate === undefined) {
        add({ variantIndex, role: "plate" }, "plate", previous.plate, current.plate);
      } else {
        diffRect(previous.plate, current.plate, { variantIndex, role: "plate" });
      }
      const lineCount = Math.min(previous.lines.length, current.lines.length);
      for (let lineIndex = 0; lineIndex < lineCount; lineIndex += 1) {
        diffRect(previous.lines[lineIndex], current.lines[lineIndex], {
          variantIndex, role: "line", rectIndex: lineIndex,
        });
      }
      const tokenCount = Math.min(previous.tokens.length, current.tokens.length);
      for (let index = 0; index < tokenCount; index += 1) {
        const before = previous.tokens[index];
        const after = current.tokens[index];
        const location = {
          variantIndex,
          tokenIndex: after.tokenIndex ?? before.tokenIndex ?? index,
          rectIndex: after.rectIndex ?? before.rectIndex ?? null,
          role: after.role ?? before.role ?? "token",
        };
        for (const field of ["tokenIndex", "rectIndex", "role", "style", "lineIndex", "charIndex", "wordIndex"]) {
          add(location, field, before[field], after[field]);
        }
        diffRect(before.rect, after.rect, location);
        if (before.timing === null || after.timing === null) {
          add(location, "timing", before.timing, after.timing);
        } else {
          for (const field of ["role", "delaySec", "durationSec", "emPx"]) {
            add(location, `timing.${field}`, before.timing[field], after.timing[field]);
          }
        }
      }
    };
    add({ role: "variants" }, "variants.length", left.length, right.length);
    const variantCount = Math.min(left.length, right.length);
    for (let variantIndex = 0; variantIndex < variantCount; variantIndex += 1) {
      diffMeasurement(left[variantIndex], right[variantIndex], variantIndex);
    }
    return differences;
  }

  function serializableMeasurementValue(value) {
    if (value === undefined) return "__undefined__";
    if (typeof value === "number" && !Number.isFinite(value)) return String(value);
    return value;
  }

  function summarizeCaptionMeasurementDiffs(differences, limit = CAPTION_MEASURE_DIFF_LIMIT) {
    const sorted = [...differences].sort((left, right) => {
      const leftMagnitude = typeof left.delta === "number" && Number.isFinite(left.delta)
        ? Math.abs(left.delta) : Number.NEGATIVE_INFINITY;
      const rightMagnitude = typeof right.delta === "number" && Number.isFinite(right.delta)
        ? Math.abs(right.delta) : Number.NEGATIVE_INFINITY;
      if (leftMagnitude !== rightMagnitude) return rightMagnitude - leftMagnitude;
      return measurementDiffSortKey(left).localeCompare(measurementDiffSortKey(right));
    });
    const entries = sorted.slice(0, limit);
    return {
      totalCount: differences.length,
      shownCount: entries.length,
      truncated: differences.length > entries.length,
      entries,
    };
  }

  function measurementDiffSortKey(value) {
    return [
      value.cueId ?? "", value.unitIndex ?? -1, value.variantIndex ?? -1,
      value.tokenIndex ?? -1, value.rectIndex ?? -1, value.role ?? "", value.field ?? "",
      JSON.stringify(value.previous), JSON.stringify(value.current),
    ].join("\u0000");
  }

  function resolveStableMeasurement(sequence, maxAttempts, diff) {
    const limit = Math.min(sequence.length, maxAttempts);
    const differences = [];
    for (let index = 1; index < limit; index += 1) {
      const attemptDifferences = diff(sequence[index - 1], sequence[index]);
      if (attemptDifferences.length === 0) {
        return { measurement: sequence[index], attempts: index + 1, differences };
      }
      differences.push(...attemptDifferences.map((entry) => ({
        ...entry,
        previousAttempt: index,
        currentAttempt: index + 1,
      })));
    }
    if (sequence.length >= maxAttempts) {
      const error = new Error(`caption word measurement is unstable after ${maxAttempts} attempts: ${CAPTION_MEASURE_UNSTABLE_REASON}`);
      error.code = CAPTION_MEASURE_UNSTABLE_REASON;
      error.differences = differences;
      throw error;
    }
    return null;
  }

  async function measureCaptionVariantsStable(value, config, html, cssVariants, unitIndex, attemptsLog, differencesLog, startupMetrics) {
    startupMetrics.measure.stableCalls += 1;
    const contentKey = captionMeasurementKey(value, config, html, cssVariants, unitIndex);
    const faultInjected = config.captionMeasureFault
      ? captionMeasureFaultMatches(config.captionMeasureFault, value.id)
      : false;
    // cssVariants は contentKey に入るので、再利用される安定結果は必ず settled 状態
    // （measureSettleCss 付き）で測ったものになる。再利用が採寸の決定論化をすり抜けない。
    if (!faultInjected && startupMetrics.measure.stableResults.has(contentKey)) {
      startupMetrics.measure.reusedStableCalls += 1;
      return startupMetrics.measure.stableResults.get(contentKey);
    }
    const equal = config.captionMeasureFault
      ? (faultInjected ? () => false : captionMeasurementVariantsEqual)
      : captionMeasurementVariantsEqual;
    const sequence = [];
    for (let attempt = 1; attempt <= CAPTION_MEASURE_MAX_ATTEMPTS; attempt += 1) {
      sequence.push(await measureCaptionVariants(value, config, html, cssVariants, unitIndex, startupMetrics));
      try {
        const stable = resolveStableMeasurement(
          sequence,
          CAPTION_MEASURE_MAX_ATTEMPTS,
          (previous, current) => {
            const differences = captionMeasurementVariantsDiff(previous, current, {
              cueId: value.id,
              unitIndex,
            });
            if ((differences.length === 0) !== captionMeasurementVariantsEqual(previous, current)) {
              throw new Error("caption measurement diff drifted from frame-engine strict equality");
            }
            if (differences.length === 0 && !equal(previous, current)) {
              // 故障注入（#120h）は収束を強制的に潰す。差分ログには「注入で潰した」と残し、
              // 空の差分で 32 回黙って回るのを避ける。
              return [{
                cueId: value.id,
                unitIndex,
                variantIndex: null,
                tokenIndex: null,
                rectIndex: null,
                role: "fault",
                field: "captionMeasureFault",
                previous: null,
                current: config.captionMeasureFault,
                delta: null,
              }];
            }
            return differences;
          },
        );
        if (stable) {
          attemptsLog.push(stable.attempts);
          differencesLog.push(...stable.differences);
          startupMetrics.measure.stableResults.set(contentKey, stable.measurement);
          return stable.measurement;
        }
      } catch (error) {
        if (error?.code !== CAPTION_MEASURE_UNSTABLE_REASON) throw error;
        differencesLog.push(...(error.differences ?? []));
        const summary = summarizeCaptionMeasurementDiffs(error.differences ?? []);
        const message = `caption ${value.id} word measurement is unstable after ${CAPTION_MEASURE_MAX_ATTEMPTS} attempts: ${CAPTION_MEASURE_UNSTABLE_REASON}`;
        warn(message);
        error.message = `${message} ${CAPTION_MEASURE_DIFF_MARKER}${encodeURIComponent(JSON.stringify(summary))}`;
        error.code = CAPTION_MEASURE_UNSTABLE_REASON;
        error.captionMeasureDiffs = summary;
        // 実測由来の不安定は最後の採寸値を渡し、#120h の sprite 降格で書き出しを完走させる。
        // 故障注入は「採寸が一切信用できない」不良の代役なので採寸値を渡さない
        // = 降格せず caption-measure-unstable が伝播し、--engine auto の osr フォールバック /
        // 明示 --engine gpu の fail-closed（契約 §12.3）が実物の経路で走る。
        if (!faultInjected) error.lastMeasurement = sequence.at(-1);
        throw error;
      }
    }
    throw new Error(`caption ${value.id} measurement loop terminated unexpectedly`);
  }

  function scopeCaptionCss(css, prefix) {
    if (css.includes("@")) throw new Error("caption variant CSS cannot contain at-rules");
    const splitSelectors = value => {
      const result = [];
      let start = 0;
      let parens = 0;
      let brackets = 0;
      let quote = null;
      for (let at = 0; at < value.length; at++) {
        const char = value[at];
        if (quote) {
          if (char === "\\") at++;
          else if (char === quote) quote = null;
        } else if (char === '"' || char === "'") quote = char;
        else if (char === '(') parens++;
        else if (char === ')') parens--;
        else if (char === '[') brackets++;
        else if (char === ']') brackets--;
        else if (char === ',' && parens === 0 && brackets === 0) {
          result.push(value.slice(start, at));
          start = at + 1;
        }
      }
      result.push(value.slice(start));
      return result;
    };
    let out = "";
    let index = 0;
    for (;;) {
      const open = css.indexOf("{", index);
      if (open < 0) {
        out += css.slice(index);
        break;
      }
      const close = css.indexOf("}", open);
      const selectors = css.slice(index, open);
      const body = css.slice(open, close < 0 ? css.length : close + 1);
      out += splitSelectors(selectors).map((one) => one.trim()).filter(Boolean)
        .map((one) => `${prefix} ${one}`).join(",") + body;
      if (close < 0) break;
      index = close + 1;
    }
    return out;
  }

  // 字幕の帯は 1 枚の SVG 文書に並べてまとめてラスタする（captionBatchRasterSvg）。断片自身の <style>
  // は文書全体に効くので、後ろの帯の字幕の規則が前の帯の字幕に勝ってしまう
  // （例: wrap_width_pct の字幕の .akari-caption__plate { width: var(--caption-wrap-width) } が、
  // 後ろに並んだ字幕の .akari-caption__plate { width: var(--caption-width, auto) } に負け、
  // plate が max-content へ縮んで scale の中心ごと横へずれる。採寸は 1 本ずつなので採寸とも食い違う）。
  // 各規則を自分の帯の中だけに限定する。:where() で包むので詳細度は変わらず、1 本だけで
  // ラスタしたとき（= 採寸・OSR）と同じカスケードになる。@font-face / @keyframes は変えない。
  // 想定外の形の CSS は手を付けずに返し、書き出しは止めない（OSR の caption-style-scope と同じ方針）。
  function isolateCaptionFragmentCss(css, prefix) {
    const qualify = (prelude) => {
      const selectors = [];
      let start = 0;
      let parens = 0;
      let brackets = 0;
      let quote = null;
      for (let index = 0; index < prelude.length; index += 1) {
        const char = prelude[index];
        if (quote) {
          if (char === "\\") index += 1;
          else if (char === quote) quote = null;
          continue;
        }
        if (char === "'" || char === '"') quote = char;
        else if (char === "(") parens += 1;
        else if (char === ")") parens -= 1;
        else if (char === "[") brackets += 1;
        else if (char === "]") brackets -= 1;
        else if (char === "," && parens === 0 && brackets === 0) {
          selectors.push(prelude.slice(start, index));
          start = index + 1;
        }
      }
      selectors.push(prelude.slice(start));
      return selectors.map((part) => {
        const selector = part.trim();
        return selector ? part.replace(selector, `:where(${prefix}) ${selector}`) : part;
      }).join(",");
    };
    let out = "";
    let start = 0;
    let depth = 0;
    let blockStart = -1;
    let quote = null;
    let comment = false;
    for (let index = 0; index < css.length; index += 1) {
      const char = css[index];
      const next = css[index + 1];
      if (comment) {
        if (char === "*" && next === "/") { comment = false; index += 1; }
        continue;
      }
      if (quote) {
        if (char === "\\") index += 1;
        else if (char === quote) quote = null;
        continue;
      }
      if (char === "/" && next === "*") { comment = true; index += 1; continue; }
      if (char === "'" || char === '"') { quote = char; continue; }
      if (char === "{") {
        if (depth === 0) blockStart = index;
        depth += 1;
      }
      if (char !== "}") continue;
      if (depth === 0) return css;
      if (--depth !== 0) continue;
      const rule = css.slice(start, index + 1);
      out += rule.trimStart().startsWith("@")
        ? rule
        : `${qualify(css.slice(start, blockStart))}${css.slice(blockStart, index + 1)}`;
      start = index + 1;
    }
    if (depth !== 0 || comment || quote) return css;
    return out + css.slice(start);
  }

  function isolateCaptionFragmentStyles(html, prefix) {
    return html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gu,
      (_match, open, css, close) => `${open}${isolateCaptionFragmentCss(css, prefix)}${close}`);
  }

  function matchingBrace(value, open) {
    let depth = 0;
    for (let index = open; index < value.length; index += 1) {
      if (value[index] === "{") depth += 1;
      else if (value[index] === "}" && --depth === 0) return index;
    }
    return -1;
  }

  function removeDuplicateCaptionFontFaces(svg, placeholder = CAPTION_FONT_PLACEHOLDER) {
    let out = "";
    let cursor = 0;
    const keptFontFaces = new Set();
    for (;;) {
      const start = svg.indexOf("@font-face", cursor);
      if (start < 0) {
        out += svg.slice(cursor);
        break;
      }
      const open = svg.indexOf("{", start);
      if (open < 0) {
        out += svg.slice(cursor);
        break;
      }
      const close = matchingBrace(svg, open);
      if (close < 0) throw new Error("caption @font-face block is unterminated");
      const block = svg.slice(start, close + 1);
      out += svg.slice(cursor, start);
      const fontUrl = block.match(CAPTION_FONT_URL)?.[0];
      if (!fontUrl || !keptFontFaces.has(fontUrl)) out += block;
      if (fontUrl) keptFontFaces.add(fontUrl);
      cursor = close + 1;
    }
    return out;
  }

  function captionRasterBand(value, config, html, sharedCss, bandCss, textureRect, bandIndex, offsetY, plateLayoutWidthPx) {
    const prefix = `[data-akari-band="${bandIndex}"]`;
    const xhtml = serializeHtmlToXhtml(isolateCaptionFragmentStyles(html, prefix));
    const scopedBandCss = scopeCaptionCss(bandCss, prefix);
    const verticalScaled = value.vars?.["--caption-writing-mode"] === "vertical-rl"
      && Number(value.vars?.["--caption-scale"] ?? 1) !== 1;
    const rasterVars = verticalScaled && Number.isFinite(plateLayoutWidthPx) && plateLayoutWidthPx > 0
      ? { ...value.vars, "--caption-width": `${plateLayoutWidthPx}px` }
      : value.vars;
    return `<foreignObject x="0" y="${offsetY}" width="${config.width}" height="${textureRect.height}">
      <div xmlns="http://www.w3.org/1999/xhtml" style="position:relative;width:${config.width}px;height:${textureRect.height}px;overflow:hidden">
        <div class="akari-sprite-root" data-akari-band="${bandIndex}" style="position:absolute;left:0;top:${-textureRect.y}px;width:${config.width}px;height:${config.height}px;overflow:hidden;background:transparent;container-type:size;transform:translate(var(--x, 0px), var(--y, 0px)) rotate(var(--rotate, 0deg)) scale(var(--scale-x, var(--scale, 1)), var(--scale-y, var(--scale, 1)));transform-origin:center;${varsCss(rasterVars)}">
          <style>html,body{margin:0;width:${config.width}px;height:${config.height}px;overflow:hidden}${sharedCss}${scopedBandCss}</style>${xhtml}
        </div>
      </div>
    </foreignObject>`;
  }

  function captionRasterSvg(value, config, html, sharedCss, bandCss, textureRect) {
    const xhtml = serializeHtmlToXhtml(html);
    const scopedBandCss = scopeCaptionCss(bandCss, `[data-akari-band="0"]`);
    return removeDuplicateCaptionFontFaces(`<svg xmlns="http://www.w3.org/2000/svg" width="${config.width}" height="${textureRect.height}" viewBox="0 ${textureRect.y} ${config.width} ${textureRect.height}">
      <foreignObject x="0" y="0" width="${config.width}" height="${config.height}">
        <div xmlns="http://www.w3.org/1999/xhtml" class="akari-sprite-root" data-akari-band="0" style="position:relative;width:${config.width}px;height:${config.height}px;overflow:hidden;background:transparent;container-type:size;transform:translate(var(--x, 0px), var(--y, 0px)) rotate(var(--rotate, 0deg)) scale(var(--scale-x, var(--scale, 1)), var(--scale-y, var(--scale, 1)));transform-origin:center;${varsCss(value.vars)}">
          <style>html,body{margin:0;width:${config.width}px;height:${config.height}px;overflow:hidden}${sharedCss}${scopedBandCss}</style>${xhtml}
        </div>
      </foreignObject>
    </svg>`);
  }

  function captionBatchRasterSvg(batch, config) {
    let offsetY = 0;
    let bandIndex = 0;
    const bands = [];
    for (const unit of batch.units.filter((entry) => !entry.released)) {
      for (const [stateIndex, bandCss] of unit.bandCss.entries()) {
        bands.push({ unit, stateIndex, bandCss, bandIndex, offsetY, height: unit.textureRect.height });
        offsetY += unit.textureRect.height;
        bandIndex += 1;
      }
    }
    const body = bands.map(({ unit, bandCss, bandIndex: index, offsetY: y }) => captionRasterBand(
      unit.value,
      config,
      unit.html,
      unit.sharedCss,
      bandCss,
      unit.textureRect,
      index,
      y,
      unit.plateLayoutWidthPx,
    )).join("");
    return {
      svg: removeDuplicateCaptionFontFaces(`<svg xmlns="http://www.w3.org/2000/svg" width="${config.width}" height="${offsetY}" viewBox="0 0 ${config.width} ${offsetY}">${body}</svg>`),
      bands,
      height: offsetY,
    };
  }

  function assertCaptionSvg(svg, id) {
    const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
    const parserError = parsed.querySelector("parsererror");
    if (parserError) throw new Error(`caption ${id} SVG parsererror: ${parserError.textContent}`);
  }

  function assignCaptionImageSource(image, svg, encodedFonts) {
    let encoded = '';
    let cursor = 0;
    for (const match of svg.matchAll(CAPTION_FONT_URL)) {
      encoded += encodeURIComponent(svg.slice(cursor, match.index));
      encoded += encodedFonts.get(match[0]);
      cursor = match.index + match[0].length;
    }
    image.src = "data:image/svg+xml;charset=utf-8," + encoded + encodeURIComponent(svg.slice(cursor));
  }

  async function decodeCaptionSvg(svg, id, startupMetrics) {
    const image = new Image();
    image.decoding = "sync";
    const loaded = new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error(`caption ${id} image load failed`));
    });
    const fontUrls = [...new Set(svg.match(CAPTION_FONT_URL) ?? [])];
    const encodedFonts = new Map(await Promise.all(fontUrls.map(async url =>
      [url, await embeddedCaptionFont(startupMetrics, url)])));
    const srcAssignStarted = performance.now();
    assignCaptionImageSource(image, svg, encodedFonts);
    startupMetrics.raster.srcAssignMs += performance.now() - srcAssignStarted;
    const decodeStarted = performance.now();
    await loaded;
    startupMetrics.raster.decodeMs += performance.now() - decodeStarted;
    if (image.naturalWidth === 0 || image.naturalHeight === 0) {
      throw new Error(`caption ${id} decoded empty`);
    }
    return image;
  }

  async function rasterizeCaptionBatch(batch, config, spriteCompositor, startupMetrics) {
    if (batch.registered) throw new Error(`caption batch cannot be registered twice: ${batch.index}`);
    const svgBuildStarted = performance.now();
    const raster = captionBatchRasterSvg(batch, config);
    startupMetrics.raster.svgBuildMs += performance.now() - svgBuildStarted;
    startupMetrics.raster.svgChars += raster.svg.length;
    const assertStarted = performance.now();
    assertCaptionSvg(raster.svg, `batch-${batch.index}`);
    startupMetrics.raster.assertMs += performance.now() - assertStarted;
    const image = await decodeCaptionSvg(raster.svg, `batch-${batch.index}`, startupMetrics);
    const sheetDrawStarted = performance.now();
    const sheet = document.createElement("canvas");
    sheet.width = config.width;
    sheet.height = raster.height;
    const sheetContext = sheet.getContext("2d", { alpha: true });
    if (!sheetContext) throw new Error("caption sheet 2D canvas is unavailable");
    sheetContext.clearRect(0, 0, sheet.width, sheet.height);
    sheetContext.drawImage(image, 0, 0);
    startupMetrics.raster.sheetDrawMs += performance.now() - sheetDrawStarted;
    const registeredUnits = new Set();
    for (const band of raster.bands) {
      const unit = band.unit;
      if (unit.released) continue;
      const id = band.stateIndex === 0 ? unit.id : unit.secondaryId;
      if (!id) throw new Error(`caption unit secondary id is missing: ${unit.id}`);
      const drawImageStarted = performance.now();
      const canvas = document.createElement("canvas");
      canvas.width = config.width;
      canvas.height = band.height;
      const context = canvas.getContext("2d", { alpha: true });
      if (!context) throw new Error("caption 2D canvas is unavailable");
      context.clearRect(0, 0, config.width, band.height);
      context.drawImage(sheet, 0, band.offsetY, config.width, band.height, 0, 0, config.width, band.height);
      startupMetrics.raster.drawImageMs += performance.now() - drawImageStarted;
      const registerStarted = performance.now();
      spriteCompositor.registerSprite(id, canvas);
      startupMetrics.raster.registerMs += performance.now() - registerStarted;
      canvas.width = 0;
      canvas.height = 0;
      registeredUnits.add(unit);
    }
    sheet.width = 0;
    sheet.height = 0;
    image.src = "";
    for (const unit of batch.units) {
      if (registeredUnits.has(unit)) unit.registered = true;
      unit.html = "";
      unit.sharedCss = "";
      unit.bandCss = [];
      unit.value = null;
    }
    batch.registered = true;
    return { units: registeredUnits.size, bands: raster.bands.length };
  }

  function releaseCaptionUnit(unit, spriteCompositor) {
    if (unit.released) return;
    if (unit.registered) {
      spriteCompositor.releaseSprite(unit.id);
      if (unit.secondaryId) spriteCompositor.releaseSprite(unit.secondaryId);
    }
    unit.registered = false;
    unit.released = true;
    unit.html = "";
    unit.sharedCss = "";
    unit.bandCss = [];
    unit.value = null;
  }

  async function buildCaptionUnits(value, config, attemptsLog, differencesLog, startupMetrics) {
    const animators = value.animator?.length ? FE.normalizeAnimators(value.animator, warnCaptionAnimatorOnce) : [];
    for (const animator of animators) {
      if (animator.amount.letterSpacing !== 0) warnCaptionAnimatorOnce("animator.letterSpacing-ignored", "letterSpacing is ignored by GPU caption tiles in v1");
      if (animator.amount.blur !== 0) warnCaptionAnimatorOnce("animator.blur-ignored", "blur is ignored: GPU sprite tiles do not support a blur filter");
    }
    const html = captionHtmlWithUnitMarkers(value.html, animators);
    const settled = value.motion?.in?.duration_sec ?? value.motion?.in?.durationSec ?? 0.18;
    const settleCss = `*{animation-play-state:paused!important;animation-delay:-${Math.max(0, Number(settled) || 0)}s!important}`;
    const hasMotion = Boolean(value.motion?.in || value.motion?.loop || value.motion?.out);
    const motionFreezeCss = hasMotion ? CAPTION_MOTION_FREEZE_CSS : "";
    // 採寸はラスタと同じ settled 状態で行う。settle していないと plate の入場アニメ
    // （akari-caption-fade が 0.18em 縦に動かす）が生きたまま採寸され、毎回別の時点を
    // サンプルするので厳密一致が 32 回でも収束しない。許容差を広げるのではなく
    // 揺らぎの発生源を止める。
    const measureSettleCss = `.${CAPTION_MEASURE_ROOT_CLASS} *{animation-play-state:paused!important;animation-delay:-${Math.max(0, Number(settled) || 0)}s!important}`;
    const probe = captionRoot(value, config, html, `${CAPTION_WORD_FREEZE_CSS}${motionFreezeCss}${measureSettleCss}`);
    let unitCount;
    try {
      await document.fonts.ready;
      unitCount = Math.max(1, probe.querySelectorAll(".akari-caption__reveal-group").length);
    } finally {
      probe.remove();
    }
    const units = [];
    let rasterHtml = null;
    let layoutMaxDeltaPx = 0;
    for (let unitIndex = 0; unitIndex < unitCount; unitIndex += 1) {
      const revealIndex = unitCount > 1 || html.includes("akari-caption__reveal-group") ? unitIndex : null;
      const unitCss = `${CAPTION_WORD_FREEZE_CSS}${motionFreezeCss}${measureSettleCss}${captionUnitCss(revealIndex)}`;
      const id = `${value.id}::unit-${unitIndex}`;
      let secondaryId = null;
      let bandCss;
      let tiles = null;
      let unitMeasurement = null;
      let mode = "sprite";
      let degraded = false;
      try {
        const [probeMeasurement] = await measureCaptionVariantsStable(
          value, config, html, [unitCss], unitIndex, attemptsLog, differencesLog, startupMetrics,
        );
        unitMeasurement = probeMeasurement;
        const roles = new Set(probeMeasurement.tokens.map((token) => token.role));
        const hasColor = roles.has("karaoke") || roles.has("karaoke-smooth");
        const hasGeometry = ["pop", "reveal-word", "emphasis-bang", "emphasis-pulse"].some((role) => roles.has(role));
        if (hasColor && hasGeometry && !value.richTextStyle) {
          throw new Error(`caption ${value.id} contains mixed color and geometry word roles`);
        }
        mode = hasColor && hasGeometry ? "sprite"
          : hasColor ? "color" : hasGeometry || animators.length > 0 ? "geometry" : "sprite";
        if (FE.captionRichInkExtentEm(value.richTextStyle, probeMeasurement.emPx) > 0.35) mode = "sprite";
        const typewriter = value.motion?.in?.id === 'typewriter' || value.motion?.out?.id === 'typewriter';
        if (typewriter && mode === 'sprite') mode = 'typewriter';
        if (mode === "color") {
          const baseCss = `${captionUnitCss(revealIndex)}.akari-caption__tok--karaoke,.akari-caption__tok--karaoke-smooth{color:var(--caption-color,#fff)!important}`;
          const highlightCss = `${captionUnitCss(revealIndex)}.akari-caption__tok--karaoke,.akari-caption__tok--karaoke-smooth{color:var(--caption-highlight-color,#ffd94a)!important}`;
          const richBaseCss = value.richTextStyle
            ? '.akari-caption--rich .akari-caption__tok--karaoke .akari-caption__rich-fill,.akari-caption--rich .akari-caption__tok--karaoke-smooth .akari-caption__rich-fill{-webkit-text-fill-color:var(--caption-color,#fff)!important;background-image:none!important}' : '';
          const richHighlightCss = value.richTextStyle
            ? '.akari-caption--rich .akari-caption__tok--karaoke .akari-caption__rich-fill,.akari-caption--rich .akari-caption__tok--karaoke-smooth .akari-caption__rich-fill{-webkit-text-fill-color:var(--caption-highlight-color,#ffd94a)!important;background-image:none!important}' : '';
          const [baseMeasurement, highlightMeasurement] = await measureCaptionVariantsStable(
            value,
            config,
            html,
            [`${CAPTION_WORD_FREEZE_CSS}${motionFreezeCss}${measureSettleCss}${baseCss}` + richBaseCss, `${CAPTION_WORD_FREEZE_CSS}${motionFreezeCss}${measureSettleCss}${highlightCss}` + richHighlightCss],
            unitIndex,
            attemptsLog,
            differencesLog,
            startupMetrics,
          );
          // Keep the strict threshold: measuring variants in one root removes insertion jitter
          // instead of hiding a real layout mismatch by widening the tolerance.
          layoutMaxDeltaPx = Math.max(layoutMaxDeltaPx, compareCaptionLayouts(baseMeasurement, highlightMeasurement, id));
          unitMeasurement = baseMeasurement;
          bandCss = [`${settleCss}${baseCss}${richBaseCss}`, `${settleCss}${highlightCss}${richHighlightCss}`];
          secondaryId = `${id}::b`;
        } else if (mode === "geometry" || mode === 'typewriter') {
          const plateCss = `${captionUnitCss(revealIndex)}.akari-caption__tok,.akari-caption__emphasis-char,.akari-caption__type-char{visibility:hidden!important}`;
          const textCss = `${captionUnitCss(revealIndex)}.akari-caption__line,.akari-caption__block{background:transparent!important}`
            + `.akari-caption__line::before{background:transparent!important}`
            + (mode === 'typewriter' ? '.akari-caption__plate{background:transparent!important}' : '');
          const [plateMeasurement, textMeasurement] = await measureCaptionVariantsStable(
            value,
            config,
            html,
            [`${CAPTION_WORD_FREEZE_CSS}${motionFreezeCss}${measureSettleCss}${plateCss}`, `${CAPTION_WORD_FREEZE_CSS}${motionFreezeCss}${measureSettleCss}${textCss}`],
            unitIndex,
            attemptsLog,
            differencesLog,
            startupMetrics,
          );
          layoutMaxDeltaPx = Math.max(layoutMaxDeltaPx, compareCaptionLayouts(plateMeasurement, textMeasurement, id));
          unitMeasurement = plateMeasurement;
          bandCss = [`${settleCss}${plateCss}`, `${settleCss}${textCss}`];
          secondaryId = `${id}::b`;
        } else {
          bandCss = [`${settleCss}${captionUnitCss(revealIndex)}`];
        }
      } catch (error) {
        if (error?.code !== CAPTION_MEASURE_UNSTABLE_REASON) throw error;
        unitMeasurement = error.lastMeasurement?.[0] ?? unitMeasurement;
        if (!unitMeasurement) throw error;
        mode = "sprite";
        secondaryId = null;
        bandCss = [`${settleCss}${captionUnitCss(revealIndex)}`];
        degraded = true;
        startupMetrics.measure.degradedUnits += 1;
        warn(`caption ${value.id} unit ${unitIndex} degraded to sprite: ${CAPTION_MEASURE_UNSTABLE_REASON}`);
      }
      const inkExtentEm = FE.captionRichInkExtentEm(value.richTextStyle, unitMeasurement.emPx);
      const textureRect = inkExtentEm > 0.35
        ? { x: 0, y: 0, width: config.width, height: config.height, right: config.width, bottom: config.height }
        : FE.captionWordTextureRect(unitMeasurement, config);
      tiles = mode === "sprite"
        ? null
        : mode === 'typewriter'
          ? [{ timing: null, static: { x: textureRect.x, y: textureRect.y,
            width: textureRect.width, height: textureRect.height } }]
        : FE.buildCaptionWordTiles(unitMeasurement, { ...config, textureRect, inkExtentEm,
          ...(mode === "color" || animators.length ? { includeTokens: true } : {}) });
      if (rasterHtml === null) rasterHtml = captionRichPhaseHtml(value, config, html,
        `${CAPTION_WORD_FREEZE_CSS}${motionFreezeCss}${measureSettleCss}`);
      units.push({
        id,
        secondaryId,
        value: { id: value.id, motion: value.motion, vars: value.vars },
        html: rasterHtml,
        sharedCss: `${CAPTION_WORD_FREEZE_CSS}${motionFreezeCss}`,
        bandCss,
        textureRect,
        ...(hasMotion && unitMeasurement.plate ? {
          originX: unitMeasurement.plate.x + unitMeasurement.plate.width / 2,
          originY: unitMeasurement.plate.y + unitMeasurement.plate.height / 2,
        } : {}),
        tiles,
        mode,
        cueId: value.id,
        cueStart: value.start,
        cueDuration: value.duration,
        motion: value.motion,
        emPx: unitMeasurement.emPx || value.emPx,
        motionEmPx: unitMeasurement.plateEmPx || unitMeasurement.emPx || value.emPx,
        plateWidthPx: unitMeasurement.plate?.width,
        plateLayoutWidthPx: unitMeasurement.plateLayoutWidthPx,
        plateHeightPx: unitMeasurement.plate?.height,
        plateRect: unitMeasurement.plate,
        inkRect: unitMeasurement.ink,
        typeChars: unitMeasurement.typeChars,
        wordCount: unitMeasurement.wordCount,
        style: [...new Set([
          ...(unitMeasurement.reveal ? ["reveal"] : []),
          ...unitMeasurement.tokens.map((token) => token.style).filter(Boolean),
        ])],
        reveal: unitMeasurement.reveal,
        revealDelay: unitMeasurement.revealDelay,
        revealDuration: unitMeasurement.revealDuration,
        degraded,
        registered: false,
        released: false,
        ...(animators.length ? { animatorTokens: unitMeasurement.tokens, animatorLines: unitMeasurement.lines.length } : {}),
      });
    }
    if (animators.length) prepareCaptionAnimatorUnits(units, animators, value);
    return { units, layoutMaxDeltaPx };
  }

  function warnCaptionAnimatorOnce(code, message) {
    if (captionAnimatorWarnings.has(code)) return;
    captionAnimatorWarnings.add(code);
    warn(`${code}: ${message}`);
  }

  function prepareCaptionAnimatorUnits(units, animators, value) {
    // Reveal groups are raster units, but selectors count over the entire cue.
    let wordOffset = 0;
    let lineOffset = 0;
    const tokens = [];
    for (const unit of units) {
      const mapped = new Map(unit.animatorTokens.map(token => [token, {
        ...token,
        lineIndex: token.lineIndex + lineOffset,
        ...(token.charIndex === undefined ? { wordIndex: token.tokenIndex + wordOffset } : {}),
      }]));
      tokens.push(...mapped.values());
      for (const tile of unit.tiles ?? []) if (tile.token) tile.token = mapped.get(tile.token);
      wordOffset += Math.max(-1, ...unit.animatorTokens.map(token => token.tokenIndex)) + 1;
      lineOffset += unit.animatorLines;
      delete unit.animatorTokens;
      delete unit.animatorLines;
    }
    const groups = [...new Set(animators.map(a => a.basis))].map(basis => ({
      animators: animators.filter(a => a.basis === basis),
      units: FE.animatorUnitsOf(basis, tokens),
    }));
    for (const unit of units) unit.animator = {
      animators, groups, keyframes: value.animatorKeyframes,
      start: value.animatorStart ?? value.start,
      item: value.animatorItem,
    };
  }

  function captionAnimatorItemStateAt(unit, state, seconds, config) {
    const declaration = unit.animator;
    const points = declaration.keyframes?.map(point => ({ ...point, t: point.t / config.fps }));
    const visual = FE.computeLayerKeyframesVisual(points, seconds - declaration.start);
    const transform = declaration.item?.transform;
    const scale = visual?.transform?.scale ?? transform?.scale ?? 1;
    return {
      ...state,
      translateX: state.translateX + (visual?.transform?.x ?? transform?.x ?? 0),
      translateY: state.translateY + (visual?.transform?.y ?? transform?.y ?? 0),
      scaleX: state.scaleX * (visual?.transform?.scaleX ?? transform?.scaleX ?? scale),
      scaleY: state.scaleY * (visual?.transform?.scaleY ?? transform?.scaleY ?? scale),
      opacity: state.opacity * (visual?.opacity ?? declaration.item?.opacity ?? 1),
      rotateDeg: state.rotateDeg + (visual?.transform?.rotateDegrees ?? transform?.rotate ?? 0),
    };
  }

  function captionAnimatorTilesAt(unit, tiles, seconds, config) {
    const declaration = unit.animator;
    if (!declaration) return tiles;
    const params = FE.animatorParamsAt(declaration.animators, declaration.keyframes, seconds - declaration.start, config.fps);
    return tiles.map((tile, index) => {
      const token = unit.tiles[index].token;
      if (!token) return tile;
      let translateX = 0, translateY = 0, scale = 1, opacityDelta = 0, rotateDeg = 0;
      for (const group of declaration.groups) {
        const state = FE.captionAnimatorStateAt(group.animators, params,
          group.units.unitIndexOf(token), group.units.count, config.width);
        translateX += state.translateX;
        translateY += state.translateY;
        scale *= state.scale;
        opacityDelta += state.opacityDelta;
        rotateDeg += state.rotateDeg;
      }
      return {
        ...tile,
        translateX: (tile.translateX ?? 0) + translateX,
        translateY: (tile.translateY ?? 0) + translateY,
        scaleX: (tile.scaleX ?? 1) * scale,
        scaleY: (tile.scaleY ?? 1) * scale,
        opacity: tile.opacity * Math.max(0, Math.min(1, 1 + opacityDelta)),
        rotateDeg: (tile.rotateDeg ?? 0) + rotateDeg,
      };
    });
  }

  // The OSR smooth fill clips the highlighted copy of the text inside its span.
  // The compositor accepts one color mix per integer tile, so partition at the
  // two fractional clip edges and use coverage for their one-pixel columns.
  const CAPTION_KARAOKE_TIME_EPSILON_SEC = 1e-6;

  function karaokeDelayReached(timing, localSeconds) {
    return localSeconds >= timing.delaySec - CAPTION_KARAOKE_TIME_EPSILON_SEC;
  }

  function karaokeSmoothTilesAt(tile, localSeconds, state = tile.static, canvasSize = null) {
    const { timing, token } = tile;
    const rect = token.fillRect ?? token.rect;
    const duration = Math.max(0, timing.durationSec);
    const progress = !karaokeDelayReached(timing, localSeconds) ? 0
      : duration === 0 ? 1
      : Math.max(0, Math.min(1, (localSeconds - timing.delaySec) / duration));
    const left = rect.x;
    const right = left + rect.width * progress;
    const start = tile.static.x;
    const end = start + tile.static.width;
    const breaks = [...new Set([start, end, Math.floor(left), Math.ceil(left), Math.floor(right), Math.ceil(right)])]
      .filter((x) => x >= start && x <= end).sort((a, b) => a - b);
    return breaks.slice(0, -1).map((x, index) => {
      const next = breaks[index + 1];
      const mix = Math.max(0, Math.min(1, Math.min(x + 1, right) - Math.max(x, left)));
      const centerOffset = x + (next - x) / 2 - (start + tile.static.width / 2);
      const radians = (state.rotateDeg ?? 0) * Math.PI / 180;
      const aspect = canvasSize ? canvasSize.height / canvasSize.width : 1;
      // SpriteCompositor rotates/scales each tile around that tile's center.
      // Keep every fragment on the original tile's affine transform.
      return { ...state, x, width: next - x, mix,
        translateX: (state.translateX ?? 0) + (Math.cos(radians) * (state.scaleX ?? 1) - 1) * centerOffset,
        translateY: (state.translateY ?? 0) - Math.sin(radians) * (state.scaleX ?? 1) * aspect * centerOffset };
    });
  }

  function karaokeWordMixAt(timing, localSeconds, interpolatedMix) {
    return timing.durationSec === 0 ? Number(karaokeDelayReached(timing, localSeconds)) : interpolatedMix;
  }

  function intersectCaptionRect(a, b) {
    const x = Math.max(a.x, b.x);
    const y = Math.max(a.y, b.y);
    const right = Math.min(a.x + a.width, b.x + b.width);
    const bottom = Math.min(a.y + a.height, b.y + b.height);
    return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
  }

  function captionMotionTiles(unit, state, localSeconds) {
    const inSlot = unit.motion?.in?.id === 'typewriter' ? unit.motion.in : null;
    const outSlot = unit.motion?.out?.id === 'typewriter' ? unit.motion.out : null;
    const rects = unit.typeChars ?? [];
    const { enterDuration, exitDuration } = window.__akariTypewriterDurations(unit.motion, unit.cueDuration);
    const characters = inSlot || outSlot
      ? rects.map((characterRects, index) => ({ rects: characterRects,
        ...window.__akariTypewriterStepTiming(rects.length, index, enterDuration, exitDuration, unit.cueDuration) }))
      : [];
    return FE.captionMotionTiles({ plateRect: unit.plateRect, inkRect: unit.inkRect,
      textureRect: unit.textureRect,
      clip: state.clip, slices: state.slices, characters, typewriterIn: Boolean(inSlot),
      typewriterOut: Boolean(outSlot), localSeconds });
  }

  function captionMotionDrawDisposition(unit, state, localSeconds, motionTiles) {
    if (motionTiles?.length !== 0) return 'all';
    if (unit.mode !== 'typewriter') return 'none';
    // An empty character set does not hide the plate. Ask the same geometry
    // solver without character reveal whether the clip still intersects it.
    const plateTiles = FE.captionMotionTiles({ plateRect: unit.plateRect,
      textureRect: unit.textureRect, clip: state.clip, slices: state.slices,
      localSeconds });
    return plateTiles?.length === 0 ? 'none' : 'plate';
  }

  function captionBandDraws(unit, state, tiles, disposition) {
    if (disposition === 'none') return [];
    const draws = [{ z: unit.z, index: unit.index, id: unit.id,
      textureRect: unit.textureRect, originX: unit.originX, originY: unit.originY, ...state }];
    if (unit.mode !== 'typewriter' || disposition === 'all') {
      draws.push({ z: unit.z, index: unit.index, id: unit.secondaryId,
        textureRect: unit.textureRect, originX: unit.originX, originY: unit.originY, tiles, ...state });
    }
    return draws;
  }

  function buildCaptionBatches(units, maxUnits = CAPTION_BATCH_MAX_UNITS, maxHeight = CAPTION_BATCH_MAX_HEIGHT_PX) {
    const batches = [];
    let current = null;
    for (const unit of units) {
      const height = unit.textureRect.height * unit.bandCss.length;
      if (height > maxHeight) throw new Error(`caption unit ${unit.id} exceeds batch height ${maxHeight}`);
      if (current === null || current.units.length >= maxUnits || current.height + height > maxHeight) {
        current = { index: batches.length, units: [], height: 0, registered: false };
        batches.push(current);
      }
      unit.batchIndex = current.index;
      current.units.push(unit);
      current.height += height;
    }
    return batches;
  }

  function embeddedCaptionFont(startupMetrics, url = CAPTION_FONT_PLACEHOLDER) {
    const encodeStarted = performance.now();
    const encode = async () => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`caption font fetch failed: ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const mimeType = response.headers.get('content-type')?.split(';')[0] || 'font/ttf';
      let binary = "";
      for (let index = 0; index < bytes.length; index += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
      }
      const encoded = encodeURIComponent(`data:${mimeType};base64,${btoa(binary)}`);
      startupMetrics.fontEncodeMs += performance.now() - encodeStarted;
      startupMetrics.fontBase64Bytes += encoded.length;
      return encoded;
    };
    if (url === CAPTION_FONT_PLACEHOLDER) {
      captionEncodedFontPromise ??= encode();
      return captionEncodedFontPromise;
    }
    if (!captionEncodedFonts.has(url)) captionEncodedFonts.set(url, encode());
    return captionEncodedFonts.get(url);
  }

  function installReadbackTraps(counters) {
    const patches = [];
    const replace = (target, name, label) => {
      if (!target || typeof target[name] !== "function") return;
      const original = target[name];
      target[name] = function () {
        counters[label] = (counters[label] || 0) + 1;
        throw new Error(`${label} is forbidden in GPU-direct export`);
      };
      patches.push(() => { target[name] = original; });
    };
    replace(window.WebGL2RenderingContext?.prototype, ["read", "Pixels"].join(""), "webglReadbackCalls");
    replace(window.VideoFrame?.prototype, ["copy", "To"].join(""), "videoFrameCopyCalls");
    replace(window.HTMLCanvasElement?.prototype, ["to", "Blob"].join(""), "canvasBlobCalls");
    replace(window.HTMLCanvasElement?.prototype, ["to", "DataURL"].join(""), "canvasDataUrlCalls");
    replace(window.CanvasRenderingContext2D?.prototype, ["get", "ImageData"].join(""), "canvasPixelReadCalls");
    replace(window, ["create", "ImageBitmap"].join(""), "bitmapCreationCalls");
    return () => { for (const restore of patches.reverse()) restore(); };
  }

  function activeAt(entry, seconds) {
    return seconds >= entry.start && seconds < entry.start + entry.duration;
  }

  // 契約 v0 §3 規律 4: mount が resolve するまで seek しない。表の `ready: "async"` は
  // ランタイムの inspect(container).status が "ready" になるまで待つ。固定回数の rAF 待ちは
  // 契約にしない（loading の間だけ poll する）。タイマーはテストのため注入できる。
  const RUNTIME_READY_TIMEOUT_MS = 30_000;
  const RUNTIME_READY_POLL_MS = 10;

  function runtimeReadyTimeout(config) {
    const configured = Number(config?.runtimeReadyTimeoutMs);
    return Number.isFinite(configured) && configured > 0 ? configured : RUNTIME_READY_TIMEOUT_MS;
  }

  // 表の ready が async のときだけ待つ。sync は何も待たない（従来どおり）。
  const runtimeWaitsForReady = (entry) => entry?.ready === "async";

  const runtimeErrorLabel = (entry) => entry.id === "three" ? "3D overlay" : `runtime ${entry.id} overlay`;

  async function waitForRuntimeReady(entry, runtime, record, options = {}) {
    const overlayId = record?.overlayId ?? record?.id ?? "unknown";
    const timeoutMs = options.timeoutMs ?? RUNTIME_READY_TIMEOUT_MS;
    const now = options.now ?? (() => performance.now());
    const sleep = options.sleep
      ?? (() => new Promise((resolve) => setTimeout(resolve, RUNTIME_READY_POLL_MS)));
    const started = now();
    while (true) {
      const inspected = runtime.inspect(record.container);
      if (inspected?.status === "ready") return now() - started;
      if (inspected?.status === "error") {
        const reason = inspected?.error?.message ? `: ${inspected.error.message}` : "";
        const failure = new Error(`${runtimeErrorLabel(entry)} ${overlayId} failed to initialize: ${entry.id}Runtime status=error${reason}`);
        // page 境界を越えると独自プロパティは失われるため、呼び出し側の catch が
        // message の marker から run.json の追加フィールドへ復元する。
        // three だけは従来の run.json 復元（threeError）をそのまま保つ。
        if (entry.id === "three" && inspected?.error) failure.threeError = { overlayId, ...inspected.error };
        throw failure;
      }
      if (inspected?.status !== "loading") {
        throw new Error(`${runtimeErrorLabel(entry)} ${overlayId} failed to initialize: unexpected ${entry.id}Runtime status=${inspected?.status ?? "missing"}`);
      }
      if (now() - started >= timeoutMs) {
        throw new Error(`${runtimeErrorLabel(entry)} ${overlayId} did not become ready within ${timeoutMs}ms (runtime ${entry.id})`);
      }
      await sleep();
    }
  }

  function summarize(values) {
    if (values.length === 0) return { count: 0, p50: null, p95: null };
    const sorted = [...values].sort((left, right) => left - right);
    return { count: values.length, p50: sorted[Math.floor((sorted.length - 1) * 0.5)], p95: sorted[Math.floor((sorted.length - 1) * 0.95)] };
  }

  function summarizeAttempts(values) {
    if (values.length === 0) return { count: 0, p50: null, max: null };
    const sorted = [...values].sort((left, right) => left - right);
    return { count: values.length, p50: sorted[Math.floor((sorted.length - 1) * 0.5)], max: sorted.at(-1) };
  }

  function createCaptionStartupMetrics(faultInjected) {
    return {
      totalMs: 0,
      fontEncodeMs: 0,
      fontBase64Bytes: 0,
      measure: {
        stableCalls: 0,
        reusedStableCalls: 0,
        passMs: [],
        variantMeasurements: 0,
        fontWaitMs: 0,
        layoutMs: 0,
        rootMs: 0,
        distinctKeys: new Set(),
        duplicatePasses: 0,
        degradedUnits: 0,
        faultInjected,
        stableResults: new Map(),
      },
      raster: {
        batches: 0,
        bands: 0,
        units: 0,
        svgBuildMs: 0,
        svgChars: 0,
        assertMs: 0,
        srcAssignMs: 0,
        decodeMs: 0,
        sheetDrawMs: 0,
        drawImageMs: 0,
        registerMs: 0,
        totalMs: 0,
        prefetchedBatches: 0,
        prefetchMs: 0,
      },
    };
  }

  function summarizeCaptionStartup(metrics) {
    const passes = summarize(metrics.measure.passMs);
    return {
      totalMs: metrics.totalMs,
      fontEncodeMs: metrics.fontEncodeMs,
      fontBase64Bytes: metrics.fontBase64Bytes,
      measure: {
        stableCalls: metrics.measure.stableCalls,
        reusedStableCalls: metrics.measure.reusedStableCalls,
        passes: passes.count,
        variantMeasurements: metrics.measure.variantMeasurements,
        totalMs: metrics.measure.passMs.reduce((total, value) => total + value, 0),
        p50: passes.p50,
        p95: passes.p95,
        max: metrics.measure.passMs.length > 0 ? Math.max(...metrics.measure.passMs) : null,
        fontWaitMs: metrics.measure.fontWaitMs,
        layoutMs: metrics.measure.layoutMs,
        rootMs: metrics.measure.rootMs,
        distinctKeys: metrics.measure.distinctKeys.size,
        duplicatePasses: metrics.measure.duplicatePasses,
        degradedUnits: metrics.measure.degradedUnits,
        faultInjected: metrics.measure.faultInjected,
      },
      raster: { ...metrics.raster },
    };
  }

  function sentinelColor(frameNumber) {
    const mod = (value, divisor) => ((value % divisor) + divisor) % divisor;
    return [
      16 + mod(frameNumber, 224),
      16 + mod(frameNumber * 5 + 37, 224),
      16 + mod(frameNumber * 11 + 73, 224),
    ];
  }

  function parseRgb(value) {
    const match = String(value).match(/rgba?\(\s*(\d+)\D+(\d+)\D+(\d+)/i);
    return match ? match.slice(1, 4).map(Number) : null;
  }

  function sameRgb(left, right) {
    return Array.isArray(left) && left.length === 3 && left.every((value, index) => value === right[index]);
  }

  function chooseSettlePolicy(host) {
    return typeof host?.requestPaint === "function" ? "raf2-paint-event" : "sync-layout";
  }

  function runActiveAt(run, seconds) {
    return run.entries.some((value) => activeAt(value, seconds));
  }

  function threeEntranceStateAt(entrance, localSeconds) {
    const duration = Number(entrance.durationSec);
    const delay = Number(entrance.delaySec);
    const progress = Math.max(0, Math.min(1, (localSeconds - delay) / duration));
    const eased = entrance.timing === "linear"
      ? progress
      : FE.cubicBezierAt(
        progress,
        entrance.timing.x1,
        entrance.timing.y1,
        entrance.timing.x2,
        entrance.timing.y2,
      );
    const interpolate = (key) => entrance.from[key] + (entrance.to[key] - entrance.from[key]) * eased;
    return {
      opacity: interpolate("opacity"),
      translateX: interpolate("tx"),
      translateY: interpolate("ty"),
      scaleX: interpolate("sx"),
      scaleY: interpolate("sy"),
    };
  }

  // null は全面 canvas・opacity 1 を従来の素の draw に保ち、出力を 1 バイトも変えないための値。
  // false は面積 0（display:none / hidden）で、OSR と同様に描かない。オブジェクトは SpriteDraw の配置。
  // 回転と鏡映は「回転 × 軸ごとの拡大」に分け、CSS と逆向きの rotateDeg と符号付き scaleY で表す。
  // 画素の原点をフレーム中心に明示すると spriteTransformMatrix が縦横比を補正できる。
  // せん断は SpriteDraw で表せないため、別の絵を黙って出さずに投げる。
  function threeCanvasDrawState(rect, layout, matrix, width, height, opacity = 1) {
    const numbers = [rect.left, rect.top, rect.width, rect.height, layout.width, layout.height,
      matrix.a, matrix.b, matrix.c, matrix.d, width, height, opacity];
    if (!numbers.every(Number.isFinite) || width <= 0 || height <= 0
      || rect.width < 0 || rect.height < 0 || layout.width < 0 || layout.height < 0) {
      throw new Error("3D sprite canvas has invalid bounds or transform");
    }
    if (rect.width === 0 || rect.height === 0 || layout.width === 0 || layout.height === 0) return false;
    const { a, b, c, d } = matrix;
    const axisX = Math.hypot(a, b);
    const axisY = Math.hypot(c, d);
    const determinant = a * d - b * c;
    if (![axisX, axisY, determinant].every(Number.isFinite)) {
      throw new Error("3D sprite canvas has invalid transform");
    }
    if (axisX <= 0 || axisY <= 0 || Math.abs(a * c + b * d) > 1e-4 * axisX * axisY) {
      throw new Error("3D sprite canvas has unsupported shear");
    }
    const translateX = rect.left + rect.width / 2 - width / 2;
    const translateY = rect.top + rect.height / 2 - height / 2;
    if (Math.abs(b) <= 1e-6 && Math.abs(c) <= 1e-6 && a > 0 && d > 0) {
      if (Math.abs(rect.left) <= 0.01 && Math.abs(rect.top) <= 0.01
        && Math.abs(rect.left + rect.width - width) <= 0.01
        && Math.abs(rect.top + rect.height - height) <= 0.01) return opacity < 1 ? { opacity } : null;
      return { translateX, translateY, scaleX: rect.width / width, scaleY: rect.height / height,
        ...(opacity < 1 ? { opacity } : {}) };
    }
    return {
      translateX, translateY,
      scaleX: layout.width * axisX / width,
      scaleY: layout.height * determinant / axisX / height,
      rotateDeg: -Math.atan2(b, a) * 180 / Math.PI,
      originX: width / 2, originY: height / 2,
      ...(opacity < 1 ? { opacity } : {}),
    };
  }

  function threeCanvasMatrix(transform) {
    if (!transform || transform === "none") return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    if (!transform.startsWith("matrix(") || !transform.endsWith(")")) {
      throw new Error("3D sprite canvas has unsupported 3D transform");
    }
    const parts = transform.slice(7, -1).split(",").map((part) => part.trim());
    if (parts.some((part) => !part)) throw new Error("3D sprite canvas has invalid transform");
    const values = parts.map(Number);
    if (values.length !== 6 || !values.every(Number.isFinite)) {
      throw new Error("3D sprite canvas has invalid transform");
    }
    const [a, b, c, d, e, f] = values;
    return { a, b, c, d, e, f };
  }

  function threeCanvasStateFromStyles(rect, layout, styles, width, height) {
    let matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    let opacity = 1;
    for (const style of styles) {
      const part = threeCanvasMatrix(style.transform);
      const { a, b, c, d, e, f } = matrix;
      matrix = {
        a: a * part.a + c * part.b, b: b * part.a + d * part.b,
        c: a * part.c + c * part.d, d: b * part.c + d * part.d,
        e: a * part.e + c * part.f + e, f: b * part.e + d * part.f + f,
      };
      const value = Number.parseFloat(style.opacity);
      if (!Number.isFinite(value)) throw new Error("3D sprite canvas has invalid opacity");
      opacity *= Math.max(0, Math.min(1, value));
    }
    return threeCanvasDrawState(rect, layout, matrix, width, height, opacity);
  }

  // オーバーレイ iframe は出力フレームと同じ大きさで (0,0) にあり、getBoundingClientRect() はそのまま出力画素になる。
  // アイテムの x / y / scale / rotate は host（.akari-overlay-container）に付くので、host から canvas までの変換を掛けて読む。
  // host から canvas までの opacity も積算し、直描きの draw に載せる。
  function threeCanvasPlacement(canvas, container, width, height) {
    const host = container.parentElement;
    if (!host?.classList?.contains("akari-overlay-container")) throw new Error("3D sprite canvas host is missing");
    const view = canvas.ownerDocument.defaultView;
    let reachedHost = false;
    const chain = [];
    for (let node = canvas; node; node = node.parentElement) {
      chain.push(node);
      if (node === host) { reachedHost = true; break; }
    }
    if (!reachedHost) throw new Error("3D sprite canvas is outside its host");
    const styles = chain.reverse().map((node) => {
      const computed = view.getComputedStyle(node);
      return { transform: computed.transform, opacity: computed.opacity };
    });
    return threeCanvasStateFromStyles(canvas.getBoundingClientRect(),
      { width: canvas.offsetWidth, height: canvas.offsetHeight }, styles, width, height);
  }

  function orderedSpriteDraws(manifest, seconds, domRuntime, records = null) {
    const values = [];
    for (const value of manifest.statics) {
      const z = Number.isInteger(value.z) && value.z >= 0 ? value.z : 0;
      if (activeAt(value, seconds)) values.push({ z, index: value.index, id: value.id, opacity: 1 });
    }
    // 宣言ランタイムの draw は各 frame hook が records に積む（three → vgpu の順）。
    for (const record of records?.values?.() ?? []) {
      for (const draw of record.draws.values()) {
        if (activeAt(draw, seconds)) values.push(draw.value);
      }
    }
    for (const run of manifest.dom ?? []) {
      const z = Number.isInteger(run.z) && run.z >= 0 ? run.z : 0;
      if (domRuntime.activeAt(run, seconds)) values.push({ z, index: run.index, id: run.runId, opacity: 1 });
    }
    return values.sort((left, right) => (left.z - right.z) || (left.index - right.index));
  }

  // 宣言ランタイムの draw 生成。records は { entries, state, draws } の 1 つの束。
  function threeRuntimeDraws(manifest, seconds, record) {
    record.draws.clear();
    for (const value of manifest.three ?? []) {
      if (value.entranceMode === "composite") continue;
      if (!activeAt(value, seconds)) continue;
      const state = value.entranceMode === "sampled" && record.state.has(value.id)
        ? record.state.get(value.id)
        : value.entrance
          ? threeEntranceStateAt(value.entrance, seconds - value.start)
          : { opacity: 1 };
      const z = Number.isInteger(value.z) && value.z >= 0 ? value.z : 0;
      // false はその 3D を飛ばし、null は従来どおり配置なしの draw にする。
      const placement = value.entranceMode === "none" ? record.entries.get(value.id)?.draw : null;
      if (placement === false) continue;
      const drawState = value.entranceMode === "none" ? { ...state, opacity: placement?.opacity ?? 1 } : state;
      record.draws.set(value.id, {
        z, index: value.index, id: value.id, start: value.start, duration: value.duration,
        value: { z, index: value.index, id: value.id, ...placement, ...drawState },
      });
    }
    return record;
  }

  function vgpuRuntimeDraws(manifest, seconds, record) {
    record.draws.clear();
    for (const value of manifest.vgpu ?? []) {
      if (!activeAt(value, seconds)) continue;
      const entry = record.entries.get(value.id);
      record.draws.set(value.id, {
        z: value.z ?? 0, index: value.index, id: value.id, start: value.start, duration: value.duration,
        value: { z: value.z ?? 0, index: value.index, id: value.id, opacity: 1, ...entry?.draw },
      });
    }
    return record;
  }

  // The canvas pixels exclude the overlay host's CSS placement. Restore that placement
  // in the compositor, using the same resolved container styles as the preview.
  function vgpuDrawState(container) {
    const style = container.ownerDocument.defaultView.getComputedStyle(container.parentElement);
    const matrix = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform);
    if (!isSupported2DMatrix(matrix)) throw new Error("VGPU-RENDER: unsupported host transform");
    const scaleX = Math.hypot(matrix.a, matrix.b);
    return {
      opacity: Number(style.opacity), translateX: matrix.e, translateY: matrix.f,
      scaleX, scaleY: scaleX ? (matrix.a * matrix.d - matrix.b * matrix.c) / scaleX : 0,
      rotateDeg: -Math.atan2(matrix.b, matrix.a) * 180 / Math.PI,
    };
  }

  function styleVariables(element, vars) {
    for (const [name, value] of Object.entries(vars ?? {})) {
      if (/^--[a-z0-9_-]+$/i.test(name)) element.style.setProperty(name, String(value).replace(/[;{}]/g, ""));
    }
  }

  function applyThreeItemMotion(container, item, seconds, fps) {
    if (!item) return;
    const motion = window.akari?.itemMotion;
    if (!motion) throw new Error("3D item motion runtime is unavailable");
    const state = motion.evaluateOverlayMotion(item, seconds, fps);
    const background = item.role === "background";
    container.style.setProperty("--x", background ? "0px" : `${state.x}px`);
    container.style.setProperty("--y", background ? "0px" : `${state.y}px`);
    container.style.setProperty("--scale", background ? "1" : String(state.scale));
    container.style.setProperty("--scale-x", background ? "1" : String(state.scaleX));
    container.style.setProperty("--scale-y", background ? "1" : String(state.scaleY));
    container.style.setProperty("--rotate", background ? "0deg" : `${state.rotate}deg`);
    container.style.setProperty("opacity", String(state.opacity));
    container.style.clipPath = motion.motionRevealCss(state);
    for (const [name, value] of Object.entries(motion.evaluateOverlayVars(item, seconds, fps))) {
      container.style.setProperty(name, String(value));
    }
  }

  function nextAnimationFrame() {
    return new Promise((resolve) => requestAnimationFrame(resolve));
  }

  function isSupported2DMatrix(matrix) {
    const value = (name, fallback) => Number.isFinite(Number(matrix?.[name])) ? Number(matrix[name]) : fallback;
    return Math.abs(value("m13", 0)) <= 1e-6
      && Math.abs(value("m14", 0)) <= 1e-6
      && Math.abs(value("m23", 0)) <= 1e-6
      && Math.abs(value("m24", 0)) <= 1e-6
      && Math.abs(value("m31", 0)) <= 1e-6
      && Math.abs(value("m32", 0)) <= 1e-6
      && Math.abs(value("m34", 0)) <= 1e-6
      && Math.abs(value("m43", 0)) <= 1e-6
      && Math.abs(value("m33", 1) - 1) <= 1e-6
      && Math.abs(value("m44", 1) - 1) <= 1e-6;
  }

  function sampledDrawStateFromMatrix(matrix, width, height) {
    if (!isSupported2DMatrix(matrix)) return null;
    const a = Number(matrix.a);
    const b = Number(matrix.b);
    const c = Number(matrix.c);
    const d = Number(matrix.d);
    const e = Number(matrix.e);
    const f = Number(matrix.f);
    if (![a, b, c, d, e, f].every(Number.isFinite) || Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6) return null;
    const centerX = Number(width) / 2;
    const centerY = Number(height) / 2;
    return {
      scaleX: a,
      scaleY: d,
      translateX: e - centerX * (1 - a),
      translateY: f - centerY * (1 - d),
    };
  }

  function untransformedBox(element) {
    let x = 0;
    let y = 0;
    for (let current = element; current; current = current.offsetParent) {
      x += Number(current.offsetLeft) || 0;
      y += Number(current.offsetTop) || 0;
    }
    return {
      x,
      y,
      width: Number(element.offsetWidth) || Number(element.width) || 0,
      height: Number(element.offsetHeight) || Number(element.height) || 0,
    };
  }

  function boxMatchesFrame(box, width, height, tolerance = 0.5) {
    return Math.abs(Number(box?.x)) <= tolerance
      && Math.abs(Number(box?.y)) <= tolerance
      && Math.abs(Number(box?.width) - Number(width)) <= tolerance
      && Math.abs(Number(box?.height) - Number(height)) <= tolerance;
  }

  function rectsIntersect(left, right) {
    return Number(left?.width) > 0 && Number(left?.height) > 0
      && Number(right?.width) > 0 && Number(right?.height) > 0
      && Number(left.x) < Number(right.x) + Number(right.width)
      && Number(right.x) < Number(left.x) + Number(left.width)
      && Number(left.y) < Number(right.y) + Number(right.height)
      && Number(right.y) < Number(left.y) + Number(left.height);
  }

  function preserve3dSampleTimes(start, duration) {
    const normalizedStart = Number.isFinite(Number(start)) ? Number(start) : 0;
    const normalizedDuration = Number.isFinite(Number(duration)) && Number(duration) > 0 ? Number(duration) : 0;
    if (normalizedDuration === 0) return Array(5).fill(normalizedStart);
    const endInset = Math.min(Math.max(normalizedDuration / 1000, 1e-3), normalizedDuration / 8);
    return [
      normalizedStart,
      normalizedStart + normalizedDuration / 4,
      normalizedStart + normalizedDuration / 2,
      normalizedStart + normalizedDuration * 3 / 4,
      normalizedStart + normalizedDuration - endInset,
    ];
  }

  function detectPreserve3dOrderConflicts(elements) {
    const comparable = (Array.isArray(elements) ? elements : [])
      .filter((element) => element?.paints === true)
      .slice(0, 200);
    const conflicts = [];
    let pairs = 0;
    for (let i = 0; i < comparable.length; i += 1) {
      for (let j = i + 1; j < comparable.length; j += 1) {
        if (pairs >= 2000) return conflicts;
        pairs += 1;
        const front = comparable[i];
        const back = comparable[j];
        if (Array.isArray(back.ancestors) && back.ancestors.includes(front.id)
          && rectsIntersect(front.rect, back.rect)
          && Number.isFinite(Number(front.z))
          && Number.isFinite(Number(back.z))
          && Number(front.z) > Number(back.z) + 0.5) {
          conflicts.push({ front: front.label ?? front.id, back: back.label ?? back.id });
        }
      }
    }
    return conflicts;
  }

  function computedColorHasAlpha(value) {
    const color = String(value ?? "").trim().toLowerCase();
    if (color === "" || color === "transparent") return false;
    const slashAlpha = color.match(/\/\s*([\d.]+%?)(?:\s*\)|$)/u);
    if (slashAlpha) {
      const alpha = Number.parseFloat(slashAlpha[1]);
      return Number.isFinite(alpha) && alpha > 0;
    }
    const commaParts = color.match(/^rgba?\(([^)]+)\)$/u)?.[1].split(",");
    if (commaParts?.length === 4) {
      const alpha = Number.parseFloat(commaParts[3]);
      return Number.isFinite(alpha) && alpha > 0;
    }
    return true;
  }

  function directlyContainsText(element) {
    return [...element.childNodes].some((node) => node.nodeType === 3 && /\S/u.test(node.textContent ?? ""));
  }

  function paintsElement(element, computed) {
    if (computed.display === "none" || computed.visibility === "hidden" || Number.parseFloat(computed.opacity) === 0) return false;
    if (computedColorHasAlpha(computed.backgroundColor) || computed.backgroundImage !== "none") return true;
    for (const side of ["Top", "Right", "Bottom", "Left"]) {
      if (Number.parseFloat(computed[`border${side}Width`]) > 0
        && !["none", "hidden"].includes(computed[`border${side}Style`])
        && computedColorHasAlpha(computed[`border${side}Color`])) return true;
    }
    return directlyContainsText(element);
  }

  function shortElementIdentifier(element) {
    const classes = [...element.classList].slice(0, 2).map((name) => `.${name}`).join("");
    const siblings = element.parentElement ? [...element.parentElement.children] : [element];
    return `${element.tagName.toLowerCase()}${classes}:${Math.max(0, siblings.indexOf(element)) + 1}`;
  }

  function domTreePath(element, root) {
    if (element === root) return "0";
    const parts = [];
    for (let current = element; current && current !== root; current = current.parentElement) {
      if (!current.parentElement) return null;
      parts.unshift([...current.parentElement.children].indexOf(current));
    }
    return `0/${parts.join("/")}`;
  }

  function collectPreserve3dElements(container) {
    const elements = [container, ...container.querySelectorAll("*")];
    const computed = new Map(elements.map((element) => [element, getComputedStyle(element)]));
    const roots = elements.filter((element) => computed.get(element).transformStyle === "preserve-3d");
    if (roots.length === 0) return [];
    const collected = elements.filter((element) => roots.some((root) => root === element || root.contains(element)));
    const collectedSet = new Set(collected);
    const ids = new Map(collected.map((element) => [element, domTreePath(element, container)]));
    return collected
      .map((element) => {
        const style = computed.get(element);
        let z = 0;
        if (style.transform && style.transform !== "none") {
          try { z = Number(new DOMMatrix(style.transform).m43) || 0; } catch {}
        }
        const rect = element.getBoundingClientRect();
        const ancestors = [];
        for (let current = element.parentElement; current; current = current.parentElement) {
          if (collectedSet.has(current)) ancestors.push(ids.get(current));
          if (current === container) break;
        }
        return {
          id: ids.get(element),
          label: shortElementIdentifier(element),
          ancestors,
          rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          z,
          paints: paintsElement(element, style),
        };
      });
  }

  class ThreeSamplingRuntime {
    constructor(config, spriteCompositor) {
      this.config = config;
      this.spriteCompositor = spriteCompositor;
      this.records = new Map();
      this.entries = [];
      this.sampleCostMs = [];
    }

    mount(overlayFrame, threeRecords, manifest) {
      this.entries = (manifest?.three ?? []).filter((entry) => ["curve", "sampled", "composite"].includes(entry.entranceMode));
      for (const entry of manifest?.three ?? []) {
        if (entry.entranceMode !== "sampled") continue;
        const existing = threeRecords.get(entry.id);
        if (!existing) throw new Error(`3D overlay record is missing: ${entry.id}`);
        const sceneContent = existing.container;
        const container = sceneContent.parentElement;
        if (!container?.classList.contains("akari-overlay-container")) {
          throw new Error(`3D overlay container parent is invalid: ${entry.id}`);
        }
        const root = [...sceneContent.children]
          .find((element) => !["SCRIPT", "STYLE", "LINK", "META"].includes(element.tagName));
        if (!root) throw new Error(`3D sampled entrance root is missing: ${entry.id}`);
        const reverseChain = [];
        for (let node = existing.canvas; node; node = node.parentElement) {
          reverseChain.push(node);
          if (node === container) break;
        }
        if (reverseChain.at(-1) !== container) throw new Error(`3D sampled entrance canvas is outside its container: ${entry.id}`);
        const canvasBox = untransformedBox(existing.canvas);
        this.records.set(entry.id, {
          entry,
          container,
          root,
          canvas: existing.canvas,
          canvasBox,
          fullFrameCanvas: boxMatchesFrame(canvasBox, this.config.width, this.config.height),
          chain: reverseChain.reverse(),
          intermediate: null,
          context: null,
        });
      }
    }

    syncActive(seconds) {
      for (const record of this.records.values()) {
        record.container.toggleAttribute("data-akari-active", activeAt(record.entry, seconds));
      }
    }

    sampleAt(entry, seconds) {
      const record = this.records.get(entry.id);
      if (!record) throw new Error(`3D sampled entrance record is missing: ${entry.id}`);
      const started = performance.now();
      record.container.toggleAttribute("data-akari-active", true);
      for (const animation of record.container.getAnimations({ subtree: true })) {
        try { animation.pause(); } catch {}
        try { animation.currentTime = seconds * 1000; } catch {}
      }

      const view = record.container.ownerDocument.defaultView;
      const Matrix = view.DOMMatrix;
      let matrix = new Matrix();
      let opacity = 1;
      for (const node of record.chain) {
        const computed = view.getComputedStyle(node);
        const nodeOpacity = Number.parseFloat(computed.opacity);
        opacity *= Math.max(0, Math.min(1, Number.isFinite(nodeOpacity) ? nodeOpacity : 1));
        if (computed.transform && computed.transform !== "none") {
          const transform = new Matrix(computed.transform);
          const box = untransformedBox(node);
          const origin = computed.transformOrigin.split(/\s+/u);
          const originX = box.x + (Number.parseFloat(origin[0]) || 0);
          const originY = box.y + (Number.parseFloat(origin[1]) || 0);
          const aroundOrigin = new Matrix()
            .translate(originX, originY)
            .multiply(transform)
            .translate(-originX, -originY);
          matrix = matrix.multiply(aroundOrigin);
        }
      }
      if (!isSupported2DMatrix(matrix)) {
        throw new Error(`3D transform matrix is not supported for sampled 3D entrance: ${entry.id}`);
      }

      const axisState = sampledDrawStateFromMatrix(matrix, this.config.width, this.config.height);
      if (axisState && record.fullFrameCanvas) {
        this.spriteCompositor.updateSprite(entry.id, record.canvas);
        this.sampleCostMs.push(performance.now() - started);
        return { opacity, ...axisState };
      }

      if (!record.intermediate) {
        record.intermediate = document.createElement("canvas");
        record.intermediate.width = this.config.width;
        record.intermediate.height = this.config.height;
        record.context = record.intermediate.getContext("2d", { alpha: true });
        if (!record.context) throw new Error(`3D sampled entrance 2D canvas is unavailable: ${entry.id}`);
      }
      const context = record.context;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, this.config.width, this.config.height);
      context.setTransform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f);
      const box = record.canvasBox;
      context.drawImage(record.canvas, box.x, box.y, box.width, box.height);
      context.setTransform(1, 0, 0, 1, 0, 0);
      this.spriteCompositor.updateSprite(entry.id, record.intermediate);
      this.sampleCostMs.push(performance.now() - started);
      return { opacity };
    }

    summary() {
      return {
        overlays: this.entries.map((entry) => ({ id: entry.id, entrance: { mode: entry.entranceMode } })),
        sampling: summarize(this.sampleCostMs),
      };
    }

    dispose() {
      this.records.clear();
    }
  }

  // composite は overlay sheet の canvas を DOM 層の複製へ中継する。data-akari-3d-anchor の
  // HTML は threeRuntime が overlay sheet 側だけを更新するため、同じ文書順の要素へ
  // transform / visibility を写す（位置計算は変えず、投影結果をそのまま使う）。
  function syncAnchorElementStyles(sourceContainer, targetContainer) {
    if (!sourceContainer || !targetContainer) return 0;
    const sources = sourceContainer.querySelectorAll("[data-akari-3d-anchor]");
    const targets = targetContainer.querySelectorAll("[data-akari-3d-anchor]");
    const count = Math.min(sources.length, targets.length);
    for (let index = 0; index < count; index += 1) {
      const source = sources[index];
      const target = targets[index];
      if (target.style.transform !== source.style.transform) {
        target.style.transform = source.style.transform;
      }
      const visibility = source.style.visibility;
      if (target.style.visibility !== visibility) {
        if (visibility) target.style.visibility = visibility;
        else target.style.removeProperty("visibility");
      }
    }
    return count;
  }

  class ThreeCompositeRuntime {
    constructor(domRuntime) {
      this.domRuntime = domRuntime;
      this.records = new Map();
      this.copyMs = [];
    }

    mount(manifest, threeRecords) {
      for (const entry of manifest?.three ?? []) {
        if (entry.entranceMode !== "composite") continue;
        const source = threeRecords.get(entry.id)?.canvas;
        if (!source) throw new Error(`3D composite source canvas is missing: ${entry.id}`);
        const container = this.domRuntime.containerFor(entry.id);
        if (!container) throw new Error(`3D composite DOM container is missing: ${entry.id}`);
        let target;
        try {
          const canvasFor = threeRecords.get(entry.id)?.canvasFor;
          if (typeof canvasFor !== "function") throw new Error("threeRuntime.canvasFor is unavailable");
          target = canvasFor(container);
        } catch (error) {
          throw new Error(`3D composite target canvas is missing: ${entry.id}: ${error.message}`, { cause: error });
        }
        const context = target.getContext("2d", { alpha: true });
        if (!context) throw new Error(`3D composite target 2D canvas is unavailable: ${entry.id}`);
        for (const fallback of container.querySelectorAll("[data-akari-3d-fallback]")) {
          fallback.hidden = true;
          fallback.style.setProperty("display", "none", "important");
        }
        const threeRecord = threeRecords.get(entry.id);
        this.records.set(entry.id, {
          source,
          target,
          context,
          sourceContainer: threeRecord?.container ?? null,
          targetContainer: container,
          domElements: container.querySelectorAll("*").length,
        });
      }
    }

    syncAt(entry, _seconds) {
      const record = this.records.get(entry.id);
      if (!record) throw new Error(`3D composite record is missing: ${entry.id}`);
      const started = performance.now();
      if (record.target.width !== record.source.width) record.target.width = record.source.width;
      if (record.target.height !== record.source.height) record.target.height = record.source.height;
      record.context.setTransform(1, 0, 0, 1, 0, 0);
      record.context.clearRect(0, 0, record.target.width, record.target.height);
      record.context.drawImage(record.source, 0, 0);
      syncAnchorElementStyles(record.sourceContainer, record.targetContainer);
      this.copyMs.push(performance.now() - started);
    }

    summary() {
      if (this.records.size === 0) return null;
      const domLayerCost = summarize(this.domRuntime.metrics.domLayerCostMs);
      return {
        overlays: this.records.size,
        domElements: [...this.records.values()].reduce((sum, record) => sum + record.domElements, 0),
        copy: summarize(this.copyMs),
        domLayerCostMs: { p50: domLayerCost.p50, p95: domLayerCost.p95 },
      };
    }

    dispose() {
      this.records.clear();
    }
  }

  // DOM 層の属性は能力プローブの結果で選ぶ（契約 §15）。どちらも効かない版は fail-closed。
  function domLayerLayoutAttribute(config, overlayIds = "") {
    const value = config?.domCapabilities?.layoutAttribute ?? null;
    if (value !== "layoutsubtree" && value !== "drawable") {
      throw new Error(`GPU DOM layer requires layoutsubtree or content="drawable" (dom-layer-unavailable)${overlayIds ? `; overlays: ${overlayIds}` : ""}`);
    }
    return value;
  }

  // DOM 層の <video> seek（契約 §9・§15）。OSR の __akariSeekVideos（render-cut/src/rasterize.mjs）
  // と同じ「pause → currentTime → 提示待ち」の順で進める。playbackRate は無視せず掛け、
  // loop は要素の長さ（duration が未確定なら overlay の窓の長さ）で折り返す。
  // 時刻は OSR と同じ**タイムライン秒**（overlay の開始を引かない）。OSR の __akariSeek は
  // 通常の <video> を `seconds` で seek するため、overlay の開始を引くと基準 PNG と 1 窓ぶん
  // ずれる（実測: 1 秒開始の video-part で矩形 MAD 78.8）。局所化は OSR 側の変更と同じ票で行う。
  const DOM_VIDEO_SEEK_TIMEOUT_MS = 5000;
  const DOM_VIDEO_READY_TIMEOUT_MS = 15000;

  function domVideoPlaybackRate(video) {
    const rate = Number(video?.playbackRate);
    return Number.isFinite(rate) && rate > 0 ? rate : 1;
  }

  function domVideoSeekTarget(video, timelineSeconds, windowSeconds = null) {
    const seconds = Number(timelineSeconds);
    const target = (Number.isFinite(seconds) ? Math.max(0, seconds) : 0) * domVideoPlaybackRate(video);
    const duration = Number(video?.duration);
    const period = Number.isFinite(duration) && duration > 0
      ? duration
      : (Number.isFinite(windowSeconds) && windowSeconds > 0 ? windowSeconds : null);
    return video?.loop === true && period !== null ? target % period : target;
  }

  // overlay の窓（start / duration）から target を決める唯一の場所。entry.start を引かないのは
  // OSR の __akariSeekVideos がタイムライン秒で seek するため（上のコメント）。
  function domVideoSeekTargetForEntry(video, entry, timelineSeconds) {
    return domVideoSeekTarget(video, timelineSeconds, entry?.duration);
  }

  // 失敗は型（type）付きで返し、呼び出し側が inspect() に残す。export は止めない（OSR と同じ
  // 「現在のコマで続行」）。timeout の作法は settle と同じ setTimeout + 1 回だけの finish。
  function domVideoSeekFailure(type, message, detail = {}) {
    return { type, message, ...detail };
  }

  function waitForDomVideoReady(video, timeoutMs = DOM_VIDEO_READY_TIMEOUT_MS) {
    if (!video || (Number(video.readyState) || 0) >= 2) return Promise.resolve(null);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (failure = null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        video.removeEventListener?.("loadeddata", onReady);
        video.removeEventListener?.("error", onError);
        resolve(failure);
      };
      const onReady = () => finish();
      const onError = () => finish(domVideoSeekFailure("video-load-error", "video failed to load"));
      const timer = setTimeout(
        () => finish(domVideoSeekFailure("video-ready-timeout", `video did not become ready within ${timeoutMs}ms`)),
        timeoutMs,
      );
      video.addEventListener?.("loadeddata", onReady, { once: true });
      video.addEventListener?.("error", onError, { once: true });
      if ((Number(video.readyState) || 0) >= 2) finish();
    });
  }

  function seekDomVideo(video, target, timeoutMs = DOM_VIDEO_SEEK_TIMEOUT_MS) {
    return new Promise((resolve) => {
      let settled = false;
      let seeked = null;
      let frameOne = null;
      let frameTwo = null;
      let videoFrame = null;
      const finish = (failure = null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (seeked) video.removeEventListener?.("seeked", seeked);
        if (videoFrame !== null && typeof video.cancelVideoFrameCallback === "function") {
          video.cancelVideoFrameCallback(videoFrame);
        }
        if (frameOne !== null && typeof window.cancelAnimationFrame === "function") {
          window.cancelAnimationFrame(frameOne);
        }
        if (frameTwo !== null && typeof window.cancelAnimationFrame === "function") {
          window.cancelAnimationFrame(frameTwo);
        }
        resolve(failure);
      };
      // seeked の後も 1〜2 コマ待つ。pause 中の seek は seeked の時点で描画がまだ
      // 提示されていないことがあり、そのまま drawElementImage すると 1 コマ前を写す。
      const waitForPresentation = () => {
        if (typeof window.requestAnimationFrame !== "function") { finish(); return; }
        frameOne = window.requestAnimationFrame(() => {
          frameTwo = window.requestAnimationFrame(() => finish());
        });
      };
      // OSR の __akariSeekVideos（render-cut/src/rasterize.mjs）と同じ順: 版が
      // requestVideoFrameCallback を持つなら、seeked ではなく「新しいコマが提示された」
      // 通知を待つ。45 の DOM 層では seeked だけでは描画が提示されないことがある。
      const waitForPresentedVideoFrame = () => {
        videoFrame = video.requestVideoFrameCallback(() => {
          videoFrame = null;
          finish();
        });
      };
      const timer = setTimeout(
        () => finish(domVideoSeekFailure("video-seek-timeout",
          `video seek/presentation timeout after ${timeoutMs}ms at ${target}s`, { target })),
        timeoutMs,
      );
      try {
        video.pause?.();
        const ready = (Number(video.readyState) || 0) >= 2;
        const alreadyAtTarget = !video.seeking && ready
          && Math.abs(Number(video.currentTime) - target) < 0.000001;
        if (alreadyAtTarget) { finish(); return; }
        if (typeof video.requestVideoFrameCallback === "function") {
          video.currentTime = target;
          waitForPresentedVideoFrame();
        } else {
          seeked = () => {
            seeked = null;
            waitForPresentation();
          };
          video.addEventListener?.("seeked", seeked, { once: true });
          video.currentTime = target;
        }
      } catch (error) {
        finish(domVideoSeekFailure("video-seek-failed", String(error?.message ?? error), { target }));
      }
    });
  }

  // dom-isolated の断片は別文書（同一オリジン iframe）で走る。CSS カスタムプロパティは
  // 文書境界を越えて継承されないので、外側の container と同じ集合を iframe の :root に置く。
  // 集合は分岐点の OSR（rasterize.mjs の renderOverlayNode）が container の style 属性へ書く
  // ものと揃える: overlay.vars と --x / --y / --scale / --scale-x / --scale-y / --rotate。
  // style 要素を閉じる `</`・規則を割る `;` `{` `}` は値から落とす。
  function isolatedRootStyle(vars) {
    const declarations = Object.entries(vars ?? {})
      .filter(([name]) => /^--[a-z0-9_-]+$/i.test(name))
      .map(([name, value]) => `${name}:${String(value).replace(/[;{}]/g, "").replace(/<\//gu, "<\\/")}`)
      .join(";");
    return declarations === "" ? "" : `<style>:root{${declarations}}</style>`;
  }

  // 仮想時計 → 外側の状態（:root）→ リセット CSS → 断片の順に srcdoc を組む。断片の
  // <style> は後ろに来るので、:root の宣言は断片側の同じ詳細度の宣言に負ける（OSR の
  // container と同じ「外側が先」の順序）。
  function isolatedSrcdoc(entry, clockScript, width, height) {
    const clockMarkup = `<script>${clockScript.replace(/<\/script/giu, "<\\/script")}</script>`;
    const reset = `<style>html,body{margin:0;padding:0;width:${width}px;height:${height}px;overflow:hidden;background:transparent}</style>`;
    return `${clockMarkup}${isolatedRootStyle(entry.vars)}${reset}${applyTextSlotParams(entry.html, entry.params)}`;
  }

  class DomLayerRuntime {
    constructor(config, runs, spriteCompositor, verifier = null) {
      this.config = config;
      this.runs = runs ?? [];
      this.spriteCompositor = spriteCompositor;
      this.verifier = verifier;
      // main プロセスの能力プローブ（layoutsubtree / content="drawable" の選択・backface・video）。
      this.capabilities = config.domCapabilities ?? null;
      this.records = new Map();
      this.settlePolicy = null;
      this.api = { drawElementImage: null, devicePixelRatio: window.devicePixelRatio };
      this.metrics = { timeFixMs: [], waitMs: [], drawElementMs: [], uploadMs: [], domLayerCostMs: [], frameCostMs: [] };
      // dom-isolated: 断片ごとの iframe と仮想時計。seeks / rewinds / errors は receipt に出す。
      this.isolated = { count: 0, seeks: 0, rewinds: 0, errors: [], animation: null };
      this.isolatedRewinds = new Map();
      this.isolatedWarned = new Set();
      // DOM 層の <video>（契約 §9 / §15.3）。videos は mount 時の要素数、seeks は実際に
      // currentTime を書いた回数、failures は型付き（video-seek-timeout 等）で残す。
      this.video = { videos: 0, seeks: 0, failures: [], seeking: 0, lastTargetMs: null };
      this.videoWarned = new Set();
      this.preserve3dOrder = new Map(this.runs.flatMap((run) => run.entries).map((entry) => {
        const start = Number(entry.start) || 0;
        const duration = Math.max(0, Number(entry.duration) || 0);
        return [String(entry.id), {
          overlayId: String(entry.id),
          times: preserve3dSampleTimes(start, duration),
          next: 0,
          samples: 0,
          pairs: 0,
          conflicts: [],
          warned: false,
        }];
      }));
      this.sentinel = {
        checked: Boolean(config.verifyFrames && this.runs.length > 0),
        mode: config.verifyFrames && this.runs.length > 0 ? "css-mod" : "disabled",
        tolerance: 8,
        requested: 0,
        matched: 0,
        mismatchCount: 0,
        mismatches: [],
      };
    }

    async mount() {
      if (this.runs.length === 0) return;
      if (window.devicePixelRatio !== 1) {
        throw new Error(`GPU DOM layer requires devicePixelRatio 1, got ${window.devicePixelRatio}`);
      }
      const stage = document.getElementById("akari-dom-stage");
      if (!stage) throw new Error("GPU DOM layer stage is missing");
      // プレビュー（preview-server）と同じ border-box 既定。断片が width/height と
      // padding/border を併記しても content-box で外へ広がらないよう、DOM ステージに限定する。
      const boxSizingStyle = document.createElement("style");
      boxSizingStyle.textContent = "#akari-dom-stage, #akari-dom-stage * { box-sizing: border-box; }";
      stage.appendChild(boxSizingStyle);
      if (this.runs.some((run) => run.entries.some((entry) => entry.html.includes("/caption-font.ttf")))) {
        const fontStyle = document.createElement("style");
        fontStyle.textContent = "@font-face{font-family:'Noto Sans JP';src:url('/caption-font.ttf') format('truetype');font-display:block}";
        stage.appendChild(fontStyle);
      }
      // DOM 層の属性は能力プローブの結果で選ぶ（39 は layoutsubtree・Chrome 155+ は
      // content="drawable" に改名された）。どちらも効かなければ fail-closed: auto は OSR へ落ちる。
      const layoutAttribute = domLayerLayoutAttribute(this.config,
        this.runs.flatMap((run) => run.entries.map((entry) => entry.id)).join(", "));
      const isolatedMounts = [];
      const needsIsolated = this.runs.some((run) => run.entries.some((entry) => entry.isolated === true));
      const clockScript = typeof this.config.virtualClockScript === "string" ? this.config.virtualClockScript : "";
      if (needsIsolated && clockScript.trim() === "") {
        throw new Error("GPU DOM layer requires a virtual clock script for dom-isolated overlays");
      }
      for (const run of this.runs) {
        const host = document.createElement("canvas");
        host.className = "akari-dom-host";
        if (layoutAttribute === "drawable") host.setAttribute("content", "drawable");
        else host.setAttribute("layoutsubtree", "");
        host.width = this.config.width;
        host.height = this.config.height;
        stage.appendChild(host);
        const context = host.getContext("2d", { alpha: true });
        const overlayIds = run.entries.map((entry) => entry.id).join(", ");
        if (!context || typeof context.drawElementImage !== "function") {
          this.api.drawElementImage = false;
          throw new Error(`GPU DOM layer requires CanvasRenderingContext2D.drawElementImage (--enable-features=CanvasDrawElement); overlays: ${overlayIds}`);
        }
        this.api.drawElementImage = true;
        const root = document.createElement("div");
        root.className = "akari-dom-root";
        host.appendChild(root);
        const tick = document.createElement("div");
        tick.setAttribute("aria-hidden", "true");
        host.appendChild(tick);
        let sentinel = null;
        if (this.config.verifyFrames) {
          sentinel = document.createElement("div");
          sentinel.className = "akari-dom-sentinel";
          sentinel.setAttribute("aria-hidden", "true");
          sentinel.style.background = "rgb(calc(16 + mod(var(--frame), 224)) calc(16 + mod(var(--frame) * 5 + 37, 224)) calc(16 + mod(var(--frame) * 11 + 73, 224)))";
          root.prepend(sentinel);
        }
        const containers = [];
        for (const entry of run.entries) {
          const declaration = (this.config.edit?.overlays ?? [])
            .find((overlay) => String(overlay?.id) === String(entry.id));
          const container = document.createElement("div");
          container.className = "akari-dom-container scene clip";
          container.dataset.overlayId = entry.id;
          container.dataset.start = String(entry.start);
          container.dataset.duration = String(entry.duration);
          if (entry.params && typeof entry.params === "object") container.dataset.akariParams = JSON.stringify(entry.params);
          styleVariables(container, entry.vars);
          const transform = declaration?.transform ?? entry.transform ?? {};
          const background = declaration?.role === "background" || entry.role === "background";
          // isolated の断片は container の子孫ではないので、container に載せた値と同じものを
          // :root 用にも控える（OSR の container と同じ集合。値も同じにする）。
          const isolatedVars = { ...(entry.vars ?? {}) };
          for (const [key, css] of [["scaleX", "--scale-x"], ["scaleY", "--scale-y"]]) {
            if (background || (transform[key] !== undefined && declaration?.vars?.[css] === undefined)) {
              const value = background ? "1" : String(transform[key]);
              container.style.setProperty(css, value);
              isolatedVars[css] = value;
            }
          }
          container.style.transform = "translate(var(--x, 0px), var(--y, 0px)) rotate(var(--rotate, 0deg)) scale(var(--scale-x, var(--scale, 1)), var(--scale-y, var(--scale, 1)))";
          const content = document.createElement("div");
          content.className = "scene-content";
          let isolatedFrame = null;
          if (entry.isolated === true) {
            // 仮想時計 → 外側の状態 → リセット CSS → 断片の順に srcdoc を組む。iframe は sandbox を
            // 付けない（同一オリジンで contentWindow.__akariClock を触る）。load と fonts.ready は
            // mount の完了条件に含める。
            const frame = document.createElement("iframe");
            frame.className = "akari-dom-isolated";
            frame.setAttribute("title", `AKARI isolated overlay ${entry.id}`);
            frame.setAttribute("scrolling", "no");
            frame.setAttribute("allowtransparency", "true");
            frame.style.display = "block";
            frame.style.width = `${this.config.width}px`;
            frame.style.height = `${this.config.height}px`;
            frame.style.border = "0";
            frame.style.background = "transparent";
            const loaded = new Promise((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error(`GPU DOM isolated overlay load timed out: ${entry.id}`)), 15000);
              frame.addEventListener("load", () => { clearTimeout(timer); resolve(); }, { once: true });
            });
            frame.srcdoc = isolatedSrcdoc({ ...entry, vars: isolatedVars }, clockScript, this.config.width, this.config.height);
            content.appendChild(frame);
            isolatedFrame = frame;
            isolatedMounts.push({ frame, loaded, id: entry.id });
          } else {
            content.insertAdjacentHTML("beforeend", applyTextSlotParams(entry.html, entry.params));
          }
          container.appendChild(content);
          root.appendChild(container);
          containers.push({
            entry,
            container,
            ...(isolatedFrame ? { isolatedFrame } : {}),
            itemMotion: Array.isArray(declaration?.keyframes) || declaration?.motion
              || declaration?.motionSource ? declaration : null,
            ...(Array.isArray(declaration?.keyframes) ? {
              itemKeyframes: {
                points: declaration.keyframes,
                statics: {
                  x: Number(declaration.transform?.x ?? 0),
                  y: Number(declaration.transform?.y ?? 0),
                  scale: Number(declaration.transform?.scale ?? 1),
                  ...(declaration.transform?.scaleX !== undefined ? { scaleX: declaration.transform.scaleX } : {}),
                  ...(declaration.transform?.scaleY !== undefined ? { scaleY: declaration.transform.scaleY } : {}),
                  rotate: Number(declaration.transform?.rotate ?? 0),
                  opacity: Number(declaration.opacity ?? 1),
                },
                isBackground: declaration.role === "background",
              },
            } : {}),
          });
        }
        this.records.set(run.runId, { host, context, root, tick, sentinel, containers });
        this.spriteCompositor.registerSprite(run.runId, host);
        if (this.settlePolicy === null) this.settlePolicy = chooseSettlePolicy(host);
      }
      for (const { frame, loaded, id } of isolatedMounts) {
        await loaded;
        const isolatedDocument = frame.contentDocument;
        if (!isolatedDocument) throw new Error(`GPU DOM isolated overlay document is inaccessible: ${id}`);
        // 断片の規約 `[data-akari-active] .x, [data-no-timeline] .x { animation: … }` は、
        // OSR のシートでは #stage（data-no-timeline）と container（data-akari-active）が
        // 祖先に居ることで成立する。iframe では container が文書の外なので、同じ 2 つを
        // 文書要素へ写す（data-akari-active はコマごとに captureRun が追随する）。
        isolatedDocument.documentElement.setAttribute("data-no-timeline", "");
        await isolatedDocument.fonts.ready;
        // 最初の layout を確定させる。コマごとの seek 後にも body rect を 1 回読む（settle）。
        void isolatedDocument.body?.getBoundingClientRect();
      }
      this.isolated.count = isolatedMounts.length;
      await document.fonts.ready;
      // <video> は最初のコマの seek より前に読み込みを終わらせる。読み込み待ちを毎コマの
      // seek に混ぜると、最初の活性コマだけ 1〜2 秒遅れて 2 走の絵が揺れる。
      const videos = this.videoElements();
      this.video.videos = videos.length;
      const readyFailures = await Promise.all(videos.map((video) => waitForDomVideoReady(video)));
      for (const [index, failure] of readyFailures.entries()) {
        if (failure) this.recordVideoFailure(failure, { index });
      }
      if (this.config.verifyFrames) this.verifySentinelCss();
    }

    // 断片（通常の DOM コンテナと dom-isolated iframe）の中の <video> を集める。iframe は
    // 同一オリジンなので contentDocument を読める（読めないときは isolated の既存経路が記録する）。
    videoElements() {
      const videos = [];
      for (const record of this.records.values()) {
        for (const { container, isolatedFrame } of record.containers) {
          try { videos.push(...container.querySelectorAll("video")); } catch {}
          if (!isolatedFrame) continue;
          try { videos.push(...isolatedFrame.contentDocument.querySelectorAll("video")); } catch {}
        }
      }
      return videos;
    }

    recordVideoFailure(failure, detail = {}) {
      const key = `${failure.type}:${detail.overlayId ?? ""}:${detail.index ?? ""}:${failure.target ?? ""}`;
      if (this.videoWarned.has(key)) return;
      this.videoWarned.add(key);
      this.video.failures.push({ ...failure, ...detail });
      if (this.video.failures.length > 20) this.video.failures.shift();
      warn(`GPU DOM layer video: ${failure.message}${detail.overlayId ? ` (overlay ${detail.overlayId})` : ""}`);
    }

    // entry の局所秒へ <video> を進める。活性コマだけを対象にし、窓の外は前の状態を保つ
    // （dom-isolated の仮想時計と同じ規則）。戻り値は失敗の配列（呼び出し側は止めない）。
    async seekVideos(entry, container, isolatedFrame, seconds) {
      const videos = [];
      try { videos.push(...container.querySelectorAll("video")); } catch {}
      if (isolatedFrame) {
        try { videos.push(...isolatedFrame.contentDocument.querySelectorAll("video")); } catch {}
      }
      if (videos.length === 0) return [];
      const failures = [];
      for (const [index, video] of videos.entries()) {
        // OSR と同じタイムライン秒（entry.start を引かない）。詳細は domVideoSeekTarget のコメント。
        const target = domVideoSeekTargetForEntry(video, entry, seconds);
        const failure = await seekDomVideo(video, target);
        this.video.seeks += 1;
        this.video.lastTargetMs = Math.round(target * 1000);
        if (failure) {
          failures.push(failure);
          this.recordVideoFailure(failure, { overlayId: String(entry.id), index });
        }
      }
      return failures;
    }

    // 契約 §9 / §15.3 の観測点。失敗が 1 件でもあれば status: "error"（型は failures[].type）。
    inspect() {
      return {
        status: this.video.failures.length > 0 ? "error" : "ready",
        videos: this.video.videos,
        seeks: this.video.seeks,
        lastTargetMs: this.video.lastTargetMs,
        failures: [...this.video.failures],
      };
    }

    verifySentinelCss() {
      for (const record of this.records.values()) {
        for (const frameNumber of [0, 17, 223]) {
          record.sentinel.style.setProperty("--frame", String(frameNumber));
          if (!sameRgb(parseRgb(getComputedStyle(record.sentinel).backgroundColor), sentinelColor(frameNumber))) {
            this.sentinel.mode = "js-channels";
            break;
          }
        }
      }
    }

    activeAt(run, seconds) {
      return runActiveAt(run, seconds);
    }

    containerFor(id) {
      const target = String(id);
      for (const record of this.records.values()) {
        const match = record.containers.find(({ entry }) => String(entry.id) === target);
        if (match) return match.container;
      }
      return null;
    }

    async settle(record) {
      // iframe の中の layout は親の getComputedStyle では確定しない。body の rect を 1 回読んで
      // 同期させてから、既存の settle（sync-layout / raf2-paint-event）へ渡す。順序は
      // captureRun で iframe 内 animation を currentTime に固定した「後」— 固定が先、layout の
      // 同期が後（固定した姿勢をそのまま layout に反映させる。r2 で確認）。
      for (const { container, isolatedFrame } of record.containers) {
        if (!isolatedFrame || !container.hasAttribute("data-akari-active")) continue;
        try { void isolatedFrame.contentDocument?.body?.getBoundingClientRect(); } catch {}
      }
      if (this.settlePolicy === "sync-layout") {
        const active = record.containers.find(({ container }) => container.hasAttribute("data-akari-active"));
        if (active) void getComputedStyle(active.container).backgroundColor;
        void record.root.getBoundingClientRect();
        void record.host.offsetHeight;
        return;
      }
      await nextAnimationFrame();
      await nextAnimationFrame();
      await new Promise((resolve) => {
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          record.host.removeEventListener("paint", onPaint);
          resolve();
        };
        const onPaint = () => finish();
        const timer = setTimeout(finish, 250);
        record.host.addEventListener("paint", onPaint, { once: true });
        record.tick.style.opacity = record.tick.style.opacity === "0" ? "0.001" : "0";
        try { record.host.requestPaint(); } catch { finish(); }
      });
    }

    setSentinelFrame(record, frameNumber) {
      if (!record.sentinel) return;
      const color = sentinelColor(frameNumber);
      if (this.sentinel.mode === "css-mod") {
        record.sentinel.style.setProperty("--frame", String(frameNumber));
      } else {
        record.sentinel.style.setProperty("--frame-r", String(color[0]));
        record.sentinel.style.setProperty("--frame-g", String(color[1]));
        record.sentinel.style.setProperty("--frame-b", String(color[2]));
        record.sentinel.style.background = "rgb(var(--frame-r) var(--frame-g) var(--frame-b))";
      }
    }

    async samplePreserve3dOrder(record, seconds) {
      for (const { entry, container } of record.containers) {
        if (!container.hasAttribute("data-akari-active")) continue;
        const state = this.preserve3dOrder.get(String(entry.id));
        if (!state) continue;
        while (state.next < state.times.length && state.times[state.next] <= seconds) {
          const sampleSeconds = state.times[state.next];
          state.next += 1;
          const conflicts = detectPreserve3dOrderConflicts(collectPreserve3dElements(container));
          if (conflicts.length === 0) continue;
          state.samples += 1;
          state.pairs += conflicts.length;
          for (const conflict of conflicts) {
            if (state.conflicts.length >= 10) break;
            state.conflicts.push({ seconds: sampleSeconds, front: conflict.front, back: conflict.back });
          }
          if (!state.warned) {
            state.warned = true;
            const template = pageConfig.messages?.preserve3dOrder
              ?? "WARN overlay {id}: preserve-3d children overlap on screen, and their depth order differs from DOM order. GPU occlusion follows DOM order, so the image will differ from OSR. Avoid overlapping these children or export with --engine osr";
            const message = template.replace("{id}", state.overlayId);
            try { await bridge?.log?.(message); } catch {}
            console.warn(message);
          }
        }
      }
    }

    recordIsolatedError(id, message) {
      const text = `${id}: ${String(message?.stack ?? message).slice(0, 2000)}`;
      if (this.isolated.errors.length >= 5 || this.isolated.errors.includes(text)) return;
      this.isolated.errors.push(text);
    }

    pinIsolatedAnimations(entry, frame, seconds) {
      // iframe の document は親の container.getAnimations({ subtree: true }) に入らない。ここで
      // 親側と同じ規則（活性なら (seconds - entry.start) * 1000、非活性でも止めて時刻を書く）を
      // 写さないと、dom-isolated の CSS アニメーション / transition / WAAPI だけが壁時計で走り、
      // 同じコマでも「直前に何を撮ったか」で絵が変わる（2 走一致が崩れる）。
      const localMs = Math.max(0, seconds - entry.start) * 1000;
      let isolatedDocument = null;
      try { isolatedDocument = frame.contentDocument; } catch (error) {
        this.recordIsolatedError(entry.id, error);
        return;
      }
      if (!isolatedDocument) {
        this.recordIsolatedError(entry.id, "isolated frame document is inaccessible");
        return;
      }
      if (typeof isolatedDocument.getAnimations !== "function") {
        this.recordIsolatedError(entry.id, "isolated frame document has no getAnimations");
        return;
      }
      try {
        const animations = isolatedDocument.getAnimations();
        for (const animation of animations) {
          try { animation.pause(); } catch {}
          try { animation.currentTime = localMs; } catch {}
        }
        // receipt の診断: 実際に iframe の中の animation がコマ時刻で止まったことを残す。
        // 画面側の probe は撮影後に触れないので、固定した直後の状態をここで写す。
        if (animations.length > 0) {
          const first = animations[0];
          this.isolated.animation = {
            overlayId: String(entry.id),
            count: animations.length,
            playState: first.playState,
            currentTimeMs: Number(first.currentTime),
            localMs,
          };
        }
      } catch (error) {
        this.recordIsolatedError(entry.id, error);
      }
    }

    seekIsolatedClock(entry, frame, localMs) {
      let clock = null;
      try { clock = frame.contentWindow?.__akariClock; } catch (error) {
        this.recordIsolatedError(entry.id, error);
        return;
      }
      if (!clock || typeof clock.seek !== "function") {
        this.recordIsolatedError(entry.id, "virtual clock is missing");
        return;
      }
      try {
        const stats = clock.seek(localMs);
        this.isolated.seeks += 1;
        const previous = this.isolatedRewinds.get(String(entry.id)) ?? 0;
        const total = Number(stats?.rewinds ?? 0);
        if (Number.isFinite(total) && total > previous) {
          this.isolated.rewinds += total - previous;
          this.isolatedRewinds.set(String(entry.id), total);
          const key = String(entry.id);
          if (!this.isolatedWarned.has(key)) {
            this.isolatedWarned.add(key);
            // 巻き戻しは no-op（時計は進んだまま）。黙って別の絵を出さず receipt の warnings に残す。
            warn(`GPU DOM isolated overlay ${entry.id}: virtual clock seek went backwards to ${Math.round(localMs)}ms; kept the current time`);
          }
        }
        for (const error of stats?.errors ?? []) this.recordIsolatedError(entry.id, error);
      } catch (error) {
        this.recordIsolatedError(entry.id, error);
      }
    }

    async captureRun(run, seconds, frameNumber) {
      const record = this.records.get(run.runId);
      if (!record) throw new Error(`GPU DOM layer record is missing: ${run.runId}`);
      const started = performance.now();
      for (const { entry, container, isolatedFrame, itemKeyframes, itemMotion } of record.containers) {
        const active = activeAt(entry, seconds);
        // 時間窓の外は display: none で落とす。visibility: hidden は継承するだけなので、
        // 子孫が visibility: visible を再宣言すると打ち消される — 実制作の断片は
        // 「基本 hidden・ゲートアニメの 0% が visible」という書き方をするため、非活性の
        // コンテナで 0% を適用した瞬間に中身が見えてしまう（実測: s35 の B ロール写真が
        // 配置 110s なのに 0s のフレームへ出た）。display: none は子孫から打ち消せない。
        // 断片側も同じ意図のガード（:not([data-akari-active]) > .x { display: none !important }）
        // を持つが、そちらは直下セレクタなので .scene-content を挟む構造では当たらない。
        // issue #53 (a)
        container.style.display = active ? "" : "none";
        container.style.visibility = active ? "visible" : "hidden";
        container.toggleAttribute("data-akari-active", active);
        // iframe の断片は container の子孫ではないので、断片の `[data-akari-active]` ゲートは
        // 文書要素に同じ状態を写して成立させる（OSR の container と同じ 1 個の真実）。
        if (isolatedFrame) {
          try { isolatedFrame.contentDocument?.documentElement.toggleAttribute("data-akari-active", active); } catch {}
        }
        // 既存の getAnimations の pause + currentTime より前に、iframe の仮想時計を進める。
        // entry の区間外は seek しない（開始前は 0 のまま、終了後は最後の状態を保つ）。
        if (active && isolatedFrame) {
          const localMs = (seconds - entry.start) * 1000;
          if (Number.isFinite(localMs) && localMs >= 0 && localMs <= entry.duration * 1000 + 1e-6) {
            this.seekIsolatedClock(entry, isolatedFrame, localMs);
          }
        }
        // 活性・非活性を問わず毎コマ止めて時刻を書く。非活性を飛ばすと、時間窓の外の断片の
        // CSS アニメが壁時計で走り切り（書き出しは分単位）、fill-mode: both/forwards の姿勢に
        // 張り付いたまま窓に入ってくる = 同じ時刻でも直前に何を撮ったかで絵が変わる。
        // display: none の間は CSS アニメ自体が動かないので固定は不要だが、活性へ戻った
        // フレームで必ずこの行を通るため、時刻の書き込みは同じ 1 か所に残す。
        // OSR の __akariSyncAnimations は active 判定を持たず全コンテナを固定している
        // （render-cut/src/rasterize.mjs）。issue #53 (a)
        for (const animation of container.getAnimations({ subtree: true })) {
          try { animation.pause(); } catch {}
          try { animation.currentTime = Math.max(0, seconds - entry.start) * 1000; } catch {}
        }
        // iframe の中は container.getAnimations の subtree に入らない。同じ固定を
        // contentDocument.getAnimations() にも行う（iframe 内の CSS / transition / WAAPI が
        // 壁時計で走ると 2 走一致が崩れる）。r2: iframe 内の CSS アニメーションの固定。
        if (isolatedFrame) this.pinIsolatedAnimations(entry, isolatedFrame, seconds);
        if (!active) continue;
        if (itemMotion) {
          const state = window.akari.itemMotion.evaluateOverlayMotion(itemMotion, seconds, this.config.fps);
          const background = itemMotion.role === "background";
          container.style.setProperty("--x", background ? "0px" : `${state.x}px`);
          container.style.setProperty("--y", background ? "0px" : `${state.y}px`);
          container.style.setProperty("--scale", background ? "1" : String(state.scale));
          container.style.setProperty("--scale-x", background ? "1" : String(state.scaleX));
          container.style.setProperty("--scale-y", background ? "1" : String(state.scaleY));
          container.style.setProperty("--rotate", background ? "0deg" : `${state.rotate}deg`);
          container.style.setProperty("opacity", String(state.opacity));
          container.style.clipPath = window.akari.itemMotion.motionRevealCss(state);
        } else if (itemKeyframes) {
          const state = window.akari.keyframes.interpolateKeyframes(
            itemKeyframes.points,
            Math.max(0, seconds - entry.start) * Number(this.config.fps),
            { statics: itemKeyframes.statics },
          );
          const background = itemKeyframes.isBackground;
          container.style.setProperty("--x", background ? "0px" : `${state.x}px`);
          container.style.setProperty("--y", background ? "0px" : `${state.y}px`);
          container.style.setProperty("--scale", background ? "1" : String(state.scale));
          container.style.setProperty("--scale-x", background ? "1" : String(state.scaleX ?? state.scale));
          container.style.setProperty("--scale-y", background ? "1" : String(state.scaleY ?? state.scale));
          container.style.setProperty("--rotate", background ? "0deg" : `${state.rotate}deg`);
          container.style.setProperty("opacity", String(state.opacity));
        }
      }
      // <video> のコマを進める（契約 §9）。活性な断片だけを対象にし、seek の完了（seeked と
      // 提示待ち）を待ってから settle / drawElementImage へ進む。失敗しても現在のコマで続行し、
      // 型付きの failure を inspect() に残す（OSR の __akariSeekVideos と同じ「止めない」）。
      for (const { entry, container, isolatedFrame } of record.containers) {
        if (!activeAt(entry, seconds)) continue;
        await this.seekVideos(entry, container, isolatedFrame, seconds);
      }
      this.setSentinelFrame(record, frameNumber);
      const timeFixMs = performance.now() - started;
      const waitStarted = performance.now();
      await this.settle(record);
      const waitMs = performance.now() - waitStarted;
      await this.samplePreserve3dOrder(record, seconds);
      const drawStarted = performance.now();
      const context = record.context;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.globalAlpha = 1;
      context.clearRect(0, 0, this.config.width, this.config.height);
      const computed = getComputedStyle(record.root);
      const opacity = Number.parseFloat(computed.opacity);
      if (Number.isFinite(opacity)) context.globalAlpha = Math.max(0, Math.min(1, opacity));
      if (computed.transform && computed.transform !== "none") {
        const matrix = new DOMMatrix(computed.transform);
        const origin = computed.transformOrigin.split(" ");
        const x = Number.parseFloat(origin[0]) || 0;
        const y = Number.parseFloat(origin[1]) || 0;
        context.translate(x, y);
        context.transform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f);
        context.translate(-x, -y);
      }
      await Promise.resolve(context.drawElementImage(record.root, 0, 0));
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.globalAlpha = 1;
      const drawElementMs = performance.now() - drawStarted;
      const uploadStarted = performance.now();
      this.spriteCompositor.updateSprite(run.runId, record.host);
      const uploadMs = performance.now() - uploadStarted;
      const domLayerCostMs = timeFixMs + waitMs + drawElementMs + uploadMs;
      for (const [name, value] of Object.entries({ timeFixMs, waitMs, drawElementMs, uploadMs, domLayerCostMs })) {
        this.metrics[name].push(value);
      }
      if (this.verifier && record.sentinel) {
        const expected = sentinelColor(frameNumber);
        const result = this.verifier.verify(record.host, expected, this.sentinel.tolerance);
        this.sentinel.requested += 1;
        if (result.matched) this.sentinel.matched += 1;
        else {
          this.sentinel.mismatchCount += 1;
          if (this.sentinel.mismatches.length < 10) this.sentinel.mismatches.push({ frame: frameNumber, runId: run.runId, expected, actual: result.actual });
        }
      }
      return { timeFixMs, waitMs, drawElementMs, uploadMs, domLayerCostMs };
    }

    recordFrameCost(value) {
      this.metrics.frameCostMs.push(value);
    }

    summary() {
      const totals = summarize(this.metrics.frameCostMs);
      return {
        runs: this.runs.length,
        overlays: this.runs.reduce((sum, run) => sum + run.entries.length, 0),
        policy: this.settlePolicy,
        flags: Array.isArray(this.config.domLayerFlags) ? [...this.config.domLayerFlags] : [],
        api: { ...this.api, available: this.api.drawElementImage, settlePolicy: this.settlePolicy },
        cost: {
          p50: totals.p50,
          p95: totals.p95,
          breakdown: Object.fromEntries(Object.entries(this.metrics).map(([name, values]) => [name, summarize(values)])),
        },
        sentinel: this.sentinel,
        video: this.inspect(),
        isolated: {
          count: this.isolated.count,
          seeks: this.isolated.seeks,
          rewinds: this.isolated.rewinds,
          errors: [...this.isolated.errors],
          animation: this.isolated.animation ? { ...this.isolated.animation } : null,
        },
        preserve3dOrderConflicts: [...this.preserve3dOrder.values()]
          .filter((state) => state.pairs > 0)
          .map(({ overlayId, samples, pairs, conflicts }) => ({ overlayId, samples, pairs, conflicts })),
      };
    }

    dispose() {
      this.verifier?.dispose?.();
      for (const record of this.records.values()) record.host.remove();
      this.records.clear();
    }
  }

  window.__akariGpuDomInternals = {
    sentinelColor, chooseSettlePolicy, runActiveAt, threeEntranceStateAt, orderedSpriteDraws,
    // 表の ready 待ち（単体テストがタイマーを注入して読む）。
    waitForRuntimeReady, runtimeReadyTimeout, runtimeWaitsForReady,
    threeRuntimeDraws, vgpuRuntimeDraws,
    sampledDrawStateFromMatrix, isSupported2DMatrix, boxMatchesFrame, preserve3dSampleTimes,
    detectPreserve3dOrderConflicts, domLayerLayoutAttribute, vgpuDrawState, threeCanvasDrawState,
    threeCanvasStateFromStyles, threeCanvasPlacement, syncAnchorElementStyles,
    // DOM 層の <video> seek（単体テストが vm で読む）。純関数と seek 本体を分けて公開する。
    domVideoSeekTarget, domVideoSeekTargetForEntry, domVideoPlaybackRate, seekDomVideo, waitForDomVideoReady,
    // dom-isolated の srcdoc（単体テストが外側の状態の写しを直接読む）。
    isolatedRootStyle, isolatedSrcdoc,
  };

  // ブレンドがあるフレームだけ使う WebGL パス。SpriteCompositor の通常描画を区切り、
  // その時点の背景と当該 overlay を GPU 上で合成してから後続の sprite を描く。
  class GpuSpriteBlender {
    constructor(width, height, blendGlsl, blendModes) {
      this.canvas = document.createElement("canvas");
      this.canvas.width = width;
      this.canvas.height = height;
      const gl = this.canvas.getContext("webgl2", { alpha: false, antialias: false, preserveDrawingBuffer: true });
      if (!gl) throw new Error("WebGL2 overlay blend composition is unavailable");
      this.gl = gl;
      this.modeByName = new Map(blendModes.map((name, index) => [name, index]));
      const compile = (type, source) => {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
        return shader;
      };
      const vertex = compile(gl.VERTEX_SHADER, `#version 300 es
        const vec2 corners[4] = vec2[4](vec2(-1.,-1.),vec2(1.,-1.),vec2(-1.,1.),vec2(1.,1.));
        out vec2 uv;
        void main() { vec2 p = corners[gl_VertexID]; uv = vec2(p.x*.5+.5,.5-p.y*.5); gl_Position = vec4(p,0.,1.); }`);
      const fragment = compile(gl.FRAGMENT_SHADER, `#version 300 es
        precision highp float;
        in vec2 uv;
        out vec4 color;
        uniform sampler2D background;
        uniform sampler2D foreground;
        uniform mat3 transform;
        uniform float opacity;
        uniform int blendMode;
        ${blendGlsl}
        void main() {
          vec3 point = inverse(transform) * vec3(uv.x*2.-1., 1.-uv.y*2., 1.);
          vec2 sourceUv = vec2(point.x*.5+.5, .5-point.y*.5);
          vec4 bg = texture(background, uv);
          vec4 fg = sourceUv.x < 0. || sourceUv.x > 1. || sourceUv.y < 0. || sourceUv.y > 1.
            ? vec4(0.) : texture(foreground, sourceUv);
          float alpha = fg.a * opacity;
          color = vec4(
            blendChannel(bg.r, fg.r, alpha, blendMode),
            blendChannel(bg.g, fg.g, alpha, blendMode),
            blendChannel(bg.b, fg.b, alpha, blendMode), 1.);
        }`);
      this.program = gl.createProgram();
      gl.attachShader(this.program, vertex);
      gl.attachShader(this.program, fragment);
      gl.linkProgram(this.program);
      gl.deleteShader(vertex);
      gl.deleteShader(fragment);
      if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(this.program));
      this.background = gl.createTexture();
      this.foreground = gl.createTexture();
      for (const texture of [this.background, this.foreground]) {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      }
      gl.useProgram(this.program);
      gl.uniform1i(gl.getUniformLocation(this.program, "background"), 0);
      gl.uniform1i(gl.getUniformLocation(this.program, "foreground"), 1);
      gl.viewport(0, 0, width, height);
    }

    blend(background, foreground, draw, mode) {
      const gl = this.gl;
      const modeIndex = this.modeByName.get(mode);
      if (modeIndex === undefined) throw new Error(`unsupported GPU overlay blend: ${mode}`);
      gl.useProgram(this.program);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
      for (const [index, texture, source] of [[0, this.background, background], [1, this.foreground, foreground]]) {
        gl.activeTexture(gl.TEXTURE0 + index);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      }
      gl.uniformMatrix3fv(gl.getUniformLocation(this.program, "transform"), false,
        FE.spriteTransformMatrix(draw, this.canvas.width, this.canvas.height));
      gl.uniform1f(gl.getUniformLocation(this.program, "opacity"), FE.normalizeSpriteDraw(draw).opacity);
      gl.uniform1i(gl.getUniformLocation(this.program, "blendMode"), modeIndex);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.disable(gl.BLEND);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.flush();
    }

    dispose() {
      this.gl.deleteTexture(this.background);
      this.gl.deleteTexture(this.foreground);
      this.gl.deleteProgram(this.program);
    }
  }

  function composeMediaPlanes(spriteCompositor, engine, base, draws, config, spriteSources, blender) {
    const { bands, spriteZ, spriteBlend } = config.mediaPlanes;
    const ownerId = id => {
      if (Object.hasOwn(spriteZ, id) || Object.hasOwn(spriteBlend, id)) return id;
      return id.endsWith("::b") ? id.slice(0, -3) : id;
    };
    const ordered = draws.map(draw => {
      const owner = ownerId(draw.id);
      return { ...draw, ownerId: owner,
        stackZ: Object.hasOwn(spriteZ, owner) ? spriteZ[owner] : draw.z, media: false };
    });
    for (const band of bands) {
      if (band.key === 0 || !engine.activeMediaBands.has(band.key)) continue;
      const id = `__akari_media_plane_${band.key}`;
      const canvas = engine.mediaPlanes.get(band.key)?.canvas;
      if (!canvas) throw new Error(`media plane ${band.key} is missing`);
      spriteCompositor.updateSprite(id, canvas);
      ordered.push({ id, z: band.zIndex, stackZ: band.zIndex, index: -1, opacity: 1, media: true });
    }
    ordered.sort((a, b) => a.stackZ - b.stackZ || Number(b.media) - Number(a.media) || a.index - b.index);
    const clean = ({ ownerId, stackZ, media, z, index, ...draw }) => draw;
    if (!ordered.some(draw => Object.hasOwn(spriteBlend, draw.ownerId ?? draw.id))) {
      spriteCompositor.compose(base, ordered.map(clean));
      return;
    }
    let currentBase = base;
    let pending = [];
    for (const draw of ordered) {
      const blend = Object.hasOwn(spriteBlend, draw.ownerId ?? draw.id) ? spriteBlend[draw.ownerId ?? draw.id] : null;
      if (!blend) { pending.push(clean(draw)); continue; }
      const source = spriteSources.get(draw.id);
      if (!source) throw new Error(`blend overlay sprite is missing: ${draw.id}`);
      spriteCompositor.compose(currentBase, pending);
      blender.blend(spriteCompositor.canvas, source, draw, blend);
      currentBase = blender.canvas;
      pending = [];
    }
    spriteCompositor.compose(currentBase, pending);
  }

  window.__akariGpuMediaPlaneInternals = { composeMediaPlanes };

  window.__akariGpuRun = async function () {
    try {
    if (!FE || !bridge) throw new Error("GPU page dependencies are unavailable");
    const runtimeConfig = await bridge.config();
    const config = { ...pageConfig, ...runtimeConfig };
    activeConfig = config;
    const captureMode = Array.isArray(config.captureFrames);
    const previewEvery = Number.isInteger(config.previewEvery) && config.previewEvery > 0 ? config.previewEvery : 0;
    const previewWidth = Number.isInteger(config.previewWidth) && config.previewWidth > 0 ? config.previewWidth : 320;
    const dumpFrameNumbers = new Set(config.dumpFrames ?? []);
    const frameSequence = captureMode ? [...config.captureFrames] : null;
    const sequenceLength = captureMode ? frameSequence.length : config.frames;
    // 第 2 の出口（sink: readback）。WebCodecs エンコーダは作らず、各コマの finalCanvas を
    // verify-readback.js の既存関数だけで RGBA8 にし、main の ffmpeg / PNG へ渡す。
    const sinkMode = config.sink === "readback";
    if (sinkMode) {
      if (config.codec !== "prores422" && config.codec !== "png") {
        throw new Error(`readback sink supports prores422|png only, got: ${config.codec}`);
      }
      if (config.trapReadback) throw new Error("readback sink and --trap-readback are mutually exclusive");
    }
    if (config.trapReadback && (config.verifyFrames || dumpFrameNumbers.size > 0)) {
      throw new Error("trapReadback and verification readback are mutually exclusive");
    }
    if (captureMode && config.trapReadback) throw new Error("GPU capture cannot trap its required readback");
    const counters = {
      webglReadbackCalls: 0,
      videoFrameCopyCalls: 0,
      canvasBlobCalls: 0,
      canvasDataUrlCalls: 0,
      canvasPixelReadCalls: 0,
      bitmapCreationCalls: 0,
    };
    const restoreTraps = config.trapReadback ? installReadbackTraps(counters) : () => {};
    const engine = new GpuFrameEngineRuntime(config);
    activeEngine = engine;
    const finalCanvas = document.getElementById("akari-final");
    const previewOutputWidth = config.outputWidth ?? config.width;
    const previewOutputHeight = config.outputHeight ?? config.height;
    const previewHeight = Math.max(1, Math.round(previewOutputHeight * previewWidth / previewOutputWidth));
    let previewActive = previewEvery > 0 && !captureMode && !config.trapReadback;
    let previewFrames = 0;
    let previewDisabledReason = null;
    const previewCanvas = previewActive ? new OffscreenCanvas(previewWidth, previewHeight) : null;
    const previewContext = previewCanvas?.getContext("2d") ?? null;
    if (previewActive && !previewContext) { previewActive = false; previewDisabledReason = "preview-2d-context-unavailable"; }
    if (previewContext) { previewContext.imageSmoothingEnabled = true; previewContext.imageSmoothingQuality = "high"; }
    const spriteCompositor = new FE.SpriteCompositor(finalCanvas, { width: config.width, height: config.height });
    const spriteSources = new Map();
    const hasOverlayBlend = Boolean(config.mediaPlanes && Object.keys(config.mediaPlanes.spriteBlend).length);
    const blender = hasOverlayBlend ? new GpuSpriteBlender(
      config.width, config.height, config.mediaPlanes.blendGlsl, config.mediaPlanes.blendModes) : null;
    if (hasOverlayBlend) {
      for (const method of ["registerSprite", "updateSprite", "releaseSprite"]) {
        const original = spriteCompositor[method].bind(spriteCompositor);
        spriteCompositor[method] = (id, source) => {
          if (method === "releaseSprite") spriteSources.delete(id);
          else spriteSources.set(id, source);
          return original(id, source);
        };
      }
    }
    for (const [key, plane] of engine.mediaPlanes) {
      spriteCompositor.registerSprite(`__akari_media_plane_${key}`, plane.canvas);
    }
    const stages = { evaluate: [], three: [], dom: [], captionRaster: [], captionRasterBatch: [], captions: [], composite: [], preview: [], luma: [], encode: [], backpressure: [], readback: [], pipe: [] };
    const frameHashes = [];
    const sinkReadbackMs = [];
    const sinkOutputs = [];
    // ランタイム 1 つにつき 1 つの record 束（entries / state / draws）。three / vgpu の
    // 個別 Map は持たず、config.runtimeTable（runtimes.mjs）の id で引く。
    const runtimeRecords = new Map();
    const recordsFor = (id) => {
      let record = runtimeRecords.get(id);
      if (!record) {
        record = { entries: new Map(), state: new Map(), draws: new Map() };
        runtimeRecords.set(id, record);
      }
      return record;
    };
    const runtimeDescriptors = Array.isArray(config.runtimeTable) && config.runtimeTable.length > 0
      ? config.runtimeTable
      // 旧 page config（runtimeTable 以前）でも従来どおり描くための互換。表が来たらそちらが正本。
      : [
          { id: "three", hooks: { mount: "mountThree", frame: "frameThree", draw: "drawThree", afterMount: "afterMountThree", afterDomMount: "afterDomMountThree" } },
          { id: "vgpu", hooks: { mount: "mountVgpu", frame: "frameVgpu", draw: "drawVgpu" } },
          { id: "dom", hooks: { mount: "mountDom", frame: "frameDom" } },
        ];
    for (const runtime of runtimeDescriptors) recordsFor(runtime.id);
    const runtimeObjectFor = (entry) => {
      if (entry.id === "three") return threeRuntime;
      if (entry.id === "vgpu") return vgpuRuntime;
      if (!entry.browserGlobal) return null;
      return overlayFrame?.contentWindow?.akari?.[entry.browserGlobal] ?? null;
    };
    // runtimeParts は host フックを持たない宣言ランタイム専用。three / vgpu / dom は
    // それぞれの hook（と DOM の runId）が描くので、generic 経路には渡さない。
    const runtimePartsFor = (entry) => entry?.hooks ? [] : (config.spriteManifest.runtimeParts?.[entry.id] ?? []);
    const runtimeReady = {};
    const waitForRuntimeRecords = async (entry) => {
      const records = recordsFor(entry.id).entries;
      if (records.size === 0) return;
      const runtime = runtimeObjectFor(entry);
      if (!runtime || typeof runtime.inspect !== "function") {
        warn(`runtime ${entry.id} is ready: "async" but has no inspect(); skipping the ready wait`);
        return;
      }
      for (const [overlayId, record] of records) {
        const waitedMs = await waitForRuntimeReady(entry, runtime, { ...record, overlayId }, {
          timeoutMs: runtimeReadyTimeout(config),
        });
        runtimeReady[entry.id] = Math.round((runtimeReady[entry.id] ?? 0) + waitedMs);
      }
    };
    const threeItemsById = new Map((config.edit.overlays ?? [])
      .map((item) => [String(item.id), item]));
    let vgpuRuntime = null;
    let vgpuProbe = null;
    const vgpuSummary = () => {
      const vgpuRecords = recordsFor("vgpu").entries;
      return vgpuProbe ? { vgpu: {
        overlays: vgpuRecords.size, adapter: vgpuProbe.adapter, previewScale: null,
        deviceLost: [...vgpuRecords.values()].some(record => vgpuRuntime.inspect(record.container).deviceLost),
        probeMs: vgpuProbe.ms,
        stateful: [...vgpuRecords.values()].filter(record => vgpuRuntime.inspect(record.container).stateful).length,
        replaySteps: [...vgpuRecords.values()].reduce((sum, record) => sum + vgpuRuntime.inspect(record.container).replaySteps, 0),
      } } : {};
    };
    const captionUnits = [];
    const captionRecords = [];
    const captionMeasureAttemptValues = [];
    const captionMeasurementDifferences = [];
    const captionStartupMetrics = createCaptionStartupMetrics(Boolean(config.captionMeasureFault));
    let captionBatches = [];
    let captionRasterTotalMs = 0;
    const captionRasterBatchMetrics = { batches: 0, unitsPerBatchMax: 0, bandsMax: 0 };
    const captureOutputs = [];
    let captionLayoutMaxDeltaPx = 0;
    let threeRuntime = null;
    // overlay sheet は try の中で取り出すが、表の ready 待ち（runtimeObjectFor）からも見えるよう
    // 関数スコープに置く（ブロックスコープの const だと ReferenceError になる）。
    let overlayFrame = null;
    let queueWaits = 0;
    let encoder = null;
    let rateControlResolution = null;
    let encodeCanvas = null;
    let supported = false;
    let hashFrame = null;
    let captureFrame = null;
    let drawTimingProbe = null;
    let domRuntime = null;
    let threeSampling = null;
    let threeComposite = null;
    let overlaySheetHasVideo = false;
    const overlayVideoWarnings = new Set();
    let previewWriteChain = Promise.resolve();
    let checkpointChain = Promise.resolve();
    let deferredFailure = null;
    let lumaReducer = null;
    let luma = null;
    let lumaFailed = false;
    const runtimeTiming = {};
    const renderer = collectRendererInfo(engine.canvas);
    let encoderSupport = null;
    const started = performance.now();
    try {
      for (const value of config.spriteManifest.statics) {
        const declaration = (config.edit?.overlays ?? []).find(overlay => String(overlay.id) === value.id);
        const transform = declaration?.transform ?? {};
        const vars = { ...value.vars };
        for (const [key, css] of [["scaleX", "--scale-x"], ["scaleY", "--scale-y"]]) {
          if (declaration?.role === "background") vars[css] = "1";
          else if (transform[key] !== undefined && declaration?.vars?.[css] === undefined) vars[css] = String(transform[key]);
        }
        spriteCompositor.registerSprite(value.id, await rasterizeSprite({ ...value, vars }, config));
      }
      for (const declaration of config.spriteManifest.captions) {
        const value = { ...declaration, vars: { ...declaration.vars,
          ...(declaration.transform?.scaleX !== undefined ? { "--scale-x": String(declaration.transform.scaleX) } : {}),
          ...(declaration.transform?.scaleY !== undefined ? { "--scale-y": String(declaration.transform.scaleY) } : {}),
        } };
        const captionBuildStarted = performance.now();
        const built = await buildCaptionUnits(
          value,
          config,
          captionMeasureAttemptValues,
          captionMeasurementDifferences,
          captionStartupMetrics,
        );
        captionStartupMetrics.totalMs += performance.now() - captionBuildStarted;
        captionLayoutMaxDeltaPx = Math.max(captionLayoutMaxDeltaPx, built.layoutMaxDeltaPx);
        let rasters = 0;
        let tiles = 0;
        let words = 0;
        let degradedUnits = 0;
        for (const unit of built.units) {
          unit.z = Number.isInteger(value.z) && value.z >= 0 ? value.z : 0;
          unit.index = Number.isInteger(value.index) && value.index >= 0 ? value.index : 0;
          rasters += unit.bandCss.length;
          tiles += unit.tiles?.length ?? 0;
          words += unit.wordCount;
          if (unit.degraded) degradedUnits += 1;
          captionUnits.push(unit);
        }
        const usedStyles = [...new Set(built.units.flatMap((unit) => unit.style))];
        captionRecords.push({
          id: value.id,
          mode: built.units.some((unit) => unit.tiles !== null) ? "words-native" : "sprite",
          style: usedStyles.length > 0 ? usedStyles.join("+") : null,
          units: built.units.length,
          words,
          rasters,
          bands: rasters,
          tiles,
          degradedUnits,
        });
        value.html = "";
      }
      captionUnits.sort((left, right) => left.cueStart - right.cueStart);
      const captionBatchBuildStarted = performance.now();
      captionBatches = buildCaptionBatches(captionUnits);
      captionStartupMetrics.totalMs += performance.now() - captionBatchBuildStarted;
      let captionPrefetchBytes = 0;
      for (const batch of captionBatches) {
        const estimatedBytes = batch.units.reduce(
          (total, unit) => total + config.width * unit.textureRect.height * unit.bandCss.length * 4,
          0,
        );
        if (captionPrefetchBytes + estimatedBytes > CAPTION_PREFETCH_MAX_BYTES) continue;
        captionPrefetchBytes += estimatedBytes;
        const prefetchStarted = performance.now();
        const registered = await rasterizeCaptionBatch(batch, config, spriteCompositor, captionStartupMetrics);
        const elapsed = performance.now() - prefetchStarted;
        captionRasterTotalMs += elapsed;
        captionRasterBatchMetrics.batches += 1;
        captionRasterBatchMetrics.unitsPerBatchMax = Math.max(
          captionRasterBatchMetrics.unitsPerBatchMax,
          registered.units,
        );
        captionRasterBatchMetrics.bandsMax = Math.max(captionRasterBatchMetrics.bandsMax, registered.bands);
        captionStartupMetrics.raster.batches += 1;
        captionStartupMetrics.raster.bands += registered.bands;
        captionStartupMetrics.raster.units += registered.units;
        captionStartupMetrics.raster.totalMs += elapsed;
        captionStartupMetrics.raster.prefetchedBatches += 1;
        captionStartupMetrics.raster.prefetchMs += elapsed;
        if (registered.units <= 0) throw new Error(`caption batch registered no units: ${batch.index}`);
        await yieldMacrotask();
      }
      overlayFrame = document.getElementById("akari-overlays");
      // 3D ランタイムは overlay-sheet の iframe の中で `[akari-three]` 付きの警告を出す。
      // run.json の warnings へ 1 回ずつ載せるため、シートが溜めた警告を取り出す
      // （ready より前の分もここで拾える）。文言はそのまま（既存の警告の形を変えない）。
      const threeWarningMessages = new Set();
      function collectThreeWarnings() {
        try {
          const queued = overlayFrame?.contentWindow?.akari?.threeRuntime?.drainWarnings?.();
          for (const message of Array.isArray(queued) ? queued : []) {
            if (threeWarningMessages.has(message)) continue;
            threeWarningMessages.add(message);
            warnings.push(message);
          }
        } catch { /* An inaccessible iframe must not stop the export. */ }
      }
      if (overlayFrame) {
        await new Promise((resolve) => {
          if (overlayFrame.contentDocument?.readyState === "complete") resolve();
          else overlayFrame.addEventListener("load", resolve, { once: true });
        });
        await overlayFrame.contentWindow.__akariReady;
      }
      overlaySheetHasVideo = Boolean(overlayFrame)
        && typeof overlayFrame.contentWindow?.__akariSeekVideos === "function"
        && overlayFrame.contentDocument.querySelector("video") !== null;

      // ランタイムの mount / 毎コマ / 描画は config.runtimeTable の hooks を順に呼ぶ。
      // three / vgpu の個別配線はここには無く、表の id と hooks 名だけが分岐を持つ。
      const mountThree = async () => {
        if (!overlayFrame) return;
        const records = recordsFor("three").entries;
        if (config.spriteManifest.three.length > 0) {
          threeRuntime = overlayFrame.contentWindow.akari?.threeRuntime;
          if (!threeRuntime || typeof threeRuntime.render !== "function" || typeof threeRuntime.inspect !== "function") {
            throw new Error("3D overlays require window.akari.threeRuntime with render() and inspect()");
          }
        }
        for (const value of config.spriteManifest.three) {
          const container = overlayFrame.contentDocument.querySelector(`[data-overlay-id="${CSS.escape(value.id)}"] > .scene-content`);
          if (!container) throw new Error(`3D overlay container is missing: ${value.id}`);
          container.parentElement.style.visibility = "visible";
          if (threeRuntime.inspect(container)?.status === "disposed") threeRuntime.render(container, 0);
          // ready の待ちは mount 後に表の ready: "async" を見て 1 か所で行う（waitForRuntimeRecords）。
          let canvas;
          try {
            if (typeof threeRuntime.canvasFor !== "function") throw new Error("threeRuntime.canvasFor is unavailable");
            canvas = threeRuntime.canvasFor(container);
          } catch (error) {
            throw new Error(`3D sprite canvas is missing: ${value.id}: ${error.message}`, { cause: error });
          }
          const draw = value.entranceMode === "none"
            ? threeCanvasPlacement(canvas, container, config.width, config.height)
            : null;
          const item = threeItemsById.get(value.id);
          // 毎コマの変形と 3D の向きを描画に入れるのはキーを持つ 3D（自分か祖先）だけ。動きのプリセットだけの 3D は
          // 従来どおり登場・退場の経路（sampled / composite）に任せ、挙動を変えない
          const hasMotion = Array.isArray(item?.keyframes) || Array.isArray(item?.motionSource?.keyframes)
            || item?.motionParents?.some((parent) => Array.isArray(parent?.keyframes));
          records.set(value.id, { container, canvas, canvasFor: threeRuntime.canvasFor,
            draw, motionItem: hasMotion ? item : null });
          if (value.entranceMode !== "composite") spriteCompositor.registerSprite(value.id, canvas);
        }
      };
      const mountVgpu = async () => {
        if (!overlayFrame) return;
        if (config.spriteManifest.vgpu?.length > 0) {
          vgpuRuntime = overlayFrame.contentWindow.akari?.vgpuRuntime;
          if (!vgpuRuntime || typeof vgpuRuntime.render !== "function" || typeof vgpuRuntime.probe !== "function") {
            throw new Error("VGPU-UNAVAILABLE: window.akari.vgpuRuntime with render()/probe() is required");
          }
          vgpuProbe = await vgpuRuntime.probe();
          if (!vgpuProbe?.ok) throw new Error("VGPU-UNAVAILABLE: probe failed");
          const records = recordsFor("vgpu").entries;
          for (const value of config.spriteManifest.vgpu) {
            const container = overlayFrame.contentDocument.querySelector(`[data-overlay-id="${CSS.escape(value.id)}"] > .scene-content`);
            if (!container) throw new Error(`VGPU-RENDER: overlay container is missing: ${value.id}`);
            container.parentElement.style.visibility = "visible";
            vgpuRuntime.render(container, 0, { fps: config.fps });
            if (vgpuRuntime.inspect(container).status !== "ready") throw new Error(`VGPU-RENDER: overlay is not ready: ${value.id}`);
            const canvas = container.querySelector("canvas");
            if (!canvas) throw new Error(`VGPU-RENDER: sprite canvas is missing: ${value.id}`);
            records.set(value.id, { container, canvas, draw: vgpuDrawState(container) });
            spriteCompositor.registerSprite(value.id, canvas);
          }
        }
      };
      const afterMountThree = async () => {
        threeSampling = new ThreeSamplingRuntime(config, spriteCompositor);
        threeSampling.mount(overlayFrame, recordsFor("three").entries, config.spriteManifest);
      };
      const frameThree = async (seconds) => {
        threeSampling.syncActive(seconds);
        if (!threeRuntime) return;
        // シーク → 提示フレーム確定 → 3D 描画 の順を守る（3d.md）。順序が逆だと <video> が
        // 1 コマ前の絵のままテクスチャへ上がる。GPU 経路はシートの __akariSeek を呼ばないので
        // video 部分だけをここで呼ぶ（呼ばないと動画テクスチャは 0 秒の絵に固定される。issue #53 (c)）
        if (overlaySheetHasVideo) {
          for (const message of await overlayFrame.contentWindow.__akariSeekVideos(seconds)) {
            if (overlayVideoWarnings.has(message)) continue;
            overlayVideoWarnings.add(message);
            warn(message);
          }
        }
        const threeRecord = recordsFor("three");
        threeRecord.state.clear();
        for (const value of config.spriteManifest.three) {
          if (!activeAt(value, seconds)) continue;
          const record = threeRecord.entries.get(value.id);
          if (!record) throw new Error(`3D overlay record is missing: ${value.id}`);
          if (record.motionItem) applyThreeItemMotion(record.container.parentElement,
            record.motionItem, seconds, config.fps);
          threeRuntime.render(record.container, seconds - value.start);
          collectThreeWarnings();
          if (record.motionItem && value.entranceMode === "none") {
            record.draw = threeCanvasPlacement(record.canvas, record.container, config.width, config.height);
          }
          if (value.entranceMode === "composite") {
            threeComposite.syncAt(value, seconds);
          } else if (value.entranceMode === "sampled") {
            threeRecord.state.set(value.id, threeSampling.sampleAt(value, seconds));
          } else {
            spriteCompositor.updateSprite(value.id, record.canvas);
          }
        }
      };
      const frameVgpu = async (seconds) => {
        for (const value of config.spriteManifest.vgpu ?? []) {
          if (!activeAt(value, seconds)) continue;
          const entry = recordsFor("vgpu").entries.get(value.id);
          if (!entry) throw new Error(`VGPU-RENDER: overlay record is missing: ${value.id}`);
          vgpuRuntime.render(entry.container, seconds - value.start, { fps: config.fps });
          if (vgpuRuntime.inspect(entry.container).status !== "ready") throw new Error(`VGPU-RENDER: overlay failed: ${value.id}`);
          spriteCompositor.updateSprite(value.id, entry.canvas);
        }
      };
      const drawThree = (seconds) => {
        threeRuntimeDraws(config.spriteManifest, seconds, recordsFor("three"));
      };
      const drawVgpu = (seconds) => {
        vgpuRuntimeDraws(config.spriteManifest, seconds, recordsFor("vgpu"));
      };
      // 表のエントリが host フックを持たない宣言ランタイム（テスト専用の noop-async 等）は、
      // runtimeParts を同じ作法で mount / frame / draw する。新しい描き方を足すときに
      // page-runtime へ分岐を足さないための汎用経路（契約 §8）。
      const mountRuntimeParts = async (entry) => {
        const parts = runtimePartsFor(entry);
        if (parts.length === 0) return;
        if (!overlayFrame) throw new Error(`runtime ${entry.id} overlays require the overlay sheet`);
        const runtime = runtimeObjectFor(entry);
        if (!runtime || typeof runtime.render !== "function") {
          throw new Error(`runtime ${entry.id} requires window.akari.${entry.browserGlobal ?? "(missing)"}.render()`);
        }
        const records = recordsFor(entry.id).entries;
        for (const value of parts) {
          const container = overlayFrame.contentDocument.querySelector(`[data-overlay-id="${CSS.escape(value.id)}"] > .scene-content`);
          if (!container) throw new Error(`runtime ${entry.id} overlay container is missing: ${value.id}`);
          container.parentElement.style.visibility = "visible";
          runtime.render(container, 0);
          const canvas = container.querySelector("canvas");
          if (!canvas) throw new Error(`runtime ${entry.id} sprite canvas is missing: ${value.id}`);
          records.set(value.id, { container, canvas });
          spriteCompositor.registerSprite(value.id, canvas);
        }
      };
      const frameRuntimeParts = async (entry, seconds) => {
        const parts = runtimePartsFor(entry);
        if (parts.length === 0) return;
        const runtime = runtimeObjectFor(entry);
        const records = recordsFor(entry.id).entries;
        for (const value of parts) {
          if (!activeAt(value, seconds)) continue;
          const record = records.get(value.id);
          if (!record) throw new Error(`runtime ${entry.id} overlay record is missing: ${value.id}`);
          runtime.render(record.container, seconds - value.start);
          spriteCompositor.updateSprite(value.id, record.canvas);
        }
      };
      const drawRuntimeParts = (entry, seconds) => {
        const record = recordsFor(entry.id);
        record.draws.clear();
        for (const value of runtimePartsFor(entry)) {
          if (!activeAt(value, seconds)) continue;
          const z = Number.isInteger(value.z) && value.z >= 0 ? value.z : 0;
          record.draws.set(value.id, {
            z, index: value.index, id: value.id, start: value.start, duration: value.duration,
            value: { z, index: value.index, id: value.id, opacity: 1 },
          });
        }
      };
      const mountDom = async () => {
        domRuntime = new DomLayerRuntime(config, config.spriteManifest.dom, spriteCompositor, sentinelVerifier);
        await domRuntime.mount();
      };
      const frameDom = async (seconds, frameNumber) => {
        let activeRuns = 0;
        for (const run of config.spriteManifest.dom ?? []) {
          if (!domRuntime.activeAt(run, seconds)) continue;
          activeRuns += 1;
          await domRuntime.captureRun(run, seconds, frameNumber);
        }
        return { activeRuns };
      };
      const afterDomMountThree = async () => {
        threeComposite = new ThreeCompositeRuntime(domRuntime);
        threeComposite.mount(config.spriteManifest, recordsFor("three").entries);
      };
      const runtimeHooks = {
        mountThree, mountVgpu, mountDom, afterMountThree, afterDomMountThree,
        frameThree, frameVgpu, frameDom, drawThree, drawVgpu,
        mountRuntimeParts, frameRuntimeParts, drawRuntimeParts,
      };
      for (const runtime of runtimeDescriptors) {
        if (runtime.id === "dom") continue;
        if (runtime.hooks?.mount) await runtimeHooks[runtime.hooks.mount](runtime);
        else if (runtimePartsFor(runtime).length > 0) await mountRuntimeParts(runtime);
        // 表の ready が async のランタイムだけ、mount の後に全 record の inspect を待つ。
        // sync は何も待たない（従来どおり）。
        if (runtimeWaitsForReady(runtime)) await waitForRuntimeRecords(runtime);
      }
      for (const runtime of runtimeDescriptors) {
        if (!runtime.hooks?.afterMount) continue;
        await runtimeHooks[runtime.hooks.afterMount](runtime);
      }
      // 最初の 3D 描画（ready 待ち）で出た警告を回収する。
      collectThreeWarnings();
      let verifyModule = null;
      if (config.verifyFrames || captureMode || sinkMode || dumpFrameNumbers.size > 0) {
        const moduleUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(config.verifyReadbackModule)}`;
        verifyModule = await import(moduleUrl);
        captureFrame = verifyModule.readbackCanvasFrame;
        if (config.verifyFrames) hashFrame = verifyModule.hashCanvasFrame;
        if (config.verifyFrames && typeof verifyModule.createSpriteDrawTimingProbe === "function") {
          const timingGl = finalCanvas.getContext("webgl2");
          if (!timingGl) throw new Error("sprite draw timing WebGL2 context is unavailable");
          drawTimingProbe = verifyModule.createSpriteDrawTimingProbe(timingGl);
          spriteCompositor.setDrawProbe(drawTimingProbe);
        }
      }
      const sentinelVerifier = config.verifyFrames && config.spriteManifest.dom?.length > 0
        ? verifyModule.createDomLayerSentinelVerifier(config.width, config.height)
        : null;
      for (const runtime of runtimeDescriptors) {
        if (runtime.id !== "dom" || !runtime.hooks?.mount) continue;
        await runtimeHooks[runtime.hooks.mount](runtime);
      }
      for (const runtime of runtimeDescriptors) {
        if (!runtime.hooks?.afterDomMount) continue;
        await runtimeHooks[runtime.hooks.afterDomMount](runtime);
      }
      const hardwareAcceleration = config.soft ? "prefer-software" : "prefer-hardware";
      encoderSupport = captureMode || sinkMode ? null : await collectEncoderSupport(config);
      supported = captureMode || sinkMode || encoderSupport[hardwareAcceleration];
      if (!captureMode && !sinkMode && supported) {
        const encodeWidth = config.outputWidth ?? config.width;
        const encodeHeight = config.outputHeight ?? config.height;
        await bridge.startChunks({ width: encodeWidth, height: encodeHeight, fps: config.fps, frames: config.frames, codec: config.codec ?? "h264" });
        const encoderOptions = {
          width: encodeWidth,
          height: encodeHeight,
          fps: config.fps,
          bitrate: config.bitrate,
          keyframeIntervalFrames: config.fps * 2,
          hardwareAcceleration,
          codec: config.codec ?? "h264",
          ...(Number.isInteger(config.quantizer) ? { quantizer: config.quantizer } : {}),
        };
        // quantizer 対応の可否をエンコーダ 1 本につき 1 回だけ確認する（frame-engine 側の実装）。
        rateControlResolution = await FE.WebCodecsH264Encoder.resolveRateControl(encoderOptions);
        if (config.forceFixedBitrate && rateControlResolution.rateControl === "quantizer") {
          rateControlResolution = {
            options: { ...encoderOptions, quantizer: undefined },
            rateControl: "bitrate",
            fallbackReason: "forced-fixed-bitrate",
          };
        }
        // 無言のフォールバック禁止（裁定 3）: stderr に 1 行（WARN 接頭辞が main で stderr へ回る）。
        if (rateControlResolution.fallbackReason !== null) {
          try {
            await bridge.log(`WARN WebCodecs の quantizer レート制御が使えないため固定ビットレート（${config.bitrate}bps）へ切り替えました（quality=${config.quality} codec=${config.codec ?? "h264"} reason=${rateControlResolution.fallbackReason}）`);
          } catch {}
        }
        encoder = new FE.WebCodecsH264Encoder({
          write: (bytes, chunk) => bridge.writeChunk({ bytes, ...chunk }),
        }, rateControlResolution.options, rateControlResolution);
      } else if (!captureMode && !sinkMode && !config.verifyFrames) {
        // 失敗時の run.json が renderer を捨てないよう、診断（renderer / encoder_support）を error に添える。
        // executeJavaScript の reject で main へ渡るとき Error の付随プロパティは落ちるため、captionMeasureDiffs と同じく
        // メッセージ末尾に marker + encodeURIComponent(JSON) も付ける（main 側 extractGpuDiagnostics が両方を見る）。
        const gpuDiagnostics = { renderer, encoder_support: encoderSupport };
        const codecLabel = config.codec === "hevc" ? "HEVC" : "H.264";
        const reason = config.codec === "hevc" ? `${HEVC_UNSUPPORTED_REASON}: ` : "";
        const unsupported = new Error(
          `${reason}WebCodecs ${codecLabel} config is unsupported: ${hardwareAcceleration} (${describeEncoderTarget(config)})`
          + ` renderer=${renderer?.renderer ?? "unknown"}`
          + ` ${GPU_DIAGNOSTICS_MARKER}${encodeURIComponent(JSON.stringify(gpuDiagnostics))}`,
        );
        unsupported.gpuDiagnostics = gpuDiagnostics;
        throw unsupported;
      }
      // 初回の評価より先に、起動時の再試行を終える境界を親へ届ける。
      if (sequenceLength > 0 && config.reportFrameStart) await bridge.frameStart();
      for (let sequenceIndex = 0; sequenceIndex < sequenceLength; sequenceIndex += 1) {
        const frameNumber = captureMode ? frameSequence[sequenceIndex] : sequenceIndex;
        // overlay の時間窓判定・CSS アニメ位相・item keyframes のフレーム番号はすべてこの seconds から
        // 流れる。overlay の start は必ず atFrames / fps なので、同じ「フレーム番号 / fps」で作らないと
        // カット境界がちょうど丸め誤差の効く点に乗り、境界フレーム 1 枚だけ OSR と食い違う
        // （issue #53 (b)。OSR は osr-export/src/electron-main.mjs の __akariSeek(frame / fps)）。
        // 映像レイヤーは frameAt が内部で Math.round(seconds * 1e6) を掛け直すので影響しない。
        const seconds = frameNumber / config.fps;
        const evaluateStarted = performance.now();
        const frame = await engine.frameAt(seconds);
        stages.evaluate.push(performance.now() - evaluateStarted);
        try {
          if (frame.uploadPath !== "direct" || engine.compositor.uploadPath !== "direct") {
            throw new Error(`direct upload fallback at frame ${frameNumber}`);
          }
          // 毎コマも表の走査。runtime ごとの frame → draw を順に呼び、合成用の draw を集める。
          let nonDomFrameCost = 0;
          let domFrameCost = 0;
          let activeDomRuns = 0;
          for (const runtime of runtimeDescriptors) {
            const hasRuntimeParts = runtimePartsFor(runtime).length > 0;
            if (!runtime.hooks?.frame && !hasRuntimeParts) continue;
            const frameStarted = performance.now();
            const result = runtime.hooks?.frame
              ? await runtimeHooks[runtime.hooks.frame](seconds, frameNumber, runtime)
              : (await frameRuntimeParts(runtime, seconds), null);
            const elapsed = performance.now() - frameStarted;
            if (runtime.id === "dom") {
              domFrameCost += elapsed;
              activeDomRuns += result?.activeRuns ?? 0;
            } else {
              nonDomFrameCost += elapsed;
            }
            if (runtime.hooks?.draw) runtimeHooks[runtime.hooks.draw](seconds, runtime);
            else if (hasRuntimeParts) drawRuntimeParts(runtime, seconds);
          }
          stages.three.push(nonDomFrameCost);
          stages.dom.push(domFrameCost);
          if (activeDomRuns > 0) domRuntime.recordFrameCost(domFrameCost);
          const draws = orderedSpriteDraws(config.spriteManifest, seconds, domRuntime, runtimeRecords);
          for (const unit of captionUnits) {
            if (seconds >= unit.cueStart + unit.cueDuration) {
              releaseCaptionUnit(unit, spriteCompositor);
            }
            if (seconds < unit.cueStart || seconds >= unit.cueStart + unit.cueDuration) continue;
            if (!unit.registered) {
              const batch = captionBatches[unit.batchIndex];
              if (!batch) throw new Error(`caption batch is missing: ${unit.batchIndex}`);
              if (!batch.registered) {
                const rasterStarted = performance.now();
                const registered = await rasterizeCaptionBatch(batch, config, spriteCompositor, captionStartupMetrics);
                const elapsed = performance.now() - rasterStarted;
                stages.captionRasterBatch.push(elapsed);
                captionRasterTotalMs += elapsed;
                captionRasterBatchMetrics.batches += 1;
                captionRasterBatchMetrics.unitsPerBatchMax = Math.max(
                  captionRasterBatchMetrics.unitsPerBatchMax,
                  registered.units,
                );
                captionRasterBatchMetrics.bandsMax = Math.max(captionRasterBatchMetrics.bandsMax, registered.bands);
                captionStartupMetrics.raster.batches += 1;
                captionStartupMetrics.raster.bands += registered.bands;
                captionStartupMetrics.raster.units += registered.units;
                captionStartupMetrics.raster.totalMs += elapsed;
                if (registered.units <= 0) throw new Error(`caption batch registered no units: ${batch.index}`);
                for (let index = 0; index < registered.units; index += 1) {
                  stages.captionRaster.push(elapsed / registered.units);
                }
                await yieldMacrotask();
              }
              if (!unit.registered) throw new Error(`caption batch did not register active unit: ${unit.id}`);
            }
          }
          const captionStarted = performance.now();
          for (const unit of captionUnits) {
            if (seconds < unit.cueStart || seconds >= unit.cueStart + unit.cueDuration) continue;
            const localSeconds = seconds - unit.cueStart;
            const revealState = unit.reveal
              ? FE.captionRevealGroupStateAt(unit.revealDelay, unit.revealDuration, localSeconds, unit.emPx)
              : null;
            let state = revealState
              ? {
                  opacity: revealState.opacity,
                  translateY: revealState.translateY,
                  translateX: 0,
                  scaleX: 1,
                  scaleY: 1,
                  rotateDeg: 0,
                }
              : FE.captionMotionAt(unit.motion, localSeconds, unit.cueDuration, unit.motionEmPx,
                unit.plateWidthPx, unit.plateHeightPx);
            // CSS rotates clockwise in screen coordinates; the compositor's
            // clip-space matrix uses the opposite sign.
            if (unit.motion && !revealState) state = { ...state, rotateDeg: -state.rotateDeg };
            if (unit.animator) state = captionAnimatorItemStateAt(unit, state, seconds, config);
            if (state.opacity <= 0) continue;
            if (state.originX !== undefined && unit.plateRect) {
              // Align the top pivot with the CSS raster after sprite pixel sampling.
              state = { ...state, originX: unit.plateRect.x + state.originX * unit.plateRect.width,
                originY: unit.plateRect.y + state.originY * unit.plateRect.height + 1 };
            }
            const motionTiles = captionMotionTiles(unit, state, localSeconds);
            const motionDisposition = captionMotionDrawDisposition(unit, state, localSeconds, motionTiles);
            if (motionDisposition === 'none') continue;
            if (unit.tiles === null) {
              draws.push({ z: unit.z, index: unit.index, id: unit.id, textureRect: unit.textureRect,
                originX: unit.originX, originY: unit.originY, ...state,
                ...(motionTiles ? { tiles: motionTiles } : {}) });
              continue;
            }
            let tiles = unit.tiles.map((tile) => {
              if (tile.timing === null) return tile.static;
              if (tile.timing.role === "karaoke-smooth") return tile.static;
              const wordState = FE.captionWordStateAt(tile.timing, localSeconds);
              // CSS zero-duration animations with fill:both use the end state at
              // the exact delay. Frame-engine clamps duration to 1e-9 instead.
              if (tile.timing.role === "karaoke") {
                wordState.mix = karaokeWordMixAt(tile.timing, localSeconds, wordState.mix);
              }
              return {
                ...tile.static,
                mix: wordState.mix,
                visible: wordState.visible,
                opacity: wordState.opacity,
                translateX: wordState.translateX,
                translateY: wordState.translateY,
                scaleX: wordState.scaleX,
                scaleY: wordState.scaleY,
              };
            });
            if (unit.animator) tiles = captionAnimatorTilesAt(unit, tiles, seconds, config);
            tiles = tiles.flatMap((tile, index) => unit.tiles[index].timing?.role === "karaoke-smooth"
              ? karaokeSmoothTilesAt(unit.tiles[index], localSeconds, tile, config) : [tile]);
            if (motionTiles) tiles = tiles.flatMap((tile) => motionTiles.flatMap((clip) => {
              const rect = intersectCaptionRect(tile, clip);
              return rect ? [{ ...tile, ...rect,
                opacity: (tile.opacity ?? 1) * (clip.opacity ?? 1) }] : [];
            }));
            if (unit.mode === "geometry" || unit.mode === 'typewriter') {
              draws.push(...captionBandDraws(unit, state, tiles, motionDisposition));
            } else {
              draws.push({
                z: unit.z,
                index: unit.index,
                id: unit.id,
                secondaryId: unit.secondaryId,
                textureRect: unit.textureRect,
                originX: unit.originX,
                originY: unit.originY,
                tiles,
                ...state,
              });
            }
          }
          const compositeStarted = performance.now();
          const orderedDraws = draws
            .sort((left, right) => (left.z - right.z) || (left.index - right.index))
            .map(({ z, index, ...draw }) => draw);
          if (config.mediaPlanes) {
            composeMediaPlanes(spriteCompositor, engine, frame.surface.canvas, draws, config, spriteSources, blender);
          } else {
            spriteCompositor.compose(frame.surface.canvas, orderedDraws);
          }
          stages.composite.push(performance.now() - compositeStarted);
          if (captionUnits.length > 0) stages.captions.push(compositeStarted - captionStarted);
          if (hashFrame) frameHashes.push(await hashFrame(finalCanvas));
          if (captureMode) {
            if (typeof captureFrame !== "function") throw new Error("GPU capture readback module is unavailable");
            const rgba = await captureFrame(FE, frame, finalCanvas);
            captureOutputs.push(await bridge.writeCaptureFrame({ frameNumber, rgba }));
          }
          if (sinkMode) {
            if (typeof captureFrame !== "function") throw new Error("GPU readback sink module is unavailable");
            const readbackStarted = performance.now();
            const rgba = await captureFrame(FE, frame, finalCanvas);
            const readbackElapsed = performance.now() - readbackStarted;
            sinkReadbackMs.push(readbackElapsed);
            stages.readback.push(readbackElapsed);
            // main の応答（ffmpeg stdin の drain / PNG の書き込み）を待つ = backpressure。
            const pipeStarted = performance.now();
            sinkOutputs.push(await bridge.writeSinkFrame({ frameNumber, rgba }));
            stages.pipe.push(performance.now() - pipeStarted);
          }
          if (encoder) {
            if (dumpFrameNumbers.has(frameNumber)) {
              if (typeof captureFrame !== "function") throw new Error("GPU dump readback module is unavailable");
              // readbackCanvasFrame converts WebGL's bottom-up rows to top-to-bottom RGBA8.
              const rgba = await captureFrame(FE, frame, finalCanvas);
              await bridge.writeDumpFrame({ frameNumber, rgba });
            }
            const encodeStarted = performance.now();
            encodeCanvas = scaleSurfaceForEncode(finalCanvas, config, encodeCanvas);
            if (config.collectLuma && !lumaFailed) {
              const lumaStarted = performance.now();
              try {
                lumaReducer ??= new CanvasLumaReducer(encodeCanvas.width, encodeCanvas.height);
                lumaReducer.capture(frameNumber, encodeCanvas);
              } catch (error) {
                lumaFailed = true;
                try { lumaReducer?.dispose(); } catch {}
                lumaReducer = null;
                warn(`luma reduction disabled: ${error?.message ?? error}`);
              }
              stages.luma.push(performance.now() - lumaStarted);
            }
            let previewElapsed = 0;
            if (previewActive && frameNumber % previewEvery === 0) {
              const previewStarted = performance.now();
              try {
                previewContext.clearRect(0, 0, previewWidth, previewHeight);
                previewContext.drawImage(encodeCanvas, 0, 0, previewWidth, previewHeight);
                const blob = await previewCanvas.convertToBlob({ type: "image/jpeg", quality: 0.7 });
                const jpeg = new Uint8Array(await blob.arrayBuffer());
                previewWriteChain = previewWriteChain
                  .then(() => bridge.writeDumpFrame({ kind: "preview", frameNumber, jpeg }))
                  .then(() => { previewFrames += 1; })
                  .catch((error) => {
                    previewActive = false;
                    previewDisabledReason = String(error?.message ?? error);
                  });
              } catch (error) {
                // 制約 5: 失敗は握りつぶして以後 off。書き出しは続ける。
                previewActive = false;
                previewDisabledReason = String(error?.message ?? error);
              }
              previewElapsed = performance.now() - previewStarted;
              stages.preview.push(previewElapsed);
            }
            encoder.encode({ ...frame, surface: { ...frame.surface, canvas: encodeCanvas } });
            stages.encode.push(performance.now() - encodeStarted - previewElapsed);
            const backpressureStarted = performance.now();
            if (encoder.encodeQueueSize > config.queueDepth) {
              queueWaits += 1;
              await waitForEncoderQueueBelow(encoder, config.queueDepth);
            }
            stages.backpressure.push(performance.now() - backpressureStarted);
          }
        } finally {
          frame.close();
        }
        if (sequenceIndex === 0) runtimeTiming.first_frame = performance.now() - started;
        if (deferredFailure) throw deferredFailure;
        if ((sequenceIndex + 1) % 30 === 0 || sequenceIndex + 1 === sequenceLength) {
          const checkpoint = {
            status: "running",
            framesCompleted: sequenceIndex + 1,
            framesRequested: captureMode ? frameSequence : config.frames,
            timing: { ...runtimeTiming },
            stages: Object.fromEntries(Object.entries(stages).map(([name, values]) => [name, summarize(values)])),
            gpu: {
              renderer,
              encoder_support: encoderSupport,
              uploadPath: spriteCompositor.uploadPath,
              quality: config.quality,
              bitrate: config.bitrate,
              bitrateSource: config.bitrateSource ?? null,
              rateControl: rateControlResolution?.rateControl ?? null,
              rateControlFallbackReason: rateControlResolution?.fallbackReason ?? null,
              quantizer: rateControlResolution?.options?.quantizer ?? null,
              codec: config.codec ?? "h264",
              queueDepth: config.queueDepth,
              queueWaits,
              glTiming: drawTimingProbe ? drawTimingProbe.summary() : null,
              readbackCounters: counters,
              captions: captionRecords,
              captionLayoutMaxDeltaPx,
              captionMeasureAttempts: summarizeAttempts(captionMeasureAttemptValues),
              captionMeasureDiffs: summarizeCaptionMeasurementDiffs(captionMeasurementDifferences),
              captionRasterTotalMs,
              captionRasterBatches: captionRasterBatchMetrics,
              captionStartup: summarizeCaptionStartup(captionStartupMetrics),
              previewEvery,
              previewFrames,
              previewDisabledReason,
            },
            domLayer: domRuntime.summary(),
            three: { ...threeSampling.summary(), composite: threeComposite.summary() },
            ...vgpuSummary(),
            // 生存デコーダセッション数。#28 の時点で「RSS はセッション数に比例」と分かって
            // いたのに記録が無く、issue #52 でまた手探りになったので run.json に残す
            decoderSessions: engine.decoderSessions,
            decoder: decoderRecord(config, engine),
            warnings: warnings.slice(-50),
          };
          checkpointChain = checkpointChain
            .then(() => bridge.checkpoint(checkpoint))
            .catch((error) => { deferredFailure ??= error; });
        }
      }
      const flushStarted = performance.now();
      const encoderFinishPromise = encoder ? encoder.finish() : Promise.resolve(null);
      const [encoderFinish] = await Promise.all([encoderFinishPromise, checkpointChain, previewWriteChain]);
      runtimeTiming.encoder_flush = performance.now() - flushStarted;
      if (deferredFailure) throw deferredFailure;
      if (lumaReducer && !lumaFailed) {
        const lumaFinishStarted = performance.now();
        try { luma = lumaReducer.finish(sequenceLength); }
        catch (error) { lumaFailed = true; warn(`luma reduction result discarded: ${error?.message ?? error}`); }
        stages.luma.push(performance.now() - lumaFinishStarted);
      }
      runtimeTiming.luma_total = stages.luma.reduce((sum, value) => sum + value, 0);
      for (const record of recordsFor("vgpu").entries.values()) {
        const state = vgpuRuntime.inspect(record.container);
        if (state.deviceLost) throw new Error("VGPU-DEVICE-LOST: device lost during export");
        if (state.status !== "ready") throw new Error("VGPU-RENDER: overlay failed during export");
      }
      const mux = encoder ? await bridge.finishChunks({ encoderFinish, timing: { ...runtimeTiming } }) : null;
      const sink = sinkMode
        ? await bridge.finishSink({ timing: { ...runtimeTiming }, readbackMs: sinkReadbackMs })
        : null;
      return {
        status: supported ? "completed" : "unsupported",
        ...(captureMode ? { operation: "capture" } : {}),
        ...(sinkMode ? { operation: "sink" } : {}),
        framesRequested: captureMode ? frameSequence : config.frames,
        framesCompleted: sequenceLength,
        ...(captureMode ? {
          outputs: captureOutputs,
          verify: {
            mode: "frame-engine-readback",
            matched: captureOutputs.length === frameSequence.length,
            frameNumbers: frameSequence,
          },
        } : {}),
        ...(sinkMode ? { sinkFrames: sinkOutputs.length } : {}),
        frameHashes,
        elapsedMs: performance.now() - started,
        stages: Object.fromEntries(Object.entries(stages).map(([name, values]) => [name, summarize(values)])),
        timing: {
          first_frame: runtimeTiming.first_frame ?? null,
          encoder_flush: runtimeTiming.encoder_flush,
          luma_total: runtimeTiming.luma_total,
        },
        // 情報のみ: 表の ready: "async" で inspect の ready を待った時間（runtime id ごと）。
        runtimeReady: { ...runtimeReady },
        frameEngineMetrics: { ...engine.metrics.toJSON(), prefetch: engine.prefetchSummary() },
        decoder: decoderRecord(config, engine),
        gpu: {
          encoder: sinkMode ? "readback-sink" : supported ? "WebCodecsH264Encoder" : "unsupported",
          hardware: hardwareAcceleration,
          renderer,
          encoder_support: encoderSupport,
          uploadPath: spriteCompositor.uploadPath,
          quality: config.quality,
          bitrate: config.bitrate,
          bitrateSource: config.bitrateSource ?? null,
          rateControl: rateControlResolution?.rateControl ?? null,
          rateControlFallbackReason: rateControlResolution?.fallbackReason ?? null,
          quantizer: rateControlResolution?.options?.quantizer ?? null,
          codec: config.codec ?? "h264",
          queueDepth: config.queueDepth,
          queueWaits,
          glTiming: drawTimingProbe ? drawTimingProbe.summary() : null,
          trapReadback: Boolean(config.trapReadback),
          readbackCounters: counters,
          captions: captionRecords,
          captionLayoutMaxDeltaPx,
          captionMeasureAttempts: summarizeAttempts(captionMeasureAttemptValues),
          captionMeasureDiffs: summarizeCaptionMeasurementDiffs(captionMeasurementDifferences),
          captionRasterTotalMs,
          captionRasterBatches: captionRasterBatchMetrics,
          captionStartup: summarizeCaptionStartup(captionStartupMetrics),
          previewEvery,
          previewFrames,
          previewDisabledReason,
          sink: sink
            ? {
                frames: sink.frames,
                bytes: sink.bytes,
                readbackMs: sink.readbackMs,
                pipeMs: sink.pipeMs,
                backpressureWaits: sink.backpressureWaits,
              }
            : null,
          // DOM 層を使ったページだけ。既定の mp4 経路（DOM 層なし）には付かない。
          ...(domRuntime?.capabilities
            ? { capabilities: { ...domRuntime.capabilities, settlePolicy: domRuntime.settlePolicy ?? domRuntime.capabilities.settlePolicy } }
            : {}),
        },
        domLayer: domRuntime.summary(),
        three: { ...threeSampling.summary(), composite: threeComposite.summary() },
        ...vgpuSummary(),
        mux,
        ...(sinkMode ? { sink } : {}),
        luma: lumaFailed ? null : luma,
        eligibility: config.eligibility,
        warnings,
      };
    } finally {
      restoreTraps();
      encoder?.close();
      domRuntime?.dispose();
      threeSampling?.dispose();
      threeComposite?.dispose();
      try { lumaReducer?.dispose(); } catch {}
      for (const record of recordsFor("vgpu").entries.values()) vgpuRuntime?.dispose(record.container);
      // host フックを持たない宣言ランタイム（runtimeParts）の後片付け。
      for (const runtime of Array.isArray(config.runtimeTable) ? config.runtimeTable : []) {
        if (runtime.id === "three" || runtime.id === "vgpu" || !runtime.browserGlobal) continue;
        const runtimeObject = overlayFrame?.contentWindow?.akari?.[runtime.browserGlobal];
        if (typeof runtimeObject?.dispose !== "function") continue;
        for (const record of recordsFor(runtime.id).entries.values()) runtimeObject.dispose(record.container);
      }
      spriteCompositor.dispose();
      blender?.dispose();
      engine.dispose();
    }
    } catch (error) {
      const recent = warnings.slice(-10);
      const threeError = error?.threeError
        ? `\n${THREE_ERROR_MARKER}${encodeURIComponent(JSON.stringify(error.threeError))}`
        : "";
      const message = `${describeRunError(error)}${threeError}${recent.length ? `\nrecent warnings:\n- ${recent.join("\n- ")}` : ""}`;
      try {
        await bridge?.checkpoint?.({
          status: "failed",
          decoder: decoderRecord(activeConfig, activeEngine),
          warnings: warnings.slice(-50),
        });
      } catch {}
      throw new Error(message);
    }
  };
})();
