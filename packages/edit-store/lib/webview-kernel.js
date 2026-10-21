"use strict";
var AkariEditKernel = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __commonJS = (cb, mod) => function __require() {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  };
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // ../content-language/src/caption-defaults.json
  var require_caption_defaults = __commonJS({
    "../content-language/src/caption-defaults.json"(exports, module) {
      module.exports = {
        ja: {
          landscapeCharacters: 20,
          portraitCharacters: 10,
          charactersPerSecond: null,
          minimumSeconds: 1,
          fontStack: '"Noto Sans JP", sans-serif'
        },
        en: {
          landscapeCharacters: 42,
          portraitCharacters: 24,
          charactersPerSecond: 17,
          minimumSeconds: 1,
          fontStack: '"AKARI Noto Sans", "Noto Sans", "AKARI Noto Sans JP", sans-serif'
        }
      };
    }
  });

  // src/webview-kernel.ts
  var webview_kernel_exports = {};
  __export(webview_kernel_exports, {
    DEFAULT_DUCK_ATTACK_SEC: () => DEFAULT_DUCK_ATTACK_SEC,
    DEFAULT_DUCK_DB: () => DEFAULT_DUCK_DB,
    DEFAULT_DUCK_KEYS: () => DEFAULT_DUCK_KEYS,
    DEFAULT_DUCK_RELEASE_SEC: () => DEFAULT_DUCK_RELEASE_SEC,
    STATIC_DUCK_GAIN_DB: () => STATIC_DUCK_GAIN_DB,
    TEXTSTYLE_CATALOG: () => TEXTSTYLE_CATALOG,
    TRANSITION_BY_ID: () => TRANSITION_BY_ID,
    TRANSITION_CATEGORIES: () => TRANSITION_CATEGORIES,
    TRANSITION_FAMILIES: () => TRANSITION_FAMILIES,
    TRANSITION_NAME_WITH_DIRECTION_KEY: () => TRANSITION_NAME_WITH_DIRECTION_KEY,
    TRANSITION_TYPE_IDS: () => TRANSITION_TYPE_IDS,
    TRANSITION_UNKNOWN_LABEL_KEY: () => TRANSITION_UNKNOWN_LABEL_KEY,
    TRANSITION_VOCABULARY: () => TRANSITION_VOCABULARY,
    applyCaptionStylePresets: () => applyCaptionStylePresets,
    audioFadeFfmpegCurve: () => audioFadeFfmpegCurve,
    audioFadeGainEvents: () => audioFadeGainEvents,
    audioFadeMultiplier: () => audioFadeMultiplier,
    audioFadeProgress: () => audioFadeProgress,
    buildCaptionTimelineSegments: () => buildCaptionTimelineSegments,
    buildTimelineMap: () => buildTimelineMap,
    buildWebAudioSchedule: () => buildWebAudioSchedule,
    captionAnchorPositionVars: () => captionAnchorPositionVars,
    captionClockDomainOf: () => captionClockDomainOf,
    captionFragmentWindows: () => captionFragmentWindows,
    captionOutlineRuntime: () => captionOutlineRuntime,
    captionSpeechWindow: () => captionSpeechWindow,
    captionWindowSeconds: () => captionWindowSeconds,
    composeEnvelopesDb: () => composeEnvelopesDb,
    computeAdjustCssVisual: () => computeAdjustCssVisual,
    computeDuckEnvelope: () => computeDuckEnvelope,
    computeDuckIntervals: () => computeDuckIntervals,
    computeTransitionVisual: () => computeTransitionVisual,
    easingProgress: () => easingProgress,
    envelopeToGainEvents: () => envelopeToGainEvents,
    evaluateEnvelopeDb: () => evaluateEnvelopeDb,
    expandCaptionDisplayFragments: () => expandCaptionDisplayFragments,
    findActiveCaption: () => findActiveCaption,
    findActiveCaptions: () => findActiveCaptions,
    findActiveResolvedCaption: () => findActiveResolvedCaption,
    isAudioItemAudible: () => isAudioItemAudible,
    isCutAudioAudible: () => isCutAudioAudible,
    isLayerAudioAudible: () => isLayerAudioAudible,
    isTransitionType: () => isTransitionType,
    isWithinDuckInterval: () => isWithinDuckInterval,
    mergeCaptionLineTextStyles: () => mergeCaptionLineTextStyles,
    mergePresetTextStyle: () => mergePresetTextStyle,
    normalizeCaptionClock: () => normalizeCaptionClock,
    outputToSource: () => outputToSource,
    projectAudioFadeShapes: () => projectAudioFadeShapes,
    projectLayerSpeechDeclarations: () => projectLayerSpeechDeclarations,
    projectSpeechDeclarations: () => projectSpeechDeclarations,
    projectSpeechDeclarationsFromWindows: () => projectSpeechDeclarationsFromWindows,
    projectSpeechKeyIntervals: () => projectSpeechKeyIntervals,
    removeStyleAttachedItems: () => removeStyleAttachedItems,
    resolveCaptionLineStyleVars: () => resolveCaptionLineStyleVars,
    resolveCaptionStylePreset: () => resolveCaptionStylePreset,
    resolveItemAnchor: () => resolveItemAnchor,
    resolveItemAnchors: () => resolveItemAnchors,
    sampleEnvelopeLinear: () => sampleEnvelopeLinear,
    sourceToOutput: () => sourceToOutput,
    toAnchorCaptions: () => toAnchorCaptions,
    transitionDirectionLabelKey: () => transitionDirectionLabelKey,
    transitionFamilyLabelKey: () => transitionFamilyLabelKey,
    transitionFamilyOf: () => transitionFamilyOf,
    transitionProgressAt: () => transitionProgressAt,
    transitionTypeOf: () => transitionTypeOf,
    withoutItemAnchors: () => withoutItemAnchors
  });

  // src/transition-vocabulary.ts
  var TRANSITION_VOCABULARY = [
    { id: "dissolve", xfadeName: "dissolve", labelJa: "\u30C7\u30A3\u30BE\u30EB\u30D6", category: "\u30D5\u30A7\u30FC\u30C9", previewKind: "dissolve", glyph: "D", family: "dissolve" },
    { id: "fade", xfadeName: "fade", labelJa: "\u30AF\u30ED\u30B9\u30D5\u30A7\u30FC\u30C9", category: "\u30D5\u30A7\u30FC\u30C9", previewKind: "fade", glyph: "F", family: "fade" },
    { id: "fade-black", xfadeName: "fadeblack", labelJa: "\u9ED2\u30D5\u30A7\u30FC\u30C9", category: "\u30D5\u30A7\u30FC\u30C9", previewKind: "fade-black", glyph: "B", family: "fade-black" },
    { id: "fade-white", xfadeName: "fadewhite", labelJa: "\u767D\u30D5\u30A7\u30FC\u30C9", category: "\u30D5\u30A7\u30FC\u30C9", previewKind: "fade-white", glyph: "W", family: "fade-white" },
    { id: "fade-grays", xfadeName: "fadegrays", labelJa: "\u30E2\u30CE\u30AF\u30ED\u30D5\u30A7\u30FC\u30C9", category: "\u30D5\u30A7\u30FC\u30C9", previewKind: "fade-grays", glyph: "G", family: "fade-grays" },
    { id: "wipe-left", xfadeName: "wipeleft", labelJa: "\u30EF\u30A4\u30D7\uFF08\u5DE6\u3078\uFF09", category: "\u30EF\u30A4\u30D7", previewKind: "wipe-left", glyph: "\u2190", family: "wipe", direction: "left" },
    { id: "wipe-right", xfadeName: "wiperight", labelJa: "\u30EF\u30A4\u30D7\uFF08\u53F3\u3078\uFF09", category: "\u30EF\u30A4\u30D7", previewKind: "wipe-right", glyph: "\u2192", family: "wipe", direction: "right" },
    { id: "wipe-up", xfadeName: "wipeup", labelJa: "\u30EF\u30A4\u30D7\uFF08\u4E0A\u3078\uFF09", category: "\u30EF\u30A4\u30D7", previewKind: "wipe-up", glyph: "\u2191", family: "wipe", direction: "up" },
    { id: "wipe-down", xfadeName: "wipedown", labelJa: "\u30EF\u30A4\u30D7\uFF08\u4E0B\u3078\uFF09", category: "\u30EF\u30A4\u30D7", previewKind: "wipe-down", glyph: "\u2193", family: "wipe", direction: "down" },
    { id: "radial", xfadeName: "radial", labelJa: "\u6642\u8A08\u30EF\u30A4\u30D7", category: "\u30EF\u30A4\u30D7", previewKind: "radial", glyph: "\u25F7", family: "radial" },
    { id: "slide-left", xfadeName: "slideleft", labelJa: "\u30B9\u30E9\u30A4\u30C9\uFF08\u5DE6\u3078\uFF09", category: "\u30B9\u30E9\u30A4\u30C9", previewKind: "slide-left", glyph: "\u2190", family: "slide", direction: "left" },
    { id: "slide-right", xfadeName: "slideright", labelJa: "\u30B9\u30E9\u30A4\u30C9\uFF08\u53F3\u3078\uFF09", category: "\u30B9\u30E9\u30A4\u30C9", previewKind: "slide-right", glyph: "\u2192", family: "slide", direction: "right" },
    { id: "slide-up", xfadeName: "slideup", labelJa: "\u30B9\u30E9\u30A4\u30C9\uFF08\u4E0A\u3078\uFF09", category: "\u30B9\u30E9\u30A4\u30C9", previewKind: "slide-up", glyph: "\u2191", family: "slide", direction: "up" },
    { id: "slide-down", xfadeName: "slidedown", labelJa: "\u30B9\u30E9\u30A4\u30C9\uFF08\u4E0B\u3078\uFF09", category: "\u30B9\u30E9\u30A4\u30C9", previewKind: "slide-down", glyph: "\u2193", family: "slide", direction: "down" },
    { id: "cover-left", xfadeName: "coverleft", labelJa: "\u30AB\u30D0\u30FC\uFF08\u5DE6\u3078\uFF09", category: "\u30AB\u30D0\u30FC", previewKind: "cover-left", glyph: "\u2190", family: "cover", direction: "left" },
    { id: "cover-right", xfadeName: "coverright", labelJa: "\u30AB\u30D0\u30FC\uFF08\u53F3\u3078\uFF09", category: "\u30AB\u30D0\u30FC", previewKind: "cover-right", glyph: "\u2192", family: "cover", direction: "right" },
    { id: "cover-up", xfadeName: "coverup", labelJa: "\u30AB\u30D0\u30FC\uFF08\u4E0A\u3078\uFF09", category: "\u30AB\u30D0\u30FC", previewKind: "cover-up", glyph: "\u2191", family: "cover", direction: "up" },
    { id: "cover-down", xfadeName: "coverdown", labelJa: "\u30AB\u30D0\u30FC\uFF08\u4E0B\u3078\uFF09", category: "\u30AB\u30D0\u30FC", previewKind: "cover-down", glyph: "\u2193", family: "cover", direction: "down" },
    { id: "reveal-left", xfadeName: "revealleft", labelJa: "\u30EA\u30D3\u30FC\u30EB\uFF08\u5DE6\u3078\uFF09", category: "\u30EA\u30D3\u30FC\u30EB", previewKind: "reveal-left", glyph: "\u2190", family: "reveal", direction: "left" },
    { id: "reveal-right", xfadeName: "revealright", labelJa: "\u30EA\u30D3\u30FC\u30EB\uFF08\u53F3\u3078\uFF09", category: "\u30EA\u30D3\u30FC\u30EB", previewKind: "reveal-right", glyph: "\u2192", family: "reveal", direction: "right" },
    { id: "reveal-down", xfadeName: "revealdown", labelJa: "\u4E0A\u304B\u3089\u30EA\u30D3\u30FC\u30EB", category: "\u30EA\u30D3\u30FC\u30EB", previewKind: "reveal-down", glyph: "\u2193", family: "reveal", direction: "down" },
    { id: "reveal-up", xfadeName: "revealup", labelJa: "\u4E0B\u304B\u3089\u30EA\u30D3\u30FC\u30EB", category: "\u30EA\u30D3\u30FC\u30EB", previewKind: "reveal-up", glyph: "\u2191", family: "reveal", direction: "up" },
    { id: "circle-open", xfadeName: "circleopen", labelJa: "\u30B5\u30FC\u30AF\u30EB\uFF08\u958B\u304F\uFF09", category: "\u5F62\u72B6", previewKind: "circle-open", glyph: "\u25CB", family: "circle", direction: "open" },
    { id: "circle-close", xfadeName: "circleclose", labelJa: "\u30B5\u30FC\u30AF\u30EB\uFF08\u9589\u3058\u308B\uFF09", category: "\u5F62\u72B6", previewKind: "circle-close", glyph: "\u25CF", family: "circle", direction: "close" },
    { id: "zoom-in", xfadeName: "zoomin", labelJa: "\u30BA\u30FC\u30E0\u30A4\u30F3", category: "\u5909\u5F62", previewKind: "zoom-in", glyph: "\uFF0B", family: "zoom-in" },
    { id: "squeeze-h", xfadeName: "squeezeh", labelJa: "\u30B9\u30AF\u30A4\u30FC\u30BA\uFF08\u7E26\u3064\u3076\u3057\uFF09", category: "\u5909\u5F62", previewKind: "squeeze-h", glyph: "\u2195", family: "squeeze", direction: "h" },
    { id: "squeeze-v", xfadeName: "squeezev", labelJa: "\u30B9\u30AF\u30A4\u30FC\u30BA\uFF08\u6A2A\u3064\u3076\u3057\uFF09", category: "\u5909\u5F62", previewKind: "squeeze-v", glyph: "\u2194", family: "squeeze", direction: "v" },
    { id: "blur", xfadeName: "hblur", labelJa: "\u30D6\u30E9\u30FC", category: "\u8CEA\u611F", previewKind: "blur", glyph: "B", family: "blur" },
    { id: "pixelize", xfadeName: "pixelize", labelJa: "\u30D4\u30AF\u30BB\u30EC\u30FC\u30C8", category: "\u8CEA\u611F", previewKind: "pixelize", glyph: "P", family: "pixelize" }
  ];
  var TRANSITION_TYPE_IDS = TRANSITION_VOCABULARY.map((entry) => entry.id);
  var TRANSITION_CATEGORIES = [...new Set(TRANSITION_VOCABULARY.map((entry) => entry.category))];
  var TRANSITION_BY_ID = Object.fromEntries(TRANSITION_VOCABULARY.map((entry) => [entry.id, entry]));
  function isTransitionType(value) {
    return typeof value === "string" && Object.prototype.hasOwnProperty.call(TRANSITION_BY_ID, value);
  }
  var TRANSITION_DIRECTION_ORDER = ["left", "right", "up", "down", "open", "close", "h", "v"];
  function directionOfEntry(entry) {
    return "direction" in entry ? entry.direction : void 0;
  }
  var TRANSITION_FAMILIES = (() => {
    const families = /* @__PURE__ */ new Map();
    for (const entry of TRANSITION_VOCABULARY) {
      const directions = families.get(entry.family) ?? [];
      const direction = directionOfEntry(entry);
      if (direction) directions.push(direction);
      families.set(entry.family, directions);
    }
    return [...families].map(([family, directions]) => ({
      family,
      directions: [...directions].sort((a, b) => TRANSITION_DIRECTION_ORDER.indexOf(a) - TRANSITION_DIRECTION_ORDER.indexOf(b))
    }));
  })();
  function transitionFamilyOf(type) {
    if (!isTransitionType(type)) return void 0;
    const entry = TRANSITION_BY_ID[type];
    const direction = directionOfEntry(entry);
    return direction ? { family: entry.family, direction } : { family: entry.family };
  }
  function transitionTypeOf(family, direction) {
    return TRANSITION_VOCABULARY.find((entry) => entry.family === family && directionOfEntry(entry) === (direction ?? void 0))?.id;
  }
  var camelKeySegment = (value) => value.replace(/-([a-z])/gu, (_match, letter) => letter.toUpperCase());
  function transitionFamilyLabelKey(family) {
    return `transition.family.label.${camelKeySegment(family)}`;
  }
  function transitionDirectionLabelKey(direction) {
    return `transition.direction.label.${camelKeySegment(direction)}`;
  }
  var TRANSITION_UNKNOWN_LABEL_KEY = "transition.family.label.unknown";
  var TRANSITION_NAME_WITH_DIRECTION_KEY = "transition.name.format.withDirection";

  // src/edit-store.ts
  function computeCutTrackSegments(cuts) {
    const cursorByTrack = /* @__PURE__ */ new Map();
    const previousIndexByTrack = /* @__PURE__ */ new Map();
    const segments = [];
    cuts.forEach((cut, index) => {
      const track = typeof cut.track === "number" && Number.isInteger(cut.track) && cut.track >= 0 ? cut.track : 0;
      const speed = typeof cut.speed === "number" && cut.speed > 0 ? cut.speed : 1;
      const duration = Math.max(0, cut.out - cut.in) / speed;
      const cursor = cursorByTrack.get(track) ?? 0;
      const hasExplicitAt = typeof cut.at === "number" && Number.isFinite(cut.at) && cut.at >= 0;
      const previousIndex = previousIndexByTrack.get(track);
      const transitionOverlap = !hasExplicitAt && previousIndex !== void 0 ? cuts[previousIndex].transitionOut?.duration ?? 0 : 0;
      const at = hasExplicitAt ? cut.at : cursor - transitionOverlap;
      const end = at + duration;
      cursorByTrack.set(track, end);
      previousIndexByTrack.set(track, index);
      segments.push({ index, track, at, duration, end });
    });
    return segments;
  }

  // src/cut-adjacency.ts
  var DEFAULT_CUT_ADJACENCY_FPS = 30;
  function effectiveCutFps(fps) {
    return Number.isFinite(fps) && fps > 0 ? fps : DEFAULT_CUT_ADJACENCY_FPS;
  }
  function cutOverlapFrames(earlier, later, fps = DEFAULT_CUT_ADJACENCY_FPS) {
    const resolvedFps = effectiveCutFps(fps);
    return Math.round(earlier.tlEnd * resolvedFps) - Math.round(later.tlStart * resolvedFps);
  }
  var STILL_IMAGE_SOURCE_PATTERN = /\.(png|jpe?g|webp|bmp|gif)$/iu;
  function isStillImageSourcePath(path) {
    return typeof path === "string" && STILL_IMAGE_SOURCE_PATTERN.test(path);
  }

  // src/transition-plan.ts
  var TRANSITION_ALIGN_IDS = ["center", "before-cut", "after-cut"];
  function isTransitionAlign(value) {
    return typeof value === "string" && TRANSITION_ALIGN_IDS.includes(value);
  }
  function readTransitionAlign(value) {
    return isTransitionAlign(value) ? value : "center";
  }
  function readTransitionFill(value) {
    return value === "freeze" ? "freeze" : void 0;
  }
  var EPSILON = 1e-6;
  var room = (value) => value === void 0 || value === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Number.isFinite(value) && value > 0 ? value : 0;
  var earlierShare = (align, x) => align === "before-cut" ? x : align === "after-cut" ? 0 : x / 2;
  var laterShare = (align, x) => align === "after-cut" ? x : align === "before-cut" ? 0 : x / 2;
  var lengthWithin = (align, a, b) => align === "before-cut" ? a : align === "after-cut" ? b : 2 * Math.min(a, b);
  function planTrackTransitions(clips, options) {
    return planTrack(clips, options);
  }
  function planTrack(clips, options) {
    const fps = effectiveCutFps(options.fps);
    const boundaries = [];
    for (let index = 0; index + 1 < clips.length; index++) {
      const earlier = clips[index];
      const later = clips[index + 1];
      const declared = earlier.transitionOut?.declaredSeconds;
      if (typeof declared !== "number" || !Number.isFinite(declared) || declared <= 0) {
        boundaries.push(void 0);
        continue;
      }
      const earlierEnd = earlier.startSeconds + earlier.lengthSeconds;
      const laterEnd = later.startSeconds + later.lengthSeconds;
      const overlapFrames = cutOverlapFrames({ tlEnd: earlierEnd }, { tlStart: later.startSeconds }, fps);
      if (overlapFrames === 0) {
        boundaries.push({
          kind: "new",
          earlier: index,
          later: index + 1,
          cutSeconds: later.startSeconds,
          align: earlier.transitionOut.align,
          declaredSeconds: declared,
          requested: 0,
          reasons: /* @__PURE__ */ new Set(),
          blockedByLegacy: false,
          fillHead: false,
          reportTail: false,
          headRoomSeconds: 0,
          tailRoomSeconds: void 0
        });
        continue;
      }
      const overlap = earlierEnd - later.startSeconds;
      if (overlapFrames < 0 || !(overlap > EPSILON) || overlap - declared > EPSILON) {
        boundaries.push(void 0);
        continue;
      }
      const windowEnd = Math.min(earlierEnd, laterEnd, later.startSeconds + declared);
      const windowSeconds = windowEnd - later.startSeconds;
      if (!(windowSeconds > EPSILON)) {
        boundaries.push(void 0);
        continue;
      }
      boundaries.push({
        kind: "legacy",
        earlier: index,
        later: index + 1,
        cutSeconds: later.startSeconds,
        declaredSeconds: declared,
        overlapSeconds: overlap,
        windowSeconds,
        coversLater: windowEnd >= laterEnd - EPSILON
      });
    }
    const ownLength = clips.map((clip, index) => {
      const tail = boundaries[index];
      return Math.max(0, tail?.kind === "new" ? tail.cutSeconds - clip.startSeconds : clip.lengthSeconds);
    });
    for (const boundary of boundaries) {
      if (boundary?.kind !== "new") continue;
      const earlier = clips[boundary.earlier];
      const later = clips[boundary.later];
      const cutDrift = earlier.startSeconds + earlier.lengthSeconds - boundary.cutSeconds;
      const fill = earlier.transitionOut?.fill === true;
      const knownTailRoom = earlier.tailRoomSeconds === void 0 ? void 0 : Math.max(0, room(earlier.tailRoomSeconds) + cutDrift);
      const knownHeadRoom = room(later.headRoomSeconds);
      boundary.fillHead = fill && later.holdBlocked !== true;
      boundary.reportTail = fill || options.tailRoom === "ignore" && options.strictTailIndex !== boundary.earlier;
      boundary.headRoomSeconds = knownHeadRoom;
      boundary.tailRoomSeconds = knownTailRoom;
      const tailRoom = knownTailRoom === void 0 || boundary.reportTail ? Number.POSITIVE_INFINITY : knownTailRoom;
      const headRoom = boundary.fillHead ? Number.POSITIVE_INFINITY : knownHeadRoom;
      const earlierCap = Math.min(ownLength[boundary.earlier], headRoom);
      const laterCap = Math.min(ownLength[boundary.later], tailRoom);
      const requested = Math.max(0, Math.min(
        boundary.declaredSeconds,
        lengthWithin(boundary.align, earlierCap, laterCap)
      ));
      if (requested < boundary.declaredSeconds - EPSILON) {
        const a = earlierShare(boundary.align, requested);
        const b = laterShare(boundary.align, requested);
        const uses = (share, cap2) => share >= cap2 - EPSILON;
        if (boundary.align !== "after-cut") {
          if (uses(a, ownLength[boundary.earlier])) boundary.reasons.add("outgoing-length");
          if (uses(a, headRoom)) boundary.reasons.add("incoming-room");
        }
        if (boundary.align !== "before-cut") {
          if (uses(b, ownLength[boundary.later])) boundary.reasons.add("incoming-length");
          if (uses(b, tailRoom)) boundary.reasons.add("outgoing-room");
        }
      }
      boundary.requested = requested;
    }
    const tailLimit = new Array(clips.length).fill(Number.POSITIVE_INFINITY);
    const headLimit = new Array(clips.length).fill(Number.POSITIVE_INFINITY);
    for (let index = 0; index < clips.length; index++) {
      const head = index > 0 ? boundaries[index - 1] : void 0;
      const tail = boundaries[index];
      if (!head || !tail) continue;
      if (head.kind === "legacy" && head.coversLater && tail.kind === "new") {
        tail.blockedByLegacy = true;
        continue;
      }
      const length = ownLength[index];
      const headUse = head.kind === "legacy" ? head.windowSeconds : laterShare(head.align, head.requested);
      const tailUse = tail.kind === "legacy" ? tail.overlapSeconds : earlierShare(tail.align, tail.requested);
      if (!(headUse + tailUse > length + EPSILON)) continue;
      if (head.kind === "legacy" && tail.kind === "legacy") continue;
      if (head.kind === "legacy") tailLimit[index] = Math.max(0, length - headUse);
      else if (tail.kind === "legacy") headLimit[index] = Math.max(0, length - tailUse);
      else {
        headLimit[index] = Math.max(length / 2, length - tailUse);
        tailLimit[index] = Math.max(length / 2, length - headUse);
      }
    }
    const minimumSeconds = 1 / fps;
    const plans = [];
    for (const boundary of boundaries) {
      if (!boundary) continue;
      const earlier = clips[boundary.earlier];
      const later = clips[boundary.later];
      if (boundary.kind === "legacy") {
        plans.push({
          earlierId: earlier.id,
          laterId: later.id,
          cutSeconds: boundary.cutSeconds,
          legacyOverlap: true,
          align: "center",
          declaredSeconds: boundary.declaredSeconds,
          effectiveSeconds: boundary.windowSeconds,
          startOffsetSeconds: 0,
          endOffsetSeconds: boundary.windowSeconds,
          state: "ok",
          reasons: [],
          freezeIncomingSeconds: 0,
          freezeOutgoingSeconds: 0
        });
        continue;
      }
      const reasons = new Set(boundary.reasons);
      let effective = boundary.requested;
      if (boundary.blockedByLegacy) {
        effective = 0;
        reasons.add("neighbor");
      } else {
        const limited = lengthWithin(boundary.align, tailLimit[boundary.earlier], headLimit[boundary.later]);
        if (limited < effective - EPSILON) {
          effective = Math.max(0, limited);
          reasons.add("neighbor");
        }
      }
      if (effective > 0 && (effective < minimumSeconds - EPSILON || cutOverlapFrames(
        { tlEnd: boundary.cutSeconds + laterShare(boundary.align, effective) },
        { tlStart: boundary.cutSeconds - earlierShare(boundary.align, effective) },
        fps
      ) < 1)) {
        effective = 0;
        reasons.add("too-short");
      }
      const state = effective <= 0 ? "none" : effective < boundary.declaredSeconds - EPSILON ? "shortened" : "ok";
      plans.push({
        earlierId: earlier.id,
        laterId: later.id,
        cutSeconds: boundary.cutSeconds,
        legacyOverlap: false,
        align: boundary.align,
        declaredSeconds: boundary.declaredSeconds,
        effectiveSeconds: effective,
        startOffsetSeconds: effective > 0 ? -earlierShare(boundary.align, effective) : 0,
        endOffsetSeconds: effective > 0 ? laterShare(boundary.align, effective) : 0,
        state,
        reasons: state === "ok" ? [] : [...reasons],
        ...freezeOf(boundary, effective)
      });
    }
    return plans;
  }
  function freezeOf(boundary, effective) {
    const over = (used, available) => {
      const excess = used - available;
      return excess > EPSILON ? excess : 0;
    };
    const before = effective > 0 ? earlierShare(boundary.align, effective) : 0;
    const after = effective > 0 ? laterShare(boundary.align, effective) : 0;
    const freezeIncomingSeconds = boundary.fillHead ? over(before, boundary.headRoomSeconds) : 0;
    if (!boundary.reportTail) return { freezeIncomingSeconds, freezeOutgoingSeconds: 0 };
    if (boundary.tailRoomSeconds === void 0) {
      return after > EPSILON ? { freezeIncomingSeconds, freezeOutgoingSeconds: after, freezeOutgoingUnknown: true } : { freezeIncomingSeconds, freezeOutgoingSeconds: 0 };
    }
    return { freezeIncomingSeconds, freezeOutgoingSeconds: over(after, boundary.tailRoomSeconds) };
  }
  function transitionPlanClipsFromCuts(cuts, options) {
    const usable = [];
    cuts.forEach((cut, index) => {
      if (typeof cut?.in === "number" && Number.isFinite(cut.in) && typeof cut?.out === "number" && Number.isFinite(cut.out) && cut.in < cut.out) {
        usable.push({ cut, index });
      }
    });
    const tracks = /* @__PURE__ */ new Map();
    for (const segment of computeCutTrackSegments(usable.map((entry) => entry.cut))) {
      const { cut, index } = usable[segment.index];
      const facts = options.resolve(cut, index);
      const speed = typeof cut.speed === "number" && cut.speed > 0 ? cut.speed : 1;
      const freezeSeconds = Number.isFinite(facts.freezeSeconds) && facts.freezeSeconds > 0 ? facts.freezeSeconds : 0;
      const list = tracks.get(segment.track) ?? [];
      const holdHeadSeconds = typeof facts.holdHeadSeconds === "number" && Number.isFinite(facts.holdHeadSeconds) && facts.holdHeadSeconds > 0 && list.length > 0 && list[list.length - 1].transitionOut !== void 0 ? facts.holdHeadSeconds : 0;
      const transition = cut.transitionOut;
      const clip = {
        id: String(index),
        // 前出しのある投影済みのクリップは、前出しの始まりから数える（前の境目の重なりが宣言の長さになる）。
        startSeconds: segment.at - holdHeadSeconds,
        lengthSeconds: segment.duration + freezeSeconds + holdHeadSeconds,
        headRoomSeconds: facts.stillImage ? Number.POSITIVE_INFINITY : Math.max(0, cut.in / speed),
        tailRoomSeconds: facts.stillImage ? Number.POSITIVE_INFINITY : typeof facts.materialDurationSeconds === "number" && Number.isFinite(facts.materialDurationSeconds) ? Math.max(0, (facts.materialDurationSeconds - cut.out) / speed) : void 0,
        ...transition && typeof transition.duration === "number" && Number.isFinite(transition.duration) && transition.duration > 0 ? { transitionOut: {
          declaredSeconds: transition.duration,
          align: readTransitionAlign(transition.align),
          fill: readTransitionFill(transition.fill) === "freeze"
        } } : {},
        ...facts.holdBlocked ?? freezeSeconds > 0 ? { holdBlocked: true } : {}
      };
      list.push(clip);
      tracks.set(segment.track, list);
    }
    return [...tracks.entries()].sort((left, right) => left[0] - right[0]).map(([track, clips]) => ({ track, clips }));
  }

  // src/timeline-map.ts
  function projectSpeechKeyIntervals(cuts, transcript, options = {}) {
    const normalizedCuts = cuts.map((cut) => ({
      ...cut,
      transitionOut: cut.transitionOut ?? cut.transition_out
    }));
    const hasExplicitSources = normalizedCuts.some((cut) => typeof cut.src === "string" && cut.src.length > 0);
    if (hasExplicitSources && !options.sourceId) return { intervals: [], droppedShortIntervals: 0 };
    const map = buildTimelineMap(normalizedCuts, { fps: options.fps });
    const projected = [];
    for (const segment of map.segments) {
      if (segment.kind !== "src" || typeof segment.in !== "number" || typeof segment.out !== "number") continue;
      if (hasExplicitSources && segment.src !== options.sourceId) continue;
      if (segment.cutIndex !== null && normalizedCuts[segment.cutIndex]?.audio === false) continue;
      const speed = typeof segment.speed === "number" && segment.speed > 0 ? segment.speed : 1;
      for (const entry of transcript) {
        if (!entry || !Number.isFinite(entry.start) || !Number.isFinite(entry.end) || entry.end <= entry.start) continue;
        const sourceStart = Math.max(segment.in, entry.start);
        const sourceEnd = Math.min(segment.out, entry.end);
        if (!(sourceEnd > sourceStart)) continue;
        projected.push({
          startSec: segment.outStart + (sourceStart - segment.in) / speed,
          endSec: segment.outStart + (sourceEnd - segment.in) / speed
        });
      }
    }
    projected.sort((left, right) => left.startSec - right.startSec || left.endSec - right.endSec);
    const merged = [];
    for (const interval of projected) {
      const last = merged[merged.length - 1];
      if (last && interval.startSec - last.endSec < 0.35) last.endSec = Math.max(last.endSec, interval.endSec);
      else merged.push({ ...interval });
    }
    const intervals = merged.filter((interval) => interval.endSec - interval.startSec >= 0.15);
    return { intervals, droppedShortIntervals: merged.length - intervals.length };
  }
  function transitionProgressAt(window, outputT) {
    if (!(window.duration > 0)) return 0;
    return Math.max(0, Math.min(1, (outputT - window.start) / window.duration));
  }
  function buildTimelineMap(cuts, options) {
    const usable = [];
    cuts.forEach((cut, index) => {
      if (typeof cut?.in === "number" && Number.isFinite(cut.in) && typeof cut?.out === "number" && Number.isFinite(cut.out) && cut.in < cut.out) {
        usable.push({ cut, index });
      }
    });
    const usableCuts = usable.map((entry) => entry.cut);
    const trackSegments = computeCutTrackSegments(usableCuts);
    const trackZ = options?.trackZ ?? ((track) => -track);
    const resolved = trackSegments.map((segment) => ({
      start: segment.at,
      end: segment.end,
      baseStart: segment.at,
      baseEnd: segment.end,
      track: segment.track,
      cut: usableCuts[segment.index],
      cutIndex: usable[segment.index].index
    }));
    const fps = options?.fps ?? DEFAULT_CUT_ADJACENCY_FPS;
    const plannedWindows = /* @__PURE__ */ new Map();
    const suppressedWindows = /* @__PURE__ */ new Set();
    const planTracks = transitionPlanClipsFromCuts(usableCuts, {
      fps,
      resolve: (cut) => ({
        stillImage: false,
        freezeSeconds: 0,
        holdHeadSeconds: cut.transitionHold?.headSeconds,
        // 表示の長さは変えずに、既存のフリーズがあるクリップ（頭を止め絵にできない）だけ知らせる。
        holdBlocked: typeof cut.freeze === "object" && cut.freeze !== null
      })
    });
    for (const track of planTracks) {
      const clips = track.clips.map((clip) => {
        const originalIndex = usable[Number(clip.id)].index;
        const handleRoom = options?.handleRoom?.(originalIndex);
        return {
          ...clip,
          headRoomSeconds: handleRoom?.headSeconds ?? clip.headRoomSeconds,
          tailRoomSeconds: handleRoom?.tailSeconds ?? Number.POSITIVE_INFINITY
        };
      });
      for (const plan of planTrackTransitions(clips, { fps })) {
        if (plan.legacyOverlap) continue;
        if (plan.state === "none") {
          const originalIndex = usable[Number(plan.earlierId)].index;
          suppressedWindows.add(originalIndex);
          const outgoing2 = resolved.find((entry) => entry.cutIndex === originalIndex);
          if (outgoing2) outgoing2.cut = { ...outgoing2.cut, transitionOut: void 0 };
          continue;
        }
        const outgoing = resolved.find((entry) => entry.cutIndex === usable[Number(plan.earlierId)].index);
        const incoming = resolved.find((entry) => entry.cutIndex === usable[Number(plan.laterId)].index);
        if (!outgoing || !incoming || !outgoing.cut.transitionOut) continue;
        const incomingSpeed = typeof incoming.cut.speed === "number" && incoming.cut.speed > 0 ? incoming.cut.speed : 1;
        outgoing.end = plan.cutSeconds + plan.endOffsetSeconds;
        outgoing.cut = {
          ...outgoing.cut,
          transitionOut: { ...outgoing.cut.transitionOut, duration: plan.effectiveSeconds }
        };
        const hold = plan.freezeIncomingSeconds > 0 ? plan.freezeIncomingSeconds : 0;
        const early = -plan.startOffsetSeconds - hold;
        incoming.start = plan.cutSeconds - early;
        incoming.cut = {
          ...incoming.cut,
          in: Math.max(0, incoming.cut.in - early * incomingSpeed)
        };
        plannedWindows.set(outgoing.cutIndex, plan);
      }
    }
    const segmentSlice = (entry, start, end, transitionOut = null) => {
      const cut = entry.cut;
      const speed = typeof cut.speed === "number" && cut.speed > 0 ? cut.speed : 1;
      return {
        kind: "src",
        outStart: start,
        outEnd: end,
        cutIndex: entry.cutIndex,
        ...cut.src !== void 0 ? { src: cut.src } : {},
        in: cut.in + (start - entry.start) * speed,
        out: cut.in + (end - entry.start) * speed,
        speed,
        track: entry.track,
        transitionOut
      };
    };
    const transitionWindows = [];
    for (let outgoingIndex = 0; outgoingIndex < resolved.length; outgoingIndex++) {
      const outgoing = resolved[outgoingIndex];
      if (suppressedWindows.has(outgoing.cutIndex)) continue;
      const transition = outgoing.cut.transitionOut;
      if (!transition || !(typeof transition.duration === "number" && Number.isFinite(transition.duration) && transition.duration > 0)) continue;
      const incoming = resolved.slice(outgoingIndex + 1).find((candidate) => candidate.track === outgoing.track);
      if (!incoming) continue;
      const plannedHold = plannedWindows.get(outgoing.cutIndex)?.freezeIncomingSeconds ?? 0;
      const declaredHold = incoming.cut.transitionHold?.headSeconds;
      const hold = typeof declaredHold === "number" && Number.isFinite(declaredHold) && declaredHold > 0 ? declaredHold : plannedHold;
      const start = incoming.start - hold;
      const actualOverlap = outgoing.end - start;
      if (!(actualOverlap > 1e-6) || actualOverlap - transition.duration > 1e-6) continue;
      const end = Math.min(outgoing.end, incoming.end, start + transition.duration);
      if (!(end - start > 1e-6)) continue;
      transitionWindows.push({
        start,
        end,
        duration: end - start,
        type: transition.type,
        outgoing: segmentSlice(outgoing, start, end, transition),
        incoming: {
          ...segmentSlice(incoming, start, end),
          ...hold > 0 ? {
            holdHeadSeconds: hold,
            in: incoming.cut.in,
            out: incoming.cut.in + Math.max(0, end - incoming.start) * (typeof incoming.cut.speed === "number" && incoming.cut.speed > 0 ? incoming.cut.speed : 1)
          } : {}
        },
        ...plannedWindows.has(outgoing.cutIndex) ? {
          cutSeconds: plannedWindows.get(outgoing.cutIndex).cutSeconds,
          effectiveSeconds: plannedWindows.get(outgoing.cutIndex).effectiveSeconds,
          state: plannedWindows.get(outgoing.cutIndex).state,
          reasons: plannedWindows.get(outgoing.cutIndex).reasons,
          ...plannedHold > 0 ? { freezeIncomingSeconds: plannedHold } : {}
        } : {}
      });
    }
    const outputDuration = resolved.reduce((max, segment) => Math.max(max, segment.end), 0);
    const boundarySet = /* @__PURE__ */ new Set([0, outputDuration]);
    for (const segment of resolved) {
      boundarySet.add(segment.start);
      boundarySet.add(segment.end);
    }
    const boundaries = [...boundarySet].sort((left, right) => left - right);
    const runs = [];
    for (let index = 0; index < boundaries.length - 1; index++) {
      const start = boundaries[index];
      const end = boundaries[index + 1];
      if (end - start <= 1e-6) {
        continue;
      }
      const midpoint = (start + end) / 2;
      let winner = null;
      for (const segment of resolved) {
        if (segment.start <= midpoint && segment.end > midpoint && (!winner || trackZ(segment.track) > trackZ(winner.track))) {
          winner = segment;
        }
      }
      const last = runs[runs.length - 1];
      const sameWinner = last && (last.winner === null && winner === null || last.winner !== null && winner !== null && last.winner.cutIndex === winner.cutIndex);
      if (sameWinner && Math.abs(last.end - start) <= 1e-6) {
        last.end = end;
      } else {
        runs.push({ start, end, winner });
      }
    }
    const segments = runs.map((run) => {
      if (!run.winner) {
        return { kind: "gap", outStart: run.start, outEnd: run.end, cutIndex: null };
      }
      return segmentSlice(
        run.winner,
        run.start,
        run.end,
        run.winner.cut.transitionOut ?? null
      );
    });
    const transitionPlates = transitionWindows.flatMap(
      (window) => window.type === "fade-black" || window.type === "fade-white" ? [{
        start: window.start,
        end: window.end,
        mid: (window.start + window.end) / 2,
        color: window.type === "fade-white" ? "#fff" : "#000",
        type: window.type
      }] : []
    );
    return {
      segments,
      totalDuration: outputDuration,
      transitionPlates,
      transitionWindows,
      usesGapsOrTracks: true
    };
  }
  function outputToSource(segments, outputT) {
    if (segments.length === 0) {
      return { segment: null, sourceT: null };
    }
    for (let index = 0; index < segments.length; index++) {
      const segment = segments[index];
      if (outputT <= segment.outEnd || index === segments.length - 1) {
        if (segment.kind !== "src") {
          return { segment, sourceT: null };
        }
        const speed = typeof segment.speed === "number" && segment.speed > 0 ? segment.speed : 1;
        const clamped = Math.max(segment.outStart, Math.min(outputT, segment.outEnd));
        return { segment, sourceT: (segment.in ?? 0) + (clamped - segment.outStart) * speed };
      }
    }
    return { segment: null, sourceT: null };
  }
  function sourceToOutput(segments, sourceT) {
    const sources = segments.filter((segment) => segment.kind === "src" && typeof segment.in === "number" && typeof segment.out === "number");
    if (sources.length === 0 || !Number.isFinite(sourceT)) {
      return null;
    }
    for (const segment of sources) {
      const start = segment.in;
      const end = segment.out;
      if (start <= sourceT && sourceT < end) {
        const speed = typeof segment.speed === "number" && segment.speed > 0 ? segment.speed : 1;
        return segment.outStart + (sourceT - start) / speed;
      }
    }
    const next = sources.find((segment) => segment.in > sourceT);
    return next?.outStart ?? sources[sources.length - 1].outEnd;
  }

  // src/caption-window.ts
  function baseCaptionWindowSeconds(caption) {
    const start = typeof caption.start === "number" && Number.isFinite(caption.start) ? caption.start : 0;
    const duration = typeof caption.duration === "number" && Number.isFinite(caption.duration) ? caption.duration : 0;
    const end = typeof caption.end === "number" && Number.isFinite(caption.end) ? caption.end : start + duration;
    return { start, end };
  }
  function captionSpeechWindow(caption) {
    if (caption.display_timing !== "speech-tight" || !Array.isArray(caption.words) || caption.words.length === 0) {
      return null;
    }
    const words = caption.words.flatMap((value) => {
      if (!value || typeof value !== "object") return [];
      const word = value;
      return typeof word.start === "number" && Number.isFinite(word.start) && typeof word.end === "number" && Number.isFinite(word.end) && word.end >= word.start ? [{ start: word.start, end: word.end }] : [];
    });
    if (words.length === 0) return null;
    const base = baseCaptionWindowSeconds(caption);
    const tightStart = Math.max(base.start, Math.min(...words.map((word) => word.start)));
    const tightEnd = Math.min(base.end, Math.max(...words.map((word) => word.end)));
    if (tightEnd - tightStart <= 0 || tightStart <= base.start && tightEnd >= base.end) return null;
    return { start: tightStart, end: tightEnd };
  }
  function captionWindowSeconds(caption) {
    return captionSpeechWindow(caption) ?? baseCaptionWindowSeconds(caption);
  }
  function captionFragmentWindows(caption) {
    const sourceText = caption.display_text ?? caption.text;
    const text = typeof sourceText === "string" ? sourceText : null;
    const fragments = caption.display_fragments;
    if (text === null || text.length === 0 || !Array.isArray(fragments) || fragments.length < 2 || fragments.some((fragment) => typeof fragment !== "string") || fragments.some((fragment) => fragment.trim().length === 0) || fragments.join("") !== text) {
      return null;
    }
    const window = captionWindowSeconds(caption);
    const words = Array.isArray(caption.words) ? caption.words : null;
    const validWords = words?.every((word) => isCaptionFragmentWord(word)) === true ? words : null;
    const wordText = validWords?.map((word) => word.text).join("");
    const fragmentEnds = [];
    fragments.reduce((offset, fragment) => {
      fragmentEnds.push(offset + fragment.length);
      return offset + fragment.length;
    }, 0);
    let wordLength = 0;
    const wordEnds = validWords ? validWords.map((word) => wordLength += word.text.length) : [];
    const useWords = validWords !== null && wordText === text && fragmentEnds.slice(0, -1).every((end) => wordEnds.includes(end));
    let characterStart = 0;
    return fragments.map((fragment, index) => {
      const characterEnd = characterStart + fragment.length;
      let start;
      let end;
      if (useWords) {
        const firstWord = characterStart === 0 ? 0 : wordEnds.indexOf(characterStart) + 1;
        const lastWord = wordEnds.indexOf(characterEnd);
        start = clamp(validWords[firstWord].start, window.start, window.end);
        end = clamp(validWords[lastWord].end, window.start, window.end);
      } else {
        const duration = window.end - window.start;
        start = window.start + duration * (characterStart / text.length);
        end = window.start + duration * (characterEnd / text.length);
      }
      characterStart = characterEnd;
      return { text: fragment.trim(), start, end, index: index + 1, count: fragments.length };
    });
  }
  function expandCaptionDisplayFragments(captions) {
    return captions.flatMap((caption) => {
      const windows = captionFragmentWindows(caption);
      if (windows === null) {
        const speechWindow = captionSpeechWindow(caption);
        return speechWindow === null ? [caption] : [{ ...caption, ...speechWindow }];
      }
      let characterStart = 0;
      return windows.map((window) => {
        const fragment = caption.display_fragments[window.index - 1];
        const characterEnd = characterStart + fragment.length;
        const visibleStart = characterStart + fragment.length - fragment.trimStart().length;
        const visibleEnd = characterEnd - (fragment.length - fragment.trimEnd().length);
        const expanded = {
          ...caption,
          text: window.text,
          start: window.start,
          end: window.end,
          fragmentIndex: window.index,
          fragmentCount: window.count,
          fragmentKey: `${String(caption.id)}#f${window.index}`
        };
        if (Object.prototype.hasOwnProperty.call(caption, "display_text")) expanded.display_text = window.text;
        if (Array.isArray(caption.runs)) {
          const sourceText = String(caption.display_text ?? caption.text ?? "");
          expanded.runSourceText = sourceText;
          expanded.runTextStart = visibleStart;
          expanded.runTextEnd = visibleEnd;
        }
        if (Array.isArray(caption.words)) {
          let offset = 0;
          expanded.words = caption.words.flatMap((word) => {
            if (!isCaptionFragmentWord(word)) return [];
            const wordStart = offset;
            const wordEnd = offset + word.text.length;
            offset = wordEnd;
            if (wordStart < characterStart || wordEnd > characterEnd) return [];
            const start = Math.max(0, visibleStart - wordStart);
            const end = Math.min(word.text.length, visibleEnd - wordStart);
            if (word.text.length > 0 && start >= end) return [];
            return [{
              ...word,
              ...start > 0 || end < word.text.length ? { text: word.text.slice(start, end) } : {},
              start: clamp(word.start, window.start, window.end),
              end: clamp(word.end, window.start, window.end)
            }];
          });
        }
        delete expanded.display_fragments;
        characterStart = characterEnd;
        return expanded;
      });
    });
  }
  function isCaptionFragmentWord(value) {
    if (!value || typeof value !== "object") return false;
    const word = value;
    return typeof word.text === "string" && typeof word.start === "number" && Number.isFinite(word.start) && typeof word.end === "number" && Number.isFinite(word.end) && word.end >= word.start;
  }
  function clamp(value, minimum, maximum) {
    return Math.min(maximum, Math.max(minimum, value));
  }
  function findActiveCaption(captions, sourceSeconds) {
    return captions.find((caption) => {
      const window = captionWindowSeconds(caption);
      return window.start <= sourceSeconds && sourceSeconds < window.end;
    });
  }
  function findActiveCaptions(captions, seconds) {
    return captions.filter((caption) => {
      const window = captionWindowSeconds(caption);
      return window.start <= seconds && seconds < window.end;
    });
  }

  // src/caption-style-preset.ts
  var NESTED_STYLE_FIELDS = [
    "stroke",
    "background",
    "shadow",
    "glow",
    "position",
    "animation"
  ];
  function mergePresetTextStyle(presetStyle, recordStyle) {
    const override = isRecord(recordStyle) ? recordStyle : {};
    const merged = {
      ...presetStyle,
      ...override
    };
    for (const field of NESTED_STYLE_FIELDS) {
      const base = isRecord(presetStyle[field]) ? presetStyle[field] : void 0;
      const nestedOverride = isRecord(override[field]) ? override[field] : void 0;
      if (base || nestedOverride) {
        const nested = { ...base, ...nestedOverride };
        if (Object.keys(nested).length > 0) merged[field] = nested;
        else delete merged[field];
      }
    }
    return merged;
  }
  function resolveCaptionStylePreset(record2, catalog) {
    const presetId = record2.style_preset;
    if (typeof presetId !== "string") return { record: record2, resolved: false };
    const preset = catalog instanceof Map ? catalog.get(presetId) : Object.prototype.hasOwnProperty.call(catalog, presetId) ? catalog[presetId] : void 0;
    if (!preset) return { record: record2, resolved: false };
    return {
      record: {
        ...record2,
        text_style: mergePresetTextStyle(preset.style, record2.text_style)
      },
      resolved: true
    };
  }
  function applyCaptionStylePresets(root, catalog) {
    const values = Array.isArray(root) ? root : isRecord(root) && Array.isArray(root.captions) ? root.captions : null;
    if (!values) return { root, unresolved: [] };
    let sawPreset = false;
    let changed = false;
    const unresolved = /* @__PURE__ */ new Set();
    const captions = values.map((value) => {
      if (!isRecord(value) || !Object.prototype.hasOwnProperty.call(value, "style_preset")) {
        return value;
      }
      sawPreset = true;
      const result = resolveCaptionStylePreset(value, catalog);
      if (result.resolved) changed = true;
      else if (typeof value.style_preset === "string") unresolved.add(value.style_preset);
      return result.record;
    });
    if (!sawPreset || !changed) {
      return { root, unresolved: [...unresolved] };
    }
    return {
      root: Array.isArray(root) ? captions : { ...root, captions },
      unresolved: [...unresolved]
    };
  }
  function isRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  // src/generated/textstyle-catalog.ts
  var TEXTSTYLE_CATALOG = {
    "cinema-blue": {
      "id": "cinema-blue",
      "name": "\u6620\u753B \u9752\u3044\u4F59\u97FB",
      "category": "title",
      "style": {
        "size_px": 75,
        "weight": 300,
        "color": "#77b9ee",
        "letter_spacing_em": 0.3,
        "shadow": {
          "color": "#052747",
          "opacity": 0.78,
          "blur_px": 10,
          "distance_px": 3,
          "angle_deg": 90
        }
      },
      "i18n": {
        "en": {
          "name": "Cinema Blue",
          "category": "title",
          "sample_text": "The Journey Begins"
        }
      }
    },
    "cinema-gold": {
      "id": "cinema-gold",
      "name": "\u6620\u753B \u91D1\u306E\u898B\u51FA\u3057",
      "category": "title",
      "style": {
        "size_px": 84,
        "weight": 300,
        "color": "#e7c888",
        "letter_spacing_em": 0.22,
        "shadow": {
          "color": "#100e17",
          "opacity": 0.7,
          "blur_px": 10,
          "distance_px": 3,
          "angle_deg": 90
        }
      },
      "i18n": {
        "en": {
          "name": "Cinema Gold",
          "category": "title",
          "sample_text": "The End"
        }
      }
    },
    "cinema-white": {
      "id": "cinema-white",
      "name": "\u6620\u753B \u767D\u3044\u4F59\u767D",
      "category": "title",
      "style": {
        "size_px": 68,
        "weight": 300,
        "color": "#f7f4ef",
        "letter_spacing_em": 0.27,
        "shadow": {
          "color": "#000000",
          "opacity": 0.55,
          "blur_px": 7,
          "distance_px": 2,
          "angle_deg": 90
        }
      },
      "i18n": {
        "en": {
          "name": "Cinema White",
          "category": "title",
          "sample_text": "A Quiet Moment"
        }
      }
    },
    "discount-text": {
      "id": "discount-text",
      "name": "\u5272\u5F15\u30D0\u30C3\u30B8\u30C6\u30AD\u30B9\u30C8",
      "category": "price",
      "style": {
        "size_px": 72,
        "weight": 400,
        "color": "#FF2D55",
        "letter_spacing_em": 0.04,
        "stroke": {
          "color": "#ffffff",
          "width_px": 3
        }
      },
      "i18n": {
        "en": {
          "name": "Discount Badge Text",
          "category": "price",
          "sample_text": "30% OFF"
        }
      }
    },
    "emphasis-red": {
      "id": "emphasis-red",
      "name": "\u5F37\u8ABF",
      "category": "emphasis",
      "style": {
        "size_px": 92,
        "weight": 700,
        "color": "#ff1744",
        "stroke": {
          "color": "#ffffff",
          "width_px": 6
        },
        "animation": {
          "in": {
            "id": "pop"
          }
        }
      },
      "i18n": {
        "en": {
          "name": "Emphasis",
          "category": "emphasis",
          "sample_text": "This Matters!"
        }
      }
    },
    "glitch": {
      "id": "glitch",
      "name": "\u30B0\u30EA\u30C3\u30C1\u98A8",
      "category": "decorative",
      "style": {
        "size_px": 116,
        "weight": 700,
        "color": "#f5f5f5",
        "letter_spacing_em": 0.06,
        "text_transform": "uppercase",
        "shadow": {
          "color": "#ff0066",
          "opacity": 0.9,
          "blur_px": 0,
          "distance_px": 8,
          "angle_deg": 0
        },
        "animation": {
          "in": {
            "id": "glitch"
          }
        }
      },
      "i18n": {
        "en": {
          "name": "Glitch",
          "category": "decorative",
          "sample_text": "GLITCH"
        }
      }
    },
    "narration-caption": {
      "id": "narration-caption",
      "name": "\u30CA\u30EC\u30FC\u30B7\u30E7\u30F3\u5B57\u5E55",
      "category": "subtitle",
      "style": {
        "font_family": "'Noto Serif JP', serif",
        "size_px": 28,
        "weight": 400,
        "letter_spacing_em": 0.06,
        "shadow": {
          "color": "#000000",
          "opacity": 0.55,
          "blur_px": 6,
          "distance_px": 1,
          "angle_deg": 90
        }
      },
      "i18n": {
        "en": {
          "name": "Narration Caption",
          "category": "subtitle",
          "sample_text": "This city has stories yet to be told."
        }
      }
    },
    "neon": {
      "id": "neon",
      "name": "\u30CD\u30AA\u30F3",
      "category": "decorative",
      "style": {
        "size_px": 120,
        "weight": 700,
        "color": "#aefcff",
        "letter_spacing_em": 0.12,
        "text_transform": "uppercase",
        "shadow": {
          "color": "#00e5ff",
          "opacity": 0.9,
          "blur_px": 24,
          "distance_px": 0,
          "angle_deg": 90
        },
        "glow": {
          "color": "#00e5ff",
          "density": 80,
          "spread": 60
        },
        "animation": {
          "in": {
            "id": "soft-fade"
          },
          "loop": {
            "id": "neon-flicker"
          },
          "out": {
            "id": "soft-fade"
          }
        }
      },
      "i18n": {
        "en": {
          "name": "Neon",
          "category": "decorative",
          "sample_text": "NEON"
        }
      }
    },
    "neon-amber": {
      "id": "neon-amber",
      "name": "\u30CD\u30AA\u30F3 \u7425\u73C0",
      "category": "decorative",
      "style": {
        "size_px": 104,
        "weight": 700,
        "color": "#fff1cb",
        "letter_spacing_em": 0.14,
        "shadow": {
          "color": "#ff8c16",
          "opacity": 0.9,
          "blur_px": 24,
          "distance_px": 0,
          "angle_deg": 90
        },
        "glow": {
          "color": "#ff8c16",
          "density": 70,
          "spread": 50
        },
        "text_transform": "uppercase"
      },
      "i18n": {
        "en": {
          "name": "Amber Neon",
          "category": "decorative",
          "sample_text": "OPEN"
        }
      }
    },
    "neon-lime": {
      "id": "neon-lime",
      "name": "\u30CD\u30AA\u30F3 \u9EC4\u7DD1",
      "category": "decorative",
      "style": {
        "size_px": 100,
        "weight": 800,
        "color": "#eaffb4",
        "letter_spacing_em": 0.09,
        "shadow": {
          "color": "#83ee26",
          "opacity": 0.9,
          "blur_px": 18,
          "distance_px": 0,
          "angle_deg": 90
        },
        "glow": {
          "color": "#83ee26",
          "density": 72,
          "spread": 42
        },
        "text_transform": "uppercase"
      },
      "i18n": {
        "en": {
          "name": "Lime Neon",
          "category": "decorative",
          "sample_text": "ON AIR"
        }
      }
    },
    "neon-rose": {
      "id": "neon-rose",
      "name": "\u30CD\u30AA\u30F3 \u6843\u8272",
      "category": "decorative",
      "style": {
        "size_px": 106,
        "weight": 700,
        "color": "#ffe1f2",
        "letter_spacing_em": 0.1,
        "shadow": {
          "color": "#ff2aa0",
          "opacity": 0.95,
          "blur_px": 20,
          "distance_px": 0,
          "angle_deg": 90
        },
        "glow": {
          "color": "#ff2aa0",
          "density": 78,
          "spread": 45
        },
        "text_transform": "uppercase"
      },
      "i18n": {
        "en": {
          "name": "Rose Neon",
          "category": "decorative",
          "sample_text": "NIGHT LIFE"
        }
      }
    },
    "neon-violet": {
      "id": "neon-violet",
      "name": "\u30CD\u30AA\u30F3 \u7D2B",
      "category": "decorative",
      "style": {
        "size_px": 104,
        "weight": 700,
        "color": "#eee4ff",
        "letter_spacing_em": 0.13,
        "shadow": {
          "color": "#8838ff",
          "opacity": 0.9,
          "blur_px": 26,
          "distance_px": 0,
          "angle_deg": 90
        },
        "glow": {
          "color": "#8838ff",
          "density": 75,
          "spread": 54
        },
        "text_transform": "uppercase"
      },
      "i18n": {
        "en": {
          "name": "Violet Neon",
          "category": "decorative",
          "sample_text": "DREAM"
        }
      }
    },
    "news-navy-bar": {
      "id": "news-navy-bar",
      "name": "\u30CB\u30E5\u30FC\u30B9 \u7D3A\u306E\u89E3\u8AAC\u5E2F",
      "category": "subtitle",
      "style": {
        "size_px": 58,
        "weight": 800,
        "color": "#54e6ff",
        "background": {
          "color": "#193756",
          "opacity": 0.96,
          "padding_px": 17,
          "radius_px": 2
        }
      },
      "i18n": {
        "en": {
          "name": "Navy News Bar",
          "category": "subtitle",
          "sample_text": "The Key Points"
        }
      }
    },
    "news-red-bar": {
      "id": "news-red-bar",
      "name": "\u30CB\u30E5\u30FC\u30B9 \u6DE1\u8D64\u306E\u901F\u5831\u5E2F",
      "category": "subtitle",
      "style": {
        "size_px": 60,
        "weight": 800,
        "color": "#24242b",
        "background": {
          "color": "#ffd6d2",
          "opacity": 1,
          "padding_px": 22,
          "radius_px": 16
        },
        "shadow": {
          "color": "#842727",
          "opacity": 0.35,
          "blur_px": 6,
          "distance_px": 2,
          "angle_deg": 90
        }
      },
      "i18n": {
        "en": {
          "name": "Red News Bar",
          "category": "subtitle",
          "sample_text": "Breaking News Update"
        }
      }
    },
    "news-yellow-label": {
      "id": "news-yellow-label",
      "name": "\u89E3\u8AAC \u9EC4\u8272\u30E9\u30D9\u30EB",
      "category": "emphasis",
      "style": {
        "size_px": 58,
        "weight": 800,
        "color": "#202020",
        "background": {
          "color": "#ffd948",
          "opacity": 0.98,
          "padding_px": 16,
          "radius_px": 3
        }
      },
      "i18n": {
        "en": {
          "name": "Yellow Explainer Label",
          "category": "emphasis",
          "sample_text": "Here Is the Takeaway"
        }
      }
    },
    "plate-coral": {
      "id": "plate-coral",
      "name": "\u5EA7\u5E03\u56E3 \u73CA\u745A\u8272",
      "category": "emphasis",
      "style": {
        "size_px": 62,
        "weight": 700,
        "color": "#211a1d",
        "background": {
          "color": "#ff7969",
          "opacity": 0.96,
          "padding_px": 22,
          "radius_px": 22
        }
      },
      "i18n": {
        "en": {
          "name": "Coral Plate",
          "category": "emphasis",
          "sample_text": "Key Point"
        }
      }
    },
    "plate-cream": {
      "id": "plate-cream",
      "name": "\u5EA7\u5E03\u56E3 \u751F\u6210\u308A",
      "category": "title",
      "style": {
        "size_px": 72,
        "weight": 500,
        "color": "#342c25",
        "background": {
          "color": "#fff0d3",
          "opacity": 0.96,
          "padding_px": 25,
          "radius_px": 10
        },
        "letter_spacing_em": 0.09
      },
      "i18n": {
        "en": {
          "name": "Cream Plate",
          "category": "title",
          "sample_text": "Today\u2019s Recap"
        }
      }
    },
    "plate-indigo": {
      "id": "plate-indigo",
      "name": "\u5EA7\u5E03\u56E3 \u85CD\u7D2B\u89D2\u4E38",
      "category": "subtitle",
      "style": {
        "size_px": 64,
        "weight": 700,
        "color": "#fff7df",
        "background": {
          "color": "#3c238b",
          "opacity": 0.97,
          "padding_px": 24,
          "radius_px": 24
        }
      },
      "i18n": {
        "en": {
          "name": "Rounded Indigo Plate",
          "category": "subtitle",
          "sample_text": "Important Announcement"
        }
      }
    },
    "subtitle-commentary": {
      "id": "subtitle-commentary",
      "name": "\u5B9F\u6CC1\u30C6\u30ED\u30C3\u30D7",
      "category": "subtitle",
      "style": {
        "size_px": 60,
        "weight": 700,
        "color": "#00e676",
        "stroke": {
          "color": "#000000",
          "width_px": 7
        },
        "animation": {
          "in": {
            "id": "caption-rise"
          }
        }
      },
      "i18n": {
        "en": {
          "name": "Live Commentary",
          "category": "subtitle",
          "sample_text": "Full Speed Ahead!"
        }
      }
    },
    "subtitle-interview": {
      "id": "subtitle-interview",
      "name": "\u30A4\u30F3\u30BF\u30D3\u30E5\u30FC\u5B57\u5E55",
      "category": "subtitle",
      "style": {
        "size_px": 56,
        "weight": 700,
        "color": "#fffde7",
        "stroke": {
          "color": "#33691e",
          "width_px": 6
        },
        "shadow": {
          "color": "#000000",
          "opacity": 0.5,
          "blur_px": 6,
          "distance_px": 4,
          "angle_deg": 90
        }
      },
      "i18n": {
        "en": {
          "name": "Interview Caption",
          "category": "subtitle",
          "sample_text": "\u201CThat Is What I Thought.\u201D"
        }
      }
    },
    "subtitle-news": {
      "id": "subtitle-news",
      "name": "\u30CB\u30E5\u30FC\u30B9\u98A8",
      "category": "subtitle",
      "style": {
        "size_px": 56,
        "weight": 700,
        "color": "#ffffff",
        "background": {
          "color": "#c62828",
          "opacity": 1,
          "padding_px": 16,
          "radius_px": 0
        }
      },
      "i18n": {
        "en": {
          "name": "News",
          "category": "subtitle",
          "sample_text": "Breaking News"
        }
      }
    },
    "subtitle-soft-band": {
      "id": "subtitle-soft-band",
      "name": "\u5B57\u5E55 \u534A\u900F\u660E\u306E\u5E2F",
      "category": "subtitle",
      "style": {
        "size_px": 52,
        "weight": 500,
        "color": "#ffffff",
        "background": {
          "color": "#111c2a",
          "opacity": 0.7,
          "padding_px": 14,
          "radius_px": 4
        }
      },
      "i18n": {
        "en": {
          "name": "Caption on Soft Band",
          "category": "subtitle",
          "sample_text": "Let Us Take It Slowly"
        }
      }
    },
    "subtitle-standard": {
      "id": "subtitle-standard",
      "name": "\u6A19\u6E96\u5B57\u5E55",
      "category": "subtitle",
      "style": {
        "size_px": 56,
        "weight": 700,
        "color": "#ffffff",
        "stroke": {
          "color": "#000000",
          "width_px": 4
        }
      },
      "i18n": {
        "en": {
          "name": "Standard Caption",
          "category": "subtitle",
          "sample_text": "Clear, Standard Captions"
        }
      }
    },
    "subtitle-variety": {
      "id": "subtitle-variety",
      "name": "\u30D0\u30E9\u30A8\u30C6\u30A3",
      "category": "subtitle",
      "style": {
        "size_px": 80,
        "weight": 700,
        "color": "#fff200",
        "stroke": {
          "color": "#1a1a1a",
          "width_px": 9
        },
        "shadow": {
          "color": "#000000",
          "opacity": 0.6,
          "blur_px": 6,
          "distance_px": 6,
          "angle_deg": 90
        }
      },
      "i18n": {
        "en": {
          "name": "Variety",
          "category": "subtitle",
          "sample_text": "This Is Amazing!"
        }
      }
    },
    "subtitle-white-bold": {
      "id": "subtitle-white-bold",
      "name": "\u767D\u5B57\u5E55 \u592A\u7E01",
      "category": "subtitle",
      "style": {
        "size_px": 64,
        "weight": 800,
        "color": "#ffffff",
        "stroke": {
          "color": "#080808",
          "width_px": 8
        }
      },
      "i18n": {
        "en": {
          "name": "White Caption, Bold Outline",
          "category": "subtitle",
          "sample_text": "Loud and Clear"
        }
      }
    },
    "subtitle-white-hairline": {
      "id": "subtitle-white-hairline",
      "name": "\u767D\u5B57\u5E55 \u7D30\u7E01",
      "category": "subtitle",
      "style": {
        "size_px": 52,
        "weight": 500,
        "color": "#ffffff",
        "stroke": {
          "color": "#101820",
          "width_px": 2
        }
      },
      "i18n": {
        "en": {
          "name": "White Caption, Thin Outline",
          "category": "subtitle",
          "sample_text": "Listen Closely"
        }
      }
    },
    "subtitle-yellow-bold": {
      "id": "subtitle-yellow-bold",
      "name": "\u9EC4\u8272\u5B57\u5E55 \u592A\u7E01",
      "category": "subtitle",
      "style": {
        "size_px": 64,
        "weight": 800,
        "color": "#ffe500",
        "stroke": {
          "color": "#151515",
          "width_px": 7
        }
      },
      "i18n": {
        "en": {
          "name": "Yellow Caption, Bold Outline",
          "category": "subtitle",
          "sample_text": "Look Here!"
        }
      }
    },
    "title-impact": {
      "id": "title-impact",
      "name": "\u30A4\u30F3\u30D1\u30AF\u30C8",
      "category": "title",
      "style": {
        "size_px": 168,
        "weight": 700,
        "color": "#ffeb3b",
        "stroke": {
          "color": "#000000",
          "width_px": 10
        },
        "shadow": {
          "color": "#000000",
          "opacity": 0.7,
          "blur_px": 14,
          "distance_px": 8,
          "angle_deg": 90
        }
      },
      "i18n": {
        "en": {
          "name": "Impact Title",
          "category": "title",
          "sample_text": "A Shocking Discovery"
        }
      }
    },
    "variety-candy-pink": {
      "id": "variety-candy-pink",
      "name": "\u30D0\u30E9\u30A8\u30C6\u30A3 \u6843\u306E\u888B\u6587\u5B57",
      "category": "decorative",
      "style": {
        "size_px": 90,
        "weight": 800,
        "color": "#ff4ba8",
        "stroke": {
          "color": "#ffffff",
          "width_px": 9
        },
        "shadow": {
          "color": "#40142e",
          "opacity": 0.7,
          "blur_px": 8,
          "distance_px": 8,
          "angle_deg": 90
        },
        "letter_spacing_em": -0.02
      },
      "i18n": {
        "en": {
          "name": "Candy Pink Variety",
          "category": "decorative",
          "sample_text": "Great Success!"
        }
      }
    },
    "variety-lime-pop": {
      "id": "variety-lime-pop",
      "name": "\u30D0\u30E9\u30A8\u30C6\u30A3 \u9EC4\u7DD1\u30DD\u30C3\u30D7",
      "category": "decorative",
      "style": {
        "size_px": 84,
        "weight": 900,
        "color": "#bcf43a",
        "stroke": {
          "color": "#452372",
          "width_px": 6
        },
        "shadow": {
          "color": "#28103b",
          "opacity": 0.75,
          "blur_px": 2,
          "distance_px": 9,
          "angle_deg": 90
        },
        "letter_spacing_em": -0.04
      },
      "i18n": {
        "en": {
          "name": "Lime Pop Variety",
          "category": "decorative",
          "sample_text": "We Did It!"
        }
      }
    },
    "variety-orange-pop": {
      "id": "variety-orange-pop",
      "name": "\u30D0\u30E9\u30A8\u30C6\u30A3 \u30AA\u30EC\u30F3\u30B8\u5F71",
      "category": "decorative",
      "style": {
        "size_px": 86,
        "weight": 700,
        "color": "#ff9f1c",
        "stroke": {
          "color": "#ffffff",
          "width_px": 4
        },
        "shadow": {
          "color": "#a62416",
          "opacity": 0.85,
          "blur_px": 1,
          "distance_px": 11,
          "angle_deg": 90
        },
        "letter_spacing_em": -0.01
      },
      "i18n": {
        "en": {
          "name": "Orange Shadow Variety",
          "category": "decorative",
          "sample_text": "This Is the Best!"
        }
      }
    },
    "variety-soda-blue": {
      "id": "variety-soda-blue",
      "name": "\u30D0\u30E9\u30A8\u30C6\u30A3 \u6C34\u8272\u306E\u888B\u6587\u5B57",
      "category": "decorative",
      "style": {
        "size_px": 90,
        "weight": 800,
        "color": "#28d9fa",
        "stroke": {
          "color": "#123071",
          "width_px": 9
        },
        "shadow": {
          "color": "#000000",
          "opacity": 0.65,
          "blur_px": 9,
          "distance_px": 7,
          "angle_deg": 90
        },
        "letter_spacing_em": 0.03
      },
      "i18n": {
        "en": {
          "name": "Soda Blue Variety",
          "category": "decorative",
          "sample_text": "What a Surprise!"
        }
      }
    },
    "verdict-badge": {
      "id": "verdict-badge",
      "name": "\u5224\u5B9A\u30D0\u30C3\u30B8",
      "category": "emphasis",
      "style": {
        "size_px": 80,
        "weight": 400,
        "letter_spacing_em": -0.02,
        "stroke": {
          "color": "#E53935",
          "width_px": 4
        },
        "shadow": {
          "color": "#E53935",
          "opacity": 0.6,
          "blur_px": 16,
          "distance_px": 0,
          "angle_deg": 90
        }
      },
      "i18n": {
        "en": {
          "name": "Verdict Badge",
          "category": "emphasis",
          "sample_text": "Worth It!"
        }
      }
    },
    "vertical-impact-cyan": {
      "id": "vertical-impact-cyan",
      "name": "\u7E26\u52D5\u753B \u6C34\u8272\u306E\u5927\u898B\u51FA\u3057",
      "category": "title",
      "style": {
        "size_px": 125,
        "weight": 900,
        "color": "#30e9f0",
        "stroke": {
          "color": "#ffffff",
          "width_px": 11
        },
        "shadow": {
          "color": "#051226",
          "opacity": 0.8,
          "blur_px": 8,
          "distance_px": 8,
          "angle_deg": 90
        },
        "letter_spacing_em": -0.04
      },
      "i18n": {
        "en": {
          "name": "Vertical Cyan Headline",
          "category": "title",
          "sample_text": "Do Not Miss This"
        }
      }
    },
    "vertical-impact-red": {
      "id": "vertical-impact-red",
      "name": "\u7E26\u52D5\u753B \u8D64\u306E\u5927\u898B\u51FA\u3057",
      "category": "title",
      "style": {
        "size_px": 130,
        "weight": 900,
        "color": "#ff334e",
        "stroke": {
          "color": "#111827",
          "width_px": 10
        },
        "shadow": {
          "color": "#220909",
          "opacity": 0.85,
          "blur_px": 5,
          "distance_px": 10,
          "angle_deg": 90
        },
        "letter_spacing_em": -0.03
      },
      "i18n": {
        "en": {
          "name": "Vertical Red Headline",
          "category": "title",
          "sample_text": "An Unexpected Result!"
        }
      }
    },
    "vertical-impact-white": {
      "id": "vertical-impact-white",
      "name": "\u7E26\u52D5\u753B \u767D\u306E\u5927\u898B\u51FA\u3057",
      "category": "title",
      "style": {
        "size_px": 126,
        "weight": 900,
        "color": "#ffffff",
        "stroke": {
          "color": "#000000",
          "width_px": 12
        },
        "shadow": {
          "color": "#000000",
          "opacity": 0.8,
          "blur_px": 7,
          "distance_px": 7,
          "angle_deg": 90
        },
        "letter_spacing_em": -0.05
      },
      "i18n": {
        "en": {
          "name": "Vertical White Headline",
          "category": "title",
          "sample_text": "Did You Know?"
        }
      }
    }
  };

  // src/caption-timeline.ts
  function buildCaptionTimelineSegments(cuts, edit, options = {}) {
    const visual = buildTimelineMap(cuts, { ...options, fps: options.fps ?? edit?.output?.fps }).segments;
    if (!edit) return visual;
    const audio = [];
    const fps = options.fps ?? edit.output?.fps ?? 30;
    const syncGroups = edit.syncGroups ?? edit.sync_groups;
    const subtract = (parts, start, end) => parts.flatMap((part) => end <= part.start || start >= part.end ? [part] : [
      ...start > part.start ? [{ start: part.start, end: Math.min(start, part.end) }] : [],
      ...end < part.end ? [{ start: Math.max(end, part.start), end: part.end }] : []
    ]);
    const visualFamilies = /* @__PURE__ */ new Map();
    for (const track of edit.tracks) {
      if (track.lane !== "visual") continue;
      for (const item of track.items ?? []) {
        const src = item.source?.sourceId ?? item.source?.src;
        if (item.source?.kind !== "media" || !item.id || !src || item.source.in === void 0 || item.source.out === void 0) continue;
        const root = item.id.replace(/(?:-split(?:-\d+)*)+$/, "");
        const key = `${src}\0${root}`;
        const family = visualFamilies.get(key) ?? [];
        family.push({ id: item.id, in: item.source.in, out: item.source.out });
        visualFamilies.set(key, family);
      }
    }
    for (const track of edit.tracks) {
      if (track.lane !== "audio" || track.muted) continue;
      for (const entry of track.items ?? []) {
        const item = entry;
        if (item.source?.kind !== "media") continue;
        if (item.link || item.declaration?.link || item.mute || item.declaration?.mute) continue;
        const role = item.legacy?.collection ?? item.role ?? item.declaration?.role;
        if (role !== "speech" && role !== "narration") continue;
        const src = item.source.sourceId ?? item.source.src;
        if (!src) continue;
        const at = typeof item.atFrames === "number" ? item.at ?? 0 : (item.at ?? 0) / fps;
        const duration = typeof item.durationFrames === "number" ? item.duration ?? 0 : (item.duration ?? 0) / fps;
        const sourceIn = item.source.in ?? 0;
        const sourceOut = item.source.out ?? sourceIn;
        const speed = (sourceOut - sourceIn) / duration;
        if (!(duration > 0) || !(speed > 0)) continue;
        let uncovered = [{ start: at, end: at + duration }];
        const group = syncGroups?.find((candidate) => candidate.members.some((member) => member.source === src));
        if (group) {
          const projected = [];
          for (const member of group.members) {
            if (member.source === src) continue;
            for (const visualTrack of edit.tracks) {
              if (visualTrack.lane !== "visual") continue;
              for (const visualItem of visualTrack.items ?? []) {
                const timedVisual = visualItem;
                const visualSource = visualItem.source;
                if (visualSource.kind !== "media" || (visualSource.sourceId ?? visualSource.src) !== member.source || visualSource.in === void 0 || visualSource.out === void 0) continue;
                const visualAt = typeof timedVisual.atFrames === "number" ? timedVisual.at ?? 0 : (timedVisual.at ?? 0) / fps;
                const visualDuration = typeof timedVisual.durationFrames === "number" ? timedVisual.duration ?? 0 : (timedVisual.duration ?? 0) / fps;
                const start = Math.max(at, visualAt);
                const end = Math.min(at + duration, visualAt + visualDuration);
                if (end <= start) continue;
                projected.push({
                  start,
                  end,
                  in: sourceIn + (start - at) * speed,
                  out: sourceIn + (end - at) * speed
                });
              }
            }
          }
          if (projected.length) {
            for (const part of projected) audio.push({
              kind: "src",
              outStart: part.start,
              outEnd: part.end,
              cutIndex: null,
              src,
              in: part.in,
              out: part.out,
              speed: (part.out - part.in) / (part.end - part.start)
            });
            let sourceRemainder = [{ start: sourceIn, end: sourceOut }];
            for (const part of projected) sourceRemainder = subtract(sourceRemainder, part.in, part.out);
            for (const part of sourceRemainder) audio.push({
              kind: "src",
              outStart: at + (part.start - sourceIn) / speed,
              outEnd: at + (part.end - sourceIn) / speed,
              cutIndex: null,
              src,
              in: part.start,
              out: part.end,
              speed
            });
            continue;
          }
        }
        const root = item.id?.match(/^(.*)-audio(?:-split(?:-\d+)*)*$/)?.[1];
        const family = root && visualFamilies.get(`${src}\0${root}`);
        if (family && (family.length > 1 || family[0].id !== root || item.id === `${root}-audio`)) {
          uncovered = family.flatMap((visualItem) => {
            const start = Math.max(sourceIn, visualItem.in);
            const end = Math.min(sourceOut, visualItem.out);
            return end > start ? [{
              start: at + (start - sourceIn) / speed,
              end: at + (end - sourceIn) / speed
            }] : [];
          });
        }
        for (const segment of visual) {
          if (segment.kind !== "src" || segment.src !== src) continue;
          uncovered = subtract(uncovered, segment.outStart, segment.outEnd);
          if (segment.in !== void 0 && segment.out !== void 0) {
            uncovered = subtract(
              uncovered,
              at + (segment.in - sourceIn) / speed,
              at + (segment.out - sourceIn) / speed
            );
          }
        }
        for (const part of uncovered) {
          audio.push({
            kind: "src",
            outStart: part.start,
            outEnd: part.end,
            cutIndex: null,
            src,
            in: sourceIn + (part.start - at) * speed,
            out: sourceIn + (part.end - at) * speed,
            speed
          });
        }
      }
    }
    return [...visual, ...audio];
  }

  // src/caption-display.ts
  var CAPTION_LANGUAGE_DEFAULTS = require_caption_defaults();
  var CAPTION_ALIGN_VALUES = /* @__PURE__ */ new Set(["left", "center", "right"]);
  var CAPTION_VERTICAL_ALIGN_VALUES = /* @__PURE__ */ new Set(["top", "middle", "bottom"]);
  var CAPTION_TEXT_ANCHOR_VALUES = /* @__PURE__ */ new Set(["tl", "tc", "tr", "ml", "mc", "mr", "bl", "bc", "br"]);
  var CAPTION_LAYOUT_KEYS = /* @__PURE__ */ new Set([
    "mode",
    "reference_width_px",
    "reference_height_px",
    "left_px",
    "width_px",
    "bottom_px",
    "text_align",
    "max_lines"
  ]);
  var CAPTION_LAYOUT_REQUIRED_KEYS = [...CAPTION_LAYOUT_KEYS];
  var HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/u;
  var PROJECTION_EPSILON = 1e-6;
  var CaptionDisplayError = class extends Error {
    constructor(code, message) {
      super(message);
      this.name = "CaptionDisplayError";
      this.code = code;
    }
  };
  function projectCaptionWords(caption, cuts) {
    const displayText = typeof caption?.display_text === "string" ? caption.display_text : caption?.text;
    const words = Array.isArray(caption?.words) ? caption.words.filter(isProjectionWord) : void 0;
    if (typeof displayText !== "string" || !words || words.length === 0 || caption.time_domain === "output" || cuts.length === 0) {
      return {
        displayText: typeof displayText === "string" ? displayText : "",
        words,
        changed: false,
        renderable: typeof displayText === "string" && displayText.trim().length > 0
      };
    }
    const captionSource = strictText(caption.src) ? caption.src : null;
    const visible = words.map((word) => cuts.some((cut) => {
      if (!isRecord2(cut) || cut.captions === "off") return false;
      if (captionSource !== null && cut.src !== captionSource) return false;
      return finiteNonNegative(cut.in) && finitePositive(cut.out) && word.end - cut.in > PROJECTION_EPSILON && cut.out - word.start > PROJECTION_EPSILON;
    }));
    if (visible.every(Boolean)) {
      return { displayText, words, changed: false, renderable: displayText.trim().length > 0 };
    }
    const keptWords = words.filter((_word, index) => visible[index]);
    const projectedText = removeHiddenWords(displayText, words, visible);
    return {
      displayText: projectedText,
      words: keptWords,
      changed: true,
      renderable: projectedText.trim().length > 0 && keptWords.length > 0
    };
  }
  function isProjectionWord(value) {
    return isRecord2(value) && typeof value.text === "string" && value.text.length > 0 && finiteNonNegative(value.start) && finiteNonNegative(value.end) && value.end > value.start;
  }
  function removeHiddenWords(text, words, visible) {
    let cursor = 0;
    let output = "";
    for (let index = 0; index < words.length; index++) {
      const wordText = String(words[index].text);
      const offset = text.indexOf(wordText, cursor);
      if (offset < 0) {
        return words.filter((_word, wordIndex) => visible[wordIndex]).map((word) => String(word.text)).join("");
      }
      if (visible[index]) output += text.slice(cursor, offset + wordText.length);
      cursor = offset + wordText.length;
    }
    if (visible[visible.length - 1]) output += text.slice(cursor);
    return output.trim();
  }
  function normalizeCaptionAnimationSlot(value) {
    if (!isRecord2(value) || typeof value.id !== "string" || value.id === "") return void 0;
    return {
      id: value.id,
      ...finitePositive(value.duration_sec) ? { duration_sec: value.duration_sec } : {},
      ...typeof value.ease === "string" && value.ease !== "" ? { ease: value.ease } : {},
      ...finitePositive(value.amp) ? { amp: value.amp } : {}
    };
  }
  function normalizeCaptionLineTextStyle(value) {
    if (!isRecord2(value)) return {};
    const animationIn = normalizeCaptionAnimationSlot(value.animation?.in);
    const animationLoop = normalizeCaptionAnimationSlot(value.animation?.loop);
    const animationOut = normalizeCaptionAnimationSlot(value.animation?.out);
    return {
      ...isRecord2(value.karaoke) ? { karaoke: {
        ...typeof value.karaoke.done_color === "string" ? { done_color: value.karaoke.done_color } : {},
        ...value.karaoke.fill === "char" || value.karaoke.fill === "word" || value.karaoke.fill === "smooth" ? { fill: value.karaoke.fill } : {},
        ...Number.isInteger(value.karaoke.start_index) && value.karaoke.start_index >= 0 ? { start_index: value.karaoke.start_index } : {}
      } } : {},
      ...typeof value.color === "string" ? { color: value.color } : {},
      ...finiteNumber(value.size_px) ? { size_px: value.size_px } : {},
      ...finiteNumber(value.scale) && value.scale >= 0.4 && value.scale <= 3 ? { scale: value.scale } : {},
      ...finiteNumber(value.rotate) && value.rotate >= -180 && value.rotate <= 180 ? { rotate: value.rotate } : {},
      ...positiveInteger(value.reference_height_px) ? { reference_height_px: value.reference_height_px } : {},
      ...typeof value.font_family === "string" && value.font_family !== "" ? { font_family: value.font_family } : {},
      ...finiteNumber(value.weight) && value.weight >= 100 && value.weight <= 900 ? { weight: value.weight } : Number.isInteger(value.font_weight) && value.font_weight >= 1 && value.font_weight <= 1e3 ? { weight: value.font_weight } : {},
      ...typeof value.italic === "boolean" ? { italic: value.italic } : {},
      ...typeof value.underline === "boolean" ? { underline: value.underline } : {},
      ...typeof value.strikethrough === "boolean" ? { strikethrough: value.strikethrough } : {},
      ...value.list === "bullet" || value.list === null ? { list: value.list } : {},
      ...finiteNumber(value.opacity) && value.opacity >= 0 && value.opacity <= 1 ? { opacity: value.opacity } : {},
      ...finiteNumber(value.letter_spacing_em) ? { letter_spacing_em: value.letter_spacing_em } : {},
      ...finitePositive(value.line_height) ? { line_height: value.line_height } : {},
      ...CAPTION_ALIGN_VALUES.has(value.align) ? { align: value.align } : {},
      ...CAPTION_VERTICAL_ALIGN_VALUES.has(value.vertical_align) ? { vertical_align: value.vertical_align } : {},
      ...typeof value.vertical === "boolean" ? { vertical: value.vertical } : {},
      ...CAPTION_TEXT_TRANSFORM_MAP[value.text_transform] ? { text_transform: CAPTION_TEXT_TRANSFORM_MAP[value.text_transform] } : {},
      ...finiteNumber(value.max_width_pct) && value.max_width_pct > 0 && value.max_width_pct < 100 ? { max_width_pct: value.max_width_pct } : {},
      ...finiteNumber(value.wrap_width_pct) && value.wrap_width_pct > 0 && value.wrap_width_pct <= 100 ? { wrap_width_pct: value.wrap_width_pct } : {},
      ...positiveInteger(value.max_characters) ? { max_characters: value.max_characters } : {},
      ...CAPTION_TEXT_ANCHOR_VALUES.has(value.text_anchor) ? { text_anchor: value.text_anchor } : {},
      ...isRecord2(value.position) && (finiteNumber(value.position.x) || finiteNumber(value.position.y)) ? { position: {
        ...finiteNumber(value.position.x) ? { x: value.position.x } : {},
        ...finiteNumber(value.position.y) ? { y: value.position.y } : {}
      } } : {},
      ...isRecord2(value.shadow) && typeof value.shadow.color === "string" ? { shadow: {
        color: value.shadow.color,
        ...finiteNumber(value.shadow.opacity) ? { opacity: value.shadow.opacity } : {},
        ...finiteNumber(value.shadow.blur_px) ? { blur_px: value.shadow.blur_px } : {},
        ...finiteNumber(value.shadow.distance_px) ? { distance_px: value.shadow.distance_px } : {},
        ...finiteNumber(value.shadow.angle_deg) ? { angle_deg: value.shadow.angle_deg } : {}
      } } : {},
      ...isRecord2(value.glow) && typeof value.glow.color === "string" ? { glow: {
        color: value.glow.color,
        ...finiteNumber(value.glow.density) ? { density: value.glow.density } : {},
        ...finiteNumber(value.glow.spread) ? { spread: value.glow.spread } : {},
        ...finiteNumber(value.glow.offset_x) ? { offset_x: value.glow.offset_x } : {},
        ...finiteNumber(value.glow.offset_y) ? { offset_y: value.glow.offset_y } : {}
      } } : {},
      ...animationIn || animationLoop || animationOut ? { animation: {
        ...animationIn ? { in: animationIn } : {},
        ...animationLoop ? { loop: animationLoop } : {},
        ...animationOut ? { out: animationOut } : {}
      } } : {},
      ...isRecord2(value.stroke) ? { stroke: {
        ...typeof value.stroke.color === "string" ? { color: value.stroke.color } : {},
        ...finiteNumber(value.stroke.width_px) ? { width_px: value.stroke.width_px } : {}
      } } : {},
      ...Array.isArray(value.strokes) ? { strokes: value.strokes.map((stroke) => ({
        color: stroke.color,
        width_px: stroke.width_px,
        ...finiteNumber(stroke.offset_x) ? { offset_x: stroke.offset_x } : {},
        ...finiteNumber(stroke.offset_y) ? { offset_y: stroke.offset_y } : {}
      })) } : {},
      ...isRecord2(value.fill) ? { fill: value.fill } : {},
      ...isRecord2(value.stroke_inner) ? { stroke_inner: {
        ...typeof value.stroke_inner.color === "string" ? { color: value.stroke_inner.color } : {},
        ...finiteNumber(value.stroke_inner.width_px) ? { width_px: value.stroke_inner.width_px } : {}
      } } : {},
      ...isRecord2(value.fill_gradient) ? { fill_gradient: {
        colors: value.fill_gradient.colors,
        angle_deg: value.fill_gradient.angle_deg
      } } : {},
      ...isRecord2(value.extrude) ? { extrude: {
        depth_px: value.extrude.depth_px,
        color: value.extrude.color,
        ...value.extrude.color_end !== void 0 ? { color_end: value.extrude.color_end } : {},
        angle_deg: value.extrude.angle_deg
      } } : {},
      ...isRecord2(value.background) ? { background: {
        ...typeof value.background.color === "string" ? { color: value.background.color } : {},
        ...finiteNumber(value.background.opacity) ? { opacity: value.background.opacity } : {},
        ...finiteNumber(value.background.radius_px) ? { radius_px: value.background.radius_px } : {},
        ...finiteNumber(value.background.padding_px) ? { padding_px: value.background.padding_px } : {},
        ...finiteNumber(value.background.height_pct) ? { height_pct: value.background.height_pct } : {},
        ...finiteNumber(value.background.width_pct) ? { width_pct: value.background.width_pct } : {},
        ...finiteNumber(value.background.offset_x) ? { offset_x: value.background.offset_x } : {},
        ...finiteNumber(value.background.offset_y) ? { offset_y: value.background.offset_y } : {},
        ...value.background.mode === "per-line" || value.background.mode === "block" ? { mode: value.background.mode } : {},
        ...value.background.fit === "text" || value.background.fit === "frame" ? { fit: value.background.fit } : {}
      } } : {},
      ...typeof value.zone === "string" ? { zone: value.zone } : {}
    };
  }
  function mergeCaptionLineTextStyles(base, override) {
    const left = normalizeCaptionLineTextStyle(base);
    const right = normalizeCaptionLineTextStyle(override);
    const merged = { ...left, ...right };
    for (const key of ["stroke", "stroke_inner", "fill_gradient", "extrude", "background", "shadow", "glow", "position", "animation", "karaoke"]) {
      if (isRecord2(left[key]) || isRecord2(right[key])) {
        merged[key] = { ...isRecord2(left[key]) ? left[key] : {}, ...isRecord2(right[key]) ? right[key] : {} };
        if (Object.keys(merged[key]).length === 0) delete merged[key];
      }
    }
    return Object.keys(merged).length > 0 ? merged : null;
  }
  function usesPercentageBackground(background) {
    return isRecord2(background) && (background.fit !== "frame" && finiteNumber(background.width_pct) && background.width_pct > 0 || finiteNumber(background.height_pct) && background.height_pct > 0);
  }
  function usesExtendedPerLineBackground(background) {
    if (!isRecord2(background) || background.mode === "block") return false;
    return usesPercentageBackground(background) || finiteNumber(background.offset_x) && background.offset_x !== 0 || finiteNumber(background.offset_y) && background.offset_y !== 0;
  }
  function captionZoneVars(zone) {
    if (typeof zone !== "string" || zone === "" || zone === "bottom") return {};
    const [vertical, horizontal] = zone.includes("-") ? zone.split("-") : zone === "top" || zone === "center" ? [zone, "center"] : ["center", zone];
    return {
      "--caption-top": vertical === "top" ? "7%" : vertical === "center" ? "0" : "auto",
      "--caption-bottom": vertical === "bottom" ? "7%" : vertical === "center" ? "0" : "auto",
      "--caption-left": "4%",
      "--caption-right": "4%",
      "--caption-justify-content": vertical === "center" ? "center" : "flex-start",
      "--caption-align-items": horizontal === "left" ? "flex-start" : horizontal === "right" ? "flex-end" : "center",
      "--caption-line-margin": "0",
      "--caption-line-max-width": "100%",
      "--caption-text-align": horizontal
    };
  }
  function resolveCaptionReferenceScale(style, output) {
    if (!isRecord2(style) || style.reference_height_px === void 0) return 1;
    if (style.layout !== void 0) {
      fail("STYLE_LAYOUT_CONFLICT", "caption text style cannot contain both layout and reference_height_px");
    }
    if (!positiveInteger(style.reference_height_px)) {
      fail("INVALID_TEXT_STYLE", "text_style.reference_height_px must be an integer >= 1");
    }
    if (!output || !finitePositive(output.height)) {
      fail("INVALID_OUTPUT_GEOMETRY", "output height is required for reference_height_px caption text style");
    }
    return output.height / style.reference_height_px;
  }
  function scaleCaptionPx(value, scale) {
    return scale === 1 ? value : Number((value * scale).toFixed(6));
  }
  function captionAnchorPositionVars(anchorValue, positionValue, verticalAlignValue, frameFit = false) {
    const anchor = typeof anchorValue === "string" && CAPTION_TEXT_ANCHOR_VALUES.has(anchorValue) ? anchorValue : void 0;
    const position = isRecord2(positionValue) ? positionValue : void 0;
    const verticalAlign = typeof verticalAlignValue === "string" && CAPTION_VERTICAL_ALIGN_VALUES.has(verticalAlignValue) ? verticalAlignValue : void 0;
    if (!anchor && !position && !verticalAlign) return {};
    const vars = {};
    const vertical = anchor ? anchor[0] : verticalAlign === "top" ? "t" : verticalAlign === "middle" ? "m" : "b";
    const horizontal = anchor ? anchor[1] : "c";
    if (typeof position?.y === "number" && Number.isFinite(position.y)) {
      const clamped = typeof position?.x === "number" && Number.isFinite(position.x) ? position.y : Math.min(1, Math.max(0, position.y));
      if ((anchor || verticalAlign) && vertical === "b") {
        vars["--caption-top"] = "auto";
        vars["--caption-bottom"] = `${Math.round((1 - clamped) * 1e4) / 100}%`;
      } else {
        vars["--caption-top"] = `${Math.round(clamped * 1e4) / 100}%`;
        vars["--caption-bottom"] = "auto";
        if ((anchor || verticalAlign) && vertical === "m") {
          vars["--caption-translate"] = "0 -50%";
        }
      }
    } else if (anchor || verticalAlign) {
      vars["--caption-top"] = vertical === "t" ? "7%" : vertical === "m" ? "0" : "auto";
      vars["--caption-bottom"] = vertical === "b" ? "7%" : vertical === "m" ? "0" : "auto";
      if (vertical === "m") vars["--caption-justify-content"] = "center";
    }
    if (frameFit) {
      vars["--caption-text-align"] = "center";
    } else if (typeof position?.x === "number" && Number.isFinite(position.x)) {
      const left = Math.round(position.x * 1e4) / 100;
      vars["--caption-left"] = `${left}%`;
      vars["--caption-right"] = `${Math.round((8 - left) * 100) / 100}%`;
      vars["--caption-width"] = "max-content";
      vars["--caption-align-items"] = "flex-start";
      vars["--caption-line-margin"] = "0";
      vars["--caption-line-max-width"] = "100%";
    } else if (anchor) {
      vars["--caption-left"] = "4%";
      vars["--caption-right"] = "4%";
      vars["--caption-align-items"] = horizontal === "l" ? "flex-start" : horizontal === "r" ? "flex-end" : "center";
      vars["--caption-text-align"] = horizontal === "l" ? "left" : horizontal === "r" ? "right" : "center";
      vars["--caption-line-margin"] = "0";
      vars["--caption-line-max-width"] = "100%";
    }
    return vars;
  }
  function captionStyleFitsFrame(style, vars) {
    const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
    return object(style) && object(style.background) && style.background.fit === "frame" || vars?.["--caption-plate-fit"] === "frame";
  }
  function cssCaptionFontFamily(value) {
    if (value.includes(",")) return value;
    const primary = /^(['"]).*\1$/s.test(value.trim()) ? value : `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    return `${primary}, "Noto Sans JP", sans-serif`;
  }
  var RICH_PATTERN_SHAPES = {
    diamond: { size: 26, svgSize: 46, viewBox: 24, shape: '<path d="M12 2 21 12 12 22 3 12z" fill="FG" fill-opacity="0.5"/>' },
    dot: { size: 16, viewBox: 16, shape: "" },
    stripe: { size: 14, viewBox: 14, shape: '<path d="M0 0h14v7H0z" fill="FG"/>' },
    gingham: { size: 22, viewBox: 22, shape: "" },
    skull: { size: 30, viewBox: 24, shape: '<g fill="FG" fill-opacity=".9"><circle cx="12" cy="10" r="6.5"/><rect x="8.5" y="14" width="7" height="4.5" rx="1.5"/></g><circle cx="9.6" cy="9.6" r="1.7" fill="BG"/><circle cx="14.4" cy="9.6" r="1.7" fill="BG"/><path d="M12 12l-1.2 2.1h2.4z" fill="BG"/>' },
    hazard: { size: 22, viewBox: 24, shape: '<polygon points="12,5 20,19 4,19" fill="FG" fill-opacity=".85"/>' },
    night: { size: 26, viewBox: 26, shape: '<circle cx="4" cy="6" r="1.2" fill="FG"/><circle cx="19" cy="21" r="1.1" fill="FG"/><path d="M16 3l1.5 4.5L22 9l-4.5 1.5L16 15l-1.5-4.5L10 9l4.5-1.5z" fill="FG"/>' },
    // Geometry, intrinsic SVG size, and opacity follow the source fragment data URIs.
    heart: { size: 14, viewBox: 24, shape: '<path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" fill="FG" fill-opacity="0.6"/>' },
    thunder: { size: 30, viewBox: 24, shape: '<path d="M13 2 4.5 13.5h5L7 22l11.5-13h-6L13 2z" fill="FG" fill-opacity="0.95"/>' }
  };
  var RICH_SOURCE_PATTERN_URIS = {
    heart: {
      uri: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="28" height="28"%3E%3Cpath d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" fill="%23e8a0f8" fill-opacity="0.6"/%3E%3C/svg%3E',
      sourceColor: "%23e8a0f8"
    },
    thunder: {
      uri: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="30" height="30"%3E%3Cpath d="M13 2 4.5 13.5h5L7 22l11.5-13h-6L13 2z" fill="%23fff26a" fill-opacity="0.95"/%3E%3C/svg%3E',
      sourceColor: "%23fff26a"
    }
  };
  function richPatternImage(pattern, layered) {
    const source = RICH_SOURCE_PATTERN_URIS[pattern.id];
    if (source) {
      const uri = source.uri.replace(source.sourceColor, encodeURIComponent(pattern.fg));
      if (layered) return `url('${uri}')`;
      const svg3 = decodeURIComponent(uri.slice("data:image/svg+xml,".length)).replace(">", `><rect width="100%" height="100%" fill="${pattern.bg}"/>`);
      return `url("data:image/svg+xml,${encodeURIComponent(svg3)}")`;
    }
    const template = RICH_PATTERN_SHAPES[pattern.id];
    const rect = layered ? "" : `<rect width="100%" height="100%" fill="${pattern.bg}"/>`;
    const bg = layered ? "transparent" : pattern.bg;
    const svg2 = `<svg xmlns="http://www.w3.org/2000/svg" width="${template.svgSize ?? template.size}" height="${template.svgSize ?? template.size}" viewBox="0 0 ${template.viewBox} ${template.viewBox}">${rect}${template.shape.replace(/FG/g, pattern.fg).replace(/BG/g, bg)}</svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg2)}")`;
  }
  function resolveCaptionRichFillVars(fill, scale = 1) {
    if (fill.type === "solid") return { "--caption-rich-fill-color": fill.color };
    if (fill.type === "gradient") return {
      "--caption-rich-fill-color": "transparent",
      "--caption-rich-fill-image": `linear-gradient(${fill.angle_deg}deg, ${fill.stops.map((stop) => `${stop.color} ${stop.at}%`).join(", ")})`,
      "--caption-rich-fill-size": "100% 100%",
      "--caption-rich-fill-position": "0 0"
    };
    const pattern = fill.pattern;
    const bg = pattern.bg;
    const tile = formatCssNumber(RICH_PATTERN_SHAPES[pattern.id].size * pattern.scale * scale);
    const offset = pattern.id === "thunder" ? "4px 2px" : "0 0";
    if (pattern.id === "diamond" || pattern.id === "dot" || pattern.id === "gingham") {
      const factor = pattern.scale * scale;
      const px = (value) => `${formatCssNumber(value * factor)}px`;
      const fg = pattern.fg;
      const tint = (percent) => `color-mix(in srgb, ${fg} ${percent}%, transparent)`;
      const ground = typeof bg === "string" ? `linear-gradient(${bg}, ${bg})` : `linear-gradient(${bg.angle_deg}deg, ${bg.stops.map((stop) => `${stop.color} ${stop.at}%`).join(", ")})`;
      const stripe = (angle, width, period, alpha) => `repeating-linear-gradient(${angle}deg, ${tint(alpha)} 0 ${px(width)}, transparent ${px(width)} ${px(period)})`;
      let images;
      let sizes;
      let positions;
      if (pattern.id === "diamond") {
        images = [stripe(45, 2, 13, 32), stripe(-45, 2, 13, 32), richPatternImage(pattern, true)];
        sizes = ["100% 100%", "100% 100%", `${tile}px ${tile}px`];
        positions = ["0 0", "0 0", "0 0"];
      } else if (pattern.id === "dot") {
        images = [
          `radial-gradient(circle, ${tint(50)} ${px(2)}, transparent ${px(3)})`,
          `radial-gradient(circle, ${tint(35)} ${px(1.6)}, transparent ${px(2.6)})`
        ];
        sizes = [`${tile}px ${tile}px`, `${tile}px ${tile}px`];
        positions = ["0 0", `${px(8)} ${px(8)}`];
      } else {
        images = [stripe(90, 9, 22, 55), stripe(0, 9, 22, 55)];
        sizes = ["100% 100%", "100% 100%"];
        positions = ["0 0", "0 0"];
      }
      return {
        "--caption-rich-fill-color": "transparent",
        "--caption-rich-fill-image": [...images, ground].join(", "),
        "--caption-rich-fill-size": [...sizes, "100% 100%"].join(", "),
        "--caption-rich-fill-position": [...positions, "0 0"].join(", ")
      };
    }
    if (typeof bg === "string") return {
      "--caption-rich-fill-color": "transparent",
      "--caption-rich-fill-image": richPatternImage(pattern, false),
      "--caption-rich-fill-size": `${tile}px ${tile}px`,
      "--caption-rich-fill-position": offset
    };
    const background = `linear-gradient(${bg.angle_deg}deg, ${bg.stops.map((stop) => `${stop.color} ${stop.at}%`).join(", ")})`;
    return {
      "--caption-rich-fill-color": "transparent",
      "--caption-rich-fill-image": `${richPatternImage(pattern, true)}, ${background}`,
      "--caption-rich-fill-size": `${tile}px ${tile}px, 100% 100%`,
      "--caption-rich-fill-position": `${offset}, 0 0`
    };
  }
  function resolveCaptionLineStyleVarsAtScale(style, scale) {
    const vars = {};
    const px = (value) => scaleCaptionPx(value, scale);
    const extendedBackground = usesExtendedPerLineBackground(style.background);
    const percentageBackground = usesPercentageBackground(style.background);
    if (isRecord2(style.background) && style.background.fit === "frame") {
      vars["--caption-plate-fit"] = "frame";
    }
    if (typeof style.color === "string") vars["--caption-color"] = style.color;
    if (isRecord2(style.fill)) Object.assign(vars, resolveCaptionRichFillVars(style.fill, scale));
    if (isRecord2(style.karaoke) && typeof style.karaoke.done_color === "string") vars["--caption-highlight-color"] = style.karaoke.done_color;
    if (finiteNumber(style.size_px)) vars["--caption-font-size"] = `${px(style.size_px)}px`;
    if (isRecord2(style.stroke) && (typeof style.stroke.color === "string" || finiteNumber(style.stroke.width_px))) {
      const width = finiteNumber(style.stroke.width_px) ? px(style.stroke.width_px) : 1.5;
      const color2 = typeof style.stroke.color === "string" ? style.stroke.color : "rgba(0,0,0,.9)";
      vars["--caption-stroke"] = `${width * 2}px ${color2}`;
    }
    if (Array.isArray(style.strokes)) vars["--caption-stroke"] = "0 transparent";
    if (isRecord2(style.stroke_inner) && !isRecord2(style.stroke)) vars["--caption-stroke"] = "0 transparent";
    if (!isRecord2(style.fill) && isRecord2(style.fill_gradient) && Array.isArray(style.fill_gradient.colors) && style.fill_gradient.colors.length >= 2 && style.fill_gradient.colors.length <= 3 && style.fill_gradient.colors.every((color2) => typeof color2 === "string" && HEX_COLOR.test(color2)) && finiteNumber(style.fill_gradient.angle_deg)) {
      vars["--caption-fill-gradient"] = `linear-gradient(${style.fill_gradient.angle_deg}deg, ${style.fill_gradient.colors.join(", ")})`;
      vars["--caption-fill-clip"] = "text";
      vars["--caption-fill-color"] = "transparent";
      vars["--caption-fill-filter"] = captionGradientFilterValue(style, scale);
    }
    if (isRecord2(style.background) && (typeof style.background.color === "string" || finiteNumber(style.background.opacity))) {
      const name = style.background.mode === "block" ? "--plate-block-bg" : extendedBackground ? "--plate-ext-bg" : "--plate-bg";
      vars[name] = colorWithOpacity(
        typeof style.background.color === "string" ? style.background.color : "#000000",
        finiteNumber(style.background.opacity) ? style.background.opacity : void 0
      );
    }
    if (isRecord2(style.background) && finiteNumber(style.background.radius_px)) {
      const name = style.background.mode === "block" ? "--plate-block-radius" : extendedBackground ? "--plate-ext-radius" : "--plate-radius";
      vars[name] = `${px(style.background.radius_px)}px`;
    }
    if (typeof style.font_family === "string") vars["--caption-font-family"] = cssCaptionFontFamily(style.font_family);
    if (finiteNumber(style.weight)) vars["--caption-font-weight"] = String(style.weight);
    else if (Number.isInteger(style.font_weight)) vars["--caption-font-weight"] = String(style.font_weight);
    if (style.italic) vars["--caption-font-style"] = "italic";
    if (style.underline || style.strikethrough) vars["--caption-text-decoration"] = [style.underline ? "underline" : "", style.strikethrough ? "line-through" : ""].filter(Boolean).join(" ");
    if (style.list === "bullet") vars["--caption-list-display"] = "list-item";
    if (finiteNumber(style.opacity)) vars["--caption-opacity"] = String(style.opacity);
    if (finiteNumber(style.letter_spacing_em)) vars["--caption-letter-spacing"] = `${style.letter_spacing_em}em`;
    if (finiteNumber(style.line_height)) vars["--caption-line-height"] = String(style.line_height);
    if (typeof style.text_transform === "string" && CAPTION_TEXT_TRANSFORM_MAP[style.text_transform]) {
      vars["--caption-text-transform"] = CAPTION_TEXT_TRANSFORM_MAP[style.text_transform];
    }
    if (finiteNumber(style.max_width_pct)) vars["--caption-line-max-width"] = `${style.max_width_pct}%`;
    if (finiteNumber(style.wrap_width_pct)) vars["--caption-wrap-width"] = `${style.wrap_width_pct}%`;
    if (style.vertical) {
      vars["--caption-writing-mode"] = "vertical-rl";
      vars["--caption-text-orientation"] = "upright";
      vars["--caption-width"] = "max-content";
      delete vars["--caption-line-max-width"];
      delete vars["--caption-wrap-width"];
    }
    if (extendedBackground && isRecord2(style.background)) {
      if (style.background.fit !== "frame") {
        vars["--plate-ext-width"] = percentageBackground ? `${style.background.width_pct ?? 0}%` : `${px(style.background.padding_px ?? 0)}px`;
      }
      vars["--plate-ext-height"] = percentageBackground ? `${style.background.height_pct ?? 0}%` : `${px(style.background.padding_px ?? 0)}px`;
      if (finiteNumber(style.background.offset_x)) vars["--plate-offset-x"] = `${px(style.background.offset_x)}px`;
      if (finiteNumber(style.background.offset_y)) vars["--plate-offset-y"] = `${px(style.background.offset_y)}px`;
    } else if (isRecord2(style.background) && finiteNumber(style.background.padding_px)) {
      vars["--plate-pad-y"] = `${px(style.background.padding_px)}px`;
      vars["--plate-pad-x"] = `${px(style.background.padding_px)}px`;
    }
    const textShadow = captionRichTextShadowValue(style, scale);
    if (textShadow !== null) vars["--caption-text-shadow"] = textShadow;
    Object.assign(vars, captionZoneVars(style.zone));
    const frameFit = captionStyleFitsFrame(style, vars);
    Object.assign(vars, captionAnchorPositionVars(
      style.text_anchor,
      style.position,
      style.vertical ? void 0 : style.vertical_align,
      frameFit
    ));
    if (style.vertical && isRecord2(style.position) && finiteNumber(style.position.x)) {
      vars["--caption-right"] = "auto";
    }
    if (style.vertical && style.vertical_align && !(isRecord2(style.position) && finiteNumber(style.position.x))) {
      vars["--caption-left"] = style.vertical_align === "top" ? "auto" : style.vertical_align === "middle" ? "50%" : "4%";
      vars["--caption-right"] = style.vertical_align === "top" ? "4%" : "auto";
      vars["--caption-align-items"] = style.vertical_align === "top" ? "flex-end" : style.vertical_align === "middle" ? "center" : "flex-start";
      if (style.vertical_align === "middle") vars["--caption-translate"] = "-50% 0";
    } else if (style.vertical && !style.vertical_align && !style.text_anchor && (!style.zone || style.zone === "bottom") && !(isRecord2(style.position) && finiteNumber(style.position.x))) {
      vars["--caption-left"] = "50%";
      vars["--caption-right"] = "auto";
      vars["--caption-align-items"] = "center";
      vars["--caption-translate"] = "-50% 0";
    }
    if (style.vertical && vars["--caption-left"] !== void 0 && vars["--caption-left"] !== "auto" && vars["--caption-right"] !== void 0 && vars["--caption-right"] !== "auto") {
      vars["--caption-right"] = "auto";
    }
    if (style.align && !frameFit) {
      vars["--caption-text-align"] = style.align;
    }
    if (frameFit) {
      for (const name of [
        "--caption-left",
        "--caption-right",
        "--caption-width",
        "--caption-align-items",
        "--caption-line-margin",
        "--caption-line-max-width"
      ]) delete vars[name];
      vars["--caption-text-align"] = "center";
    }
    return vars;
  }
  function resolveCaptionLineStyleVars(style, output) {
    if (!isRecord2(style)) return {};
    const vars = resolveCaptionLineStyleVarsAtScale(style, resolveCaptionReferenceScale(style, output));
    Object.assign(vars, captionVerticalHeightVars(style, output));
    return vars;
  }
  function captionVerticalHeightVars(style, output) {
    if (style.vertical !== true || !output || !finitePositive(output.height)) return {};
    const pct = finitePositive(style.wrap_width_pct) ? style.wrap_width_pct : finitePositive(style.max_width_pct) ? style.max_width_pct : 90;
    const height = `${formatCssNumber(output.height * pct / 100)}px`;
    return {
      "--caption-vertical-max-height": height,
      ...finitePositive(style.wrap_width_pct) ? { "--caption-vertical-wrap-height": height } : {}
    };
  }
  function resolveCaptionWordStyleVars(style, output, inheritCaptionSize = false) {
    const vars = {};
    const scale = resolveCaptionReferenceScale(style, output);
    if (typeof style.color === "string") vars["--caption-tok-color"] = style.color;
    if (isRecord2(style.fill)) {
      const rich = resolveCaptionRichFillVars(style.fill, scale);
      for (const [name, value] of Object.entries(rich)) vars[name.replace("--caption-rich-", "--caption-tok-rich-")] = value;
    }
    if (finitePositive(style.size_px)) vars["--caption-tok-font-size"] = `${formatCssNumber(style.size_px * scale)}px`;
    if (typeof style.font_family === "string" && style.font_family.length > 0) {
      vars["--caption-tok-font-family"] = cssCaptionFontFamily(style.font_family);
    }
    if (Number.isInteger(style.weight) && style.weight >= 100 && style.weight <= 900) {
      vars["--caption-tok-font-weight"] = String(style.weight);
    } else if (Number.isInteger(style.font_weight) && style.font_weight >= 1 && style.font_weight <= 1e3) {
      vars["--caption-tok-font-weight"] = String(style.font_weight);
    }
    if (style.italic === true) vars["--caption-tok-font-style"] = "italic";
    if (style.underline === true) vars["--caption-tok-text-decoration"] = "underline";
    if (typeof style.letter_spacing_em === "number" && Number.isFinite(style.letter_spacing_em)) {
      vars["--caption-tok-letter-spacing"] = `${formatCssNumber(style.letter_spacing_em)}em`;
    }
    if (finitePositive(style.line_height)) vars["--caption-tok-line-height"] = formatCssNumber(style.line_height);
    if (typeof style.text_transform === "string") {
      const transform = CAPTION_TEXT_TRANSFORM_MAP[style.text_transform];
      if (transform) vars["--caption-tok-text-transform"] = transform;
    }
    if (isRecord2(style.stroke) && !Array.isArray(style.strokes)) {
      const color2 = typeof style.stroke.color === "string" ? style.stroke.color : "rgba(0,0,0,.85)";
      const width = finiteNonNegative(style.stroke.width_px) ? style.stroke.width_px * scale : 1.5;
      vars["--caption-tok-webkit-text-stroke"] = `${formatCssNumber(width)}px ${color2}`;
      vars["--caption-tok-paint-order"] = "stroke fill";
    }
    const decorPart = captionTextShadowValue(style.shadow, style.glow, scale);
    if (decorPart) vars["--caption-tok-text-shadow"] = decorPart;
    else if (isRecord2(style.stroke)) vars["--caption-tok-text-shadow"] = "none";
    if (inheritCaptionSize && finitePositive(style.size_px)) {
      const base = style.size_px * scale;
      delete vars["--caption-tok-font-size"];
      for (const [key, value] of Object.entries(vars)) {
        vars[key] = value.replace(
          /(-?(?:\d+\.)?\d+)px\b/gu,
          (_match, number2) => `${formatCssNumber(Number(number2) / base)}em`
        );
      }
    }
    return vars;
  }
  var CAPTION_TEXT_TRANSFORM_MAP = {
    upper: "uppercase",
    uppercase: "uppercase",
    lower: "lowercase",
    lowercase: "lowercase",
    title: "capitalize",
    capitalize: "capitalize",
    none: "none"
  };
  var CAPTION_INHERITED_EMPHASIS_VARS = Object.fromEntries(Object.entries(TEXTSTYLE_CATALOG).map(([id, preset]) => [id, resolveCaptionWordStyleVars(preset.style, void 0, true)]));
  function captionTextShadowValue(shadow, glow, scale = 1) {
    const parts = [];
    if (isRecord2(shadow) && typeof shadow.color === "string") {
      const angle = (shadow.angle_deg ?? 90) * Math.PI / 180;
      const distance = scaleCaptionPx(shadow.distance_px ?? 0, scale);
      const dx = Math.round(Math.cos(angle) * distance * 100) / 100;
      const dy = Math.round(Math.sin(angle) * distance * 100) / 100;
      parts.push(`${dx}px ${dy}px ${scaleCaptionPx(shadow.blur_px ?? 0, scale)}px ${colorWithOpacity(shadow.color, shadow.opacity)}`);
    }
    if (isRecord2(glow) && typeof glow.color === "string") {
      const spread = glow.spread === void 0 ? 40 : scaleCaptionPx(glow.spread, scale);
      const alpha = Math.min(1, (glow.density ?? 50) / 60);
      const offsetX = scaleCaptionPx(glow.offset_x ?? 0, scale);
      const offsetY = scaleCaptionPx(glow.offset_y ?? 0, scale);
      parts.push(
        `${offsetX}px ${offsetY}px ${spread}px ${colorWithOpacity(glow.color, alpha)}`,
        `${offsetX}px ${offsetY}px ${spread * 2}px ${colorWithOpacity(glow.color, Number((alpha * 0.7).toFixed(4)))}`
      );
    }
    return parts.length > 0 ? parts.join(", ") : null;
  }
  function captionRichTextShadowValue(style, scale) {
    const parts = [];
    if (!Array.isArray(style.strokes) && isRecord2(style.stroke_inner) && finiteNonNegative(style.stroke_inner.width_px) && style.stroke_inner.width_px > 0) {
      const radius = scaleCaptionPx(style.stroke_inner.width_px, scale);
      const color2 = typeof style.stroke_inner.color === "string" && HEX_COLOR.test(style.stroke_inner.color) ? style.stroke_inner.color : "#ffffff";
      for (let index = 0; index < 16; index++) {
        const angle = 2 * Math.PI * index / 16;
        parts.push(`${formatCssNumber(Math.cos(angle) * radius)}px ${formatCssNumber(Math.sin(angle) * radius)}px 0 ${color2}`);
      }
    }
    if (isRecord2(style.extrude) && Number.isInteger(style.extrude.depth_px) && style.extrude.depth_px >= 1 && style.extrude.depth_px <= 32 && typeof style.extrude.color === "string" && HEX_COLOR.test(style.extrude.color) && finiteNumber(style.extrude.angle_deg)) {
      const depth = Math.ceil(scaleCaptionPx(style.extrude.depth_px, scale));
      const angle = style.extrude.angle_deg * Math.PI / 180;
      for (let layer = 1; layer <= depth; layer++) {
        const distance = Math.min(layer, scaleCaptionPx(style.extrude.depth_px, scale));
        const color2 = typeof style.extrude.color_end === "string" && HEX_COLOR.test(style.extrude.color_end) ? interpolateCaptionHex(style.extrude.color, style.extrude.color_end, layer / depth) : style.extrude.color;
        parts.push(`${formatCssNumber(Math.sin(angle) * distance)}px ${formatCssNumber(-Math.cos(angle) * distance)}px 0 ${color2}`);
      }
    }
    const original = captionTextShadowValue(style.shadow, style.glow, scale);
    if (original) parts.push(original);
    return parts.length ? parts.join(", ") : null;
  }
  function captionGradientFilterValue(style, scale) {
    const parts = [];
    const grow = (radius, color2) => {
      let remaining = radius;
      let power = 1;
      while (remaining > 1e-4) {
        const step = Math.min(power, remaining);
        for (const [x, y] of [[step, 0], [0, step], [-step, 0], [0, -step]]) {
          parts.push(`drop-shadow(${formatCssNumber(x)}px ${formatCssNumber(y)}px 0 ${color2})`);
        }
        remaining -= step;
        power *= 2;
      }
    };
    const stroke = isRecord2(style.stroke) ? style.stroke : null;
    const inner = isRecord2(style.stroke_inner) ? style.stroke_inner : null;
    const outerRadius = stroke && finiteNonNegative(stroke.width_px) ? scaleCaptionPx(stroke.width_px, scale) : 0;
    const innerRadius = inner && finiteNonNegative(inner.width_px) ? scaleCaptionPx(inner.width_px, scale) : 0;
    if (innerRadius > 0) grow(innerRadius, typeof inner?.color === "string" && HEX_COLOR.test(inner.color) ? inner.color : "#ffffff");
    if (outerRadius > 0) grow(
      Math.max(0, outerRadius - innerRadius),
      typeof stroke?.color === "string" && HEX_COLOR.test(stroke.color) ? stroke.color : "#000000"
    );
    if (isRecord2(style.extrude) && Number.isInteger(style.extrude.depth_px) && style.extrude.depth_px >= 1 && style.extrude.depth_px <= 32 && typeof style.extrude.color === "string" && HEX_COLOR.test(style.extrude.color) && finiteNumber(style.extrude.angle_deg)) {
      const depth = Math.ceil(scaleCaptionPx(style.extrude.depth_px, scale));
      const angle = style.extrude.angle_deg * Math.PI / 180;
      for (let layer = 1; layer <= depth; layer++) {
        const color2 = typeof style.extrude.color_end === "string" && HEX_COLOR.test(style.extrude.color_end) ? interpolateCaptionHex(style.extrude.color, style.extrude.color_end, layer / depth) : style.extrude.color;
        parts.push(`drop-shadow(${formatCssNumber(Math.sin(angle))}px ${formatCssNumber(-Math.cos(angle))}px 0 ${color2})`);
      }
    }
    if (isRecord2(style.shadow) && typeof style.shadow.color === "string" && HEX_COLOR.test(style.shadow.color)) {
      const angle = (finiteNumber(style.shadow.angle_deg) ? style.shadow.angle_deg : 90) * Math.PI / 180;
      const distance = scaleCaptionPx(finiteNonNegative(style.shadow.distance_px) ? style.shadow.distance_px : 0, scale);
      const blur = scaleCaptionPx(finiteNonNegative(style.shadow.blur_px) ? style.shadow.blur_px : 0, scale);
      parts.push(`drop-shadow(${formatCssNumber(Math.cos(angle) * distance)}px ${formatCssNumber(Math.sin(angle) * distance)}px ${formatCssNumber(blur)}px ${colorWithOpacity(style.shadow.color, style.shadow.opacity)})`);
    }
    if (isRecord2(style.glow) && typeof style.glow.color === "string" && HEX_COLOR.test(style.glow.color)) {
      const spread = scaleCaptionPx(finiteNonNegative(style.glow.spread) ? style.glow.spread : 40, scale);
      const alpha = Math.min(1, (finiteNonNegative(style.glow.density) ? style.glow.density : 50) / 60);
      const x = scaleCaptionPx(finiteNumber(style.glow.offset_x) ? style.glow.offset_x : 0, scale);
      const y = scaleCaptionPx(finiteNumber(style.glow.offset_y) ? style.glow.offset_y : 0, scale);
      parts.push(`drop-shadow(${formatCssNumber(x)}px ${formatCssNumber(y)}px ${formatCssNumber(spread)}px ${colorWithOpacity(style.glow.color, alpha)})`);
      parts.push(`drop-shadow(${formatCssNumber(x)}px ${formatCssNumber(y)}px ${formatCssNumber(spread * 2)}px ${colorWithOpacity(style.glow.color, Number((alpha * 0.7).toFixed(4)))})`);
    }
    return parts.join(" ") || "none";
  }
  function interpolateCaptionHex(start, end, fraction) {
    const rgba = (value) => {
      const hex2 = value.slice(1);
      const full = hex2.length === 3 ? hex2.split("").map((digit) => digit + digit).join("") : hex2;
      return [0, 2, 4, 6].map((index) => index === 6 && full.length === 6 ? 255 : parseInt(full.slice(index, index + 2), 16));
    };
    const from = rgba(start);
    const to = rgba(end);
    const channels = start.length === 9 || end.length === 9 ? 4 : 3;
    return "#" + from.slice(0, channels).map((value, index) => Math.round(value + ((to[index] ?? value) - value) * fraction).toString(16).padStart(2, "0")).join("");
  }
  function colorWithOpacity(color2, explicitOpacity) {
    const raw = color2.slice(1);
    const expanded = raw.length === 3 ? raw.split("").map((character) => character + character).join("") : raw;
    const rgb = expanded.slice(0, 6).padEnd(6, "0");
    const alphaFromColor = expanded.length === 8 ? parseInt(expanded.slice(6, 8), 16) / 255 : 1;
    const alpha = explicitOpacity ?? alphaFromColor;
    return `rgba(${parseInt(rgb.slice(0, 2), 16)},${parseInt(rgb.slice(2, 4), 16)},${parseInt(rgb.slice(4, 6), 16)},${Number(alpha.toFixed(4))})`;
  }
  function formatCssNumber(value) {
    return Number(value.toFixed(6)).toString();
  }
  function strictText(value) {
    return typeof value === "string" && value.length > 0 && value.trim() === value && value.normalize("NFC") === value;
  }
  function finiteNumber(value) {
    return typeof value === "number" && Number.isFinite(value);
  }
  function finitePositive(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0;
  }
  function finiteNonNegative(value) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
  }
  function positiveInteger(value) {
    return Number.isInteger(value) && value >= 1;
  }
  function isRecord2(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }
  function fail(code, message) {
    throw new CaptionDisplayError(code, message);
  }
  function captionOutlineRuntime() {
    const ns = "http://www.w3.org/2000/svg";
    const states = /* @__PURE__ */ new WeakMap();
    const installs = /* @__PURE__ */ new WeakMap();
    const wraps = /* @__PURE__ */ new Set(["normal", "pre-wrap", "pre-line", "break-spaces"]);
    const collapses = /* @__PURE__ */ new Set(["normal", "nowrap", "pre-line"]);
    const svgCss = "float:left;width:1px;height:1px;margin:0 -1px -1px 0;overflow:visible;pointer-events:none;user-select:none;-webkit-user-select:none;";
    const textCss = "fill:none;stroke-linejoin:round;stroke-linecap:round;white-space:pre;text-shadow:none;text-decoration:none;text-rendering:geometricPrecision;";
    function hosts(root) {
      const doc = root.ownerDocument || root;
      const found = /* @__PURE__ */ new Set();
      const walker = doc.createTreeWalker(root, 4);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const parent = node.parentElement;
        if (parent && parent.namespaceURI !== ns && !["STYLE", "SCRIPT", "TEMPLATE"].includes(parent.tagName) && node.data.trim()) found.add(parent);
      }
      if (root.nodeType === 1 && states.has(root)) found.add(root);
      for (const element of root.querySelectorAll?.("*") || []) if (states.has(element)) found.add(element);
      return [...found];
    }
    function details(host) {
      const computed = host.ownerDocument.defaultView.getComputedStyle(host);
      const style = {};
      for (const name of [
        "webkitTextStrokeWidth",
        "webkitTextStrokeColor",
        "whiteSpace",
        "writingMode",
        "font",
        "fontFamily",
        "fontSize",
        "fontWeight",
        "fontStyle",
        "fontStretch",
        "fontFeatureSettings",
        "fontVariationSettings",
        "letterSpacing",
        "lineHeight",
        "textTransform",
        "display"
      ]) style[name] = computed[name];
      const children = [...host.childNodes];
      const texts = children.filter((child) => child.nodeType === 3 && child.data.trim());
      let container = host;
      while (container.parentElement && host.ownerDocument.defaultView.getComputedStyle(container).display.startsWith("inline")) {
        container = container.parentElement;
      }
      const signature = [
        style.webkitTextStrokeWidth,
        style.webkitTextStrokeColor,
        style.whiteSpace,
        style.writingMode,
        style.font,
        style.fontFamily,
        style.fontSize,
        style.fontWeight,
        style.fontStyle,
        style.fontStretch,
        style.fontFeatureSettings,
        style.fontVariationSettings,
        style.letterSpacing,
        style.lineHeight,
        style.textTransform,
        style.display,
        wraps.has(style.whiteSpace) ? container.clientWidth + "x" + container.clientHeight : "",
        children.length,
        texts.map((child) => child.data).join("")
      ].join("");
      return { style, children, texts, width: Number.parseFloat(style.webkitTextStrokeWidth) || 0, signature };
    }
    function outlineText(node, data, start, end) {
      const value = node.data.slice(start, end);
      if (!collapses.has(data.style.whiteSpace)) return value;
      const collapsed = value.replace(/\s+/gu, " ");
      return start > 0 || !node.previousSibling ? collapsed.replace(/^ /u, "") : collapsed;
    }
    function makeSvg(doc, node, data, inline) {
      const svg2 = doc.createElementNS(ns, "svg");
      svg2.setAttribute("aria-hidden", "true");
      svg2.setAttribute("width", "1");
      svg2.setAttribute("height", "1");
      if (inline) {
        svg2.setAttribute("class", "akari-caption__outline");
        svg2.setAttribute("style", svgCss);
      }
      const text = doc.createElementNS(ns, "text");
      if (inline) text.setAttribute("style", textCss);
      text.textContent = outlineText(node, data, 0, node.data.length);
      text.setAttribute("stroke", data.style.webkitTextStrokeColor);
      text.setAttribute("stroke-width", String(data.width));
      text.setAttribute("x", "0");
      text.setAttribute("y", "0");
      svg2.appendChild(text);
      return svg2;
    }
    function split(svg2, node, data) {
      const vertical = data.style.writingMode.startsWith("vertical");
      const matrix = svg2.getScreenCTM();
      if (!matrix) return false;
      let inverse;
      try {
        inverse = matrix.inverse();
      } catch {
        return false;
      }
      const doc = node.ownerDocument;
      const height = Number.parseFloat(data.style.lineHeight) || Number.parseFloat(data.style.fontSize) * 1.2;
      const range = doc.createRange();
      const lines = [];
      const canWrap = wraps.has(data.style.whiteSpace);
      let offset = 0;
      let previousEnd = 0;
      for (const character of node.data) {
        range.setStart(node, offset);
        range.setEnd(node, offset + character.length);
        const rect = range.getClientRects()[0];
        if (rect && rect.width > 0 && rect.height > 0) {
          const center = new doc.defaultView.DOMPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2
          ).matrixTransform(inverse);
          const along = vertical ? -center.x : center.y;
          if (!lines.length || Math.abs(along - lines[lines.length - 1].along) > height / 2) {
            lines.push({ start: previousEnd, anchor: offset, length: character.length, center, along });
          }
          previousEnd = offset + character.length;
          if (!canWrap) break;
        }
        offset += character.length;
      }
      if (!lines.length) return false;
      const original = svg2.firstChild;
      for (let index = 0; index < lines.length; index += 1) {
        const text = index ? original.cloneNode(false) : original;
        text.textContent = outlineText(
          node,
          data,
          lines[index].start,
          index + 1 < lines.length ? lines[index + 1].start : node.data.length
        );
        if (index) svg2.appendChild(text);
        const anchor = outlineText(node, data, lines[index].start, lines[index].anchor).length;
        if (anchor >= text.getNumberOfChars()) continue;
        const extent = text.getExtentOfChar(anchor);
        text.setAttribute("x", String(Number(text.getAttribute("x")) + lines[index].center.x - extent.x - extent.width / 2));
        text.setAttribute("y", String(Number(text.getAttribute("y")) + lines[index].center.y - extent.y - extent.height / 2));
      }
      return {
        svg: svg2,
        node,
        offset: lines[0].anchor,
        length: lines[0].length,
        center: lines[0].center
      };
    }
    function moved(anchors) {
      if (!anchors.length) return false;
      const range = anchors[0].node.ownerDocument.createRange();
      for (const anchor of anchors) {
        const matrix = anchor.svg.getScreenCTM();
        if (!matrix) continue;
        let inverse;
        try {
          inverse = matrix.inverse();
        } catch {
          continue;
        }
        range.setStart(anchor.node, anchor.offset);
        range.setEnd(anchor.node, anchor.offset + anchor.length);
        const rect = range.getClientRects()[0];
        if (!rect || !(rect.width > 0 && rect.height > 0)) return true;
        const center = new anchor.node.ownerDocument.defaultView.DOMPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2
        ).matrixTransform(inverse);
        if (Math.abs(center.x - anchor.center.x) > 0.05 || Math.abs(center.y - anchor.center.y) > 0.05) return true;
      }
      return false;
    }
    function syncHost(host, remeasureAll = false) {
      const data = details(host);
      let state = states.get(host);
      if (host.isContentEditable || !(data.width > 0) || !data.texts.length || data.style.display === "none" || ["flex", "inline-flex", "grid", "inline-grid"].includes(data.style.display)) {
        if (state) {
          state.slotStyle.textContent = "";
          state.body.replaceChildren(state.plain);
          state.plain.assign(...data.children);
          state.signature = "";
          state.children = data.children;
          state.anchors = [];
        }
        return false;
      }
      if (state && !remeasureAll && state.signature === data.signature && state.children.length === data.children.length && state.children.every((node, index) => node === data.children[index]) && !moved(state.anchors)) return true;
      if (!state) {
        if (host.shadowRoot || typeof host.attachShadow !== "function") return false;
        let shadow;
        try {
          shadow = host.attachShadow({ mode: "open", slotAssignment: "manual" });
        } catch {
          return false;
        }
        const base = host.ownerDocument.createElement("style");
        base.textContent = "svg{" + svgCss + "}text{" + textCss + "}";
        const slotStyle = host.ownerDocument.createElement("style");
        const body = host.ownerDocument.createElement("span");
        body.style.display = "contents";
        const plain = host.ownerDocument.createElement("slot");
        shadow.append(base, slotStyle, body);
        state = { slotStyle, body, plain, signature: "", children: [], anchors: [] };
        states.set(host, state);
      }
      state.slotStyle.textContent = "slot.akari-outline-text{-webkit-text-stroke:0 transparent;}";
      const fragment = host.ownerDocument.createDocumentFragment();
      const measurements = [];
      const assignments = [];
      for (const child of data.children) {
        const slot = host.ownerDocument.createElement("slot");
        if (child.nodeType === 3 && child.data.trim()) {
          slot.className = "akari-outline-text";
          const svg2 = makeSvg(host.ownerDocument, child, data, false);
          fragment.appendChild(svg2);
          measurements.push([svg2, child]);
        }
        fragment.appendChild(slot);
        assignments.push([slot, child]);
      }
      state.body.replaceChildren(fragment);
      for (const [slot, child] of assignments) slot.assign(child);
      let measured = true;
      const anchors = [];
      for (const [svg2, child] of measurements) {
        const anchor = split(svg2, child, data);
        if (anchor) anchors.push(anchor);
        else measured = false;
      }
      state.signature = measured ? data.signature : "";
      state.children = data.children;
      state.anchors = anchors;
      return true;
    }
    function sync(root, remeasureAll = false) {
      let count = 0;
      for (const host of hosts(root)) if (syncHost(host, remeasureAll)) count += 1;
      return count;
    }
    function nearby(node, selector) {
      if (!node || node.nodeType !== 1) return false;
      if (node.closest?.(selector)) return true;
      for (const child of node.children || []) {
        if (child.matches?.(selector)) return true;
        for (const grandchild of child.children || []) if (grandchild.matches?.(selector)) return true;
      }
      return false;
    }
    function affectsMutation(record2, selector) {
      if (nearby(record2.target, selector)) return true;
      if (record2.type === "attributes" && record2.attributeName === "contenteditable" && record2.target.querySelector?.(selector)) return true;
      if (record2.type === "characterData") return nearby(record2.target.parentElement, selector);
      if (record2.type !== "childList") return false;
      for (const node of [...record2.addedNodes, ...record2.removedNodes]) {
        if (nearby(node, selector) || node.querySelector?.(selector)) return true;
      }
      return false;
    }
    function install(doc, options = {}) {
      const previous = installs.get(doc) || doc.__akariCaptionOutlineInstall;
      if (previous) return previous;
      const selector = options.selector || ".akari-caption";
      let scheduled = false;
      let disposed = false;
      let remeasureAll = false;
      const run = () => {
        scheduled = false;
        if (disposed) return;
        const remeasure = remeasureAll;
        remeasureAll = false;
        for (const root of doc.querySelectorAll(selector)) sync(root, remeasure);
      };
      const schedule = (remeasure = false) => {
        if (remeasure) remeasureAll = true;
        if (scheduled || disposed) return;
        scheduled = true;
        doc.defaultView.queueMicrotask(run);
      };
      const scheduleRemeasure = () => schedule(true);
      const observer = new doc.defaultView.MutationObserver((records) => {
        if (records.some((record2) => affectsMutation(record2, selector))) schedule();
      });
      observer.observe(doc.documentElement, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["style", "class", "contenteditable"]
      });
      doc.fonts?.addEventListener?.("loadingdone", scheduleRemeasure);
      doc.defaultView.addEventListener("resize", scheduleRemeasure);
      const handle = { observer, run, dispose: () => {
        disposed = true;
        observer.disconnect();
        doc.fonts?.removeEventListener?.("loadingdone", scheduleRemeasure);
        doc.defaultView.removeEventListener("resize", scheduleRemeasure);
        installs.delete(doc);
        if (doc.__akariCaptionOutlineInstall === handle) delete doc.__akariCaptionOutlineInstall;
      } };
      installs.set(doc, handle);
      doc.__akariCaptionOutlineInstall = handle;
      run();
      return handle;
    }
    function bake(root) {
      for (const svg2 of root.querySelectorAll(".akari-caption__outline")) svg2.remove();
      const bakedHosts = [root, ...root.querySelectorAll("[data-akari-outline-original]")];
      for (const host of bakedHosts) {
        if (!host.hasAttribute?.("data-akari-outline-original")) continue;
        const value = host.getAttribute("data-akari-outline-original");
        const priority = host.getAttribute("data-akari-outline-priority") || "";
        if (value) host.style.setProperty("-webkit-text-stroke", value, priority);
        else host.style.removeProperty("-webkit-text-stroke");
        host.removeAttribute("data-akari-outline-original");
        host.removeAttribute("data-akari-outline-priority");
      }
      const entries = hosts(root).map((host) => ({ host, data: details(host) })).filter((entry) => !entry.host.isContentEditable && entry.data.width > 0 && entry.data.texts.length && entry.data.style.display !== "none" && !["flex", "inline-flex", "grid", "inline-grid"].includes(entry.data.style.display));
      for (const { host, data } of entries) {
        for (const child of data.texts) {
          const svg2 = makeSvg(host.ownerDocument, child, data, true);
          child.before(svg2);
          split(svg2, child, data);
        }
        host.setAttribute("data-akari-outline-original", host.style.getPropertyValue("-webkit-text-stroke"));
        host.setAttribute("data-akari-outline-priority", host.style.getPropertyPriority("-webkit-text-stroke"));
        host.style.setProperty("-webkit-text-stroke", "0 transparent");
      }
      return entries.length;
    }
    return { sync, install, bake, affectsMutation };
  }

  // src/caption-clock.ts
  var EPSILON2 = 1e-6;
  function rebaseDisplayedRuns(oldText, newText, runs) {
    const graphemes = (text) => {
      const Segmenter = Reflect.get(Intl, "Segmenter");
      return typeof Segmenter === "function" ? Array.from(new Segmenter(void 0, { granularity: "grapheme" }).segment(text), (part) => part.segment) : Array.from(text);
    };
    const before = graphemes(oldText);
    const after = graphemes(newText);
    let prefix = 0;
    while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
    let suffix = 0;
    while (suffix < before.length - prefix && suffix < after.length - prefix && before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++;
    const oldEnd = before.length - suffix;
    const newEnd = after.length - suffix;
    const delta = newEnd - oldEnd;
    return runs.flatMap((run) => {
      if (run.to <= prefix) return [run];
      if (run.from >= oldEnd) return [{ ...run, from: run.from + delta, to: run.to + delta }];
      if (run.from >= prefix && run.to <= oldEnd && newEnd === prefix) return [];
      const from = run.from < prefix ? run.from : prefix;
      const to = run.to > oldEnd ? run.to + delta : newEnd;
      return from < to ? [{ ...run, from, to }] : [];
    });
  }
  function normalizeCaptionClock(captions, segments) {
    const output = [];
    for (const caption of captions) {
      const legacyOutputCue = caption.clockDomain === "legacy" && segments.some(
        (segment) => segment.kind === "gap" && caption.start >= segment.outStart - EPSILON2 && caption.end <= segment.outEnd + EPSILON2
      );
      const domain = caption.clockDomain === "legacy" ? legacyOutputCue ? "output" : "source" : caption.clockDomain;
      if (domain === "output" || segments.length === 0) {
        output.push({ ...caption, clockDomain: "output" });
        continue;
      }
      const cue = caption;
      const sourceSegments = segments.filter((segment) => segment.kind === "src" && segment.in !== void 0 && segment.out !== void 0 && (caption.clockSourceId === void 0 || segment.src === caption.clockSourceId));
      const projected = typeof cue.text === "string" && cue.words?.length ? projectCaptionWords({
        text: cue.text,
        display_text: cue.displayText ?? cue.text,
        words: cue.words,
        src: cue.clockSourceId
      }, sourceSegments.map((segment) => ({
        src: segment.src,
        in: segment.in,
        out: segment.out
      }))) : null;
      if (projected && !projected.renderable) continue;
      const projectedRuns = projected?.changed && cue.runs ? rebaseDisplayedRuns(cue.displayText ?? cue.text ?? "", projected.displayText, cue.runs) : cue.runs;
      let occurrence = 0;
      for (const segment of sourceSegments) {
        const sourceStart = Math.max(caption.start, segment.in);
        const sourceEnd = Math.min(caption.end, segment.out);
        if (!(sourceEnd - sourceStart > EPSILON2)) continue;
        const speed = typeof segment.speed === "number" && segment.speed > 0 ? segment.speed : 1;
        const projectTime = (sourceTime) => segment.outStart + (sourceTime - (segment.in ?? 0)) / speed;
        occurrence += 1;
        const sourceCueId = caption.sourceCueId ?? caption.id;
        const words = (projected?.words ?? caption.words)?.flatMap((word) => {
          const wordStart = Math.max(word.start, sourceStart);
          const wordEnd = Math.min(word.end, sourceEnd);
          return wordEnd - wordStart > EPSILON2 ? [{ ...word, start: projectTime(wordStart), end: projectTime(wordEnd) }] : [];
        });
        output.push({
          ...caption,
          ...projected?.changed ? {
            text: projected.displayText,
            originalSourceText: cue.text,
            ...cue.displayText !== void 0 ? { displayText: projected.displayText } : {},
            ...cue.runs ? { runs: projectedRuns } : {}
          } : {},
          ...caption.id ? { id: `${caption.id}-output-${occurrence}` } : {},
          ...sourceCueId ? { sourceCueId } : {},
          start: projectTime(sourceStart),
          end: projectTime(sourceEnd),
          ...words && words.length > 0 ? { words } : { words: void 0 },
          clockDomain: "output"
        });
      }
    }
    return output.sort((left, right) => left.start - right.start || left.end - right.end);
  }
  function captionClockDomainOf(raw) {
    const clockDomain = raw?.time_domain === "source" || raw?.time_domain === "output" ? raw.time_domain : "legacy";
    return {
      clockDomain,
      ...typeof raw?.src === "string" && raw.src ? { clockSourceId: raw.src } : {}
    };
  }

  // src/transition-visual.ts
  function computeTransitionVisual(previewKind, rawProgress, fallbackName = "") {
    const clamp01 = (value) => Math.max(0, Math.min(1, value));
    const progress = clamp01(Number.isFinite(rawProgress) ? rawProgress : 0);
    const mid = 1 - Math.abs(2 * progress - 1);
    const percent = (value) => `${value * 100}%`;
    const translateX = (value) => `translateX(${percent(value)})`;
    const translateY = (value) => `translateY(${percent(value)})`;
    const base = {
      progress,
      engine: "none",
      blurStdDeviationRatio: 0,
      pixelBlockRatio: 0,
      dissolveVisibleRatio: 0,
      outgoingOpacity: 1,
      incomingOpacity: 1,
      incomingClipPath: "none",
      outgoingTransform: "",
      incomingTransform: "",
      outgoingMask: "none",
      incomingMask: "none",
      outgoingFilter: "none",
      incomingFilter: "none",
      plateOpacity: 0,
      plateColor: "transparent",
      zSwap: false,
      fallbackLabel: ""
    };
    const cross = () => ({
      ...base,
      outgoingOpacity: 1 - progress,
      incomingOpacity: progress
    });
    if (previewKind === "blur") {
      return { ...cross(), engine: "directional-blur", blurStdDeviationRatio: mid * 0.075 };
    }
    if (previewKind === "pixelize") {
      return { ...cross(), engine: "pixelize", pixelBlockRatio: mid / 22 };
    }
    if (previewKind === "dissolve") {
      return { ...base, engine: "noise-dissolve", dissolveVisibleRatio: progress };
    }
    if (previewKind === "fade") return cross();
    if (previewKind === "fade-black" || previewKind === "fade-white") {
      return {
        ...cross(),
        plateOpacity: clamp01(Math.min(progress / 0.18, (1 - progress) / 0.7)),
        plateColor: previewKind === "fade-white" ? "#fff" : "#000"
      };
    }
    if (previewKind === "fade-grays") {
      const filter = `grayscale(${mid})`;
      return { ...cross(), outgoingFilter: filter, incomingFilter: filter };
    }
    const hidden = 1 - progress;
    if (previewKind === "wipe-left") return { ...base, incomingClipPath: `inset(0 0 0 ${percent(hidden)})` };
    if (previewKind === "wipe-right") return { ...base, incomingClipPath: `inset(0 ${percent(hidden)} 0 0)` };
    if (previewKind === "wipe-up") return { ...base, incomingClipPath: `inset(${percent(hidden)} 0 0 0)` };
    if (previewKind === "wipe-down") return { ...base, incomingClipPath: `inset(0 0 ${percent(hidden)} 0)` };
    if (previewKind === "slide-left") {
      return { ...base, outgoingTransform: translateX(-progress), incomingTransform: translateX(hidden) };
    }
    if (previewKind === "slide-right") {
      return { ...base, outgoingTransform: translateX(progress), incomingTransform: translateX(-hidden) };
    }
    if (previewKind === "slide-up") {
      return { ...base, outgoingTransform: translateY(-progress), incomingTransform: translateY(hidden) };
    }
    if (previewKind === "slide-down") {
      return { ...base, outgoingTransform: translateY(progress), incomingTransform: translateY(-hidden) };
    }
    if (previewKind === "cover-left") return { ...base, incomingTransform: translateX(hidden) };
    if (previewKind === "cover-right") return { ...base, incomingTransform: translateX(-hidden) };
    if (previewKind === "cover-up") return { ...base, incomingTransform: translateY(hidden) };
    if (previewKind === "cover-down") return { ...base, incomingTransform: translateY(-hidden) };
    if (previewKind === "reveal-left") {
      return { ...base, outgoingTransform: translateX(-progress), zSwap: true };
    }
    if (previewKind === "reveal-right") {
      return { ...base, outgoingTransform: translateX(progress), zSwap: true };
    }
    if (previewKind === "reveal-up") {
      return { ...base, outgoingTransform: translateY(-progress), zSwap: true };
    }
    if (previewKind === "reveal-down") {
      return { ...base, outgoingTransform: translateY(progress), zSwap: true };
    }
    if (previewKind === "circle-open") {
      const c = progress * 170 - 35;
      return {
        ...base,
        incomingMask: `radial-gradient(circle farthest-corner, #000 ${c - 35}%, transparent ${c + 35}%)`
      };
    }
    if (previewKind === "circle-close") {
      const c = (1 - progress) * 170 - 35;
      return {
        ...base,
        outgoingMask: `radial-gradient(circle farthest-corner, #000 ${c - 35}%, transparent ${c + 35}%)`,
        zSwap: true
      };
    }
    if (previewKind === "radial") {
      const c = progress * 424 - 32;
      return {
        ...base,
        incomingMask: `conic-gradient(from 0deg, #000 ${c - 16}deg, transparent ${c + 16}deg)`
      };
    }
    if (previewKind === "zoom-in") {
      return {
        ...base,
        outgoingOpacity: progress < 0.6 ? 1 : 1 - (progress - 0.6) / 0.4,
        outgoingTransform: `scale(${1 + 1.5 * progress})`,
        outgoingFilter: `blur(${6 * progress}px)`,
        zSwap: true
      };
    }
    if (previewKind === "squeeze-h") {
      return { ...base, outgoingTransform: `scaleY(${1 - progress})`, zSwap: true };
    }
    if (previewKind === "squeeze-v") {
      return { ...base, outgoingTransform: `scaleX(${1 - progress})`, zSwap: true };
    }
    return {
      ...cross(),
      fallbackLabel: `${fallbackName || previewKind} \u2014 \u30D7\u30EC\u30D3\u30E5\u30FC\u8FD1\u4F3C\u306A\u3057`
    };
  }

  // src/envelope.ts
  function audioFadeProgress(shape, progress) {
    const p = Math.min(1, Math.max(0, progress));
    switch (shape ?? "linear") {
      case "equal_power":
        return Math.sin(p * Math.PI / 2);
      case "s_curve":
        return (1 - Math.cos(p * Math.PI)) / 2;
      case "slow":
        return p * p;
      default:
        return p;
    }
  }
  function audioFadeMultiplier(localSeconds, durationSeconds, fadeInSeconds, fadeOutSeconds, inShape, outShape) {
    const duration = Math.max(0, durationSeconds);
    const fadeIn = Math.min(Math.max(0, fadeInSeconds), duration / 2);
    const fadeOut = Math.min(Math.max(0, fadeOutSeconds), duration / 2);
    let value = 1;
    if (fadeIn > 0 && localSeconds < fadeIn) value = Math.min(value, audioFadeProgress(inShape, localSeconds / fadeIn));
    if (fadeOut > 0 && localSeconds > duration - fadeOut) {
      value = Math.min(value, audioFadeProgress(outShape, (duration - localSeconds) / fadeOut));
    }
    return Math.min(1, Math.max(0, value));
  }
  function audioFadeGainEvents(durationSeconds, fadeInSeconds, fadeOutSeconds, inShape, outShape) {
    const duration = Math.max(0, durationSeconds);
    const fadeIn = Math.min(Math.max(0, fadeInSeconds), duration / 2);
    const fadeOut = Math.min(Math.max(0, fadeOutSeconds), duration / 2);
    const times = /* @__PURE__ */ new Set([0, duration]);
    for (let index = 0; index <= 16; index += 1) {
      if (fadeIn > 0) times.add(fadeIn * index / 16);
      if (fadeOut > 0) times.add(duration - fadeOut + fadeOut * index / 16);
    }
    return [...times].sort((a, b) => a - b).map((offsetSec, index) => ({
      offsetSec,
      value: audioFadeMultiplier(offsetSec, duration, fadeIn, fadeOut, inShape, outShape),
      method: index === 0 ? "set" : "linear"
    }));
  }
  function audioFadeFfmpegCurve(shape) {
    switch (shape ?? "linear") {
      case "equal_power":
        return "qsin";
      case "s_curve":
        return "hsin";
      case "slow":
        return "qua";
      default:
        return "tri";
    }
  }
  function projectAudioFadeShapes(audio, tracks) {
    if (!Array.isArray(tracks)) return audio;
    const rawItems = tracks.flatMap((track) => track?.lane === "audio" && Array.isArray(track.items) ? track.items : []).filter((item) => item && typeof item === "object");
    const shapes = (item) => {
      const result = {};
      for (const edge of ["in", "out"]) {
        const field = `fade_${edge}_shape`;
        const value = item?.[field];
        if (value === "linear" || value === "equal_power" || value === "s_curve" || value === "slow") {
          result[field] = value;
        }
      }
      return result;
    };
    if (!rawItems.some((item) => Object.keys(shapes(item)).length > 0)) return audio;
    const byId = new Map(rawItems.filter((item) => typeof item.id === "string").map((item) => [item.id, shapes(item)]));
    const bgmItems = rawItems.filter((item) => item.role === "bgm");
    const map = (items, role) => Array.isArray(items) ? items.map((item, index) => {
      if (!item || typeof item !== "object") return item;
      const declared = role === "bgm" ? shapes(bgmItems[index]) : byId.get(item.id);
      return declared && Object.keys(declared).length > 0 ? { ...item, ...declared } : item;
    }) : items;
    const next = { ...audio };
    if (audio["bgm"] && bgmItems.length > 0) {
      const declared = shapes(bgmItems[0]);
      if (Object.keys(declared).length > 0) next.bgm = { ...audio["bgm"], ...declared };
    }
    for (const role of ["bgms", "sfx", "narration", "speech"]) {
      if (audio[role] !== void 0) next[role] = map(audio[role], role === "bgms" ? "bgm" : role);
    }
    return next;
  }
  var DEFAULT_DUCK_DB = -12;
  var DEFAULT_DUCK_ATTACK_SEC = 0.3;
  var DEFAULT_DUCK_RELEASE_SEC = 0.8;
  var DEFAULT_DUCK_KEYS = ["narration", "speech"];
  var SAMPLE_STEP_SEC = 0.02;
  var MIN_LINEAR_GAIN = 1e-4;
  var CUBIC_BEZIER_PATTERN = /^cubic-bezier\(\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*,\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*,\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*,\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*\)$/iu;
  function easingProgress(easing, progress) {
    const value = clamp2(progress);
    switch (easing ?? "linear") {
      case "hold":
        return 0;
      case "ease-in-out":
      case "in-out-cubic":
        return value < 0.5 ? 4 * value * value * value : 1 - (-2 * value + 2) ** 3 / 2;
      case "in-quad":
        return value * value;
      case "out-quad":
        return 1 - (1 - value) ** 2;
      case "in-out-quad":
        return value < 0.5 ? 2 * value * value : 1 - (-2 * value + 2) ** 2 / 2;
      case "in-cubic":
        return value ** 3;
      case "out-cubic":
        return 1 - (1 - value) ** 3;
      case "in-quart":
        return value ** 4;
      case "out-quart":
        return 1 - (1 - value) ** 4;
      case "in-out-quart":
        return value < 0.5 ? 8 * value ** 4 : 1 - (-2 * value + 2) ** 4 / 2;
      case "in-expo":
        return value === 0 ? 0 : 2 ** (10 * value - 10);
      case "out-expo":
        return value === 1 ? 1 : 1 - 2 ** (-10 * value);
      case "in-out-expo":
        if (value === 0 || value === 1) return value;
        return value < 0.5 ? 2 ** (20 * value - 10) / 2 : (2 - 2 ** (-20 * value + 10)) / 2;
      case "in-back": {
        const c1 = 1.70158;
        return (c1 + 1) * value ** 3 - c1 * value ** 2;
      }
      case "out-back": {
        const c1 = 1.70158;
        return 1 + (c1 + 1) * (value - 1) ** 3 + c1 * (value - 1) ** 2;
      }
      case "in-out-back": {
        const c2 = 1.70158 * 1.525;
        return value < 0.5 ? (2 * value) ** 2 * ((c2 + 1) * 2 * value - c2) / 2 : ((2 * value - 2) ** 2 * ((c2 + 1) * (value * 2 - 2) + c2) + 2) / 2;
      }
      case "out-bounce": {
        const n1 = 7.5625;
        const d1 = 2.75;
        if (value < 1 / d1) return n1 * value * value;
        if (value < 2 / d1) {
          const shifted2 = value - 1.5 / d1;
          return n1 * shifted2 * shifted2 + 0.75;
        }
        if (value < 2.5 / d1) {
          const shifted2 = value - 2.25 / d1;
          return n1 * shifted2 * shifted2 + 0.9375;
        }
        const shifted = value - 2.625 / d1;
        return n1 * shifted * shifted + 0.984375;
      }
      case "out-elastic":
        if (value === 0 || value === 1) return value;
        return 2 ** (-10 * value) * Math.sin((value * 10 - 0.75) * (2 * Math.PI / 3)) + 1;
      case "linear":
        return value;
      default: {
        const match = typeof easing === "string" ? easing.match(CUBIC_BEZIER_PATTERN) : null;
        if (!match) return value;
        return cubicBezierAt(value, ...match.slice(1).map(Number));
      }
    }
  }
  function evaluateEnvelopeDb(points, t) {
    const usable = normalizedPoints(points);
    if (usable.length === 0) return 0;
    if (t <= usable[0].t) return usable[0].gainDb;
    const last = usable[usable.length - 1];
    if (t >= last.t) return last.gainDb;
    for (let index = 1; index < usable.length; index += 1) {
      const end = usable[index];
      if (t >= end.t) continue;
      const start = usable[index - 1];
      const span = end.t - start.t;
      if (!(span > 0)) return end.gainDb;
      const coefficient = easingProgress(end.easing, (t - start.t) / span);
      return start.gainDb + (end.gainDb - start.gainDb) * coefficient;
    }
    return last.gainDb;
  }
  function composeEnvelopesDb(a, b) {
    const left = normalizedPoints(a);
    const right = normalizedPoints(b);
    if (left.length === 0) return right;
    if (right.length === 0) return left;
    const boundaries = [...new Set([...left, ...right].map((point2) => point2.t))].sort((x, y) => x - y);
    const times = new Set(boundaries);
    for (let index = 1; index < boundaries.length; index += 1) {
      const start = boundaries[index - 1];
      const end = boundaries[index];
      if (!isNonLinearAt(left, (start + end) / 2) && !isNonLinearAt(right, (start + end) / 2)) continue;
      for (let at = start + SAMPLE_STEP_SEC; at < end - 1e-9; at += SAMPLE_STEP_SEC) {
        times.add(Number(at.toFixed(9)));
      }
    }
    return [...times].sort((x, y) => x - y).map((t) => ({
      t,
      gainDb: evaluateEnvelopeDb(left, t) + evaluateEnvelopeDb(right, t)
    }));
  }
  function envelopeToGainEvents(points) {
    const usable = normalizedPoints(points);
    if (usable.length === 0) return [];
    const events = [{
      offsetSec: usable[0].t,
      value: dbToLinear(usable[0].gainDb),
      method: "set"
    }];
    for (let index = 1; index < usable.length; index += 1) {
      const start = usable[index - 1];
      const end = usable[index];
      const easing = end.easing ?? "linear";
      if (easing === "hold") {
        events.push({ offsetSec: end.t, value: dbToLinear(end.gainDb), method: "set" });
        continue;
      }
      if (easing === "linear") {
        events.push({ offsetSec: end.t, value: dbToLinear(end.gainDb), method: "exponential" });
        continue;
      }
      for (let at = start.t + SAMPLE_STEP_SEC; at < end.t - 1e-9; at += SAMPLE_STEP_SEC) {
        events.push({
          offsetSec: Number(at.toFixed(9)),
          value: dbToLinear(evaluateEnvelopeDb(usable, at)),
          method: "exponential"
        });
      }
      events.push({ offsetSec: end.t, value: dbToLinear(end.gainDb), method: "exponential" });
    }
    return events;
  }
  function sampleEnvelopeLinear(points, options) {
    const sampleRate = Number.isFinite(options.sampleRate) && options.sampleRate > 0 ? options.sampleRate : 48e3;
    const durationSec = Number.isFinite(options.durationSec) && options.durationSec > 0 ? options.durationSec : 0;
    const samples = new Float32Array(Math.ceil(sampleRate * durationSec));
    for (let index = 0; index < samples.length; index += 1) {
      samples[index] = dbToLinear(evaluateEnvelopeDb(points, index / sampleRate));
    }
    return samples;
  }
  function computeDuckEnvelope(intervals, options) {
    const duckDb = finiteInRange(options.duckDb, -40, 0, DEFAULT_DUCK_DB);
    const attackSec = finiteInRange(options.attackSec, 0, 2, DEFAULT_DUCK_ATTACK_SEC);
    const releaseSec = finiteInRange(options.releaseSec, 0, 5, DEFAULT_DUCK_RELEASE_SEC);
    const clipStartSec = Number.isFinite(options.clipStartSec) ? Math.max(0, options.clipStartSec) : 0;
    const clipDurationSec = Number.isFinite(options.clipDurationSec) ? Math.max(0, options.clipDurationSec) : 0;
    if (!(clipDurationSec > 0)) return [];
    const merged = mergeIntervals(intervals, attackSec + releaseSec);
    if (merged.length === 0) return [];
    const absolute = [];
    for (const interval of merged) {
      const rampStart = Math.max(0, interval.startSec - attackSec);
      if (rampStart < interval.startSec) absolute.push({ t: rampStart, gainDb: 0 });
      absolute.push({ t: interval.startSec, gainDb: duckDb, easing: rampStart < interval.startSec ? "linear" : "hold" });
      if (releaseSec > 0) {
        absolute.push({ t: interval.endSec, gainDb: duckDb, easing: "hold" });
        absolute.push({ t: interval.endSec + releaseSec, gainDb: 0, easing: "linear" });
      } else {
        absolute.push({ t: interval.endSec, gainDb: 0, easing: "hold" });
      }
    }
    const normalized = normalizedPoints(absolute);
    const clipEndSec = clipStartSec + clipDurationSec;
    const active = merged.some((interval) => interval.startSec < clipEndSec + releaseSec && interval.endSec > Math.max(0, clipStartSec - attackSec));
    if (!active) return [];
    const clippedTimes = [
      clipStartSec,
      ...normalized.filter((point2) => point2.t > clipStartSec && point2.t < clipEndSec).map((point2) => point2.t),
      clipEndSec
    ];
    return [...new Set(clippedTimes)].sort((a, b) => a - b).map((t) => ({
      t: t - clipStartSec,
      gainDb: evaluateEnvelopeDb(normalized, t),
      ...easingAtExactPoint(normalized, t)
    }));
  }
  function normalizedPoints(points) {
    const sorted = points.filter((point2) => point2 && Number.isFinite(point2.t) && point2.t >= 0 && Number.isFinite(point2.gainDb)).map((point2) => ({ ...point2 })).sort((a, b) => a.t - b.t);
    const result = [];
    for (const point2 of sorted) {
      if (result.length > 0 && Math.abs(result[result.length - 1].t - point2.t) <= 1e-9) result[result.length - 1] = point2;
      else result.push(point2);
    }
    return result;
  }
  function isNonLinearAt(points, t) {
    for (let index = 1; index < points.length; index += 1) {
      if (t < points[index].t) {
        const easing = points[index].easing ?? "linear";
        return easing !== "linear" && easing !== "hold";
      }
    }
    return false;
  }
  function mergeIntervals(intervals, maximumGapSec) {
    const sorted = intervals.filter((interval) => interval && Number.isFinite(interval.startSec) && Number.isFinite(interval.endSec) && interval.startSec >= 0 && interval.endSec > interval.startSec).map((interval) => ({ ...interval })).sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
    const merged = [];
    for (const interval of sorted) {
      const last = merged[merged.length - 1];
      if (last && interval.startSec - last.endSec < maximumGapSec) last.endSec = Math.max(last.endSec, interval.endSec);
      else if (last && interval.startSec <= last.endSec) last.endSec = Math.max(last.endSec, interval.endSec);
      else merged.push(interval);
    }
    return merged;
  }
  function easingAtExactPoint(points, t) {
    const point2 = points.find((candidate) => Math.abs(candidate.t - t) <= 1e-9);
    return point2?.easing ? { easing: point2.easing } : {};
  }
  function dbToLinear(db) {
    return Math.max(MIN_LINEAR_GAIN, 10 ** (db / 20));
  }
  function finiteInRange(value, minimum, maximum, fallback) {
    return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum ? value : fallback;
  }
  function clamp2(value, minimum = 0, maximum = 1) {
    return Math.min(maximum, Math.max(minimum, value));
  }
  function cubicCoordinateAt(parameter, first, second) {
    const inverse = 1 - parameter;
    return 3 * inverse * inverse * parameter * first + 3 * inverse * parameter * parameter * second + parameter * parameter * parameter;
  }
  function cubicBezierAt(progress, x1, y1, x2, y2) {
    if (![x1, y1, x2, y2].every(Number.isFinite) || x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) return progress;
    if (x1 === y1 && x2 === y2) return progress;
    let lower = 0;
    let upper = 1;
    for (let index = 0; index < 32; index += 1) {
      const parameter = (lower + upper) / 2;
      if (cubicCoordinateAt(parameter, x1, x2) < progress) lower = parameter;
      else upper = parameter;
    }
    return cubicCoordinateAt((lower + upper) / 2, y1, y2);
  }

  // src/ducking.ts
  var STATIC_DUCK_GAIN_DB = DEFAULT_DUCK_DB;
  function computeDuckIntervals(sources) {
    return sources.filter(
      (s) => Number.isFinite(s.t) && s.t >= 0 && Number.isFinite(s.durationSec) && s.durationSec > 0
    ).map((s) => ({ startSec: s.t, endSec: s.t + s.durationSec }));
  }
  function isWithinDuckInterval(intervals, atSec) {
    return intervals.some((iv) => atSec >= iv.startSec && atSec < iv.endSec);
  }

  // src/audio-ownership.ts
  function isAudioItemAudible(track, item) {
    return track?.muted !== true && item?.mute !== true;
  }
  function isCutAudioAudible(cut, track) {
    return cut.audio !== false && isAudioItemAudible(track, cut);
  }
  function isLayerAudioAudible(layer, track) {
    return layer.kind === "video" && layer.isImage !== true && typeof layer.src === "string" && layer.src.length > 0 && !/\.(?:png|jpe?g|webp|bmp|gif|svg)(?:[?#].*)?$/iu.test(layer.src) && isCutAudioAudible(layer, track);
  }

  // src/audio-schedule.ts
  function buildWebAudioSchedule(input) {
    const warnings = [];
    const timelineDurationSec = finitePositive2(input.timelineDurationSec) ? input.timelineDurationSec : 0;
    const startAtSec = Math.max(0, Math.min(
      timelineDurationSec,
      Number.isFinite(input.startAtSec) ? input.startAtSec : 0
    ));
    const audio = input.audio;
    if (!audio || timelineDurationSec <= 0 || startAtSec >= timelineDurationSec) {
      return { timelineDurationSec, startAtSec, items: [], duckIntervals: [], warnings };
    }
    const narration = resolveTimedItems("narration", audio.narration, timelineDurationSec, warnings);
    const sfx = resolveTimedItems("sfx", audio.sfx, timelineDurationSec, warnings);
    const narrationIntervals = computeDuckIntervals(narration.filter((item) => item.spec.duckKey !== true).map((item) => ({
      t: item.t,
      durationSec: item.itemDurationSec
    })));
    const duckKeys = normalizedDuckKeys(audio.duck_keys);
    const speechIntervals = [
      ...input.duckKeyIntervals ?? input.speechKeyIntervals ?? [],
      ...computeDuckIntervals(narration.filter((item) => item.spec.duckKey === true).map((item) => ({
        t: item.t,
        durationSec: item.itemDurationSec
      })))
    ];
    const duckIntervals = mergeDuckIntervals([
      ...duckKeys.includes("narration") ? narrationIntervals : [],
      ...duckKeys.includes("speech") ? speechIntervals : []
    ]);
    const warnUnduckedTarget = (id, clipStartSec, clipDurationSec) => {
      if (duckKeys.length === 0) return;
      const label = `audio ducking target ${id} (duck_keys: ${JSON.stringify(duckKeys)})`;
      if (duckIntervals.length === 0) {
        warnings.push(`${label}: no duck key intervals are available; ducking was not applied`);
      } else if (!duckIntervals.some((interval) => interval.startSec < clipStartSec + clipDurationSec && interval.endSec > clipStartSec)) {
        warnings.push(`${label}: duck key intervals do not overlap the clip; ducking was not applied`);
      }
    };
    const items = [];
    for (const bgm of audio.bgms ?? (audio.bgm ? [audio.bgm] : [])) {
      if (bgm && isAudioItemAudible(void 0, bgm)) {
        const scheduled = scheduleBgm(bgm, timelineDurationSec, startAtSec, duckIntervals, warnings);
        if (scheduled) items.push(scheduled);
        if (bgm.ducking === true && finitePositive2(bgm.durationSec)) {
          const clipStartSec = typeof bgm.t === "number" && Number.isFinite(bgm.t) && bgm.t > 0 ? bgm.t : 0;
          const clipDurationSec = finitePositive2(bgm.duration) ? Math.min(timelineDurationSec - clipStartSec, bgm.duration) : timelineDurationSec - clipStartSec;
          if (clipDurationSec > 0) {
            warnUnduckedTarget(
              typeof bgm.id === "string" && bgm.id ? bgm.id : "bgm",
              clipStartSec,
              clipDurationSec
            );
          }
        }
        if (bgm.ducking === void 0 && duckKeys.length > 0 && finitePositive2(bgm.durationSec)) {
          const clipStartSec = typeof bgm.t === "number" && Number.isFinite(bgm.t) && bgm.t > 0 ? bgm.t : 0;
          const clipDurationSec = finitePositive2(bgm.duration) ? Math.min(timelineDurationSec - clipStartSec, bgm.duration) : timelineDurationSec - clipStartSec;
          if (clipDurationSec > 0 && duckIntervals.some((interval) => interval.startSec < clipStartSec + clipDurationSec && interval.endSec > clipStartSec)) {
            warnings.push(`audio bgm ${typeof bgm.id === "string" && bgm.id ? bgm.id : "bgm"} overlaps duck key intervals (duck_keys: ${JSON.stringify(duckKeys)}) but ducking is not enabled; set "ducking": true on the item to duck it under narration`);
          }
        }
      }
    }
    for (const item of sfx) {
      const scheduled = scheduleTimed(item, timelineDurationSec, startAtSec, duckIntervals);
      if (scheduled) items.push(scheduled);
      if (item.spec.ducking === true) {
        warnUnduckedTarget(
          item.id,
          item.t,
          Math.min(item.itemDurationSec, timelineDurationSec - item.t)
        );
      }
    }
    for (const item of narration) {
      const scheduled = scheduleTimed(item, timelineDurationSec, startAtSec, duckIntervals);
      if (scheduled) items.push(scheduled);
    }
    for (const speech of audio.speech ?? []) {
      const scheduled = scheduleSpeech(speech, timelineDurationSec, startAtSec, warnings);
      if (scheduled) items.push(scheduled);
    }
    return { timelineDurationSec, startAtSec, items, duckIntervals, warnings };
  }
  function resolveTimedItems(kind, specs, timelineDurationSec, warnings) {
    if (!Array.isArray(specs)) return [];
    const resolved = [];
    for (let index = 0; index < specs.length; index += 1) {
      const spec = specs[index];
      if (!isAudioItemAudible(void 0, spec)) continue;
      const id = typeof spec?.id === "string" && spec.id ? spec.id : `${kind}-${index + 1}`;
      const label = `${kind} ${id}`;
      if (!spec || !finitePositive2(spec.durationSec)) {
        warnings.push(`${label}: decoded duration is invalid; skipped`);
        continue;
      }
      if (typeof spec.t !== "number" || !Number.isFinite(spec.t) || spec.t < 0 || spec.t >= timelineDurationSec) {
        warnings.push(`${label}: t is outside timeline duration; skipped`);
        continue;
      }
      const gainDb = normalizedGainDb(spec, label, warnings);
      if (gainDb === null) continue;
      const sidecar = validSidecar(spec.sidecar);
      if (spec.sidecar && !sidecar) warnings.push(`${label}: sidecar declaration is invalid; using source`);
      const playbackRate = kind === "sfx" && !sidecar && finiteClipSpeed(spec.speed) ? spec.speed : 1;
      const trim = sidecar ? { sourceOffsetSec: 0, durationSec: sidecar.durationSec } : resolveTrim(kind, spec, label, warnings);
      if (!trim) continue;
      resolved.push({
        spec,
        id,
        kind,
        t: spec.t,
        track: normalizedTrack(spec.track),
        materialDurationSec: spec.durationSec,
        sourceOffsetSec: trim.sourceOffsetSec,
        itemDurationSec: spec.duckKey === true && finitePositive2(spec.duration) ? Math.min(spec.duration, trim.durationSec / playbackRate) : sidecar ? trim.durationSec : trim.durationSec / playbackRate,
        playbackRate,
        gainDb
      });
    }
    return resolved;
  }
  function resolveTrim(kind, spec, label, warnings) {
    const materialDurationSec = spec.durationSec;
    let sourceOffsetSec = finiteNonNegative2(spec.in) ? spec.in : 0;
    if (sourceOffsetSec >= materialDurationSec) {
      if (kind === "sfx") {
        warnings.push(`${label}: in is at or beyond decoded duration; skipped`);
        return null;
      }
      warnings.push(`${label}: in is at or beyond decoded duration; clamped to 0s`);
      sourceOffsetSec = 0;
    }
    let outSec = finitePositive2(spec.out) ? spec.out : materialDurationSec;
    if (outSec > materialDurationSec) {
      warnings.push(`${label}: out exceeds decoded duration; clamped to material end`);
      outSec = materialDurationSec;
    }
    if (outSec <= sourceOffsetSec) {
      warnings.push(`${label}: out <= in after clamping; skipped`);
      return null;
    }
    return { sourceOffsetSec, durationSec: outSec - sourceOffsetSec };
  }
  function scheduleTimed(item, timelineDurationSec, startAtSec, duckIntervals) {
    const itemEndSec = item.t + item.itemDurationSec;
    if (itemEndSec <= startAtSec) return null;
    const delaySec = Math.max(0, item.t - startAtSec);
    const elapsedIntoItemSec = Math.max(0, startAtSec - item.t);
    const durationSec = Math.min(
      item.itemDurationSec - elapsedIntoItemSec,
      timelineDurationSec - startAtSec - delaySec
    );
    if (!(durationSec > 0)) return null;
    const timelineStartSec = startAtSec + delaySec;
    const baseGain = dbToLinear2(item.gainDb);
    const fadeWindowSec = item.kind === "sfx" ? item.itemDurationSec : Math.min(item.itemDurationSec, Math.max(0, timelineDurationSec - item.t));
    const gainEvents = fadeGainEvents(
      item.spec.fade_in ?? item.spec.fadeIn,
      item.spec.fade_out ?? item.spec.fadeOut,
      fadeWindowSec,
      elapsedIntoItemSec,
      durationSec,
      baseGain
    );
    return {
      kind: item.kind,
      id: item.id,
      track: item.track,
      timelineStartSec,
      timelineEndSec: timelineStartSec + durationSec,
      delaySec,
      sourceOffsetSec: item.sourceOffsetSec + elapsedIntoItemSec * item.playbackRate,
      durationSec,
      playbackRate: item.playbackRate,
      sourceDurationSec: durationSec * item.playbackRate,
      loop: false,
      gainDb: item.gainDb,
      gainEvents,
      envelopeEvents: scheduledEnvelopeEvents(
        item.spec,
        item.t,
        item.itemDurationSec,
        elapsedIntoItemSec,
        durationSec,
        item.kind === "sfx" ? duckIntervals : []
      )
    };
  }
  function scheduleBgm(spec, timelineDurationSec, startAtSec, duckIntervals, warnings) {
    const label = "bgm";
    if (!finitePositive2(spec.durationSec)) {
      warnings.push(`${label}: decoded duration is invalid; skipped`);
      return null;
    }
    const gainDb = normalizedGainDb(spec, label, warnings);
    if (gainDb === null) return null;
    const timelineT = typeof spec.t === "number" && Number.isFinite(spec.t) && spec.t > 0 ? spec.t : 0;
    if (timelineT >= timelineDurationSec) return null;
    const itemEndSec = finitePositive2(spec.duration) ? Math.min(timelineDurationSec, timelineT + spec.duration) : timelineDurationSec;
    if (startAtSec >= itemEndSec) return null;
    const sidecar = validSidecar(spec.sidecar);
    if (spec.sidecar && !sidecar) warnings.push(`${label}: sidecar declaration is invalid; using source`);
    const materialDurationSec = sidecar ? sidecar.durationSec : spec.durationSec;
    const playbackRate = sidecar ? 1 : finiteClipSpeed(spec.speed) ? spec.speed : 1;
    let materialInSec = sidecar ? 0 : finiteNonNegative2(spec.in) ? spec.in : 0;
    if (materialInSec >= materialDurationSec) {
      warnings.push(`${label}: in is at or beyond decoded duration; clamped to 0s`);
      materialInSec = 0;
    }
    const loop = spec.loop !== false;
    const delaySec = Math.max(0, timelineT - startAtSec);
    const elapsedSec = Math.max(0, startAtSec - timelineT);
    let sourceOffsetSec = materialInSec + elapsedSec * playbackRate;
    if (loop) {
      sourceOffsetSec = positiveModulo(sourceOffsetSec, materialDurationSec);
    } else if (sourceOffsetSec >= materialDurationSec) {
      return null;
    }
    const timelineStartSec = startAtSec + delaySec;
    const timelineAvailableSec = itemEndSec - timelineStartSec;
    const durationSec = Math.min(
      timelineAvailableSec,
      loop ? timelineAvailableSec : (materialDurationSec - sourceOffsetSec) / playbackRate
    );
    if (!(durationSec > 0)) return null;
    const baseGain = dbToLinear2(gainDb);
    return {
      kind: "bgm",
      id: typeof spec.id === "string" && spec.id ? spec.id : "bgm",
      track: normalizedTrack(spec.track),
      timelineStartSec,
      timelineEndSec: timelineStartSec + durationSec,
      delaySec,
      sourceOffsetSec,
      durationSec,
      playbackRate,
      sourceDurationSec: durationSec * playbackRate,
      loop,
      gainDb,
      gainEvents: bgmFadeGainEvents(
        spec.fadeIn,
        spec.fadeOut,
        itemEndSec,
        timelineStartSec,
        durationSec,
        baseGain
      ),
      envelopeEvents: scheduledEnvelopeEvents(
        spec,
        timelineT,
        itemEndSec - timelineT,
        elapsedSec,
        durationSec,
        duckIntervals
      )
    };
  }
  function scheduleSpeech(spec, timelineDurationSec, startAtSec, warnings) {
    const id = typeof spec?.id === "string" && spec.id ? spec.id : "speech";
    const label = `speech ${id}`;
    if (!spec || typeof spec.src !== "string" || !spec.src || !finiteNonNegative2(spec.atSec) || !finitePositive2(spec.durationSec) || !finiteNonNegative2(spec.inSec) || !finitePositive2(spec.outSec) || spec.outSec <= spec.inSec || !finitePositive2(spec.speed) || !finitePositive2(spec.materialDurationSec)) {
      warnings.push(`${label}: declaration is invalid; skipped`);
      return null;
    }
    if (spec.atSec >= timelineDurationSec) return null;
    const gainDb = normalizedGainDb(spec, label, warnings);
    if (gainDb === null) return null;
    const sidecar = validSidecar(spec.sidecar);
    if (spec.sidecar && !sidecar) warnings.push(`${label}: sidecar declaration is invalid; using source`);
    const atempo = spec.atempo && typeof spec.atempo.path === "string" && spec.atempo.path && finitePositive2(spec.atempo.durationSec) ? spec.atempo : void 0;
    if (spec.atempo && !atempo) warnings.push(`${label}: atempo declaration is invalid; using source playbackRate`);
    const baked = sidecar ?? atempo;
    const crossfadeInSec = finitePositive2(spec.crossfadeInSec) ? spec.crossfadeInSec : 0;
    const crossfadeOutSec = finitePositive2(spec.crossfadeOutSec) ? spec.crossfadeOutSec : 0;
    const incomingLeadSec = spec.fadeInAtStart ? 0 : crossfadeInSec;
    const effectiveAtSec = spec.atSec - incomingLeadSec;
    const effectiveDurationSec = spec.durationSec + incomingLeadSec;
    const playbackRate = baked ? 1 : spec.speed;
    const padBeforeSec = sidecar && finiteNonNegative2(sidecar.padBeforeSec) ? sidecar.padBeforeSec : finiteNonNegative2(spec.padBeforeSec) ? spec.padBeforeSec : 0;
    const bakedContentOffsetSec = sidecar ? finiteNonNegative2(sidecar.actualStartSeconds) ? (spec.inSec - sidecar.actualStartSeconds) / spec.speed : padBeforeSec / spec.speed : 0;
    const availableLeadSec = baked ? bakedContentOffsetSec : spec.inSec / spec.speed;
    const missingLeadSec = incomingLeadSec - availableLeadSec;
    let elapsedIntoItemSec;
    let delaySec;
    let timelineStartSec;
    if (missingLeadSec <= 1e-9) {
      elapsedIntoItemSec = Math.max(0, startAtSec - effectiveAtSec);
      delaySec = Math.max(0, effectiveAtSec - startAtSec);
      timelineStartSec = startAtSec + delaySec;
    } else {
      const readableAtSec = effectiveAtSec + missingLeadSec;
      timelineStartSec = Math.max(startAtSec, readableAtSec);
      delaySec = timelineStartSec - startAtSec;
      elapsedIntoItemSec = timelineStartSec - effectiveAtSec;
    }
    if (elapsedIntoItemSec >= effectiveDurationSec) return null;
    const sourceOffsetSec = baked ? Math.max(0, bakedContentOffsetSec - incomingLeadSec + elapsedIntoItemSec) : Math.max(0, spec.inSec - incomingLeadSec * spec.speed + elapsedIntoItemSec * spec.speed);
    const sourceEndSec = baked ? Math.min(baked.durationSec, spec.materialDurationSec) : Math.min(spec.outSec, spec.materialDurationSec);
    const sourceAvailableSec = sourceEndSec - sourceOffsetSec;
    if (!(sourceAvailableSec > 0)) return null;
    const durationSec = Math.min(
      effectiveDurationSec - elapsedIntoItemSec,
      timelineDurationSec - timelineStartSec,
      sourceAvailableSec / playbackRate
    );
    if (!(durationSec > 0)) return null;
    const baseGain = dbToLinear2(gainDb);
    const gainEvents = speechCrossfadeGainEvents(
      effectiveDurationSec,
      elapsedIntoItemSec,
      durationSec,
      crossfadeInSec,
      crossfadeOutSec,
      baseGain,
      finiteNonNegative2(spec.fadeInWindowStartSec) ? spec.atSec - spec.fadeInWindowStartSec : 0
    );
    return {
      kind: "speech",
      id,
      track: normalizedTrack(spec.track),
      timelineStartSec,
      timelineEndSec: timelineStartSec + durationSec,
      delaySec,
      sourceOffsetSec,
      durationSec,
      playbackRate,
      sourceDurationSec: durationSec * playbackRate,
      loop: false,
      gainDb,
      gainEvents,
      envelopeEvents: []
    };
  }
  function projectSpeechDeclarations(cuts, options) {
    const fps = finitePositive2(options?.fps) ? options.fps : 30;
    const virtualCuts = cuts.map((cut) => {
      const speed = finitePositive2(cut?.speed) ? cut.speed : 1;
      const holdSec = freezeDuration(cut?.freeze);
      return {
        ...cut,
        transitionOut: cut.transitionOut ?? cut.transition_out ?? void 0,
        out: cut.out + holdSec * speed
      };
    });
    return projectSpeechDeclarationsFromWindows(
      cuts,
      options,
      buildTimelineMap(virtualCuts, { fps }).transitionWindows
    );
  }
  function projectSpeechDeclarationsFromWindows(cuts, options, transitionWindows) {
    const fps = finitePositive2(options?.fps) ? options.fps : 30;
    const normalizedCuts = cuts.map((cut) => ({
      ...cut,
      transitionOut: cut.transitionOut ?? cut.transition_out ?? void 0
    }));
    const virtualCuts = normalizedCuts.map((cut) => {
      const speed = finitePositive2(cut?.speed) ? cut.speed : 1;
      const holdSec = freezeDuration(cut?.freeze);
      return { ...cut, out: cut.out + holdSec * speed };
    });
    const usable = virtualCuts.map((cut, index) => ({ cut, index })).filter(({ cut }) => Number.isFinite(cut.in) && Number.isFinite(cut.out) && cut.in < cut.out);
    const clipWindows = new Map(computeCutTrackSegments(usable.map((entry) => entry.cut)).map((segment) => [
      usable[segment.index].index,
      { start: segment.at, end: segment.end, cutTimelineStart: segment.at }
    ]));
    const outgoingEnds = /* @__PURE__ */ new Map();
    for (const window of transitionWindows) {
      for (const participant of [window.outgoing, window.incoming]) {
        const clip = clipWindows.get(participant.cutIndex);
        const cut = normalizedCuts[participant.cutIndex];
        if (!clip || !cut || typeof participant.in !== "number") continue;
        const speed = finitePositive2(cut.speed) ? cut.speed : 1;
        clip.cutTimelineStart = finitePositive2(participant.holdHeadSeconds) ? participant.outStart + participant.holdHeadSeconds - (participant.in - cut.in) / speed : participant.outStart - (participant.in - cut.in) / speed;
      }
      const outgoing = clipWindows.get(window.outgoing.cutIndex);
      const incoming = clipWindows.get(window.incoming.cutIndex);
      if (outgoing) {
        outgoing.end = Math.max(outgoing.end, window.end);
        outgoingEnds.set(window.outgoing.cutIndex, outgoing.end);
      }
      if (incoming) incoming.start = Math.max(incoming.start, window.end);
    }
    const declarations = [];
    const declarationsByCut = /* @__PURE__ */ new Map();
    for (const [cutIndex, clip] of clipWindows) {
      const cut = normalizedCuts[cutIndex];
      if (!cut || typeof cut.src !== "string" || !cut.src) continue;
      if (!isCutAudioAudible(cut)) continue;
      const speed = finitePositive2(cut.speed) ? cut.speed : 1;
      const cutTimelineStart = clip.cutTimelineStart;
      const baseDurationSec = Math.max(0, cut.out - cut.in) / speed;
      const gainDb = speechGainDb(cut);
      const baseId = speechBaseId(cut, cutIndex);
      const holdSec = freezeDuration(cut.freeze);
      const firstDeclaration = declarations.length;
      if (!(holdSec > 0)) {
        appendSpeechIntersection(declarations, {
          id: `${baseId}-speech`,
          src: cut.src,
          gainDb,
          speed,
          sourceIn: cut.in,
          outputStart: cutTimelineStart,
          outputEnd: outgoingEnds.get(cutIndex) ?? cutTimelineStart + baseDurationSec,
          clipStart: clip.start,
          clipEnd: clip.end,
          track: cut.track
        });
        declarationsByCut.set(cutIndex, declarations.slice(firstDeclaration));
        continue;
      }
      const freezeAtSec = Math.max(0, Math.min(freezeAt(cut.freeze), baseDurationSec));
      const freezeSourceIn = cut.in + freezeAtSec * speed;
      appendSpeechIntersection(declarations, {
        id: `${baseId}-speech-pre`,
        src: cut.src,
        gainDb,
        speed,
        sourceIn: cut.in,
        outputStart: cutTimelineStart,
        outputEnd: cutTimelineStart + freezeAtSec,
        clipStart: clip.start,
        clipEnd: clip.end,
        track: cut.track
      });
      appendSpeechIntersection(declarations, {
        id: `${baseId}-speech-post`,
        src: cut.src,
        gainDb,
        speed,
        sourceIn: freezeSourceIn,
        outputStart: cutTimelineStart + freezeAtSec + holdSec,
        outputEnd: outgoingEnds.get(cutIndex) ?? cutTimelineStart + baseDurationSec + holdSec,
        clipStart: clip.start,
        clipEnd: clip.end,
        track: cut.track
      });
      declarationsByCut.set(cutIndex, declarations.slice(firstDeclaration));
    }
    for (const window of transitionWindows) {
      if (window.outgoing.cutIndex === null || window.incoming.cutIndex === null) continue;
      const incomingCut = normalizedCuts[window.incoming.cutIndex];
      const incomingBase = speechBaseId(incomingCut, window.incoming.cutIndex);
      const outgoing = [...declarationsByCut.get(window.outgoing.cutIndex) ?? []].reverse().find((item) => item.atSec <= window.start + 1e-9 && item.atSec + item.durationSec >= window.end - 1e-9);
      let incoming = (declarationsByCut.get(window.incoming.cutIndex) ?? []).find((item) => item.atSec <= window.end + 1e-9 && item.atSec + item.durationSec > window.start + 1e-9);
      if (!incoming && incomingCut && !(freezeDuration(incomingCut.freeze) > 0) && typeof incomingCut.src === "string" && incomingCut.src && isCutAudioAudible(incomingCut)) {
        const clip = clipWindows.get(window.incoming.cutIndex);
        const speed = finitePositive2(incomingCut.speed) ? incomingCut.speed : 1;
        if (clip && clip.end <= window.end + 1e-9 && window.end > window.start) {
          const rawSourceIn = incomingCut.in + (window.start - clip.cutTimelineStart) * speed;
          const sourceIn = rawSourceIn >= -1e-9 ? Math.max(0, rawSourceIn) : 0;
          const availableStart = rawSourceIn >= -1e-9 ? window.start : window.start - rawSourceIn / speed;
          if (availableStart < window.end - 1e-9) {
            const replacement = [];
            appendSpeechIntersection(replacement, {
              id: `${incomingBase}-speech`,
              src: incomingCut.src,
              gainDb: speechGainDb(incomingCut),
              speed,
              sourceIn,
              outputStart: availableStart,
              outputEnd: window.end,
              clipStart: availableStart,
              clipEnd: window.end,
              track: incomingCut.track
            });
            incoming = replacement[0];
            if (incoming) {
              incoming.fadeInAtStart = true;
              if (availableStart > window.start + 1e-9) incoming.fadeInWindowStartSec = window.start;
              let insertAt = declarations.length;
              for (const [index, items] of declarationsByCut) {
                if (index > window.incoming.cutIndex && items.length) {
                  insertAt = Math.min(insertAt, declarations.indexOf(items[0]));
                }
              }
              declarations.splice(insertAt, 0, incoming);
              declarationsByCut.set(window.incoming.cutIndex, [incoming]);
            }
          }
        }
      }
      if (outgoing) {
        outgoing.padAfterSec = Math.max(outgoing.padAfterSec ?? 0, window.duration);
        outgoing.crossfadeOutSec = Math.max(outgoing.crossfadeOutSec ?? 0, window.duration);
      }
      if (incoming) {
        incoming.padBeforeSec = Math.max(
          incoming.padBeforeSec ?? 0,
          incoming.fadeInAtStart ? 0 : window.duration
        );
        incoming.crossfadeInSec = Math.max(incoming.crossfadeInSec ?? 0, window.duration);
      }
    }
    if (options.layers?.length) declarations.push(...projectLayerSpeechDeclarations(options.layers, { fps }));
    return declarations;
  }
  function projectLayerSpeechDeclarations(layers, options) {
    const cuts = layers.map((layer, index) => {
      const speed = finitePositive2(layer.speed) ? layer.speed : 1;
      const sourceIn = finiteNonNegative2(layer.in) ? layer.in : 0;
      return {
        ...layer,
        id: `layer-${layer.id || index}`,
        in: sourceIn,
        out: sourceIn + Math.max(0, layer.duration - freezeDuration(layer.freeze)) * speed,
        at: layer.t,
        speed,
        audio: isLayerAudioAudible(layer) ? void 0 : false
      };
    });
    return projectSpeechDeclarations(cuts, options).map((item) => ({ ...item, scope: "layers" }));
  }
  function speechBaseId(cut, index) {
    return cut && typeof cut.id === "string" && cut.id ? cut.id : `cut-${index}`;
  }
  function appendSpeechIntersection(declarations, input) {
    const atSec = Math.max(input.outputStart, input.clipStart);
    const endSec = Math.min(input.outputEnd, input.clipEnd);
    if (!(endSec > atSec)) return;
    const inSec = input.sourceIn + (atSec - input.outputStart) * input.speed;
    const outSec = inSec + (endSec - atSec) * input.speed;
    declarations.push({
      id: input.id,
      src: input.src,
      atSec,
      durationSec: endSec - atSec,
      inSec,
      outSec,
      speed: input.speed,
      gainDb: input.gainDb,
      track: normalizedTrack(input.track),
      materialDurationSec: outSec
    });
  }
  function freezeDuration(freeze) {
    return freeze && finitePositive2(freeze.duration_sec) ? freeze.duration_sec : 0;
  }
  function freezeAt(freeze) {
    return freeze && finiteNonNegative2(freeze.at_sec) ? freeze.at_sec : 0;
  }
  function speechGainDb(cut) {
    const raw = cut.gain_db ?? cut.gainDb ?? cut.volume_db;
    return typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
  }
  function validSidecar(value) {
    return value && typeof value.path === "string" && value.path && finitePositive2(value.durationSec) && finiteNonNegative2(value.padBeforeSec) && finiteNonNegative2(value.padAfterSec) ? value : void 0;
  }
  function speechCrossfadeGainEvents(itemDurationSec, elapsedIntoItemSec, availableSec, fadeInSec, fadeOutSec, baseGain, fadeInClockOffsetSec = 0) {
    if (!(fadeInSec > 0) && !(fadeOutSec > 0)) {
      return [{ offsetSec: 0, value: baseGain, method: "set" }];
    }
    const multiplierAt = (localSec) => {
      let value = 1;
      if (fadeInSec > 0 && localSec + fadeInClockOffsetSec < fadeInSec) {
        value = Math.min(value, (localSec + fadeInClockOffsetSec) / fadeInSec);
      }
      if (fadeOutSec > 0 && localSec > itemDurationSec - fadeOutSec) {
        value = Math.min(value, (itemDurationSec - localSec) / fadeOutSec);
      }
      return Math.max(0, Math.min(1, value));
    };
    const windowEnd = elapsedIntoItemSec + availableSec;
    const intersection = fadeInSec > 0 && fadeOutSec > 0 ? (fadeInSec * itemDurationSec - fadeOutSec * fadeInClockOffsetSec) / (fadeInSec + fadeOutSec) : NaN;
    return uniqueSorted([
      elapsedIntoItemSec,
      fadeInSec - fadeInClockOffsetSec,
      itemDurationSec - fadeOutSec,
      ...intersection > itemDurationSec - fadeOutSec && intersection < fadeInSec - fadeInClockOffsetSec ? [intersection] : [],
      windowEnd
    ].filter((point2) => point2 >= elapsedIntoItemSec && point2 <= windowEnd)).map((point2, index) => ({
      offsetSec: point2 - elapsedIntoItemSec,
      value: baseGain * multiplierAt(point2),
      method: index === 0 ? "set" : "linear"
    }));
  }
  function normalizedGainDb(spec, label, warnings) {
    const raw = spec.gainDb !== void 0 ? spec.gainDb : spec.gain_db;
    if (raw === void 0) return 0;
    if (typeof raw !== "number" || !Number.isFinite(raw)) {
      warnings.push(`${label}: gain_db is not finite; skipped`);
      return null;
    }
    const clamped = Math.max(-60, Math.min(12, raw));
    if (clamped !== raw) warnings.push(`${label}: gain_db clamped to [-60, 12]`);
    return clamped;
  }
  function fadeGainEvents(rawFadeIn, rawFadeOut, itemDurationSec, elapsedIntoItemSec, availableSec, baseGain) {
    const ceiling = itemDurationSec / 2;
    const fadeIn = finitePositive2(rawFadeIn) ? Math.min(rawFadeIn, ceiling) : 0;
    const fadeOut = finitePositive2(rawFadeOut) ? Math.min(rawFadeOut, ceiling) : 0;
    const multiplierAt = (localSec) => {
      let multiplier = 1;
      if (fadeIn > 0 && localSec < fadeIn) multiplier = Math.min(multiplier, localSec / fadeIn);
      if (fadeOut > 0 && localSec > itemDurationSec - fadeOut) {
        multiplier = Math.min(multiplier, (itemDurationSec - localSec) / fadeOut);
      }
      return Math.max(0, Math.min(1, multiplier));
    };
    if (fadeIn <= 0 && fadeOut <= 0) {
      return [{ offsetSec: 0, value: baseGain, method: "set" }];
    }
    const windowEnd = elapsedIntoItemSec + availableSec;
    const points = uniqueSorted([
      elapsedIntoItemSec,
      fadeIn,
      itemDurationSec - fadeOut,
      windowEnd
    ].filter((point2) => point2 >= elapsedIntoItemSec && point2 <= windowEnd));
    return points.map((point2, index) => ({
      offsetSec: point2 - elapsedIntoItemSec,
      value: baseGain * multiplierAt(point2),
      method: index === 0 ? "set" : "linear"
    }));
  }
  function bgmFadeGainEvents(rawFadeIn, rawFadeOut, timelineDurationSec, timelineStartSec, availableSec, baseGain) {
    const ceiling = timelineDurationSec / 2;
    const fadeIn = finitePositive2(rawFadeIn) ? Math.min(rawFadeIn, ceiling) : 0;
    const fadeOut = finitePositive2(rawFadeOut) ? Math.min(rawFadeOut, ceiling) : 0;
    if (fadeIn <= 0 && fadeOut <= 0) {
      return [{ offsetSec: 0, value: baseGain, method: "set" }];
    }
    const timelineEndSec = timelineStartSec + availableSec;
    const multiplierAt = (timelineSec) => {
      let multiplier = 1;
      if (fadeIn > 0 && timelineSec < fadeIn) multiplier = Math.min(multiplier, timelineSec / fadeIn);
      if (fadeOut > 0 && timelineSec > timelineDurationSec - fadeOut) {
        multiplier = Math.min(multiplier, (timelineDurationSec - timelineSec) / fadeOut);
      }
      return Math.max(0, Math.min(1, multiplier));
    };
    const points = uniqueSorted([
      timelineStartSec,
      fadeIn,
      timelineDurationSec - fadeOut,
      timelineEndSec
    ].filter((point2) => point2 >= timelineStartSec && point2 <= timelineEndSec));
    return points.map((point2, index) => ({
      offsetSec: point2 - timelineStartSec,
      value: baseGain * multiplierAt(point2),
      method: index === 0 ? "set" : "linear"
    }));
  }
  function scheduledEnvelopeEvents(spec, clipStartSec, clipDurationSec, elapsedIntoClipSec, availableSec, intervals) {
    const keyframes = audioKeyframeEnvelope(spec.keyframes);
    const duck = spec.ducking === true ? computeDuckEnvelope(intervals, {
      duckDb: finiteRange(spec.duck_db, -40, 0),
      attackSec: finiteRange(spec.duck_attack, 0, 2),
      releaseSec: finiteRange(spec.duck_release, 0, 5),
      clipStartSec,
      clipDurationSec
    }) : [];
    const composed = composeEnvelopesDb(keyframes, duck);
    if (composed.length === 0 || composed.every((point2) => Math.abs(point2.gainDb) <= 1e-12)) return [];
    return envelopeToGainEvents(sliceEnvelope(composed, elapsedIntoClipSec, availableSec));
  }
  function audioKeyframeEnvelope(value) {
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
      const point2 = entry;
      if (!finiteNonNegative2(point2.t) || typeof point2.gain_db !== "number" || !Number.isFinite(point2.gain_db)) return [];
      return [{
        t: point2.t,
        gainDb: point2.gain_db,
        ...typeof point2.easing === "string" ? { easing: point2.easing } : {}
      }];
    }).sort((left, right) => left.t - right.t);
  }
  function sliceEnvelope(points, startSec, durationSec) {
    if (points.length === 0 || !(durationSec > 0)) return [];
    const endSec = startSec + durationSec;
    return [
      { t: 0, gainDb: evaluateEnvelopeDb(points, startSec) },
      ...points.filter((point2) => point2.t > startSec && point2.t < endSec).map((point2) => ({
        ...point2,
        t: point2.t - startSec
      })),
      { t: durationSec, gainDb: evaluateEnvelopeDb(points, endSec) }
    ];
  }
  function normalizedDuckKeys(value) {
    if (!Array.isArray(value)) return [...DEFAULT_DUCK_KEYS];
    return [...new Set(value.filter((entry) => entry === "narration" || entry === "speech"))];
  }
  function mergeDuckIntervals(intervals) {
    const sorted = intervals.filter((interval) => interval && finiteNonNegative2(interval.startSec) && finitePositive2(interval.endSec) && interval.endSec > interval.startSec).map((interval) => ({ ...interval })).sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
    const result = [];
    for (const interval of sorted) {
      const last = result[result.length - 1];
      if (last && interval.startSec <= last.endSec) last.endSec = Math.max(last.endSec, interval.endSec);
      else result.push(interval);
    }
    return result;
  }
  function finiteRange(value, minimum, maximum) {
    return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum ? value : void 0;
  }
  function normalizedTrack(value) {
    return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
  }
  function finitePositive2(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0;
  }
  function finiteClipSpeed(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0.25 && value <= 4;
  }
  function finiteNonNegative2(value) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
  }
  function positiveModulo(value, modulus) {
    return (value % modulus + modulus) % modulus;
  }
  function dbToLinear2(value) {
    return Math.pow(10, value / 20);
  }
  function uniqueSorted(values) {
    return [...new Set(values)].sort((left, right) => left - right);
  }

  // src/shape-geometry.ts
  var numberToken = "-?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?";
  var tokenPattern = new RegExp(`[MLCZ]|${numberToken}`, "gu");
  var numberPattern = new RegExp(`^${numberToken}$`, "u");
  var f = (v) => +v.toFixed(3);
  var point = (p) => `${f(p[0])} ${f(p[1])}`;
  function parseShapePath(d) {
    if (!d || d.length > 1e5) throw new Error("shape path is empty or too long");
    const tokens = d.match(tokenPattern) ?? [];
    if (d.replace(tokenPattern, "").replace(/[\s,]/gu, "") !== "") {
      throw new Error("unsupported shape path command");
    }
    const subs = [];
    let i = 0;
    let sub;
    const number2 = () => {
      const token = tokens[i++];
      if (!token || !numberPattern.test(token)) throw new Error("invalid shape path coordinate");
      const value = Number(token);
      if (!Number.isFinite(value)) throw new Error("non-finite shape path coordinate");
      return value;
    };
    while (i < tokens.length) {
      const command = tokens[i++];
      if (command === "M") {
        sub = { start: [number2(), number2()], segs: [], closed: false };
        subs.push(sub);
      } else if (command === "L" && sub && !sub.closed) sub.segs.push({ t: "L", p: [number2(), number2()] });
      else if (command === "C" && sub && !sub.closed) {
        sub.segs.push({
          t: "C",
          c1: [number2(), number2()],
          c2: [number2(), number2()],
          p: [number2(), number2()]
        });
      } else if (command === "Z" && sub && !sub.closed) {
        sub.closed = true;
        const last = sub.segs.length ? sub.segs[sub.segs.length - 1].p : sub.start;
        if (Math.hypot(last[0] - sub.start[0], last[1] - sub.start[1]) > 1e-6) {
          sub.segs.push({ t: "L", p: [...sub.start] });
        }
      } else throw new Error("invalid shape path structure");
    }
    if (!subs.length || subs.some((s) => !s.segs.length)) throw new Error("shape path has no segments");
    return subs;
  }
  function cubic(a, b, c, d, t) {
    const u = 1 - t;
    return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
  }
  function cubicExtrema(a, b, c, d) {
    const A = -a + 3 * b - 3 * c + d;
    const B = 2 * (a - 2 * b + c);
    const C = b - a;
    if (Math.abs(A) < 1e-12) return Math.abs(B) < 1e-12 ? [] : [-C / B].filter((t) => t > 0 && t < 1);
    const discriminant = B * B - 4 * A * C;
    if (discriminant < 0) return [];
    return [(-B + Math.sqrt(discriminant)) / (2 * A), (-B - Math.sqrt(discriminant)) / (2 * A)].filter(
      (t) => t > 0 && t < 1
    );
  }
  function shapePathBounds(subs) {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const add = (p) => {
      x0 = Math.min(x0, p[0]);
      y0 = Math.min(y0, p[1]);
      x1 = Math.max(x1, p[0]);
      y1 = Math.max(y1, p[1]);
    };
    for (const sub of subs) {
      let prev = sub.start;
      add(prev);
      for (const seg of sub.segs) {
        add(seg.p);
        if (seg.t === "C") {
          for (let axis = 0; axis < 2; axis++) {
            for (const t of cubicExtrema(prev[axis], seg.c1[axis], seg.c2[axis], seg.p[axis])) {
              const p = [...prev];
              p[axis] = cubic(prev[axis], seg.c1[axis], seg.c2[axis], seg.p[axis], t);
              add(p);
            }
          }
        }
        prev = seg.p;
      }
    }
    return { x: x0, y: y0, width: Math.max(1e-6, x1 - x0), height: Math.max(1e-6, y1 - y0) };
  }
  function serializeShapePath(subs) {
    return subs.map(
      (s) => `M${point(s.start)}` + s.segs.map(
        (g) => g.t === "L" ? `L${point(g.p)}` : `C${point(g.c1)} ${point(g.c2)} ${point(g.p)}`
      ).join("") + (s.closed ? "Z" : "")
    ).join("");
  }
  function fitShapePath(d, width, height) {
    const subs = parseShapePath(d);
    const b = shapePathBounds(subs);
    const map = (p) => [(p[0] - b.x) * width / b.width, (p[1] - b.y) * height / b.height];
    return subs.map((s) => ({
      start: map(s.start),
      closed: s.closed,
      segs: s.segs.map(
        (g) => g.t === "L" ? { t: "L", p: map(g.p) } : { t: "C", c1: map(g.c1), c2: map(g.c2), p: map(g.p) }
      )
    }));
  }
  function scaleShapePath(subs, x, y) {
    const map = (p) => [p[0] * x, p[1] * y];
    return subs.map((s) => ({
      start: map(s.start),
      closed: s.closed,
      segs: s.segs.map(
        (g) => g.t === "L" ? { t: "L", p: map(g.p) } : { t: "C", c1: map(g.c1), c2: map(g.c2), p: map(g.p) }
      )
    }));
  }
  function roundShapePath(subs, radius) {
    if (radius <= 0) return subs;
    return subs.map((sub) => {
      if (!sub.closed || sub.segs.length < 3) return sub;
      const n = sub.segs.length;
      const corners = sub.segs.map((out, i) => {
        const incoming = sub.segs[(i - 1 + n) % n];
        if (incoming.t !== "L" || out.t !== "L") return null;
        const vertex = i === 0 ? sub.start : sub.segs[i - 1].p;
        const before = i === 0 ? n > 1 ? sub.segs[n - 2].p : sub.start : i > 1 ? sub.segs[i - 2].p : sub.start;
        const after = out.p;
        const l1 = Math.hypot(vertex[0] - before[0], vertex[1] - before[1]);
        const l2 = Math.hypot(after[0] - vertex[0], after[1] - vertex[1]);
        if (!l1 || !l2) return null;
        const u1 = [(vertex[0] - before[0]) / l1, (vertex[1] - before[1]) / l1];
        const u2 = [(after[0] - vertex[0]) / l2, (after[1] - vertex[1]) / l2];
        if (Math.abs(u1[0] * u2[1] - u1[1] * u2[0]) < 0.02 && u1[0] * u2[0] + u1[1] * u2[1] > 0) {
          return null;
        }
        const r = Math.min(radius, l1 / 2, l2 / 2);
        if (r < 0.01) return null;
        return {
          vertex,
          a: [vertex[0] - u1[0] * r, vertex[1] - u1[1] * r],
          b: [vertex[0] + u2[0] * r, vertex[1] + u2[1] * r]
        };
      });
      const result = { start: corners[0]?.b ?? sub.start, segs: [], closed: true };
      for (let i = 0; i < n; i++) {
        const segment = sub.segs[i];
        const next = corners[(i + 1) % n];
        result.segs.push(segment.t === "L" ? { t: "L", p: next?.a ?? segment.p } : segment);
        if (next) {
          const K = 0.5523;
          result.segs.push({
            t: "C",
            c1: [
              next.a[0] + (next.vertex[0] - next.a[0]) * K,
              next.a[1] + (next.vertex[1] - next.a[1]) * K
            ],
            c2: [
              next.b[0] + (next.vertex[0] - next.b[0]) * K,
              next.b[1] + (next.vertex[1] - next.b[1]) * K
            ],
            p: next.b
          });
        }
      }
      return result;
    });
  }

  // src/shape-source-validation.ts
  var oldKinds = /* @__PURE__ */ new Set(["rect", "rounded-rect", "ellipse", "line", "arrow", "speech-bubble"]);
  var kinds = /* @__PURE__ */ new Set([...oldKinds, "path", "bubble"]);
  var capKinds = /* @__PURE__ */ new Set(["none", "triangle", "chevron", "bar", "square", "circle", "diamond"]);
  var bubbleStyles = /* @__PURE__ */ new Set(["ellipse", "rounded", "rect", "jagged", "burst", "cloud", "wobble"]);
  var paramsKeys = /* @__PURE__ */ new Set([
    "width",
    "height",
    "fill",
    "stroke",
    "strokeWidth",
    "cornerRadius",
    "path",
    "preset",
    "dash",
    "startCap",
    "endCap",
    "startCapScale",
    "endCapScale",
    "startCapFilled",
    "endCapFilled",
    "lineCap",
    "style",
    "count",
    "depth",
    "jitter",
    "seed",
    "tail",
    "tailAngle",
    "tailLength",
    "tailWidth",
    "tailCurve"
  ]);
  var hex = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/u;
  var record = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
  var fail2 = (path, message) => {
    throw new Error(`edit.json v2 \u304C\u4E0D\u6B63\u3067\u3059 (${path}): ${message}`);
  };
  function requireRecord(value, path) {
    if (!record(value)) fail2(path, "object \u304C\u5FC5\u8981\u3067\u3059");
  }
  var number = (v, min, max, integer = false) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max && (!integer || Number.isInteger(v));
  function assertKeys(value, allowed, path) {
    for (const key of Object.keys(value)) if (!allowed.has(key)) fail2(`${path}.${key}`, "\u672A\u5BFE\u5FDC\u306E\u30AD\u30FC\u3067\u3059");
  }
  function paint(value, path, v1) {
    if (typeof value === "string") {
      if (v1 && value !== "none" && !hex.test(value)) fail2(path, "#RRGGBB(AA) \u307E\u305F\u306F none \u304C\u5FC5\u8981\u3067\u3059");
      return;
    }
    requireRecord(value, path);
    assertKeys(value, /* @__PURE__ */ new Set(["type", "angle", "stops"]), path);
    if (value.type !== "linear" && value.type !== "radial") {
      fail2(`${path}.type`, "linear \u307E\u305F\u306F radial \u304C\u5FC5\u8981\u3067\u3059");
    }
    if (value.type === "linear" ? !number(value.angle, 0, 360) : "angle" in value) {
      fail2(`${path}.angle`, "\u89D2\u5EA6\u304C\u4E0D\u6B63\u3067\u3059");
    }
    if (!Array.isArray(value.stops) || value.stops.length < 2 || value.stops.length > 5) {
      fail2(`${path}.stops`, "2\u301C5 \u8272\u304C\u5FC5\u8981\u3067\u3059");
    }
    const stops = value.stops;
    let last = -1;
    for (let i = 0; i < stops.length; i++) {
      const stop = stops[i];
      requireRecord(stop, `${path}.stops[${i}]`);
      assertKeys(stop, /* @__PURE__ */ new Set(["color", "offset"]), `${path}.stops[${i}]`);
      if (typeof stop.color !== "string" || !hex.test(stop.color)) {
        fail2(`${path}.stops[${i}].color`, "\u8272\u304C\u4E0D\u6B63\u3067\u3059");
      }
      if (!number(stop.offset, 0, 1) || stop.offset < last) {
        fail2(`${path}.stops[${i}].offset`, "\u4F4D\u7F6E\u306F\u6607\u9806\u306E 0\u301C1 \u3067\u3059");
      }
      last = stop.offset;
    }
  }
  function validateShapeSource(value, path) {
    assertKeys(value, /* @__PURE__ */ new Set(["kind", "shape", "params"]), path);
    if (!kinds.has(value.shape)) fail2(`${path}.shape`, "\u672A\u5BFE\u5FDC\u306E shape \u3067\u3059");
    if (value.params === void 0) {
      if (value.shape === "path") fail2(`${path}.params.path`, "path \u304C\u5FC5\u8981\u3067\u3059");
      return;
    }
    requireRecord(value.params, `${path}.params`);
    const p = value.params;
    assertKeys(p, paramsKeys, `${path}.params`);
    const v1 = value.shape === "path" || value.shape === "bubble" || [
      "preset",
      "dash",
      "startCap",
      "endCap",
      "startCapScale",
      "endCapScale",
      "startCapFilled",
      "endCapFilled",
      "lineCap",
      "style",
      "count",
      "depth",
      "jitter",
      "seed",
      "tail",
      "tailAngle",
      "tailLength",
      "tailWidth",
      "tailCurve"
    ].some((k) => k in p) || record(p.fill) || record(p.stroke);
    for (const key of ["width", "height"]) {
      if (key in p && !number(p[key], Number.MIN_VALUE, Infinity)) {
        fail2(`${path}.params.${key}`, "\u6B63\u306E\u6709\u9650\u6570\u304C\u5FC5\u8981\u3067\u3059");
      }
    }
    if ("strokeWidth" in p && !number(p.strokeWidth, 0, v1 ? 100 : Infinity)) {
      fail2(`${path}.params.strokeWidth`, "\u7BC4\u56F2\u5916\u3067\u3059");
    }
    if ("cornerRadius" in p && !number(p.cornerRadius, 0, value.shape === "path" ? 100 : Infinity)) {
      fail2(`${path}.params.cornerRadius`, "\u7BC4\u56F2\u5916\u3067\u3059");
    }
    for (const key of ["fill", "stroke"]) if (key in p) paint(p[key], `${path}.params.${key}`, v1);
    if ("preset" in p && (typeof p.preset !== "string" || !p.preset.trim())) {
      fail2(`${path}.params.preset`, "ID \u304C\u5FC5\u8981\u3067\u3059");
    }
    if ("path" in p || value.shape === "path") {
      if (value.shape !== "path") fail2(`${path}.params.path`, "path \u578B\u3060\u3051\u304C\u6301\u3066\u307E\u3059");
      requireRecord(p.path, `${path}.params.path`);
      const pathValue = p.path;
      assertKeys(pathValue, /* @__PURE__ */ new Set(["d", "vb", "rule"]), `${path}.params.path`);
      if (typeof pathValue.d !== "string" || !Array.isArray(pathValue.vb) || pathValue.vb.length !== 2 || !pathValue.vb.every((n) => number(n, Number.MIN_VALUE, Infinity)) || pathValue.rule !== void 0 && !["nonzero", "evenodd"].includes(pathValue.rule)) fail2(`${path}.params.path`, "path \u304C\u4E0D\u6B63\u3067\u3059");
      try {
        parseShapePath(pathValue.d);
      } catch {
        fail2(`${path}.params.path.d`, "\u7D76\u5BFE\u5EA7\u6A19\u306E M/L/C/Z \u304C\u5FC5\u8981\u3067\u3059");
      }
    }
    if (["startCap", "endCap", "startCapScale", "endCapScale", "startCapFilled", "endCapFilled", "lineCap"].some((k) => k in p) && !["line", "arrow"].includes(value.shape)) fail2(`${path}.params`, "\u7AEF\u306E\u5024\u306F line/arrow \u3060\u3051\u304C\u6301\u3066\u307E\u3059");
    if ("dash" in p && !["solid", "dash", "dot"].includes(p.dash)) {
      fail2(`${path}.params.dash`, "\u7DDA\u7A2E\u304C\u4E0D\u6B63\u3067\u3059");
    }
    for (const key of ["startCap", "endCap"]) {
      if (key in p && !capKinds.has(p[key])) {
        fail2(`${path}.params.${key}`, "\u7AEF\u306E\u7A2E\u985E\u304C\u4E0D\u6B63\u3067\u3059");
      }
    }
    for (const key of ["startCapScale", "endCapScale"]) {
      if (key in p && !number(p[key], 0.5, 3)) fail2(`${path}.params.${key}`, "\u500D\u7387\u306F 0.5\u301C3.0 \u3067\u3059");
    }
    for (const key of ["startCapFilled", "endCapFilled"]) {
      if (key in p && typeof p[key] !== "boolean") fail2(`${path}.params.${key}`, "boolean \u304C\u5FC5\u8981\u3067\u3059");
    }
    if ("lineCap" in p && !["butt", "round"].includes(p.lineCap)) {
      fail2(`${path}.params.lineCap`, "\u7AEF\u306E\u5F62\u304C\u4E0D\u6B63\u3067\u3059");
    }
    if ([
      "style",
      "count",
      "depth",
      "jitter",
      "seed",
      "tail",
      "tailAngle",
      "tailLength",
      "tailWidth",
      "tailCurve"
    ].some((k) => k in p) && value.shape !== "bubble") fail2(`${path}.params`, "\u5439\u304D\u51FA\u3057\u306E\u5024\u306F bubble \u3060\u3051\u304C\u6301\u3066\u307E\u3059");
    if ("style" in p && !bubbleStyles.has(p.style)) {
      fail2(`${path}.params.style`, "\u5439\u304D\u51FA\u3057\u306E\u5F62\u304C\u4E0D\u6B63\u3067\u3059");
    }
    if ("tail" in p && !["point", "dots", "none"].includes(p.tail)) {
      fail2(`${path}.params.tail`, "\u3057\u3063\u307D\u304C\u4E0D\u6B63\u3067\u3059");
    }
    for (const key of ["count", "depth", "jitter", "tailAngle", "tailLength", "tailWidth", "tailCurve", "seed"]) {
      if (key in p) {
        const range = key === "count" ? [4, 48, true] : key === "seed" ? [-2147483648, 2147483647, true] : key === "tailCurve" ? [-100, 100, false] : key === "tailAngle" ? [0, 360, false] : [0, 100, false];
        const [min, max, integer] = range;
        if (!number(p[key], min, max, integer)) fail2(`${path}.params.${key}`, "\u7BC4\u56F2\u5916\u3067\u3059");
      }
    }
  }

  // src/edit-v2.ts
  var BLEND_MODES = /* @__PURE__ */ new Set([
    "normal",
    "screen",
    "multiply",
    "add",
    "difference",
    "darken",
    "lighten",
    "overlay",
    "hardlight",
    "softlight"
  ]);
  var ITEM_KEYS = /* @__PURE__ */ new Set([
    "id",
    "name",
    "hidden",
    "locked",
    "reason",
    "label",
    "at",
    "duration",
    "transform",
    "opacity",
    "blend",
    "crop",
    "adjust",
    "perspective",
    "motion",
    "animator",
    "keyframes",
    "items",
    "mask",
    "maskFeather",
    "regions",
    "erase",
    "flip",
    "frame",
    "source",
    "audio",
    "anchor",
    "slot"
  ]);
  var MEDIA_ITEM_KEYS = /* @__PURE__ */ new Set([...ITEM_KEYS, "captions", "cut_edge"]);
  var AUDIO_ITEM_KEYS = /* @__PURE__ */ new Set([
    "id",
    "name",
    "hidden",
    "locked",
    "at",
    "duration",
    "role",
    "link",
    "cut_edge",
    "reason",
    "label",
    "mute",
    "source",
    "gain_db",
    "keyframes",
    "fade_in",
    "fade_out",
    "fade_in_shape",
    "fade_out_shape",
    "ducking",
    "duck_db",
    "duck_attack",
    "duck_release",
    "denoise",
    "lowcut_hz",
    "script",
    "reading",
    "caption_ref",
    "provenance",
    "anchor",
    "slot"
  ]);
  function readEditV2(json) {
    const parsed = parseInput(json);
    requireRecord2(parsed, "edit.json");
    requireExactKeys(parsed, /* @__PURE__ */ new Set(["version", "output", "sources", "sync_groups", "tracks", "audio", "captions", "thumbnail"]), "edit.json");
    if (parsed.version !== 2) {
      throw invalid("edit.json.version", "2 \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059\uFF08v0/v1 \u306F\u3053\u306E reader \u306E\u5BFE\u8C61\u5916\u3067\u3059\uFF09");
    }
    validateOutput(parsed.output);
    if (!Array.isArray(parsed.sources)) {
      throw invalid("edit.json.sources", "\u914D\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (!Array.isArray(parsed.tracks)) {
      throw invalid("edit.json.tracks", "\u914D\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(parsed, "audio")) {
      requireRecord2(parsed.audio, "edit.json.audio");
      if (hasOwn(parsed.audio, "duck_keys")) {
        if (!Array.isArray(parsed.audio.duck_keys)) throw invalid("edit.json.audio.duck_keys", "\u914D\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
        const keys = parsed.audio.duck_keys;
        if (keys.some((key) => key !== "narration" && key !== "speech")) {
          throw invalid("edit.json.audio.duck_keys", "narration/speech \u306E\u307F\u6307\u5B9A\u3067\u304D\u307E\u3059");
        }
        if (new Set(keys).size !== keys.length) throw invalid("edit.json.audio.duck_keys", "\u91CD\u8907\u3067\u304D\u307E\u305B\u3093");
      }
    }
    if (hasOwn(parsed, "captions") && !Array.isArray(parsed.captions)) {
      throw invalid("edit.json.captions", "\u914D\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(parsed, "thumbnail")) requireRecord2(parsed.thumbnail, "edit.json.thumbnail");
    const sourceIds = /* @__PURE__ */ new Set();
    parsed.sources.forEach((source, index) => validateEditSource(source, index, sourceIds));
    if (hasOwn(parsed, "sync_groups")) {
      if (!Array.isArray(parsed.sync_groups)) throw invalid("edit.json.sync_groups", "\u914D\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      const groupIds = /* @__PURE__ */ new Set();
      const groupedSources = /* @__PURE__ */ new Set();
      parsed.sync_groups.forEach((value, index) => {
        const path = `edit.json.sync_groups[${index}]`;
        requireRecord2(value, path);
        requireExactKeys(value, /* @__PURE__ */ new Set(["id", "members"]), path);
        requireText(value.id, `${path}.id`);
        if (groupIds.has(value.id)) throw invalid(`${path}.id`, "\u7D44 id \u304C\u91CD\u8907\u3057\u3066\u3044\u307E\u3059");
        groupIds.add(value.id);
        if (!Array.isArray(value.members) || value.members.length < 2) throw invalid(`${path}.members`, "2 \u7D20\u6750\u4EE5\u4E0A\u304C\u5FC5\u8981\u3067\u3059");
        value.members.forEach((member, memberIndex) => {
          const memberPath = `${path}.members[${memberIndex}]`;
          requireRecord2(member, memberPath);
          requireExactKeys(member, /* @__PURE__ */ new Set(["source", "offset_sec"]), memberPath);
          requireText(member.source, `${memberPath}.source`);
          if (!sourceIds.has(member.source)) throw invalid(`${memberPath}.source`, "\u7D20\u6750\u304C\u898B\u3064\u304B\u308A\u307E\u305B\u3093");
          if (groupedSources.has(member.source)) throw invalid(`${memberPath}.source`, "\u7D20\u6750\u306F 1 \u3064\u306E\u7D44\u306B\u3060\u3051\u5165\u308C\u3089\u308C\u307E\u3059");
          groupedSources.add(member.source);
          if (typeof member.offset_sec !== "number" || !Number.isFinite(member.offset_sec)) {
            throw invalid(`${memberPath}.offset_sec`, "\u6709\u9650\u306E\u6570\u5024\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
          }
        });
        if (value.members[0].offset_sec !== 0) throw invalid(`${path}.members[0].offset_sec`, "\u57FA\u6E96\u7D20\u6750\u306F 0 \u3067\u3059");
      });
    }
    const trackIds = /* @__PURE__ */ new Set();
    const itemIds = /* @__PURE__ */ new Set();
    parsed.tracks.forEach((track, index) => validateTrack(track, index, trackIds, itemIds, sourceIds));
    const edit = parsed;
    return {
      version: 2,
      output: { ...edit.output },
      sources: edit.sources.map((source) => ({ ...source })),
      ...edit.sync_groups !== void 0 ? { sync_groups: structuredClone(edit.sync_groups) } : {},
      ...edit.audio !== void 0 ? { audio: edit.audio } : {},
      ...edit.captions !== void 0 ? { captions: edit.captions } : {},
      ...edit.thumbnail !== void 0 ? { thumbnail: { ...edit.thumbnail } } : {},
      tracks: edit.tracks.map((track, z) => {
        if ("items" in track) {
          return {
            ...track,
            z,
            items: track.items.map((item) => cloneItem(item))
          };
        }
        return { ...track, z, content: { ...track.content } };
      })
    };
  }
  function cloneItem(item) {
    return {
      ...item,
      ..."erase" in item && item.erase ? { erase: structuredClone(item.erase) } : {},
      ..."flip" in item && item.flip ? { flip: { ...item.flip } } : {},
      ..."frame" in item && item.frame ? { frame: structuredClone(item.frame) } : {},
      source: { ...item.source },
      ..."items" in item && Array.isArray(item.items) ? { items: item.items.map((child) => cloneItem(child)) } : {}
    };
  }
  function parseInput(json) {
    if (typeof json !== "string") return json;
    try {
      return JSON.parse(json);
    } catch (error) {
      throw invalid("edit.json", `JSON \u3068\u3057\u3066\u8AAD\u3081\u307E\u305B\u3093: ${messageOf(error)}`);
    }
  }
  function validateOutput(value) {
    requireRecord2(value, "edit.json.output");
    requirePositiveNumber(value.width, "edit.json.output.width");
    requirePositiveNumber(value.height, "edit.json.output.height");
    requireInteger(value.fps, 1, "edit.json.output.fps");
  }
  function validateEditSource(value, index, ids) {
    const path = `edit.json.sources[${index}]`;
    requireRecord2(value, path);
    requireExactKeys(value, /* @__PURE__ */ new Set(["id", "path", "proxy", "chroma_key"]), path);
    requireText(value.id, `${path}.id`);
    if (ids.has(value.id)) throw invalid(`${path}.id`, `source id \u304C\u91CD\u8907\u3057\u3066\u3044\u307E\u3059: ${value.id}`);
    ids.add(value.id);
    requireText(value.path, `${path}.path`);
    if (hasOwn(value, "proxy") && value.proxy !== null) requireText(value.proxy, `${path}.proxy`);
    if (hasOwn(value, "chroma_key") && value.chroma_key !== null) {
      requireRecord2(value.chroma_key, `${path}.chroma_key`);
    }
  }
  function validateTrack(value, index, trackIds, itemIds, sourceIds) {
    const path = `edit.json.tracks[${index}]`;
    requireRecord2(value, path);
    requireExactKeys(value, /* @__PURE__ */ new Set(["id", "lane", "name", "muted", "target", "sync", "items", "content"]), path);
    requireText(value.id, `${path}.id`);
    if (trackIds.has(value.id)) throw invalid(`${path}.id`, `track id \u304C\u91CD\u8907\u3057\u3066\u3044\u307E\u3059: ${value.id}`);
    trackIds.add(value.id);
    if (value.lane !== "visual" && value.lane !== "audio") {
      throw invalid(`${path}.lane`, "visual \u307E\u305F\u306F audio \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(value, "name") && typeof value.name !== "string") {
      throw invalid(`${path}.name`, "\u6587\u5B57\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(value, "muted") && typeof value.muted !== "boolean") {
      throw invalid(`${path}.muted`, "boolean \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    for (const key of ["target", "sync"]) {
      if (hasOwn(value, key) && typeof value[key] !== "boolean") {
        throw invalid(`${path}.${key}`, "boolean \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      }
    }
    const hasItems = hasOwn(value, "items");
    const hasContent = hasOwn(value, "content");
    if (hasItems === hasContent) {
      throw invalid(path, "items \u3068 content \u306E\u3069\u3061\u3089\u304B\u4E00\u65B9\u3060\u3051\u304C\u5FC5\u8981\u3067\u3059");
    }
    if (hasItems) {
      if (!Array.isArray(value.items)) throw invalid(`${path}.items`, "\u914D\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      value.items.forEach((item, itemIndex) => {
        const itemPath = `${path}.items[${itemIndex}]`;
        if (value.lane === "audio") validateAudioItem(item, itemPath, itemIds, sourceIds);
        else validateItem(item, itemPath, itemIds, sourceIds);
      });
      return;
    }
    requireRecord2(value.content, `${path}.content`);
    requireExactKeys(value.content, /* @__PURE__ */ new Set(["from"]), `${path}.content`);
    if (value.content.from !== "captions.json") {
      throw invalid(`${path}.content.from`, "captions.json \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
  }
  function validateAudioItem(value, path, ids, sourceIds) {
    requireRecord2(value, path);
    requireExactKeys(value, AUDIO_ITEM_KEYS, path);
    requireText(value.id, `${path}.id`);
    if (ids.has(value.id)) throw invalid(`${path}.id`, `item id \u304C\u91CD\u8907\u3057\u3066\u3044\u307E\u3059: ${value.id}`);
    ids.add(value.id);
    validateItemMetadata(value, path);
    if (hasOwn(value, "anchor")) validateItemAnchor(value.anchor, `${path}.anchor`);
    requireInteger(value.at, 0, `${path}.at`);
    requireInteger(value.duration, 0, `${path}.duration`);
    if (hasOwn(value, "role") && value.role !== "sfx" && value.role !== "narration" && value.role !== "bgm" && value.role !== "speech") {
      throw invalid(`${path}.role`, "sfx/narration/bgm/speech \u306E\u3044\u305A\u308C\u304B\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(value, "link")) requireText(value.link, `${path}.link`);
    if (hasOwn(value, "cut_edge")) validateCutEdge(value.cut_edge, `${path}.cut_edge`);
    if (hasOwn(value, "reason") && value.reason !== "silence" && value.reason !== "word") throw invalid(`${path}.reason`, "silence/word \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    if (hasOwn(value, "label") && typeof value.label !== "string") throw invalid(`${path}.label`, "\u6587\u5B57\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    if (hasOwn(value, "mute") && typeof value.mute !== "boolean") {
      throw invalid(`${path}.mute`, "boolean \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(value, "gain_db")) requireRange(value.gain_db, -60, 12, `${path}.gain_db`);
    if (hasOwn(value, "denoise")) validateAudioClipDenoise(value.denoise, `${path}.denoise`);
    if (hasOwn(value, "lowcut_hz")) requireRange(value.lowcut_hz, 0, 400, `${path}.lowcut_hz`);
    if (hasOwn(value, "keyframes")) validateKeyframes(value.keyframes, `${path}.keyframes`, true);
    if (hasOwn(value, "fade_in")) requireNonNegativeNumber(value.fade_in, `${path}.fade_in`);
    if (hasOwn(value, "fade_out")) requireNonNegativeNumber(value.fade_out, `${path}.fade_out`);
    for (const field of ["fade_in_shape", "fade_out_shape"]) {
      if (hasOwn(value, field) && !["linear", "equal_power", "s_curve", "slow"].includes(value[field])) {
        throw invalid(`${path}.${field}`, "linear/equal_power/s_curve/slow \u306E\u3044\u305A\u308C\u304B\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      }
    }
    if (hasOwn(value, "ducking") && typeof value.ducking !== "boolean") {
      throw invalid(`${path}.ducking`, "boolean \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(value, "duck_db")) requireRange(value.duck_db, -40, 0, `${path}.duck_db`);
    if (hasOwn(value, "duck_attack")) requireRange(value.duck_attack, 0, 2, `${path}.duck_attack`);
    if (hasOwn(value, "duck_release")) requireRange(value.duck_release, 0, 5, `${path}.duck_release`);
    if (hasOwn(value, "script") && typeof value.script !== "string") {
      throw invalid(`${path}.script`, "string \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(value, "reading") && typeof value.reading !== "string") {
      throw invalid(`${path}.reading`, "string \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(value, "caption_ref") && (typeof value.caption_ref !== "string" || !/^c-\d{4}$/.test(value.caption_ref))) {
      throw invalid(`${path}.caption_ref`, "\u5B57\u5E55 id \u304C\u5FC5\u8981\u3067\u3059");
    }
    if (hasOwn(value, "provenance")) validateNarrationProvenance(value.provenance, `${path}.provenance`);
    if (hasOwn(value, "slot")) validateSlot(value.slot, `${path}.slot`);
    if (value.source !== null && typeof value.source === "object" && !Array.isArray(value.source) && value.source.kind === "slot") validateSlotSource(value.source, `${path}.source`);
    else validateAudioMediaSource(value.source, `${path}.source`, sourceIds);
  }
  function validateNarrationProvenance(value, path) {
    requireRecord2(value, path);
    requireText(value.provider, `${path}.provider`);
    for (const key of ["engine", "voice", "credit", "generated_at"]) {
      if (hasOwn(value, key) && typeof value[key] !== "string") {
        throw invalid(`${path}.${key}`, "string \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      }
    }
    if (value.provider === "voicevox" && (!hasOwn(value, "credit") || typeof value.credit !== "string" || value.credit.trim().length === 0)) {
      throw invalid(`${path}.credit`, "provider \u304C voicevox \u306E\u3068\u304D\u306F\u7A7A\u3067\u306A\u3044\u6587\u5B57\u5217\u304C\u5FC5\u8981\u3067\u3059");
    }
  }
  var SLOT_KEYS = /* @__PURE__ */ new Set([
    "intent",
    "expects",
    "role",
    "route",
    "drafts",
    "frame",
    "fit",
    "on_audio",
    "on_short",
    "on_long",
    "look",
    "depends",
    "notes",
    "from",
    "audio_defaults"
  ]);
  function validateSlot(value, path) {
    requireRecord2(value, path);
    requireExactKeys(value, SLOT_KEYS, path);
    if (hasOwn(value, "intent") && typeof value.intent !== "string") throw invalid(`${path}.intent`, "\u6587\u5B57\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    if (hasOwn(value, "role") && typeof value.role !== "string") throw invalid(`${path}.role`, "\u6587\u5B57\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    if (hasOwn(value, "look")) requireText(value.look, `${path}.look`);
    if (hasOwn(value, "from")) requireText(value.from, `${path}.from`);
    if (hasOwn(value, "route") && !["shoot", "import", "author", "generate", "external", "undecided"].includes(value.route)) {
      throw invalid(`${path}.route`, "shoot/import/author/generate/external/undecided \u306E\u3044\u305A\u308C\u304B\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(value, "fit") && value.fit !== "contain" && value.fit !== "cover") throw invalid(`${path}.fit`, "contain/cover \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    if (hasOwn(value, "on_audio") && !["mute", "keep", "split-speech"].includes(value.on_audio)) {
      throw invalid(`${path}.on_audio`, "mute/keep/split-speech \u306E\u3044\u305A\u308C\u304B\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(value, "on_short") && !["freeze", "speed", "extend"].includes(value.on_short)) {
      throw invalid(`${path}.on_short`, "freeze/speed/extend \u306E\u3044\u305A\u308C\u304B\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(value, "on_long") && !["trim_start", "trim_center", "speed"].includes(value.on_long)) {
      throw invalid(`${path}.on_long`, "trim_start/trim_center/speed \u306E\u3044\u305A\u308C\u304B\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(value, "expects")) {
      const expects = value.expects;
      requireRecord2(expects, `${path}.expects`);
      requireExactKeys(expects, /* @__PURE__ */ new Set(["kind", "aspect", "min_px", "audio", "alpha", "color"]), `${path}.expects`);
      if (!["video", "image", "audio", "part"].includes(expects.kind)) {
        throw invalid(`${path}.expects.kind`, "video/image/audio/part \u306E\u3044\u305A\u308C\u304B\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      }
      if (hasOwn(expects, "aspect")) requireText(expects.aspect, `${path}.expects.aspect`);
      if (hasOwn(expects, "min_px")) {
        if (!Array.isArray(expects.min_px) || expects.min_px.length !== 2) throw invalid(`${path}.expects.min_px`, "[width, height] \u304C\u5FC5\u8981\u3067\u3059");
        expects.min_px.forEach((entry, index) => requirePositiveNumber(entry, `${path}.expects.min_px[${index}]`));
      }
      if (hasOwn(expects, "audio") && !["none", "optional", "required"].includes(expects.audio)) {
        throw invalid(`${path}.expects.audio`, "none/optional/required \u306E\u3044\u305A\u308C\u304B\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      }
      if (hasOwn(expects, "alpha") && typeof expects.alpha !== "boolean") throw invalid(`${path}.expects.alpha`, "boolean \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      if (hasOwn(expects, "color") && expects.color !== "rec709" && expects.color !== "log") {
        throw invalid(`${path}.expects.color`, "rec709/log \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      }
    }
    if (hasOwn(value, "frame")) {
      const frame = value.frame;
      requireRecord2(frame, `${path}.frame`);
      requireExactKeys(frame, /* @__PURE__ */ new Set(["x", "y", "w", "h"]), `${path}.frame`);
      requireRange(frame.x, 0, 1, `${path}.frame.x`);
      requireRange(frame.y, 0, 1, `${path}.frame.y`);
      requireRange(frame.w, Number.EPSILON, 1, `${path}.frame.w`);
      requireRange(frame.h, Number.EPSILON, 1, `${path}.frame.h`);
      if (frame.x + frame.w > 1 + 1e-9 || frame.y + frame.h > 1 + 1e-9) {
        throw invalid(`${path}.frame`, "x + w / y + h \u306F 1 \u4EE5\u4E0B\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      }
    }
    if (hasOwn(value, "drafts")) {
      requireRecord2(value.drafts, `${path}.drafts`);
      for (const [route, draft] of Object.entries(value.drafts)) {
        const at = `${path}.drafts.${route}`;
        requireRecord2(draft, at);
        requireExactKeys(draft, /* @__PURE__ */ new Set(["ref"]), at);
        requireText(draft.ref, `${at}.ref`);
      }
    }
    if (hasOwn(value, "depends")) {
      if (!Array.isArray(value.depends)) throw invalid(`${path}.depends`, "\u914D\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      value.depends.forEach((dependency, index) => {
        const at = `${path}.depends[${index}]`;
        requireRecord2(dependency, at);
        requireExactKeys(dependency, /* @__PURE__ */ new Set(["slot", "as"]), at);
        requireText(dependency.slot, `${at}.slot`);
        if (!["first_frame", "last_frame", "reference"].includes(dependency.as)) {
          throw invalid(`${at}.as`, "first_frame/last_frame/reference \u306E\u3044\u305A\u308C\u304B\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
        }
      });
    }
    if (hasOwn(value, "notes")) {
      if (!Array.isArray(value.notes)) throw invalid(`${path}.notes`, "\u914D\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      const ids = /* @__PURE__ */ new Set();
      value.notes.forEach((note, index) => {
        const at = `${path}.notes[${index}]`;
        requireRecord2(note, at);
        requireExactKeys(note, /* @__PURE__ */ new Set(["id", "by", "text"]), at);
        requireText(note.id, `${at}.id`);
        if (ids.has(note.id)) throw invalid(`${at}.id`, "\u30E1\u30E2 id \u304C\u91CD\u8907\u3057\u3066\u3044\u307E\u3059");
        ids.add(note.id);
        if (!["plan", "user", "agent"].includes(note.by)) throw invalid(`${at}.by`, "plan/user/agent \u306E\u3044\u305A\u308C\u304B\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
        if (typeof note.text !== "string") throw invalid(`${at}.text`, "\u6587\u5B57\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      });
    }
    if (hasOwn(value, "audio_defaults")) {
      const defaults = value.audio_defaults;
      requireRecord2(defaults, `${path}.audio_defaults`);
      requireExactKeys(defaults, /* @__PURE__ */ new Set(["gain_db", "mute", "fade_in", "fade_out", "ducking", "duck_db", "duck_attack", "duck_release"]), `${path}.audio_defaults`);
      if (hasOwn(defaults, "gain_db")) requireRange(defaults.gain_db, -60, 12, `${path}.audio_defaults.gain_db`);
      if (hasOwn(defaults, "mute") && typeof defaults.mute !== "boolean") throw invalid(`${path}.audio_defaults.mute`, "boolean \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      for (const key of ["fade_in", "fade_out"]) if (hasOwn(defaults, key)) requireNonNegativeNumber(defaults[key], `${path}.audio_defaults.${key}`);
      if (hasOwn(defaults, "ducking") && typeof defaults.ducking !== "boolean") throw invalid(`${path}.audio_defaults.ducking`, "boolean \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      if (hasOwn(defaults, "duck_db")) requireRange(defaults.duck_db, -40, 0, `${path}.audio_defaults.duck_db`);
      if (hasOwn(defaults, "duck_attack")) requireRange(defaults.duck_attack, 0, 2, `${path}.audio_defaults.duck_attack`);
      if (hasOwn(defaults, "duck_release")) requireRange(defaults.duck_release, 0, 5, `${path}.audio_defaults.duck_release`);
    }
  }
  function validateSlotSource(value, path) {
    requireRecord2(value, path);
    requireExactKeys(value, /* @__PURE__ */ new Set(["kind", "standin", "transition_out"]), path);
    if (value.kind !== "slot") throw invalid(`${path}.kind`, "slot \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    if (hasOwn(value, "standin")) requireText(value.standin, `${path}.standin`);
    if (hasOwn(value, "transition_out") && value.transition_out !== null) {
      requireRecord2(value.transition_out, `${path}.transition_out`);
    }
  }
  function validateAudioMediaSource(value, path, sourceIds) {
    requireRecord2(value, path);
    requireExactKeys(value, /* @__PURE__ */ new Set(["kind", "src", "in", "out", "speed", "pitch_semitones", "formant"]), path);
    if (value.kind !== "media") throw invalid(`${path}.kind`, "media \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    requireText(value.src, `${path}.src`);
    if (!sourceIds.has(value.src)) throw invalid(`${path}.src`, `sources[].id \u306B\u5B58\u5728\u3057\u307E\u305B\u3093: ${value.src}`);
    if (hasOwn(value, "in")) requireNonNegativeNumber(value.in, `${path}.in`);
    if (hasOwn(value, "out")) {
      requireNonNegativeNumber(value.out, `${path}.out`);
      const inSeconds = hasOwn(value, "in") ? value.in : 0;
      if (value.out <= inSeconds) throw invalid(path, "audio media source \u306F out > in \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(value, "speed")) {
      requireRange(value.speed, 0.25, 4, `${path}.speed`);
      if (value.speed === 0.25) throw invalid(`${path}.speed`, "0.25 \u3088\u308A\u5927\u304D\u3044\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(value, "pitch_semitones")) requireRange(value.pitch_semitones, -24, 24, `${path}.pitch_semitones`);
    if (hasOwn(value, "formant") && value.formant !== "preserve" && value.formant !== "shift") {
      throw invalid(`${path}.formant`, "preserve/shift \u306E\u3044\u305A\u308C\u304B\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
  }
  function validateAudioClipDenoise(value, path) {
    requireRecord2(value, path);
    requireExactKeys(value, /* @__PURE__ */ new Set(["method", "strength"]), path);
    if (value.method !== "fft" && value.method !== "nlm") {
      throw invalid(`${path}.method`, "fft/nlm \u306E\u3044\u305A\u308C\u304B\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    requireRange(value.strength, 0, 1, `${path}.strength`);
  }
  function validateItem(value, path, ids, sourceIds) {
    requireRecord2(value, path);
    const isMedia = value.source !== null && typeof value.source === "object" && !Array.isArray(value.source) && value.source.kind === "media";
    requireExactKeys(value, isMedia ? MEDIA_ITEM_KEYS : ITEM_KEYS, path);
    requireText(value.id, `${path}.id`);
    if (ids.has(value.id)) throw invalid(`${path}.id`, `item id \u304C\u91CD\u8907\u3057\u3066\u3044\u307E\u3059: ${value.id}`);
    ids.add(value.id);
    validateItemMetadata(value, path);
    if (hasOwn(value, "anchor")) validateItemAnchor(value.anchor, `${path}.anchor`);
    requireInteger(value.at, 0, `${path}.at`);
    requireInteger(value.duration, 0, `${path}.duration`);
    if (hasOwn(value, "transform")) validateTransform(value.transform, `${path}.transform`);
    if (hasOwn(value, "opacity")) requireRange(value.opacity, 0, 1, `${path}.opacity`);
    if (hasOwn(value, "blend") && !BLEND_MODES.has(value.blend)) {
      throw invalid(`${path}.blend`, "\u672A\u5BFE\u5FDC\u306E blend mode \u3067\u3059");
    }
    if (hasOwn(value, "crop")) validateCrop(value.crop, `${path}.crop`);
    if (hasOwn(value, "frame")) validatePhotoFrame(value.frame, `${path}.frame`, value.source);
    if (hasOwn(value, "adjust")) validateAdjust(value.adjust, `${path}.adjust`);
    if (hasOwn(value, "perspective")) requireRecord2(value.perspective, `${path}.perspective`);
    if (hasOwn(value, "motion")) validateMotion(value.motion, `${path}.motion`);
    if (hasOwn(value, "animator")) validateAnimators(value.animator, `${path}.animator`);
    if (hasOwn(value, "keyframes")) validateKeyframes(value.keyframes, `${path}.keyframes`);
    if (hasOwn(value, "slot")) validateSlot(value.slot, `${path}.slot`);
    validateItemSource(value.source, `${path}.source`, sourceIds);
    if (hasOwn(value, "cut_edge")) validateCutEdge(value.cut_edge, `${path}.cut_edge`);
    if (hasOwn(value, "captions") && value.captions !== "on" && value.captions !== "off") {
      throw invalid(`${path}.captions`, "on \u307E\u305F\u306F off \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (value.source.kind === "group") {
      const transforms = [value.transform, ...Array.isArray(value.keyframes) ? value.keyframes.map((point2) => point2.transform) : []];
      for (const transform of transforms) {
        if (transform !== null && typeof transform === "object" && (hasOwn(transform, "scaleX") || hasOwn(transform, "scaleY"))) {
          throw invalid(`${path}.transform`, "group \u306F scaleX / scaleY \u3092\u6307\u5B9A\u3067\u304D\u307E\u305B\u3093");
        }
      }
    }
    if (hasOwn(value, "audio")) {
      if (value.source.kind !== "media") throw invalid(`${path}.audio`, "media item \u3060\u3051\u304C\u6307\u5B9A\u3067\u304D\u307E\u3059");
      if (value.audio !== false) throw invalid(`${path}.audio`, "false \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(value, "mask")) {
      if (value.source.kind !== "media") throw invalid(`${path}.mask`, "media item \u3060\u3051\u304C\u6307\u5B9A\u3067\u304D\u307E\u3059");
      requireText(value.mask, `${path}.mask`);
      if (!sourceIds.has(value.mask)) throw invalid(`${path}.mask`, `sources[].id \u306B\u5B58\u5728\u3057\u307E\u305B\u3093: ${value.mask}`);
    }
    if (hasOwn(value, "maskFeather")) {
      if (value.source.kind !== "media") throw invalid(`${path}.maskFeather`, "media item \u3060\u3051\u304C\u6307\u5B9A\u3067\u304D\u307E\u3059");
      requireRange(value.maskFeather, 0, 100, `${path}.maskFeather`);
    }
    if (hasOwn(value, "regions")) {
      if (value.source.kind !== "media" || !Array.isArray(value.regions) || value.regions.length > 32)
        throw invalid(`${path}.regions`, "media item \u306E 32 \u500B\u4EE5\u4E0B\u306E\u914D\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      const regionIds = /* @__PURE__ */ new Set();
      value.regions.forEach((region, index) => {
        const at = `${path}.regions[${index}]`;
        requireRecord2(region, at);
        requireExactKeys(region, /* @__PURE__ */ new Set(["id", "name", "maskRef", "invert", "enabled", "adjust", "filter", "blur"]), at);
        requireText(region.id, `${at}.id`);
        if (hasOwn(region, "name")) requireText(region.name, `${at}.name`);
        if (regionIds.has(region.id)) throw invalid(`${at}.id`, "\u91CD\u8907\u3057\u3066\u3044\u307E\u3059");
        regionIds.add(region.id);
        requireText(region.maskRef, `${at}.maskRef`);
        if (!sourceIds.has(region.maskRef)) throw invalid(`${at}.maskRef`, `sources[].id \u306B\u5B58\u5728\u3057\u307E\u305B\u3093: ${region.maskRef}`);
        for (const key of ["invert", "enabled"]) if (hasOwn(region, key) && typeof region[key] !== "boolean") throw invalid(`${at}.${key}`, "boolean \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
        if (hasOwn(region, "adjust")) {
          requireRecord2(region.adjust, `${at}.adjust`);
          requireExactKeys(region.adjust, /* @__PURE__ */ new Set(["basic"]), `${at}.adjust`);
          if (hasOwn(region.adjust, "basic")) {
            requireRecord2(region.adjust.basic, `${at}.adjust.basic`);
            requireExactKeys(region.adjust.basic, /* @__PURE__ */ new Set(["exposure", "contrast", "saturation", "temperature"]), `${at}.adjust.basic`);
            for (const key of ["exposure", "contrast", "saturation", "temperature"]) if (hasOwn(region.adjust.basic, key))
              requireRange(
                region.adjust.basic[key],
                key === "exposure" ? -3 : -1,
                key === "exposure" ? 3 : 1,
                `${at}.adjust.basic.${key}`
              );
          }
        }
        if (hasOwn(region, "filter")) {
          requireRecord2(region.filter, `${at}.filter`);
          requireExactKeys(region.filter, /* @__PURE__ */ new Set(["lut", "intensity"]), `${at}.filter`);
          requireText(region.filter.lut, `${at}.filter.lut`);
          if (hasOwn(region.filter, "intensity")) requireRange(region.filter.intensity, 0, 1, `${at}.filter.intensity`);
        }
        if (hasOwn(region, "blur")) requireRange(region.blur, 0, 50, `${at}.blur`);
      });
    }
    if (hasOwn(value, "erase")) {
      if (value.source.kind !== "media" || !Array.isArray(value.erase)) throw invalid(`${path}.erase`, "media item \u306E\u914D\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      value.erase.forEach((stroke, index) => {
        const at = `${path}.erase[${index}]`;
        requireRecord2(stroke, at);
        requireExactKeys(stroke, /* @__PURE__ */ new Set(["mode", "points", "size", "hardness"]), at);
        if (stroke.mode !== "erase" && stroke.mode !== "restore") throw invalid(`${at}.mode`, "erase \u307E\u305F\u306F restore \u304C\u5FC5\u8981\u3067\u3059");
        if (!Array.isArray(stroke.points) || stroke.points.length === 0) throw invalid(`${at}.points`, "\u70B9\u304C\u5FC5\u8981\u3067\u3059");
        stroke.points.forEach((point2, pointIndex) => {
          if (!Array.isArray(point2) || point2.length !== 2) throw invalid(`${at}.points[${pointIndex}]`, "2 \u5EA7\u6A19\u304C\u5FC5\u8981\u3067\u3059");
          requireRange(point2[0], 0, 1, `${at}.points[${pointIndex}][0]`);
          requireRange(point2[1], 0, 1, `${at}.points[${pointIndex}][1]`);
        });
        requireRange(stroke.size, Number.EPSILON, 1, `${at}.size`);
        requireRange(stroke.hardness, 0, 1, `${at}.hardness`);
      });
    }
    if (hasOwn(value, "flip")) {
      if (value.source.kind !== "media") throw invalid(`${path}.flip`, "media item \u3060\u3051\u304C\u6307\u5B9A\u3067\u304D\u307E\u3059");
      requireRecord2(value.flip, `${path}.flip`);
      requireExactKeys(value.flip, /* @__PURE__ */ new Set(["h", "v"]), `${path}.flip`);
      for (const axis of ["h", "v"]) if (hasOwn(value.flip, axis) && typeof value.flip[axis] !== "boolean") throw invalid(`${path}.flip.${axis}`, "boolean \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(value, "items")) {
      if (!Array.isArray(value.items)) throw invalid(`${path}.items`, "\u914D\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      value.items.forEach((child, index) => validateItem(child, `${path}.items[${index}]`, ids, sourceIds));
    }
  }
  function validateItemMetadata(value, path) {
    if (hasOwn(value, "name") && typeof value.name !== "string") throw invalid(`${path}.name`, "\u6587\u5B57\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    for (const key of ["hidden", "locked"]) {
      if (hasOwn(value, key) && typeof value[key] !== "boolean") throw invalid(`${path}.${key}`, "boolean \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
  }
  function validateCutEdge(value, path) {
    requireRecord2(value, path);
    requireExactKeys(value, /* @__PURE__ */ new Set(["in", "out", "at"]), path);
    requireNonNegativeNumber(value.in, `${path}.in`);
    requireNonNegativeNumber(value.out, `${path}.out`);
    if (value.out <= value.in) throw invalid(path, "out > in \u304C\u5FC5\u8981\u3067\u3059");
    if (!Number.isInteger(value.at)) throw invalid(`${path}.at`, "\u6574\u6570\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
  }
  function validateItemAnchor(value, path) {
    requireRecord2(value, path);
    requireExactKeys(value, /* @__PURE__ */ new Set(["caption", "range", "offset", "edge", "duration", "attached_by"]), path);
    if (typeof value.caption !== "string" || !/^c-\d{4}$/.test(value.caption)) throw invalid(`${path}.caption`, "\u5B57\u5E55 id \u304C\u5FC5\u8981\u3067\u3059");
    if (hasOwn(value, "range")) {
      requireRecord2(value.range, `${path}.range`);
      requireExactKeys(value.range, /* @__PURE__ */ new Set(["start", "end"]), `${path}.range`);
      requireNonNegativeNumber(value.range.start, `${path}.range.start`);
      requireNonNegativeNumber(value.range.end, `${path}.range.end`);
      if (value.range.end <= value.range.start) throw invalid(`${path}.range`, "end > start \u304C\u5FC5\u8981\u3067\u3059");
    }
    if (hasOwn(value, "offset") && !Number.isInteger(value.offset)) throw invalid(`${path}.offset`, "\u6574\u6570\u304C\u5FC5\u8981\u3067\u3059");
    if (hasOwn(value, "edge") && value.edge !== "start" && value.edge !== "end") throw invalid(`${path}.edge`, "start/end \u304C\u5FC5\u8981\u3067\u3059");
    if (hasOwn(value, "duration") && value.duration !== "caption" && value.duration !== "own") throw invalid(`${path}.duration`, "caption/own \u304C\u5FC5\u8981\u3067\u3059");
    if (hasOwn(value, "attached_by")) validateAttachedBy(value.attached_by, `${path}.attached_by`);
  }
  function validateAttachedBy(value, path) {
    requireRecord2(value, path);
    requireExactKeys(value, /* @__PURE__ */ new Set(["style_uid", "caption"]), path);
    requireText(value.style_uid, `${path}.style_uid`);
    if (typeof value.caption !== "string" || !/^c-\d{4}$/.test(value.caption)) throw invalid(`${path}.caption`, "\u5B57\u5E55 id \u304C\u5FC5\u8981\u3067\u3059");
  }
  function validateItemSource(value, path, sourceIds) {
    requireRecord2(value, path);
    switch (value.kind) {
      case "media":
        requireExactKeys(value, /* @__PURE__ */ new Set([
          "kind",
          "src",
          "in",
          "out",
          "framing",
          "transition_out",
          "freeze",
          "fx",
          "speed",
          "chroma_key",
          "gain_db",
          "mute"
        ]), path);
        requireText(value.src, `${path}.src`);
        if (!sourceIds.has(value.src)) throw invalid(`${path}.src`, `sources[].id \u306B\u5B58\u5728\u3057\u307E\u305B\u3093: ${value.src}`);
        requireNonNegativeNumber(value.in, `${path}.in`);
        requireNonNegativeNumber(value.out, `${path}.out`);
        if (value.out <= value.in) throw invalid(path, "media source \u306F out > in \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
        for (const key of ["framing", "transition_out", "freeze", "chroma_key"]) {
          if (hasOwn(value, key) && value[key] !== null) requireRecord2(value[key], `${path}.${key}`);
        }
        if (hasOwn(value, "fx") && !Array.isArray(value.fx)) throw invalid(`${path}.fx`, "\u914D\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
        if (hasOwn(value, "speed")) requirePositiveNumber(value.speed, `${path}.speed`);
        if (hasOwn(value, "gain_db")) requireRange(value.gain_db, -60, 12, `${path}.gain_db`);
        if (hasOwn(value, "mute") && typeof value.mute !== "boolean") throw invalid(`${path}.mute`, "boolean \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
        return;
      case "html":
        requireExactKeys(value, /* @__PURE__ */ new Set(["kind", "path", "part", "style", "text", "elements", "exclude", "derivedFrom", "vars", "params"]), path);
        requireText(value.path, `${path}.path`);
        for (const key of ["part", "derivedFrom"]) if (hasOwn(value, key)) requireText(value[key], `${path}.${key}`);
        if (hasOwn(value, "text") && typeof value.text !== "string") throw invalid(`${path}.text`, "\u6587\u5B57\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
        if (hasOwn(value, "style")) validateStringMap(value.style, `${path}.style`);
        if (hasOwn(value, "elements")) {
          requireRecord2(value.elements, `${path}.elements`);
          for (const [address, override] of Object.entries(value.elements)) {
            if (!/^[#.][^\s\[\]]+\[(0|[1-9]\d*)\]$/.test(address)) throw invalid(`${path}.elements.${address}`, "\u8981\u7D20\u306E\u756A\u5730\u304C\u4E0D\u6B63\u3067\u3059");
            requireRecord2(override, `${path}.elements.${address}`);
            requireExactKeys(override, /* @__PURE__ */ new Set(["style"]), `${path}.elements.${address}`);
            if (!hasOwn(override, "style")) throw invalid(`${path}.elements.${address}.style`, "style \u304C\u5FC5\u8981\u3067\u3059");
            validateStringMap(override.style, `${path}.elements.${address}.style`);
          }
        }
        if (hasOwn(value, "exclude")) validateStringList(value.exclude, `${path}.exclude`);
        if (hasOwn(value, "vars")) requireRecord2(value.vars, `${path}.vars`);
        if (hasOwn(value, "params")) {
          requireRecord2(value.params, `${path}.params`);
          for (const [name, text] of Object.entries(value.params)) {
            if (typeof text !== "string") throw invalid(`${path}.params.${name}`, "\u6587\u5B57\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
          }
        }
        return;
      case "shape":
        validateShapeSource(value, path);
        return;
      case "telop":
        requireExactKeys(value, /* @__PURE__ */ new Set(["kind", "preset", "params", "baked", "from"]), path);
        requireText(value.preset, `${path}.preset`);
        if (hasOwn(value, "params")) requireRecord2(value.params, `${path}.params`);
        if (hasOwn(value, "baked")) requireText(value.baked, `${path}.baked`);
        if (hasOwn(value, "from")) requireText(value.from, `${path}.from`);
        return;
      case "filter":
        requireExactKeys(value, /* @__PURE__ */ new Set(["kind", "filter"]), path);
        validateFilter(value.filter, `${path}.filter`);
        return;
      case "group":
        requireExactKeys(value, /* @__PURE__ */ new Set(["kind", "canvas"]), path);
        if (hasOwn(value, "canvas")) {
          requireRecord2(value.canvas, `${path}.canvas`);
          requireExactKeys(value.canvas, /* @__PURE__ */ new Set(["origin", "durationMode", "intent", "background"]), `${path}.canvas`);
          if (value.canvas.origin !== "user" && value.canvas.origin !== "plan") throw invalid(`${path}.canvas.origin`, "user / plan \u3092\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044");
          if (value.canvas.durationMode !== "fixed") throw invalid(`${path}.canvas.durationMode`, "fixed \u3092\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044");
          if (hasOwn(value.canvas, "intent") && typeof value.canvas.intent !== "string") throw invalid(`${path}.canvas.intent`, "\u6587\u5B57\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
          if (hasOwn(value.canvas, "background")) {
            requireRecord2(value.canvas.background, `${path}.canvas.background`);
            requireExactKeys(value.canvas.background, /* @__PURE__ */ new Set(["type", "color"]), `${path}.canvas.background`);
            if (value.canvas.background.type === "color") {
              if (typeof value.canvas.background.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value.canvas.background.color)) throw invalid(`${path}.canvas.background.color`, "#RRGGBB \u3067\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044");
            } else if (value.canvas.background.type !== "none" || hasOwn(value.canvas.background, "color")) throw invalid(`${path}.canvas.background`, "none \u307E\u305F\u306F color \u3092\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044");
          }
        }
        return;
      case "captions":
        requireExactKeys(value, /* @__PURE__ */ new Set(["kind", "path", "exclude"]), path);
        if (value.path !== "captions.json") throw invalid(`${path}.path`, "captions.json \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
        if (hasOwn(value, "exclude")) validateStringList(value.exclude, `${path}.exclude`);
        return;
      case "caption":
        requireExactKeys(value, /* @__PURE__ */ new Set(["kind", "path", "id"]), path);
        if (value.path !== "captions.json") throw invalid(`${path}.path`, "captions.json \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
        requireText(value.id, `${path}.id`);
        return;
      case "slot":
        validateSlotSource(value, path);
        return;
      default:
        throw invalid(`${path}.kind`, "media/html/telop/filter/group/captions/caption/slot \u306E\u3044\u305A\u308C\u304B\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
  }
  function validateStringMap(value, path) {
    requireRecord2(value, path);
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry !== "string") throw invalid(`${path}.${key}`, "\u6587\u5B57\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
  }
  function validateStringList(value, path) {
    if (!Array.isArray(value)) throw invalid(path, "\u914D\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    const seen = /* @__PURE__ */ new Set();
    value.forEach((entry, index) => {
      requireText(entry, `${path}[${index}]`);
      if (seen.has(entry)) throw invalid(path, `\u5024\u304C\u91CD\u8907\u3057\u3066\u3044\u307E\u3059: ${entry}`);
      seen.add(entry);
    });
  }
  function validateFilter(value, path) {
    requireRecord2(value, path);
    switch (value.type) {
      case "invert":
        requireExactKeys(value, /* @__PURE__ */ new Set(["type"]), path);
        return;
      case "lut":
        requireExactKeys(value, /* @__PURE__ */ new Set(["type", "id", "intensity"]), path);
        requireText(value.id, `${path}.id`);
        if (hasOwn(value, "intensity")) requireRange(value.intensity, 0, 1, `${path}.intensity`);
        return;
      case "saturation":
        requireExactKeys(value, /* @__PURE__ */ new Set(["type", "value"]), path);
        requireRange(value.value, 0, 3, `${path}.value`);
        return;
      default:
        throw invalid(`${path}.type`, "invert/lut/saturation \u306E\u3044\u305A\u308C\u304B\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
  }
  function validateTransform(value, path) {
    requireRecord2(value, path);
    requireExactKeys(value, /* @__PURE__ */ new Set(["x", "y", "scale", "scaleX", "scaleY", "rotate"]), path);
    for (const key of ["x", "y", "rotate"]) {
      if (hasOwn(value, key)) requireNumber(value[key], `${path}.${key}`);
    }
    for (const key of ["scale", "scaleX", "scaleY"]) {
      if (hasOwn(value, key)) requirePositiveNumber(value[key], `${path}.${key}`);
    }
  }
  function validateCrop(value, path) {
    requireRecord2(value, path);
    for (const key of ["x", "y"]) requireRange(value[key], 0, 1, `${path}.${key}`);
    for (const key of ["w", "h"]) {
      requireRange(value[key], 0, 1, `${path}.${key}`);
      if (value[key] === 0) throw invalid(`${path}.${key}`, "0 \u3088\u308A\u5927\u304D\u3044\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
    if (hasOwn(value, "rotate")) requireRange(value.rotate, -45, 45, `${path}.rotate`);
  }
  function validatePhotoFrame(value, path, source) {
    if (!source || typeof source !== "object" || source.kind !== "media") {
      throw invalid(path, "media item \u3060\u3051\u304C\u6307\u5B9A\u3067\u304D\u307E\u3059");
    }
    requireRecord2(value, path);
    requireExactKeys(value, /* @__PURE__ */ new Set(["stroke", "cornerRadius"]), path);
    if (hasOwn(value, "cornerRadius")) requireRange(value.cornerRadius, 0, 100, `${path}.cornerRadius`);
    if (hasOwn(value, "stroke")) {
      requireRecord2(value.stroke, `${path}.stroke`);
      requireExactKeys(value.stroke, /* @__PURE__ */ new Set(["color", "width"]), `${path}.stroke`);
      if (typeof value.stroke.color !== "string" || !/^#[0-9a-fA-F]{6}$/u.test(value.stroke.color)) {
        throw invalid(`${path}.stroke.color`, "#RRGGBB \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      }
      requireRange(value.stroke.width, 0, 100, `${path}.stroke.width`);
    }
  }
  function validateAdjust(value, path) {
    requireRecord2(value, path);
    requireExactKeys(value, /* @__PURE__ */ new Set(["basic", "lut", "sections", "curves", "wheels", "hue", "fx"]), path);
    if (hasOwn(value, "fx")) {
      const fxPath = path + ".fx";
      if (!Array.isArray(value.fx) || value.fx.length > 8) {
        throw invalid(fxPath, "adjust.fx.structure: must be an array of at most 8 effects");
      }
      const ranges = {
        vignette: { amount: [-1, 1], midpoint: [0, 1], roundness: [-1, 1], feather: [0, 1] },
        blur: { px: [0, 50] },
        grain: { amount: [0, 1], size: [0.5, 4] },
        sharpen: { amount: [0, 1] },
        glow: { intensity: [0, 1], radius: [0, 100], threshold: [0, 1], warmth: [-1, 1] },
        clarity: { amount: [-1, 1], radius: [1, 50] },
        dehaze: { amount: [-1, 1] },
        denoise: { amount: [0, 1] },
        motion_blur: { px: [0, 100], angle: [-180, 180] }
      };
      const seen = /* @__PURE__ */ new Set();
      for (const [index, fx] of value.fx.entries()) {
        const at = fxPath + "[" + index + "]";
        requireRecord2(fx, at);
        if (typeof fx.id !== "string" || !hasOwn(ranges, fx.id)) {
          throw invalid(at + ".id", "adjust.fx.id: unknown effect id");
        }
        if (seen.has(fx.id)) throw invalid(at + ".id", "adjust.fx.duplicate-id: " + fx.id);
        seen.add(fx.id);
        const params = ranges[fx.id];
        requireExactKeys(fx, /* @__PURE__ */ new Set(["id", ...Object.keys(params)]), at);
        for (const [key, [min, max]] of Object.entries(params)) {
          if (hasOwn(fx, key)) requireRange(fx[key], min, max, at + "." + key);
        }
      }
    }
    for (const section of ["curves", "hue"]) {
      if (!hasOwn(value, section)) continue;
      const channels = value[section];
      const sectionPath = `${path}.${section}`;
      requireRecord2(channels, sectionPath);
      const axis = section === "curves" ? "in" : "hue";
      const output = section === "curves" ? "out" : "value";
      const minimum = section === "curves" ? 2 : 1;
      requireExactKeys(channels, new Set(section === "curves" ? ["master", "r", "g", "b"] : ["hue", "sat", "luma"]), sectionPath);
      for (const [channel, points] of Object.entries(channels)) {
        const channelPath = `${sectionPath}.${channel}`;
        if (!Array.isArray(points) || points.length < minimum || points.length > 16) {
          throw invalid(channelPath, `${minimum} \u304B\u3089 16 \u70B9\u306E\u914D\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059`);
        }
        let previous = -Infinity;
        for (const [index, point2] of points.entries()) {
          const pointPath = `${channelPath}[${index}]`;
          requireRecord2(point2, pointPath);
          requireExactKeys(point2, /* @__PURE__ */ new Set([axis, output]), pointPath);
          requireRange(point2[axis], 0, 1, `${pointPath}.${axis}`);
          requireRange(point2[output], 0, 1, `${pointPath}.${output}`);
          if (point2[axis] <= previous) throw invalid(`${pointPath}.${axis}`, "\u72ED\u7FA9\u5358\u8ABF\u5897\u52A0\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
          previous = point2[axis];
        }
      }
    }
    if (hasOwn(value, "wheels")) {
      requireRecord2(value.wheels, `${path}.wheels`);
      const ranges = { lift: 0.25, gamma: 0.5, gain: 0.5, offset: 0.1 };
      requireExactKeys(value.wheels, new Set(Object.keys(ranges)), `${path}.wheels`);
      for (const [wheel, channels] of Object.entries(value.wheels)) {
        const wheelPath = `${path}.wheels.${wheel}`;
        requireRecord2(channels, wheelPath);
        requireExactKeys(channels, /* @__PURE__ */ new Set(["r", "g", "b"]), wheelPath);
        for (const [channel, amount] of Object.entries(channels)) requireRange(amount, -ranges[wheel], ranges[wheel], `${wheelPath}.${channel}`);
      }
    }
    if (hasOwn(value, "basic")) {
      requireRecord2(value.basic, `${path}.basic`);
      const basicKeys = /* @__PURE__ */ new Set([
        "exposure",
        "contrast",
        "highlights",
        "shadows",
        "blacks",
        "whites",
        "temperature",
        "tint",
        "vibrance",
        "saturation"
      ]);
      requireExactKeys(value.basic, basicKeys, `${path}.basic`);
      for (const key of basicKeys) {
        if (!hasOwn(value.basic, key)) continue;
        const [minimum, maximum] = key === "exposure" ? [-3, 3] : [-1, 1];
        requireRange(value.basic[key], minimum, maximum, `${path}.basic.${key}`);
      }
    }
    if (hasOwn(value, "lut") && value.lut !== null) {
      requireRecord2(value.lut, `${path}.lut`);
      requireExactKeys(value.lut, /* @__PURE__ */ new Set(["lut", "intensity"]), `${path}.lut`);
      requireText(value.lut.lut, `${path}.lut.lut`);
      if (hasOwn(value.lut, "intensity")) requireRange(value.lut.intensity, 0, 1, `${path}.lut.intensity`);
    }
    if (hasOwn(value, "sections")) {
      requireRecord2(value.sections, `${path}.sections`);
      const sectionKeys = /* @__PURE__ */ new Set(["basic", "lut", "curves", "wheels", "hue", "fx"]);
      requireExactKeys(value.sections, sectionKeys, `${path}.sections`);
      for (const key of sectionKeys) {
        if (hasOwn(value.sections, key) && typeof value.sections[key] !== "boolean") {
          throw invalid(`${path}.sections.${key}`, "boolean \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
        }
      }
    }
  }
  var EASINGS = /* @__PURE__ */ new Set([
    "linear",
    "ease-in-out",
    "in-quad",
    "out-quad",
    "in-out-quad",
    "in-cubic",
    "out-cubic",
    "in-out-cubic",
    "in-quart",
    "out-quart",
    "in-out-quart",
    "in-expo",
    "out-expo",
    "in-out-expo",
    "in-back",
    "out-back",
    "in-out-back",
    "out-bounce",
    "out-elastic",
    "hold"
  ]);
  var CUBIC_BEZIER = /^cubic-bezier\(\s*-?(?:\d+(?:\.\d+)?|\.\d+)\s*,\s*-?(?:\d+(?:\.\d+)?|\.\d+)\s*,\s*-?(?:\d+(?:\.\d+)?|\.\d+)\s*,\s*-?(?:\d+(?:\.\d+)?|\.\d+)\s*\)$/;
  function validateEasing(value, path) {
    const validateOne = (entry, entryPath) => {
      if (typeof entry !== "string" || !EASINGS.has(entry) && !CUBIC_BEZIER.test(entry)) {
        throw invalid(entryPath, "\u672A\u5BFE\u5FDC\u306E easing \u3067\u3059");
      }
    };
    if (typeof value === "string") return validateOne(value, path);
    requireRecord2(value, path);
    for (const [key, entry] of Object.entries(value)) validateOne(entry, `${path}.${key}`);
  }
  function validateKeyframes(value, path, audio = false) {
    if (!Array.isArray(value)) {
      requireRecord2(value, path);
      requireExactKeys(value, /* @__PURE__ */ new Set(["path", "count"]), path);
      requireText(value.path, `${path}.path`);
      if (!/^motion\/.+\.json$/.test(value.path)) throw invalid(`${path}.path`, "motion/ \u914D\u4E0B\u306E JSON \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      requireInteger(value.count, 2, `${path}.count`);
      return;
    }
    if (!Array.isArray(value) || value.length < 2) throw invalid(path, "2 \u8981\u7D20\u4EE5\u4E0A\u306E\u914D\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    value.forEach((entry, index) => {
      const itemPath = `${path}[${index}]`;
      requireRecord2(entry, itemPath);
      requireInteger(entry.t, 0, `${itemPath}.t`);
      if (audio) {
        if (!hasOwn(entry, "gain_db")) throw invalid(`${itemPath}.gain_db`, "audio keyframe \u306B\u5FC5\u8981\u3067\u3059");
        requireRange(entry.gain_db, -60, 12, `${itemPath}.gain_db`);
      }
      if (hasOwn(entry, "transform")) validateTransform(entry.transform, `${itemPath}.transform`);
      if (hasOwn(entry, "crop")) validateCrop(entry.crop, `${itemPath}.crop`);
      if (hasOwn(entry, "perspective")) requireRecord2(entry.perspective, `${itemPath}.perspective`);
      if (hasOwn(entry, "opacity")) requireRange(entry.opacity, 0, 1, `${itemPath}.opacity`);
      if (hasOwn(entry, "vars")) {
        requireRecord2(entry.vars, `${itemPath}.vars`);
        for (const [name, number2] of Object.entries(entry.vars)) {
          if (!/^--[A-Za-z0-9_-]+$/.test(name)) throw invalid(`${itemPath}.vars.${name}`, "-- \u3067\u59CB\u307E\u308B CSS \u5909\u6570\u540D\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
          if (typeof number2 !== "number" || !Number.isFinite(number2)) throw invalid(`${itemPath}.vars.${name}`, "\u6709\u9650\u306E\u6570\u5024\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
        }
      }
      if (hasOwn(entry, "animator")) {
        requireRecord2(entry.animator, `${itemPath}.animator`);
        for (const [id, state] of Object.entries(entry.animator)) {
          requireRecord2(state, `${itemPath}.animator.${id}`);
          requireExactKeys(state, /* @__PURE__ */ new Set(["offset", "start", "end"]), `${itemPath}.animator.${id}`);
          if (hasOwn(state, "offset")) requireRange(state.offset, -1, 1, `${itemPath}.animator.${id}.offset`);
          for (const key of ["start", "end"]) if (hasOwn(state, key)) requireRange(state[key], 0, 1, `${itemPath}.animator.${id}.${key}`);
        }
      }
      if (hasOwn(entry, "easing")) validateEasing(entry.easing, `${itemPath}.easing`);
    });
  }
  function validateMotion(value, path) {
    requireRecord2(value, path);
    requireExactKeys(value, /* @__PURE__ */ new Set(["in", "out", "loop"]), path);
    for (const slot of ["in", "out", "loop"]) {
      if (!hasOwn(value, slot)) continue;
      const entry = value[slot];
      requireRecord2(entry, `${path}.${slot}`);
      requireExactKeys(entry, /* @__PURE__ */ new Set(["preset", slot === "loop" ? "period" : "duration", "ease", "amount"]), `${path}.${slot}`);
      requireText(entry.preset, `${path}.${slot}.preset`);
      requireInteger(entry[slot === "loop" ? "period" : "duration"], slot === "loop" ? 1 : 0, `${path}.${slot}.${slot === "loop" ? "period" : "duration"}`);
      if (hasOwn(entry, "ease")) validateEasing(entry.ease, `${path}.${slot}.ease`);
      if (hasOwn(entry, "amount")) requireNumber(entry.amount, `${path}.${slot}.amount`);
    }
  }
  function validateAnimators(value, path) {
    if (!Array.isArray(value)) throw invalid(path, "\u914D\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    value.forEach((entry, index) => {
      const entryPath = `${path}[${index}]`;
      requireRecord2(entry, entryPath);
      requireExactKeys(entry, /* @__PURE__ */ new Set(["id", "basis", "shape", "start", "end", "offset", "randomize", "amount", "ease"]), entryPath);
      requireText(entry.id, `${entryPath}.id`);
      if (!["chars", "words", "lines", "segments"].includes(String(entry.basis))) throw invalid(`${entryPath}.basis`, "\u672A\u5BFE\u5FDC\u306E basis \u3067\u3059");
      if (!["ramp", "triangle", "round", "smooth", "square", "ramp-down"].includes(String(entry.shape))) throw invalid(`${entryPath}.shape`, "\u672A\u5BFE\u5FDC\u306E shape \u3067\u3059");
      requireRange(entry.start, 0, 1, `${entryPath}.start`);
      requireRange(entry.end, 0, 1, `${entryPath}.end`);
      requireRange(entry.offset, -1, 1, `${entryPath}.offset`);
      if (hasOwn(entry, "randomize")) {
        requireRecord2(entry.randomize, `${entryPath}.randomize`);
        requireExactKeys(entry.randomize, /* @__PURE__ */ new Set(["seed"]), `${entryPath}.randomize`);
        if (!Number.isInteger(entry.randomize.seed)) throw invalid(`${entryPath}.randomize.seed`, "\u6574\u6570\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
      }
      requireRecord2(entry.amount, `${entryPath}.amount`);
      requireExactKeys(entry.amount, /* @__PURE__ */ new Set(["x", "y", "scale", "rotate", "opacity", "letterSpacing", "blur"]), `${entryPath}.amount`);
      for (const [key, amount] of Object.entries(entry.amount)) {
        if (key === "opacity") requireRange(amount, -1, 1, `${entryPath}.amount.opacity`);
        else requireNumber(amount, `${entryPath}.amount.${key}`);
      }
      if (hasOwn(entry, "ease")) validateEasing(entry.ease, `${entryPath}.ease`);
    });
  }
  function requireRecord2(value, path) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw invalid(path, "object \u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
    }
  }
  function hasOwn(value, key) {
    return Object.prototype.hasOwnProperty.call(value, key);
  }
  var UNKNOWN_KEY_GUIDANCE = {
    emphasis_words: "\u8A9E\u30EC\u30D9\u30EB\u6F14\u51FA\u306F captions.json \u306E\u30C8\u30C3\u30D7\u30EC\u30D9\u30EB emphasis_words[] \u3078\u79FB\u3057\u3066\u304F\u3060\u3055\u3044\uFF08\u5951\u7D04 contract-2026-08-23-captions-emphasis-words-v0.md\uFF09"
  };
  var DEFAULT_UNKNOWN_KEY_GUIDANCE = "\u3053\u306E\u30AD\u30FC\u306F v2 \u306E\u8A9E\u5F59\u306B\u3042\u308A\u307E\u305B\u3093\u3002\u624B\u3067\u7DE8\u96C6\u3057\u305F\u5834\u5408\u306F\u53D6\u308A\u9664\u304F\u304B\u3001.akari/backup/ \u306E\u539F\u672C\u304B\u3089\u5FA9\u5143\u3057\u3066\u304F\u3060\u3055\u3044";
  function requireExactKeys(value, allowed, path) {
    const unknown = Object.keys(value).filter((key) => !allowed.has(key));
    if (unknown.length > 0) {
      const guidance = unknown.map((key) => `${key}: ${UNKNOWN_KEY_GUIDANCE[key] ?? DEFAULT_UNKNOWN_KEY_GUIDANCE}`).join(" / ");
      throw invalid(path, `\u672A\u5B9A\u7FA9\u30AD\u30FC\u3092\u4F7F\u7528\u3067\u304D\u307E\u305B\u3093: ${unknown.join(", ")}\u3002\u6848\u5185: ${guidance}`);
    }
  }
  function requireText(value, path) {
    if (typeof value !== "string" || value.trim().length === 0) throw invalid(path, "\u7A7A\u3067\u306A\u3044\u6587\u5B57\u5217\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
  }
  function requireNumber(value, path) {
    if (typeof value !== "number" || !Number.isFinite(value)) throw invalid(path, "\u6709\u9650\u6570\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
  }
  function requirePositiveNumber(value, path) {
    requireNumber(value, path);
    if (value <= 0) throw invalid(path, "0 \u3088\u308A\u5927\u304D\u3044\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
  }
  function requireNonNegativeNumber(value, path) {
    requireNumber(value, path);
    if (value < 0) throw invalid(path, "0 \u4EE5\u4E0A\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059");
  }
  function requireInteger(value, minimum, path) {
    if (!Number.isInteger(value) || value < minimum) {
      throw invalid(path, `${minimum} \u4EE5\u4E0A\u306E\u6574\u6570\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059`);
    }
  }
  function requireRange(value, minimum, maximum, path) {
    requireNumber(value, path);
    if (value < minimum || value > maximum) throw invalid(path, `${minimum}..${maximum} \u306E\u7BC4\u56F2\u3067\u3042\u308B\u5FC5\u8981\u304C\u3042\u308A\u307E\u3059`);
  }
  function invalid(path, message) {
    return new Error(`edit.json v2 \u304C\u4E0D\u6B63\u3067\u3059 (${path}): ${message}`);
  }
  function messageOf(error) {
    return error instanceof Error ? error.message : String(error);
  }

  // src/transform.ts
  function effectiveScale(transform) {
    return { x: transform?.scaleX ?? transform?.scale ?? 1, y: transform?.scaleY ?? transform?.scale ?? 1 };
  }
  function normalizeTransform(transform) {
    const result = { ...transform };
    if (result.scaleX === void 0 && result.scaleY === void 0) return result;
    const axes = effectiveScale(result);
    if (axes.x === axes.y) {
      result.scale = axes.x;
      delete result.scaleX;
      delete result.scaleY;
    }
    return result;
  }

  // src/tree-ops.ts
  function composeTransforms(parent, child) {
    if (parent === void 0) return child === void 0 ? void 0 : normalizeTransform(child);
    if (child === void 0) return { ...parent };
    const scale = parent.scale ?? 1;
    const radians = (parent.rotate ?? 0) * Math.PI / 180;
    const childX = child.x ?? 0;
    const childY = child.y ?? 0;
    const result = {};
    if (parent.x !== void 0 || child.x !== void 0 || child.y !== void 0) {
      result.x = (parent.x ?? 0) + scale * (childX * Math.cos(radians) - childY * Math.sin(radians));
    }
    if (parent.y !== void 0 || child.x !== void 0 || child.y !== void 0) {
      result.y = (parent.y ?? 0) + scale * (childX * Math.sin(radians) + childY * Math.cos(radians));
    }
    if (parent.scale !== void 0 || child.scale !== void 0) result.scale = scale * (child.scale ?? 1);
    if (child.scaleX !== void 0 || child.scaleY !== void 0) {
      const axes = effectiveScale(child);
      result.scaleX = scale * axes.x;
      result.scaleY = scale * axes.y;
    }
    if (parent.rotate !== void 0 || child.rotate !== void 0) result.rotate = (parent.rotate ?? 0) + (child.rotate ?? 0);
    return Object.keys(result).length === 0 ? void 0 : normalizeTransform(result);
  }

  // src/migrate/error.ts
  var LegacyEditVersionError = class extends Error {
    constructor(version) {
      super(
        `\u3053\u306E\u30D7\u30ED\u30B8\u30A7\u30AF\u30C8\u306F\u53E4\u3044\u5F62\u5F0F\u3067\u3059\uFF08edit.json version ${version}\uFF09\u3002\`akari migrate <dir>\` \u3067\u5909\u63DB\u3057\u3066\u304B\u3089\u958B\u3044\u3066\u304F\u3060\u3055\u3044\u3002\u5C06\u6765\u672C\u4F53\u304B\u3089\u5909\u63DB\u5668\u304C\u5916\u308C\u305F\u5F8C\u306F \`npx akari-migrate@<\u7248> <dir>\` \u3092\u4F7F\u3044\u307E\u3059\u3002`
      );
      this.version = version;
      this.name = "LegacyEditVersionError";
    }
  };

  // src/shape-bubble.ts
  function seededRandom(seed) {
    let a = ((seed | 0) * 2654435761 ^ 2654435769) >>> 0;
    return () => {
      a = a + 1831565813 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function ellipsePerimeter(A, B) {
    const M = 1440;
    const raw = [];
    const cum = [0];
    for (let i = 0; i <= M; i++) {
      const t = i / M * 2 * Math.PI;
      raw.push([A * Math.sin(t), -B * Math.cos(t), t]);
      if (i) {
        cum.push(cum[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]));
      }
    }
    const L = cum[M];
    const at = (s) => {
      s = (s % 1 + 1) % 1;
      const tg = s * L;
      let lo = 0;
      let hi = M;
      while (hi - lo > 1) {
        const mid = lo + hi >> 1;
        if (cum[mid] <= tg) lo = mid;
        else hi = mid;
      }
      const f2 = (tg - cum[lo]) / (cum[hi] - cum[lo] || 1);
      const t = raw[lo][2] + (raw[hi][2] - raw[lo][2]) * f2;
      const x = A * Math.sin(t);
      const y = -B * Math.cos(t);
      const nx = x / (A * A);
      const ny = y / (B * B);
      const nl = Math.hypot(nx, ny) || 1;
      return [x, y, nx / nl, ny / nl];
    };
    return { at, L };
  }
  function normalizeBody(P, A, B) {
    let x0 = 1e9;
    let y0 = 1e9;
    let x1 = -1e9;
    let y1 = -1e9;
    P.forEach(([x, y]) => {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    });
    const sx = 2 * A / (x1 - x0 || 1);
    const sy = 2 * B / (y1 - y0 || 1);
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    return P.map(([x, y]) => [(x - cx) * sx, (y - cy) * sy]);
  }
  function bodyPoints(A, B, p) {
    const st = p.style;
    const rnd = seededRandom(p.seed || 0);
    const jit = (p.jitter || 0) / 100;
    const dep = (p.depth || 0) / 100;
    const m = Math.min(A, B);
    const P = [];
    if (st === "rect" || st === "round") {
      const r = st === "round" ? m * 0.35 : 0;
      const step = Math.max(1, (A + B) / 60);
      const line = (x0, y0, x1, y1) => {
        const k = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
        for (let i = 0; i < k; i++) P.push([x0 + (x1 - x0) * i / k, y0 + (y1 - y0) * i / k]);
      };
      const arc = (cx, cy, a0) => {
        if (!r) return;
        for (let i = 0; i < 12; i++) {
          const a = (a0 + 90 * i / 12) * Math.PI / 180;
          P.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
        }
      };
      line(0, -B, A - r, -B);
      arc(A - r, -B + r, -90);
      line(A, -B + r, A, B - r);
      arc(A - r, B - r, 0);
      line(A - r, B, -A + r, B);
      arc(-A + r, B - r, 90);
      line(-A, B - r, -A, -B + r);
      arc(-A + r, -B + r, 180);
      line(-A + r, -B, 0, -B);
      return P;
    }
    const E = ellipsePerimeter(A, B);
    const n = Math.max(3, Math.round(p.count || 12));
    if (st === "spike" || st === "burst") {
      const bu = st === "burst";
      const dp = dep * m * (bu ? 0.8 : 0.5);
      const pts = [];
      const o0 = 0.5 / n * 0.37;
      for (let i = 0; i < n; i++) {
        const s1 = (i + (rnd() - 0.5) * jit * (bu ? 0.6 : 0.4)) / n + o0;
        const s2 = (i + 0.5 + (rnd() - 0.5) * jit * (bu ? 0.36 : 0.3)) / n + o0;
        const t = E.at(s1);
        const pull = dp * rnd() * jit * (bu ? 0.9 : 0.45);
        pts.push([t[0] - t[2] * pull, t[1] - t[3] * pull]);
        const v = E.at(s2);
        const dv = dp * (1 - rnd() * jit * (bu ? 0.45 : 0.3));
        pts.push([v[0] - v[2] * dv, v[1] - v[3] * dv]);
      }
      pts.forEach((a, i) => {
        const b = pts[(i + 1) % pts.length];
        for (let j = 0; j < 6; j++) {
          P.push([a[0] + (b[0] - a[0]) * j / 6, a[1] + (b[1] - a[1]) * j / 6]);
        }
      });
      return normalizeBody(P, A, B);
    }
    if (st === "cloud") {
      const bf = 0.35 + 0.6 * dep;
      const h0 = E.L / n / 2 * bf * 0.9;
      const V = [];
      const TAU = 2 * Math.PI;
      const nm = (x) => (x % TAU + TAU) % TAU;
      for (let i = 0; i < n; i++) {
        const q = E.at((i + (rnd() - 0.5) * jit * 0.5) / n);
        V.push([q[0] - q[2] * h0, q[1] - q[3] * h0]);
      }
      for (let i = 0; i < n; i++) {
        const a = V[i];
        const b = V[(i + 1) % n];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const c = Math.hypot(dx, dy) || 1;
        const no = [dy / c, -dx / c];
        const h = Math.max(0.5, Math.min(c / 2 * 0.95, c / 2 * bf * (1 + (rnd() - 0.5) * jit * 0.7)));
        const R = (c * c / 4 + h * h) / (2 * h);
        const mx = (a[0] + b[0]) / 2;
        const my = (a[1] + b[1]) / 2;
        const cx = mx - no[0] * (R - h);
        const cy = my - no[1] * (R - h);
        const a0 = Math.atan2(a[1] - cy, a[0] - cx);
        const a1 = Math.atan2(b[1] - cy, b[0] - cx);
        const ap = Math.atan2(my + no[1] * h - cy, mx + no[0] * h - cx);
        const d1 = nm(ap - a0);
        const d2 = nm(a1 - a0);
        const sw = d1 < d2 ? d2 : d2 - TAU;
        const k = Math.max(8, Math.ceil(Math.abs(sw) * R / 2));
        for (let j = 0; j < k; j++) {
          const q = a0 + sw * j / k;
          P.push([cx + R * Math.cos(q), cy + R * Math.sin(q)]);
        }
      }
      return normalizeBody(P, A, B);
    }
    if (st === "wave") {
      const N = Math.max(480, n * 14);
      const amp = dep * m * 0.12;
      const Wa = [];
      for (let i = 0; i < n; i++) Wa.push(1 + (rnd() - 0.5) * jit * 1.4);
      for (let i = 0; i < N; i++) {
        const s = i / N;
        const q = E.at(s);
        const w = s * n;
        const o = amp * Wa[Math.floor(w) % n] * Math.sin(2 * Math.PI * w);
        P.push([q[0] + q[2] * o, q[1] + q[3] * o]);
      }
      return normalizeBody(P, A, B);
    }
    for (let i = 0; i < 480; i++) {
      const q = E.at(i / 480);
      P.push([q[0], q[1]]);
    }
    return P;
  }
  function bubbleGeometry(A, B, p) {
    const P = bodyPoints(A, B, p);
    const S_ = (A + B) / 2;
    const N = P.length;
    const subs = [];
    let tip = null;
    const tail = p.tail || "none";
    if (tail === "none") subs.push(P);
    else {
      const phi = (p.tailAngle || 0) * Math.PI / 180;
      const dx = Math.sin(phi);
      const dy = -Math.cos(phi);
      const qx = Math.cos(phi);
      const qy = Math.sin(phi);
      const c = Math.max(-1, Math.min(1, (p.tailCurve || 0) / 100));
      const L = Math.max(2, (p.tailLength || 0) / 100 * 1.5 * S_);
      let i0 = 0;
      let best = -2;
      P.forEach((q, i) => {
        const r = Math.hypot(q[0], q[1]) || 1;
        const cs = (q[0] * dx + q[1] * dy) / r;
        if (cs > best) {
          best = cs;
          i0 = i;
        }
      });
      const rp = P[i0][0] * dx + P[i0][1] * dy;
      const base = [dx * rp, dy * rp];
      if (tail === "point") {
        const hw = Math.max(2, (p.tailWidth || 0) / 100 * S_ * 0.9) / 2;
        const inb = (q) => Math.abs(q[0] * dy - q[1] * dx) < hw && q[0] * dx + q[1] * dy > 0;
        let ia = i0;
        let ib = i0;
        let k = 0;
        while (k < N / 3 && inb(P[(ia - 1 + N) % N])) {
          ia = (ia - 1 + N) % N;
          k++;
        }
        ia = (ia - 1 + N) % N;
        k = 0;
        while (k < N / 3 && inb(P[(ib + 1) % N])) {
          ib = (ib + 1) % N;
          k++;
        }
        ib = (ib + 1) % N;
        const Pa = P[ia];
        const Pb = P[ib];
        const R0 = [(Pa[0] + Pb[0]) / 2, (Pa[1] + Pb[1]) / 2];
        const fw = L * (1 - 0.15 * Math.abs(c));
        tip = [base[0] + dx * fw + qx * c * L * 0.6, base[1] + dy * fw + qy * c * L * 0.6];
        const ctl = [base[0] + dx * L * 0.5, base[1] + dy * L * 0.5];
        const Qa = [ctl[0] + (Pa[0] - R0[0]) * 0.35, ctl[1] + (Pa[1] - R0[1]) * 0.35];
        const Qb = [ctl[0] + (Pb[0] - R0[0]) * 0.35, ctl[1] + (Pb[1] - R0[1]) * 0.35];
        const quad = (a, q, b) => {
          const o = [];
          for (let j = 1; j < 18; j++) {
            const t = j / 18;
            const u = 1 - t;
            o.push([
              u * u * a[0] + 2 * u * t * q[0] + t * t * b[0],
              u * u * a[1] + 2 * u * t * q[1] + t * t * b[1]
            ]);
          }
          return o;
        };
        const out = [];
        for (let j = ib; j !== ia; j = (j + 1) % N) out.push(P[j]);
        out.push(Pa, ...quad(Pa, Qa, tip), tip, ...quad(tip, Qb, Pb));
        subs.push(out);
      } else {
        subs.push(P);
        const rd = S_ * (0.06 + 0.16 * (p.tailWidth || 0) / 100);
        const rs = [rd, rd * 0.66, rd * 0.42];
        const g = 1.5 + L * 0.16;
        const cen = [];
        let d = 0;
        const minD = (x, y) => {
          let mn = 1e9;
          for (const q of P) {
            const e = Math.hypot(q[0] - x, q[1] - y);
            if (e < mn) mn = e;
          }
          return mn;
        };
        rs.forEach((r, i) => {
          d += (i ? rs[i - 1] : 0) + g + r;
          const pos = () => {
            const lat = c * d * d / (L + rd * 3) * 0.5;
            return [base[0] + dx * d + qx * lat, base[1] + dy * d + qy * lat];
          };
          let q = pos();
          for (let it = 0; it < 30; it++) {
            const md = minD(q[0], q[1]);
            if (md >= r + g * 0.8) break;
            d += r + g * 0.8 - md + 0.5;
            q = pos();
          }
          cen.push([q[0], q[1], r]);
        });
        cen.forEach(([x, y, r]) => {
          const o = [];
          for (let j = 0; j < 40; j++) {
            const a = j / 40 * 2 * Math.PI;
            o.push([x + r * Math.sin(a), y - r * Math.cos(a)]);
          }
          subs.push(o);
        });
        tip = [cen[2][0], cen[2][1]];
      }
    }
    let x0 = 1e9;
    let y0 = 1e9;
    let x1 = -1e9;
    let y1 = -1e9;
    subs.forEach(
      (s) => s.forEach(([x, y]) => {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      })
    );
    return { subs, tip, x0, y0, x1, y1 };
  }
  function fitBubble(W, H, p) {
    let A = W / 2;
    let B = H / 2;
    let g;
    for (let i = 0; i < 80; i++) {
      g = bubbleGeometry(A, B, p);
      const ex = W / (g.x1 - g.x0 || 1);
      const ey = H / (g.y1 - g.y0 || 1);
      if (Math.abs(ex - 1) < 1e-7 && Math.abs(ey - 1) < 1e-7) break;
      A *= ex;
      B *= ey;
      if (i === 79) g = bubbleGeometry(A, B, p);
    }
    return { A, B, g };
  }
  var serializeBubble = (g, sx, sy, ox, oy) => g.subs.map(
    (s) => "M" + s.map(
      (q) => +((q[0] - g.x0) * sx + ox).toFixed(2) + " " + +((q[1] - g.y0) * sy + oy).toFixed(2)
    ).join("L") + "Z"
  ).join("");
  function bubblePath(width, height, params) {
    const style = params.style === "rounded" ? "round" : params.style === "jagged" ? "spike" : params.style === "wobble" ? "wave" : params.style;
    const p = {
      ...params,
      style
    };
    const f2 = fitBubble(width, height, p);
    const g = f2.g;
    return serializeBubble(g, width / (g.x1 - g.x0 || 1), height / (g.y1 - g.y0 || 1), 0, 0);
  }

  // src/shape-markup-v1.ts
  var validColor = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/u;
  var num = (v) => String(+v.toFixed(3));
  var clamp3 = (v, fallback, min, max) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : fallback;
  var fallbackId = (id) => {
    let hash = 2166136261;
    for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
    return (hash >>> 0).toString(36);
  };
  var itemKey = (itemId, source) => {
    if (itemId === void 0) return fallbackId(JSON.stringify(source));
    let result = "";
    for (let i = 0; i < itemId.length; i++) result += itemId.charCodeAt(i).toString(16).padStart(4, "0");
    return result || "0";
  };
  var isGradient = (v) => typeof v === "object" && v !== null;
  var validPaint = (v, fallback) => {
    if (typeof v === "string") return v === "none" || validColor.test(v) ? v : fallback;
    if (!v || !["linear", "radial"].includes(v.type) || !Array.isArray(v.stops) || v.stops.length < 2 || v.stops.length > 5) return fallback;
    if (v.type === "linear" && (typeof v.angle !== "number" || !Number.isFinite(v.angle) || v.angle < 0 || v.angle > 360)) return fallback;
    if (!v.stops.every(
      (s) => validColor.test(s.color) && Number.isFinite(s.offset) && s.offset >= 0 && s.offset <= 1
    )) return fallback;
    if (v.stops.some((s, i) => i > 0 && s.offset < v.stops[i - 1].offset)) return fallback;
    return v;
  };
  function paint2(value, id, width, height) {
    if (!isGradient(value)) return { value, def: "" };
    const stops = value.stops.map(
      (s) => `<stop offset="${num(s.offset)}" stop-color="${s.color.slice(0, 7)}" stop-opacity="${s.color.length === 9 ? num(parseInt(s.color.slice(7), 16) / 255) : 1}"/>`
    ).join("");
    if (value.type === "radial") {
      return {
        value: `url(#${id})`,
        def: `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${num(width / 2)}" cy="${num(height / 2)}" r="${num(Math.max(width, height) / 2)}">${stops}</radialGradient>`
      };
    }
    const a = ((value.angle ?? 90) - 90) * Math.PI / 180;
    const dx = Math.cos(a) / 2;
    const dy = Math.sin(a) / 2;
    return {
      value: `url(#${id})`,
      def: `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${num(width * (0.5 - dx))}" y1="${num(height * (0.5 - dy))}" x2="${num(width * (0.5 + dx))}" y2="${num(height * (0.5 + dy))}">${stops}</linearGradient>`
    };
  }
  function chevronGeometry(size, sw) {
    let halfWidth = Math.max(1e-3, (size - sw * 0.7) / 2);
    let run = Math.max(1e-3, size - sw);
    for (let i = 0; i < 16; i++) {
      const diagonal2 = Math.hypot(run, halfWidth);
      const miter = sw * diagonal2 / (2 * halfWidth);
      const root = sw * halfWidth / (2 * diagonal2);
      run = Math.max(1e-3, size - miter - root);
      halfWidth = Math.max(1e-3, (size - sw * run / Math.hypot(run, halfWidth)) / 2);
    }
    const diagonal = Math.hypot(run, halfWidth);
    return { halfWidth, miter: sw * diagonal / (2 * halfWidth), root: sw * halfWidth / (2 * diagonal) };
  }
  function cap(kind, filled, x, y, direction, size, color2, sw, minimumOutline) {
    if (kind === "none") return "";
    const h = size / 2;
    const center = x - direction * h;
    const ow = Math.max(minimumOutline, sw * 0.7);
    const outline = `fill="${filled ? color2 : "none"}" stroke="${color2}" stroke-width="${num(ow)}"`;
    if (kind === "triangle") {
      return `<polygon points="${num(x)},${num(y)} ${num(x - direction * size)},${num(y - h)} ${num(x - direction * size)},${num(y + h)}" fill="${color2}"/>`;
    }
    if (kind === "chevron") {
      const { halfWidth, miter, root } = chevronGeometry(size, sw);
      const vertex = x - direction * miter;
      const back = x - direction * (size - root);
      return `<polyline points="${num(back)},${num(y - halfWidth)} ${num(vertex)},${num(y)} ${num(back)},${num(y + halfWidth)}" fill="none" stroke="${color2}" stroke-width="${num(sw)}" stroke-linejoin="miter" stroke-miterlimit="10"/>`;
    }
    if (kind === "bar") {
      return `<line x1="${num(x - direction * sw / 2)}" y1="${num(y - h)}" x2="${num(x - direction * sw / 2)}" y2="${num(y + h)}" stroke="${color2}" stroke-width="${num(sw)}"/>`;
    }
    if (kind === "square") {
      return `<rect x="${num(center - h + ow / 2)}" y="${num(y - h + ow / 2)}" width="${num(size - ow)}" height="${num(size - ow)}" ${outline}/>`;
    }
    if (kind === "circle") {
      return `<circle cx="${num(center)}" cy="${num(y)}" r="${num(h - ow / 2)}" ${outline}/>`;
    }
    const diamondMiter = ow / Math.SQRT2;
    return `<polygon points="${num(center - h + diamondMiter)},${num(y)} ${num(center)},${num(y - h + diamondMiter)} ${num(center + h - diamondMiter)},${num(y)} ${num(center)},${num(y + h - diamondMiter)}" ${outline}/>`;
  }
  function capInset(kind, size, strokeWidth) {
    if (kind === "none") return 0;
    if (kind === "bar") return strokeWidth / 2;
    if (kind === "chevron") return chevronGeometry(size, strokeWidth).miter;
    if (kind === "diamond") return size - Math.min(strokeWidth / 2, size / 2);
    if (kind === "circle") {
      const radius = size / 2;
      return radius + Math.sqrt(Math.max(0, radius * radius - (strokeWidth / 2) ** 2));
    }
    return size;
  }
  function strokeMetrics(visibleWidth, scaleX, scaleY) {
    const correction = Math.sqrt(scaleX * scaleY);
    return {
      width: visibleWidth / correction,
      gap: Math.max(visibleWidth * 2, 3) / correction,
      capSize: Math.max(visibleWidth * 3.75, 12) / correction,
      minimumOutline: 1 / correction
    };
  }
  function dashAttribute(dash, metrics, roundCaps = false) {
    if (dash === "dot") return ` stroke-dasharray="${num(metrics.width)} ${num(metrics.gap)}"`;
    if (dash === "dash") {
      const gap = metrics.gap + (roundCaps ? metrics.width : 0);
      return ` stroke-dasharray="${num(metrics.width * 3)} ${num(gap)}"`;
    }
    return "";
  }
  function lineBody(p, width, height, metrics, color2, visibleStrokeWidth, scaleX, scaleY) {
    const sw = metrics.width;
    const y = height / 2;
    const size = metrics.capSize;
    const start = p.startCap ?? "none";
    const end = p.endCap ?? "none";
    const dash = p.dash ?? "solid";
    const rounded = p.lineCap === "round" && dash !== "dot";
    const dashAttr = dashAttribute(dash, metrics, rounded);
    const stretched = scaleX !== scaleY;
    const capSize = stretched ? Math.max(visibleStrokeWidth * 3.75, 12) : size;
    const capStroke = stretched ? visibleStrokeWidth : sw;
    const effectiveSize = (kind, scale) => {
      const scaled = capSize * clamp3(scale, 1, 0.5, 3);
      return kind === "chevron" ? Math.max(scaled, capStroke * 4) : scaled;
    };
    const startSize = effectiveSize(start, p.startCapScale);
    const endSize = effectiveSize(end, p.endCapScale);
    const inset = (kind, capLength) => capInset(kind, capLength, capStroke) / (stretched ? scaleX : 1);
    const extension = rounded ? sw / 2 : 0;
    const x1 = inset(start, startSize) + extension;
    const x2 = Math.max(x1, width - inset(end, endSize) - extension);
    const endPart = (kind, filled, x, direction, capLength) => {
      if (!stretched || kind === "none") {
        return cap(kind, filled, x, y, direction, capLength, color2, sw, metrics.minimumOutline);
      }
      const part = cap(
        kind,
        filled,
        0,
        0,
        direction,
        capLength,
        color2,
        visibleStrokeWidth,
        1
      );
      return `<g data-line-cap="${direction < 0 ? "start" : "end"}" transform="translate(${num(x)} ${num(y)}) scale(${1 / scaleX} ${1 / scaleY})">${part}</g>`;
    };
    return `<line x1="${num(x1)}" y1="${num(y)}" x2="${num(x2)}" y2="${num(y)}" fill="none" stroke="${color2}" stroke-width="${num(sw)}" stroke-linecap="${rounded ? "round" : "butt"}"${dashAttr}/>` + endPart(start, p.startCapFilled ?? true, 0, -1, startSize) + endPart(end, p.endCapFilled ?? true, width, 1, endSize);
  }
  function primitivePath(shape, width, height) {
    if (shape === "ellipse") {
      return `M${width / 2} 0C${width * 0.776} 0 ${width} ${height * 0.224} ${width} ${height / 2}C${width} ${height * 0.776} ${width * 0.776} ${height} ${width / 2} ${height}C${width * 0.224} ${height} 0 ${height * 0.776} 0 ${height / 2}C0 ${height * 0.224} ${width * 0.224} 0 ${width / 2} 0Z`;
    }
    if (shape === "speech-bubble") {
      const bottom = height * 0.75;
      return `M0 0L${width} 0L${width} ${bottom}L${width * 0.82} ${bottom}L${width * 0.72} ${height}L${width * 0.6} ${bottom}L0 ${bottom}Z`;
    }
    return `M0 0L${width} 0L${width} ${height}L0 ${height}Z`;
  }
  function shapeMarkupV1(source, itemId, outputWidth = 1920, transform) {
    const p = source.params ?? {};
    const width = clamp3(p.width, 600, 1, 1e5);
    const height = clamp3(p.height, source.shape === "line" || source.shape === "arrow" ? 80 : 340, 1, 1e5);
    const scaleX = clamp3(transform?.scaleX ?? transform?.scale, 1, Number.MIN_VALUE, 1e5);
    const scaleY = clamp3(transform?.scaleY ?? transform?.scale, 1, Number.MIN_VALUE, 1e5);
    const key = itemKey(itemId, source);
    const svg2 = (defs2, body, visibleStrokeWidth2) => (
      // Preserve legacy thin-stroke markup while allowing larger caps to extend beyond the hit box.
      `<svg xmlns="http://www.w3.org/2000/svg" width="${num(width)}" height="${num(height)}" viewBox="0 0 ${num(width)} ${num(height)}"${visibleStrokeWidth2 > 8 ? ' overflow="visible"' : ""}>${defs2 ? `<defs>${defs2}</defs>` : ""}${body}</svg>`
    );
    const line = source.shape === "line" || source.shape === "arrow";
    const fill = paint2(
      validPaint(p.fill, line ? "none" : source.shape === "bubble" ? "#ffffff" : "#a6a6a6"),
      `sh-${key}-fill`,
      width,
      height
    );
    const stroke = paint2(
      validPaint(p.stroke, line ? "#000000" : source.shape === "bubble" ? "#000000" : "none"),
      `sh-${key}-stroke`,
      width,
      height
    );
    const visibleStrokeWidth = clamp3(p.strokeWidth, line ? 4 : source.shape === "bubble" ? 5 : 0, 0, 100) * outputWidth / 1920;
    const metrics = strokeMetrics(visibleStrokeWidth, scaleX, scaleY);
    const sw = metrics.width;
    if (line) {
      const color2 = stroke.value === "none" ? fill.value : stroke.value;
      const q = source.shape === "arrow" ? { ...p, endCap: p.endCap ?? "triangle" } : p;
      return svg2(stroke.def + fill.def, lineBody(
        q,
        width,
        height,
        metrics,
        color2,
        visibleStrokeWidth,
        scaleX,
        scaleY
      ), visibleStrokeWidth);
    }
    let d;
    let rule = "nonzero";
    let closed = true;
    if (source.shape === "bubble") {
      const placed = bubblePath(width * scaleX, height * scaleY, {
        style: p.style ?? "ellipse",
        count: clamp3(p.count, 16, 4, 48),
        depth: clamp3(p.depth, 40, 0, 100),
        jitter: clamp3(p.jitter, 25, 0, 100),
        seed: clamp3(p.seed, 1, -2147483648, 2147483647),
        tail: p.tail ?? "point",
        tailAngle: clamp3(p.tailAngle, 210, 0, 360),
        tailLength: clamp3(p.tailLength, 45, 0, 100),
        tailWidth: clamp3(p.tailWidth, 30, 0, 100),
        tailCurve: clamp3(p.tailCurve, 0, -100, 100)
      });
      d = scaleX === 1 && scaleY === 1 ? placed : serializeShapePath(scaleShapePath(parseShapePath(placed), 1 / scaleX, 1 / scaleY));
    } else {
      const original = source.shape === "path" ? p.path?.d : primitivePath(source.shape, width, height);
      if (!original) throw new Error("path shape requires params.path");
      rule = p.path?.rule ?? "nonzero";
      const fitted = fitShapePath(original, width * scaleX, height * scaleY);
      closed = fitted.every((s) => s.closed);
      const radius = source.shape === "path" ? clamp3(p.cornerRadius, 0, 0, 100) / 100 * Math.min(width * scaleX, height * scaleY) / 2 : source.shape === "rounded-rect" ? clamp3(p.cornerRadius, 24, 0, Infinity) * Math.sqrt(scaleX * scaleY) : 0;
      d = serializeShapePath(scaleShapePath(roundShapePath(fitted, radius), 1 / scaleX, 1 / scaleY));
    }
    const clipId = `sh-${key}-clip`;
    const dash = dashAttribute(p.dash, metrics);
    const defs = fill.def + stroke.def + (closed && sw > 0 && stroke.value !== "none" ? `<clipPath id="${clipId}"><path d="${d}" fill-rule="${rule}" clip-rule="${rule}"/></clipPath>` : "");
    const interior = closed ? `<path d="${d}" fill-rule="${rule}" fill="${fill.value}"/>` : "";
    const border = sw > 0 && stroke.value !== "none" ? `<path d="${d}" fill="none" stroke="${stroke.value}" stroke-width="${num(sw * (closed ? 2 : 1))}" stroke-linejoin="round" stroke-linecap="butt"${dash}${closed ? ` clip-path="url(#${clipId})"` : ""}/>` : "";
    return svg2(defs, interior + border, visibleStrokeWidth);
  }

  // src/shape-markup.ts
  var DEFAULT_WIDTH = 600;
  var DEFAULT_HEIGHT = 340;
  var DEFAULT_LINE_HEIGHT = 80;
  var DEFAULT_FILL = "#f97316";
  var DEFAULT_CORNER_RADIUS = 24;
  var DEFAULT_LINE_STROKE_WIDTH = 8;
  var SAFE_COLOR = /^[#a-zA-Z0-9(),.%\s-]{1,64}$/u;
  function positiveNumber(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
  }
  function nonNegativeNumber(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
  }
  function color(value, fallback) {
    if (typeof value !== "string" || !SAFE_COLOR.test(value)) return fallback;
    const normalized = value.replace(/\s+/gu, " ").trim();
    return normalized.length > 0 ? normalized : fallback;
  }
  function svg(width, height, body, strokeWidth = 0) {
    const overflow = strokeWidth > DEFAULT_LINE_STROKE_WIDTH ? ' overflow="visible"' : "";
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"${overflow}>${body}</svg>`;
  }
  function filledShapeAttributes(fill, stroke, strokeWidth) {
    return `fill="${fill}" stroke="${stroke ?? "none"}" stroke-width="${strokeWidth}"`;
  }
  function shapeMarkup(source, itemId, outputWidth, transform) {
    const params = source.params ?? {};
    if (source.shape === "path" || source.shape === "bubble" || params.preset !== void 0 || params.dash !== void 0 || params.startCap !== void 0 || params.endCap !== void 0 || params.startCapScale !== void 0 || params.endCapScale !== void 0 || params.startCapFilled !== void 0 || params.endCapFilled !== void 0 || params.lineCap !== void 0 || typeof params.fill === "object" || typeof params.stroke === "object") {
      return shapeMarkupV1(source, itemId, outputWidth, transform);
    }
    const width = positiveNumber(params.width, DEFAULT_WIDTH);
    const height = positiveNumber(
      params.height,
      source.shape === "line" || source.shape === "arrow" ? DEFAULT_LINE_HEIGHT : DEFAULT_HEIGHT
    );
    const fill = color(params.fill, DEFAULT_FILL);
    const lineLike = source.shape === "line" || source.shape === "arrow";
    const stroke = params.stroke === void 0 ? void 0 : color(params.stroke, lineLike ? fill : "none");
    const strokeWidth = nonNegativeNumber(
      params.strokeWidth,
      lineLike ? DEFAULT_LINE_STROKE_WIDTH : 0
    );
    const lineStrokeWidth = strokeWidth * (outputWidth ?? 1920) / 1920;
    const attributes = filledShapeAttributes(fill, stroke, strokeWidth);
    switch (source.shape) {
      case "rect":
        return svg(width, height, `<rect x="0" y="0" width="${width}" height="${height}" ${attributes}/>`, strokeWidth);
      case "rounded-rect": {
        const radius = nonNegativeNumber(params.cornerRadius, DEFAULT_CORNER_RADIUS);
        return svg(width, height, `<rect x="0" y="0" width="${width}" height="${height}" rx="${radius}" ry="${radius}" ${attributes}/>`, strokeWidth);
      }
      case "ellipse":
        return svg(width, height, `<ellipse cx="${width / 2}" cy="${height / 2}" rx="${width / 2}" ry="${height / 2}" ${attributes}/>`, strokeWidth);
      case "line": {
        const lineColor = stroke ?? fill;
        return svg(width, height, `<line x1="0" y1="${height / 2}" x2="${width}" y2="${height / 2}" fill="none" stroke="${lineColor}" stroke-width="${lineStrokeWidth}" stroke-linecap="round"/>`, lineStrokeWidth);
      }
      case "arrow": {
        const lineColor = stroke ?? fill;
        const centerY = height / 2;
        const headStart = width - Math.min(width, centerY);
        return svg(width, height, `<path d="M 0 ${centerY} H ${headStart} M ${headStart} 0 L ${width} ${centerY} L ${headStart} ${height}" fill="none" stroke="${lineColor}" stroke-width="${lineStrokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`, lineStrokeWidth);
      }
      case "speech-bubble": {
        const bodyBottom = height * 0.75;
        const tailStart = width * 0.6;
        const tailTip = width * 0.72;
        const tailEnd = width * 0.82;
        return svg(width, height, `<path d="M 0 0 H ${width} V ${bodyBottom} H ${tailEnd} L ${tailTip} ${height} L ${tailStart} ${bodyBottom} H 0 Z" ${attributes}/>`, strokeWidth);
      }
    }
  }

  // src/group-flatten.ts
  function flattenGroupDescendants(internal) {
    const result = [];
    const fps = internal.output.fps;
    let order = 0;
    const visit = (item, track, parent, descendant = false) => {
      const currentOrder = order++;
      if (!descendant && item.source.kind !== "group") {
        result.push({ item, track, order: currentOrder, descendant: false });
        return;
      }
      const start = Math.max(item.atFrames, parent?.clipStart ?? -Infinity);
      const end = Math.min(item.atFrames + item.durationFrames, parent?.clipEnd ?? Infinity);
      const hidden = parent?.hidden === true || track.hidden === true || item.declaration?.hidden === true;
      if (hidden || end <= start) return;
      const localTransform = item.groupCaptionLocal ? item.groupCaptionLocal.transform : item.declaration?.transform;
      const localOpacity = item.groupCaptionLocal ? item.groupCaptionLocal.opacity : item.declaration?.opacity;
      const motionSource = {
        at: item.atFrames / fps,
        duration: item.durationFrames / fps,
        keyframeUnit: "seconds",
        transform: localTransform,
        opacity: localOpacity,
        keyframes: item.declaration?.keyframes,
        motion: item.declaration?.motion
      };
      const motionParents = parent?.motionParents ?? [];
      const transform = composeTransforms(parent?.transform, localTransform);
      const opacity = (parent?.opacity ?? 1) * (typeof localOpacity === "number" ? localOpacity : 1);
      if (item.source.kind === "group") {
        const context = {
          transform,
          opacity,
          clipStart: start,
          clipEnd: end,
          hidden,
          motionParents: [motionSource, ...motionParents]
        };
        for (const child of item.children ?? []) visit(child, track, context, true);
        return;
      }
      const at = start / fps;
      const duration = (end - start) / fps;
      const declaration = {
        ...item.declaration,
        ...transform === void 0 ? {} : { transform },
        opacity,
        ...motionParents.length && [motionSource, ...motionParents].some((source2) => source2.motion !== void 0 || Array.isArray(source2.keyframes) && source2.keyframes.length >= 2 && source2.keyframes.some((point2) => point2?.transform || Number.isFinite(point2?.opacity))) ? { motionSource, motionParents } : {},
        at,
        t: at,
        start: at,
        duration
      };
      let source = item.source;
      let legacy = item.legacy;
      if (item.source.kind === "media") {
        const speed = typeof item.declaration.speed === "number" && item.declaration.speed > 0 ? item.declaration.speed : 1;
        const sourceIn = item.source.in + (start - item.atFrames) / fps * speed;
        const sourceOut = Math.min(item.source.out, sourceIn + duration * speed);
        source = { ...item.source, in: sourceIn, out: sourceOut };
        Object.assign(declaration, {
          kind: "video",
          src: item.source.path ?? item.source.sourceId,
          in: sourceIn,
          out: sourceOut
        });
        legacy = {
          collection: "layers",
          index: item.legacy.index,
          value: declaration
        };
      }
      const flat = {
        ...item,
        atFrames: start,
        durationFrames: end - start,
        at,
        duration,
        source,
        declaration,
        legacy,
        children: []
      };
      result.push({ item: flat, track, order: currentOrder, descendant: true });
      for (const child of item.children ?? []) visit(child, track, {
        transform,
        opacity,
        clipStart: start,
        clipEnd: end,
        hidden,
        motionParents
      }, true);
    };
    for (const track of internal.tracks) for (const item of track.items) visit(item, track);
    return result;
  }

  // src/internal-model.ts
  function readInternalEdit(source, options) {
    const text = typeof source === "string" ? source : JSON.stringify(source);
    if (typeof text !== "string") {
      throw new Error("\u7DE8\u96C6\u30C7\u30FC\u30BF\u306E\u5F62\u5F0F\u3092\u78BA\u8A8D\u3067\u304D\u307E\u305B\u3093\u3002");
    }
    const raw = JSON.parse(text);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("\u7DE8\u96C6\u30C7\u30FC\u30BF\u306E\u5F62\u5F0F\u3092\u78BA\u8A8D\u3067\u304D\u307E\u305B\u3093\u3002");
    }
    const record2 = raw;
    if (record2.version !== 2) {
      throw new LegacyEditVersionError(typeof record2.version === "number" ? record2.version : -1);
    }
    const resolved = options?.captions === void 0 ? record2 : resolveItemAnchors(record2, options.captions).edit;
    return readV2Internal(withoutItemAnchors(resolved));
  }
  function readV2Internal(raw) {
    const edit = readEditV2(raw);
    const fps = edit.output.fps;
    const sources = edit.sources.map((entry) => ({
      id: entry.id,
      declaredPath: entry.path,
      path: entry.path,
      declaredProxy: entry.proxy,
      proxy: entry.proxy ?? null,
      ...entry.chroma_key !== void 0 && entry.chroma_key !== null ? { chromaKey: entry.chroma_key } : {},
      declarationPath: `sources[${entry.id}]`,
      isDefault: false
    }));
    const pathOf = (id) => sources.find((entry) => entry.id === id)?.path;
    const chromaKeyOf = (id) => sources.find((entry) => entry.id === id)?.chromaKey;
    const warnings = [];
    const refCounters = /* @__PURE__ */ new Map();
    const legacyIndexCounters = /* @__PURE__ */ new Map();
    const overlappingItemIds = computeOverlappingItemIds(edit.tracks.flatMap(
      (track) => "items" in track && track.lane === "visual" ? [track.items] : []
    ), pathOf, chromaKeyOf);
    const contentDurationFrames = edit.tracks.reduce((maximum, track) => "items" in track && track.lane === "visual" ? track.items.reduce((trackMaximum, item) => Math.max(trackMaximum, item.at + item.duration), maximum) : maximum, 0);
    const tracks = edit.tracks.map((track) => {
      const kind = legacyKindOfV2Track(track, chromaKeyOf, overlappingItemIds);
      const ref = kind === "captions" ? void 0 : nextRef(refCounters, kind);
      const cutRef = kind === "cuts" ? ref : trackHasCutItems(track, chromaKeyOf, overlappingItemIds) ? nextRef(refCounters, "cuts") : void 0;
      const items = [];
      if ("items" in track) {
        track.items.forEach((item) => {
          const built = buildV2Item(
            item,
            fps,
            ref ?? 0,
            track.lane,
            pathOf,
            chromaKeyOf,
            legacyIndexCounters,
            edit.output.width,
            overlappingItemIds.has(item.id),
            0,
            void 0,
            cutRef
          );
          if (built.warning) {
            warnings.push(built.warning);
          }
          items.push(built.item);
        });
      } else {
        const normalized = buildV2Item(
          {
            id: track.id,
            at: 0,
            duration: contentDurationFrames,
            source: { kind: "captions", path: "captions.json" }
          },
          fps,
          0,
          "visual",
          pathOf,
          chromaKeyOf,
          legacyIndexCounters,
          edit.output.width
        ).item;
        items.push(normalized);
        Object.defineProperty(items, "toJSON", { value: () => [], enumerable: false });
      }
      return {
        id: track.id,
        lane: track.lane,
        z: track.z,
        ...track.name !== void 0 ? { name: track.name } : {},
        ...track.muted === void 0 ? {} : { muted: track.muted },
        origin: "declared",
        ..."content" in track ? { content: { from: "captions.json" } } : {},
        items,
        legacy: { kind, ...ref === void 0 ? {} : { ref } }
      };
    });
    addV2AudioItems(tracks, edit.audio, fps, legacyIndexCounters);
    hideEmptyChildrenForCompatibility(tracks);
    synthesizeHiddenTransitionHandlesForRender(tracks, fps);
    return {
      output: {
        width: edit.output.width,
        height: edit.output.height,
        fps,
        ...edit.output.look !== void 0 ? { look: edit.output.look } : {}
      },
      sources,
      ...edit.sync_groups !== void 0 ? { syncGroups: structuredClone(edit.sync_groups) } : {},
      sourceTableDeclared: true,
      emptyProject: sources.length === 0,
      tracks,
      tracksDeclared: true,
      warnings,
      declaration: {
        ...edit.audio !== void 0 ? { audio: edit.audio } : {},
        ...edit.captions !== void 0 ? { captions: edit.captions } : {}
      }
    };
  }
  function hideEmptyChildrenForCompatibility(tracks) {
    const visit = (item) => {
      for (const child of item.children) visit(child);
      if (item.children.length !== 0 || !Object.prototype.propertyIsEnumerable.call(item, "children")) return;
      delete item.children;
      Object.defineProperty(item, "children", { value: [], enumerable: false, writable: true });
    };
    for (const track of tracks) for (const item of track.items) visit(item);
  }
  function synthesizeHiddenTransitionHandlesForRender(tracks, fps) {
    const speedOf = (item) => {
      const speed = item.declaration.speed;
      return typeof speed === "number" && Number.isFinite(speed) && speed > 0 ? speed : 1;
    };
    for (const track of tracks) {
      if (track.lane !== "visual") continue;
      const cuts = track.items.filter(
        (item) => item.legacy.collection === "cuts" && item.source.kind === "media"
      );
      const clips = cuts.map((item, index) => {
        const still = isStillImageSourcePath(item.source.path);
        const transition = item.declaration.transition_out;
        return {
          id: String(index),
          startSeconds: item.at,
          lengthSeconds: item.duration,
          headRoomSeconds: still ? Number.POSITIVE_INFINITY : Math.max(0, item.source.in / speedOf(item)),
          tailRoomSeconds: still ? Number.POSITIVE_INFINITY : void 0,
          ...isRecord3(transition) && typeof transition.duration === "number" && Number.isFinite(transition.duration) && transition.duration > 0 ? {
            transitionOut: {
              declaredSeconds: transition.duration,
              align: readTransitionAlign(transition.align),
              fill: readTransitionFill(transition.fill) === "freeze"
            }
          } : {},
          // 既存のフリーズがあるクリップの頭は、止め絵で埋める対象にしない。
          ...isRecord3(item.declaration.freeze) ? { holdBlocked: true } : {}
        };
      });
      const plans = planTrackTransitions(clips, { fps });
      for (const plan of plans) {
        if (plan.legacyOverlap) continue;
        const outgoing = cuts[Number(plan.earlierId)];
        const incoming = cuts[Number(plan.laterId)];
        if (!outgoing || !incoming) continue;
        if (plan.state === "none") {
          const { transition_out: unused, ...declaration } = outgoing.declaration;
          outgoing.declaration = declaration;
          continue;
        }
        const transition = outgoing.declaration.transition_out;
        if (!isRecord3(transition)) continue;
        const { align: unusedAlign, fill: unusedFill, ...renderTransition } = transition;
        const hold = plan.freezeIncomingSeconds > 0 ? plan.freezeIncomingSeconds : 0;
        const head = -plan.startOffsetSeconds - hold;
        const tail = plan.endOffsetSeconds;
        const outgoingSpeed = speedOf(outgoing);
        const incomingSpeed = speedOf(incoming);
        const incomingStill = isStillImageSourcePath(incoming.source.path);
        const currentEnd = outgoing.at + outgoing.duration;
        outgoing.declaration = {
          ...outgoing.declaration,
          out: Number(outgoing.declaration.out) + (plan.cutSeconds + tail - currentEnd) * outgoingSpeed,
          transition_out: { ...renderTransition, duration: plan.effectiveSeconds }
        };
        const freeze = incoming.declaration.freeze;
        const shiftedFreeze = isRecord3(freeze) && typeof freeze.at_sec === "number" ? { freeze: { ...freeze, at_sec: freeze.at_sec + head } } : {};
        incoming.declaration = incomingStill ? {
          ...incoming.declaration,
          at: Number(incoming.declaration.at) - head,
          out: Number(incoming.declaration.out) + head * incomingSpeed,
          ...shiftedFreeze
        } : {
          ...incoming.declaration,
          at: Number(incoming.declaration.at) - head,
          in: Math.max(0, Number(incoming.declaration.in) - head * incomingSpeed),
          ...shiftedFreeze,
          ...hold > 0 ? { transitionHold: { headSeconds: hold } } : {}
        };
      }
    }
  }
  function legacyKindOfV2Track(track, chromaKeyOf, overlappingItemIds) {
    if (!("items" in track)) {
      return "captions";
    }
    if (track.lane === "audio") {
      return "audio";
    }
    const first = track.items[0];
    switch (first?.source.kind) {
      case "html":
        return "overlays";
      case "shape":
        return "overlays";
      case "captions":
        return "captions";
      case "telop":
      case "filter":
      case "group":
      case "caption":
        return "layers";
      // 空トラック（first === undefined）は中身が無く旧種別は名目上のものでしかない。'layers' を
      // 既定にする: 'cuts' にすると、このトラックも nextRef の 'cuts' カウンタを消費して
      // しまい、後続の実際に中身がある cuts トラックの ref 番号がずれる
      // （旧 track: N を見る needsGapAwareCutTimeline が誤って gap-aware 経路へ倒れる）。
      // 'layers' は別カウンタなので、空トラックの存在が実クリップの分類・ref に影響しない
      // （P0 2026-08-20 track-identity-and-duration r1 で踏んだのと同じ罠）。
      default:
        return first === void 0 || track.items.some((item) => overlappingItemIds.has(item.id)) || needsLayersEngine(first, chromaKeyOf, overlappingItemIds.has(first.id)) ? "layers" : "cuts";
    }
  }
  function trackHasCutItems(track, chromaKeyOf, overlappingItemIds) {
    if (!("items" in track) || track.lane !== "visual") return false;
    const visit = (item, topLevel) => {
      if (item.source.kind === "media") {
        return !needsLayersEngine(item, chromaKeyOf, topLevel && overlappingItemIds.has(item.id));
      }
      return "items" in item && Array.isArray(item.items) && item.items.some((child) => visit(child, false));
    };
    return track.items.some((item) => visit(item, true));
  }
  function needsLayersEngine(item, chromaKeyOf, hasOverlappingSibling = false) {
    if (item.source.kind !== "media") return false;
    if ("mask" in item && item.mask !== void 0) return true;
    if ("regions" in item && Boolean(item.regions?.length)) return true;
    if ("frame" in item && item.frame !== void 0 || (item.crop?.rotate ?? 0) !== 0 || "erase" in item && item.erase !== void 0 || "flip" in item && item.flip !== void 0) return true;
    if (item.blend !== void 0 && item.blend !== "normal") return true;
    if (Array.isArray(item.keyframes) && item.keyframes.some(
      (point2) => point2 && typeof point2 === "object" && "perspective" in point2 && point2.perspective !== void 0
    )) return true;
    const chromaKey = item.source.chroma_key ?? chromaKeyOf?.(item.source.src);
    if (chromaKey !== void 0 && chromaKey !== null) {
      const hasBackground = typeof chromaKey === "object" && typeof chromaKey.background === "string" && chromaKey.background.length > 0;
      if (!hasBackground) return true;
    }
    if (hasOverlappingSibling) return true;
    return false;
  }
  function analyzeOverlappingItems(itemGroups, pathOf, chromaKeyOf) {
    const overlapping = /* @__PURE__ */ new Set();
    const crossTrackEvacuations = [];
    const entries = itemGroups.flatMap(
      (group, trackIndex) => group.items.map((item) => ({ item, trackIndex, trackId: group.trackId }))
    );
    for (let i = 0; i < entries.length; i++) {
      const { item: a, trackIndex: aTrackIndex, trackId: aTrackId } = entries[i];
      if (a.source.kind !== "media") continue;
      for (let j = i + 1; j < entries.length; j++) {
        const { item: b, trackIndex: bTrackIndex, trackId: bTrackId } = entries[j];
        if (b.source.kind !== "media") continue;
        if (!(a.at < b.at + b.duration && b.at < a.at + a.duration)) continue;
        const sameTrack = aTrackIndex === bTrackIndex;
        if (sameTrack && (a.source.transition_out !== void 0 || b.source.transition_out !== void 0)) continue;
        if (sameTrack) {
          overlapping.add(a.id);
          overlapping.add(b.id);
        } else {
          const upperIsA = aTrackIndex > bTrackIndex;
          const upper = upperIsA ? a : b;
          const lower = upperIsA ? b : a;
          if (needsCrossTrackLayers(upper, pathOf)) {
            overlapping.add(upper.id);
            crossTrackEvacuations.push({
              itemId: upper.id,
              trackId: upperIsA ? aTrackId : bTrackId,
              causeItemId: lower.id,
              causeTrackId: upperIsA ? bTrackId : aTrackId,
              overlapStartFrames: Math.max(a.at, b.at),
              overlapEndFrames: Math.min(a.at + a.duration, b.at + b.duration)
            });
          }
        }
      }
    }
    for (; ; ) {
      const newlyEvacuated = /* @__PURE__ */ new Set();
      for (let i = 0; i < entries.length; i++) {
        const { item: lower, trackIndex: lowerTrackIndex, trackId: lowerTrackId } = entries[i];
        const lowerIsLayer = lower.source.kind === "media" ? needsLayersEngine(lower, chromaKeyOf, overlapping.has(lower.id)) : lower.source.kind === "telop" || lower.source.kind === "filter";
        if (!lowerIsLayer) continue;
        for (let j = 0; j < entries.length; j++) {
          const { item: upper, trackIndex: upperTrackIndex, trackId: upperTrackId } = entries[j];
          if (upperTrackIndex <= lowerTrackIndex || upper.source.kind !== "media" || overlapping.has(upper.id) || needsLayersEngine(upper, chromaKeyOf, false)) continue;
          if (!(lower.at < upper.at + upper.duration && upper.at < lower.at + lower.duration)) continue;
          newlyEvacuated.add(upper.id);
          crossTrackEvacuations.push({
            itemId: upper.id,
            trackId: upperTrackId,
            causeItemId: lower.id,
            causeTrackId: lowerTrackId,
            overlapStartFrames: Math.max(lower.at, upper.at),
            overlapEndFrames: Math.min(lower.at + lower.duration, upper.at + upper.duration)
          });
        }
      }
      if (newlyEvacuated.size === 0) break;
      for (const id of newlyEvacuated) overlapping.add(id);
    }
    return { itemIds: overlapping, crossTrackEvacuations };
  }
  function computeOverlappingItemIds(itemGroups, pathOf, chromaKeyOf) {
    return analyzeOverlappingItems(itemGroups.map((items, index) => ({
      items,
      trackId: String(index)
    })), pathOf, chromaKeyOf).itemIds;
  }
  var ALPHA_CAPABLE_MEDIA_SOURCE_PATTERN = /\.(webm|mov)$/iu;
  function isAlphaCapableMediaSourcePath(path) {
    return typeof path === "string" && ALPHA_CAPABLE_MEDIA_SOURCE_PATTERN.test(path);
  }
  function needsCrossTrackLayers(item, pathOf) {
    const transform = item.transform;
    return transform?.scale !== void 0 && transform.scale !== 1 || transform?.scaleX !== void 0 && transform.scaleX !== 1 || transform?.scaleY !== void 0 && transform.scaleY !== 1 || transform?.x !== void 0 && transform.x !== 0 || transform?.y !== void 0 && transform.y !== 0 || transform?.rotate !== void 0 && transform.rotate !== 0 || item.crop !== void 0 || item.source.kind === "media" && "frame" in item && item.frame !== void 0 || item.opacity !== void 0 && item.opacity < 1 || item.keyframes !== void 0 || item.source.kind === "media" && "mask" in item && item.mask !== void 0 || item.source.kind === "media" && "regions" in item && Boolean(item.regions?.length) || item.source.kind === "media" && ("erase" in item && item.erase !== void 0 || "flip" in item && item.flip !== void 0) || item.source.kind === "media" && isStillImageSourcePath(pathOf?.(item.source.src)) || item.source.kind === "media" && isAlphaCapableMediaSourcePath(pathOf?.(item.source.src));
  }
  function nextRef(counters, kind) {
    const ref = counters.get(kind) ?? 0;
    counters.set(kind, ref + 1);
    return ref;
  }
  function nextLegacyIndex(counters, collection) {
    const index = counters.get(collection) ?? 0;
    counters.set(collection, index + 1);
    return index;
  }
  function buildV2Item(item, fps, ref, lane, pathOf, chromaKeyOf, legacyIndexCounters, outputWidth, hasOverlappingSibling = false, parentAtFrames = 0, parentId, cutRef) {
    const built = lane === "audio" ? buildV2AudioItem(item, fps, ref, pathOf, legacyIndexCounters) : buildV2VisualItem(
      item,
      fps,
      ref,
      pathOf,
      chromaKeyOf,
      legacyIndexCounters,
      hasOverlappingSibling,
      parentAtFrames,
      parentId,
      outputWidth,
      cutRef
    );
    const children = lane === "visual" && "items" in item && Array.isArray(item.items) ? item.items.map((child) => buildV2Item(
      child,
      fps,
      ref,
      "visual",
      pathOf,
      chromaKeyOf,
      legacyIndexCounters,
      outputWidth,
      false,
      built.item.atFrames,
      built.item.id,
      cutRef
    ).item) : [];
    if (children.length > 0 || "items" in item && Array.isArray(item.items)) {
      built.item.children = children;
    } else {
      delete built.item.children;
      Object.defineProperty(built.item, "children", { value: children, enumerable: false, writable: true });
    }
    if (lane === "visual" && item.source.kind === "group") {
      const groupItem = item;
      const clipStart = built.item.atFrames;
      const clipEnd = clipStart + built.item.durationFrames;
      const clipCaptions = (node) => {
        if (node.source.kind === "caption") {
          node.groupCaptionLocal ??= {
            transform: node.declaration.transform,
            opacity: typeof node.declaration.opacity === "number" ? node.declaration.opacity : void 0
          };
          const start = Math.max(clipStart, node.atFrames);
          const end = Math.min(clipEnd, node.atFrames + node.durationFrames);
          node.atFrames = start;
          node.durationFrames = Math.max(0, end - start);
          node.at = start / fps;
          node.duration = node.durationFrames / fps;
          const transform = composeTransforms(groupItem.transform, node.declaration.transform);
          node.declaration = {
            ...node.declaration,
            ...transform ? { transform } : {},
            ...groupItem.opacity !== void 0 ? { opacity: groupItem.opacity * (typeof node.declaration.opacity === "number" ? node.declaration.opacity : 1) } : {}
          };
          if (node.durationFrames === 0) node.declaration = { ...node.declaration, hidden: true };
        }
        for (const child of node.children) clipCaptions(child);
      };
      for (const child of children) clipCaptions(child);
    }
    if (parentId !== void 0) built.item.parentId = parentId;
    return built;
  }
  function buildV2VisualItem(item, fps, ref, pathOf, chromaKeyOf, legacyIndexCounters, hasOverlappingSibling = false, parentAtFrames = 0, parentId, outputWidth = 1920, cutRef) {
    const atFrames = parentAtFrames + item.at;
    const durationFrames = item.duration;
    const at = atFrames / fps;
    const duration = durationFrames / fps;
    const declaredKeyframes = item.keyframes;
    const captionSwitch = item.captions;
    const keyframes = Array.isArray(declaredKeyframes) ? declaredKeyframes.map((keyframe) => ({ ...keyframe, t: keyframe.t / fps })) : void 0;
    const common = {
      ...item.hidden !== void 0 ? { hidden: item.hidden } : {},
      ...item.transform !== void 0 ? { transform: item.transform } : {},
      ...item.opacity !== void 0 ? { opacity: item.opacity } : {},
      ...item.blend !== void 0 ? { blend: item.blend } : {},
      ...item.crop !== void 0 ? { crop: item.crop } : {},
      ...item.source.kind === "media" && "frame" in item && item.frame !== void 0 ? { frame: structuredClone(item.frame) } : {},
      ...item.source.kind === "media" && "erase" in item && item.erase !== void 0 ? { erase: structuredClone(item.erase) } : {},
      ...item.source.kind === "media" && "maskFeather" in item && item.maskFeather !== void 0 ? { maskFeather: item.maskFeather } : {},
      ...item.source.kind === "media" && "regions" in item && item.regions !== void 0 ? { regions: item.regions.map((region) => ({ ...structuredClone(region), maskRef: pathOf(region.maskRef) ?? region.maskRef })) } : {},
      ...item.source.kind === "media" && "flip" in item && item.flip !== void 0 ? { flip: { ...item.flip } } : {},
      ...item.adjust !== void 0 ? { adjust: structuredClone(item.adjust) } : {},
      ...item.perspective !== void 0 ? { perspective: item.perspective } : {},
      ...item.motion !== void 0 ? { motion: structuredClone(item.motion) } : {},
      ...item.animator !== void 0 ? { animator: structuredClone(item.animator) } : {},
      ...keyframes !== void 0 ? { keyframes } : {},
      ...item.slot !== void 0 ? { slot: structuredClone(item.slot) } : {},
      ...item.source.kind === "media" && "mask" in item && item.mask !== void 0 ? { mask: pathOf(item.mask) ?? item.mask } : {},
      ...item.source.kind === "media" && captionSwitch !== void 0 ? { captions: captionSwitch } : {}
    };
    const finish = (built) => {
      if (item.source.kind === "media" && captionSwitch !== void 0) built.item.captions = captionSwitch;
      if (!Array.isArray(declaredKeyframes) && declaredKeyframes !== void 0) {
        built.item.keyframesRef = { ...declaredKeyframes };
      }
      if (parentId !== void 0) {
        const relativeSeconds = item.at / fps;
        switch (item.source.kind) {
          case "media":
            built.item.declaration = { ...built.item.declaration, at: relativeSeconds };
            break;
          case "html":
          case "shape":
            built.item.declaration = { ...built.item.declaration, start: relativeSeconds };
            break;
          case "telop":
          case "filter":
            built.item.declaration = { ...built.item.declaration, t: relativeSeconds };
            break;
          default:
            break;
        }
      }
      return built;
    };
    switch (item.source.kind) {
      case "media": {
        const path = pathOf(item.source.src);
        const source = {
          kind: "media",
          sourceId: item.source.src,
          ...path !== void 0 ? { path } : {},
          in: item.source.in,
          out: item.source.out
        };
        const span = item.source.out - item.source.in;
        const freezeSeconds = isRecord3(item.source.freeze) && typeof item.source.freeze.duration_sec === "number" && Number.isFinite(item.source.freeze.duration_sec) ? Math.max(0, item.source.freeze.duration_sec) : 0;
        const playbackDuration = Math.max(0, duration - freezeSeconds);
        const alignsDuration = Math.abs(span - playbackDuration) <= 1 / fps + 1e-9;
        const cutOut = durationFrames === 0 ? item.source.in : alignsDuration ? item.source.in + playbackDuration : item.source.out;
        const speed = playbackDuration > 0 && !alignsDuration ? span / playbackDuration : void 0;
        if (needsLayersEngine(item, chromaKeyOf, hasOverlappingSibling)) {
          const declaration = {
            id: item.id,
            t: at,
            duration,
            kind: "video",
            src: path ?? item.source.src,
            in: item.source.in,
            track: ref,
            ...common,
            ...copyMediaSourceFields(item.source, captionSwitch),
            // cuts 側（下の EditCut / declaration）と同じく、素材窓が出力尺と 1 フレーム超ずれた
            // ときの再生速度をレイヤー宣言にも渡す。落とすと out - in ≠ duration の追加映像が
            // 等倍のまま伸びて（= 速度が落ちて）書き出される。
            ...speed !== void 0 ? { speed } : {},
            ..."audio" in item && item.audio === false ? { audio: false } : {}
          };
          const value2 = declaration;
          return finish({
            item: {
              id: item.id,
              atFrames,
              durationFrames,
              at,
              duration,
              children: [],
              source,
              declaration,
              legacy: { collection: "layers", index: nextLegacyIndex(legacyIndexCounters, "layers"), value: value2 }
            }
          });
        }
        const cutTrack = cutRef ?? ref;
        const value = {
          in: item.source.in,
          out: cutOut,
          src: item.source.src,
          at,
          track: cutTrack,
          ...speed !== void 0 ? { speed } : {},
          ...item.transform !== void 0 ? { transform: item.transform } : {},
          ...item.opacity !== void 0 ? { opacity: item.opacity } : {},
          ...copyMediaSourceFields(item.source, captionSwitch),
          ..."audio" in item && item.audio === false ? { audio: false } : {}
        };
        return finish({
          item: {
            id: item.id,
            atFrames,
            durationFrames,
            at,
            duration,
            children: [],
            source,
            declaration: {
              id: item.id,
              src: item.source.src,
              in: item.source.in,
              out: cutOut,
              at,
              track: cutTrack,
              ...common,
              ...copyMediaSourceFields(item.source, captionSwitch),
              ..."audio" in item && item.audio === false ? { audio: false } : {},
              ...speed !== void 0 ? { speed } : {}
            },
            legacy: { collection: "cuts", index: nextLegacyIndex(legacyIndexCounters, "cuts"), value }
          }
        });
      }
      case "html": {
        const declaration = {
          id: item.id,
          html: item.source.path,
          start: at,
          duration,
          track: ref,
          ...item.source.vars !== void 0 ? { vars: item.source.vars } : {},
          ...item.source.params !== void 0 ? { params: item.source.params } : {},
          ...common
        };
        const value = {
          id: item.id,
          start: at,
          duration,
          track: ref,
          payload: declaration
        };
        return finish({
          item: {
            id: item.id,
            atFrames,
            durationFrames,
            at,
            duration,
            children: [],
            source: {
              kind: "html",
              html: item.source.path,
              ...item.source.params !== void 0 ? { params: item.source.params } : {},
              ...item.source.part !== void 0 ? { part: item.source.part } : {},
              ...item.source.style !== void 0 ? { style: item.source.style } : {},
              ...item.source.text !== void 0 ? { text: item.source.text } : {},
              ...item.source.elements !== void 0 ? { elements: item.source.elements } : {},
              ...item.source.exclude !== void 0 ? { exclude: item.source.exclude } : {},
              ...item.source.derivedFrom !== void 0 ? { derivedFrom: item.source.derivedFrom } : {}
            },
            declaration,
            legacy: { collection: "overlays", index: nextLegacyIndex(legacyIndexCounters, "overlays"), value }
          }
        });
      }
      case "shape": {
        const html = shapeMarkup(item.source, item.id, outputWidth, item.transform);
        const declaration = {
          id: item.id,
          html,
          htmlPath: "edit.json",
          start: at,
          duration,
          track: ref,
          ...common
        };
        const value = {
          id: item.id,
          start: at,
          duration,
          track: ref,
          payload: declaration
        };
        return finish({
          item: {
            id: item.id,
            atFrames,
            durationFrames,
            at,
            duration,
            children: [],
            // Deliberately omit html here: sourceById stamps a string source.html into htmlPath,
            // which render-inputs later treats as a filesystem path. overlay-runtime parts.mjs
            // uses item.source.html ?? declaration.html, so markup falls back to the declaration;
            // apps/shell consumers protect the absent field with typeof guards or try/catch.
            source: { kind: "html" },
            declaration,
            legacy: { collection: "overlays", index: nextLegacyIndex(legacyIndexCounters, "overlays"), value }
          }
        });
      }
      case "telop": {
        const source = {
          kind: "telop",
          preset: item.source.preset,
          ...item.source.params !== void 0 ? { params: item.source.params } : {},
          ...item.source.baked !== void 0 ? { baked: item.source.baked } : {},
          ...item.source.from !== void 0 ? { from: item.source.from } : {}
        };
        const declaration = {
          id: item.id,
          t: at,
          duration,
          kind: "baked",
          src: item.source.baked,
          preset: item.source.preset,
          params: item.source.params,
          track: ref,
          ...common
        };
        if (item.source.baked === void 0) {
          return finish({
            item: { id: item.id, atFrames, durationFrames, at, duration, children: [], source, declaration, legacy: { collection: "layers", index: nextLegacyIndex(legacyIndexCounters, "layers") } }
          });
        }
        const value = {
          id: item.id,
          t: at,
          duration,
          kind: "baked",
          src: item.source.baked,
          track: ref,
          ...item.source.preset !== void 0 ? { preset: item.source.preset } : {},
          ...item.transform !== void 0 ? { transform: item.transform } : {},
          ...item.opacity !== void 0 ? { opacity: item.opacity } : {},
          ...item.blend !== void 0 ? { blend: item.blend } : {}
        };
        return finish({
          item: { id: item.id, atFrames, durationFrames, at, duration, children: [], source, declaration, legacy: { collection: "layers", index: nextLegacyIndex(legacyIndexCounters, "layers"), value } }
        });
      }
      case "filter": {
        const source = { kind: "filter", filter: item.source.filter };
        return finish({
          item: {
            id: item.id,
            atFrames,
            durationFrames,
            at,
            duration,
            children: [],
            source,
            declaration: {
              id: item.id,
              t: at,
              duration,
              kind: "filter",
              filter: item.source.filter,
              track: ref,
              ...common
            },
            legacy: { collection: "layers", index: nextLegacyIndex(legacyIndexCounters, "layers") }
          }
        });
      }
      case "slot":
        return finish({ item: {
          id: item.id,
          atFrames,
          durationFrames,
          at,
          duration,
          children: [],
          source: {
            kind: "placeholder",
            ...item.slot?.intent !== void 0 ? { intent: item.slot.intent } : {},
            ...item.source.standin !== void 0 ? { standin: item.source.standin } : {},
            ...item.source.transition_out !== void 0 ? { transition_out: structuredClone(item.source.transition_out) } : {},
            ...item.slot?.frame !== void 0 ? { frame: { ...item.slot.frame } } : {},
            ...item.slot?.fit !== void 0 ? { fit: item.slot.fit } : {},
            ...item.slot !== void 0 ? { slot: structuredClone(item.slot) } : {}
          },
          declaration: {
            id: item.id,
            ...item.name ? { name: item.name } : {},
            at: item.at,
            duration: item.duration,
            ...item.source.transition_out !== void 0 ? { transition_out: structuredClone(item.source.transition_out) } : {},
            ...common
          },
          legacy: { collection: "items", index: nextLegacyIndex(legacyIndexCounters, "items") }
        } });
      case "group":
        return finish({ item: {
          id: item.id,
          atFrames,
          durationFrames,
          at,
          duration,
          children: [],
          source: { kind: "group", ...item.source.canvas ? { canvas: item.source.canvas } : {} },
          declaration: { id: item.id, ...item.name ? { name: item.name } : {}, at: item.at, duration: item.duration, ...common },
          legacy: { collection: "items", index: nextLegacyIndex(legacyIndexCounters, "items") }
        } });
      case "captions":
        return finish({ item: {
          id: item.id,
          atFrames,
          durationFrames,
          at,
          duration,
          children: [],
          source: { kind: "captions", path: "captions.json", ...item.source.exclude !== void 0 ? { exclude: item.source.exclude } : {} },
          declaration: { id: item.id, at: item.at, duration: item.duration, ...common },
          legacy: { collection: "items", index: nextLegacyIndex(legacyIndexCounters, "items") }
        } });
      case "caption":
        return finish({ item: {
          id: item.id,
          atFrames,
          durationFrames,
          at,
          duration,
          children: [],
          source: { kind: "caption", path: "captions.json", id: item.source.id },
          declaration: { id: item.id, at: item.at, duration: item.duration, ...common },
          legacy: { collection: "items", index: nextLegacyIndex(legacyIndexCounters, "items") }
        } });
    }
  }
  function buildV2AudioItem(item, fps, ref, pathOf, legacyIndexCounters) {
    const atFrames = item.at;
    const durationFrames = item.duration;
    const at = atFrames / fps;
    const duration = durationFrames / fps;
    if (item.source.kind === "slot") {
      return { item: {
        id: item.id,
        atFrames,
        durationFrames,
        at,
        duration,
        children: [],
        source: {
          kind: "placeholder",
          ...item.slot?.intent !== void 0 ? { intent: item.slot.intent } : {},
          ...item.source.standin !== void 0 ? { standin: item.source.standin } : {},
          ...item.source.transition_out !== void 0 ? { transition_out: structuredClone(item.source.transition_out) } : {},
          ...item.slot?.frame !== void 0 ? { frame: { ...item.slot.frame } } : {},
          ...item.slot?.fit !== void 0 ? { fit: item.slot.fit } : {},
          ...item.slot !== void 0 ? { slot: structuredClone(item.slot) } : {}
        },
        declaration: {
          id: item.id,
          at: item.at,
          duration: item.duration,
          ...item.source.transition_out !== void 0 ? { transition_out: structuredClone(item.source.transition_out) } : {},
          ...item.slot !== void 0 ? { slot: structuredClone(item.slot) } : {}
        },
        legacy: { collection: "items", index: nextLegacyIndex(legacyIndexCounters, "items") }
      } };
    }
    const inSeconds = item.source.in ?? 0;
    const sourceClipFx = {
      ...item.source.speed !== void 0 ? { speed: item.source.speed } : {},
      ...item.source.pitch_semitones !== void 0 ? { pitch_semitones: item.source.pitch_semitones } : {},
      ...item.source.formant !== void 0 ? { formant: item.source.formant } : {}
    };
    const itemClipFx = {
      ...item.mute !== void 0 ? { mute: item.mute } : {},
      ...item.role === "speech" ? { role: "speech", duration, track: ref } : {},
      ...item.denoise !== void 0 ? { denoise: structuredClone(item.denoise) } : {},
      ...item.lowcut_hz !== void 0 ? { lowcut_hz: item.lowcut_hz } : {}
    };
    const path = pathOf(item.source.src);
    const source = {
      kind: "media",
      sourceId: item.source.src,
      ...path !== void 0 ? { path } : {},
      in: inSeconds,
      out: item.source.out ?? inSeconds,
      ...sourceClipFx
    };
    const resolvedPath = path ?? item.source.src;
    const role = item.role ?? "sfx";
    if (role === "narration" || role === "speech") {
      const value2 = {
        id: item.id,
        t: at,
        path: resolvedPath,
        track: ref,
        // fade_in / fade_out は render-cut の resolveSfxFadeSeconds が snake_case で読む
        // （sfx 宣言と同じ綴り。bgm だけが camelCase の fadeIn / fadeOut）。
        // 落とすと afade が生成コマンドから丸ごと消え、会話音声のフェードが書き出しに乗らない。
        ...item.fade_in !== void 0 ? { fade_in: item.fade_in } : {},
        ...item.fade_out !== void 0 ? { fade_out: item.fade_out } : {},
        ...item.gain_db !== void 0 ? { gainDb: item.gain_db } : {},
        ...sourceClipFx,
        ...itemClipFx,
        ...item.keyframes !== void 0 ? { keyframes: structuredClone(item.keyframes) } : {},
        ...item.ducking !== void 0 ? { ducking: item.ducking } : {},
        ...item.duck_db !== void 0 ? { duck_db: item.duck_db } : {},
        ...item.duck_attack !== void 0 ? { duck_attack: item.duck_attack } : {},
        ...item.duck_release !== void 0 ? { duck_release: item.duck_release } : {},
        ...item.source.in !== void 0 ? { in: item.source.in } : {},
        ...item.source.out !== void 0 ? { out: item.source.out } : {},
        ...item.script !== void 0 ? { script: item.script } : {},
        ...item.reading !== void 0 ? { reading: item.reading } : {},
        ...item.provenance !== void 0 ? { provenance: structuredClone(item.provenance) } : {}
      };
      return {
        item: {
          id: item.id,
          atFrames,
          durationFrames,
          at,
          duration,
          children: [],
          source,
          ...item.link !== void 0 ? { link: item.link } : {},
          declaration: {
            id: item.id,
            t: at,
            path: resolvedPath,
            ...item.fade_in !== void 0 ? { fade_in: item.fade_in } : {},
            ...item.fade_out !== void 0 ? { fade_out: item.fade_out } : {},
            ...item.gain_db !== void 0 ? { gain_db: item.gain_db } : {},
            ...sourceClipFx,
            ...itemClipFx,
            ...item.keyframes !== void 0 ? { keyframes: structuredClone(item.keyframes) } : {},
            ...item.ducking !== void 0 ? { ducking: item.ducking } : {},
            ...item.duck_db !== void 0 ? { duck_db: item.duck_db } : {},
            ...item.duck_attack !== void 0 ? { duck_attack: item.duck_attack } : {},
            ...item.duck_release !== void 0 ? { duck_release: item.duck_release } : {},
            ...item.source.in !== void 0 ? { in: item.source.in } : {},
            ...item.source.out !== void 0 ? { out: item.source.out } : {},
            ...item.script !== void 0 ? { script: item.script } : {},
            ...item.reading !== void 0 ? { reading: item.reading } : {},
            ...item.provenance !== void 0 ? { provenance: structuredClone(item.provenance) } : {}
          },
          legacy: {
            collection: role,
            index: nextLegacyIndex(legacyIndexCounters, role),
            value: value2
          }
        }
      };
    }
    if (role === "bgm") {
      const value2 = {
        id: "bgm",
        ...duration > 0 ? { t: at, duration } : {},
        path: resolvedPath,
        track: ref,
        ...item.fade_in !== void 0 ? { fadeIn: item.fade_in } : {},
        ...item.fade_out !== void 0 ? { fadeOut: item.fade_out } : {},
        ...item.gain_db !== void 0 ? { gainDb: item.gain_db } : {},
        ...sourceClipFx,
        ...itemClipFx,
        ...item.ducking !== void 0 ? { ducking: item.ducking } : {},
        ...item.keyframes !== void 0 ? { keyframes: structuredClone(item.keyframes) } : {},
        ...item.duck_db !== void 0 ? { duck_db: item.duck_db } : {},
        ...item.duck_attack !== void 0 ? { duck_attack: item.duck_attack } : {},
        ...item.duck_release !== void 0 ? { duck_release: item.duck_release } : {}
      };
      return {
        item: {
          id: item.id,
          atFrames,
          durationFrames,
          at,
          duration,
          children: [],
          source,
          declaration: {
            path: resolvedPath,
            ...duration > 0 ? { t: at, duration } : {},
            ...item.source.in !== void 0 ? { in: item.source.in } : {},
            ...item.fade_in !== void 0 ? { fadeIn: item.fade_in } : {},
            ...item.fade_out !== void 0 ? { fadeOut: item.fade_out } : {},
            ...item.gain_db !== void 0 ? { gain_db: item.gain_db } : {},
            ...sourceClipFx,
            ...itemClipFx,
            ...item.ducking !== void 0 ? { ducking: item.ducking } : {},
            ...item.keyframes !== void 0 ? { keyframes: structuredClone(item.keyframes) } : {},
            ...item.duck_db !== void 0 ? { duck_db: item.duck_db } : {},
            ...item.duck_attack !== void 0 ? { duck_attack: item.duck_attack } : {},
            ...item.duck_release !== void 0 ? { duck_release: item.duck_release } : {}
          },
          legacy: { collection: "bgm", index: 0, value: value2 }
        }
      };
    }
    const value = {
      id: item.id,
      t: at,
      duration,
      path: resolvedPath,
      track: ref,
      in: inSeconds,
      ...item.source.out !== void 0 ? { out: item.source.out } : {},
      ...item.gain_db !== void 0 ? { gainDb: item.gain_db } : {},
      ...sourceClipFx,
      ...itemClipFx,
      ...item.keyframes !== void 0 ? { keyframes: structuredClone(item.keyframes) } : {},
      ...item.ducking !== void 0 ? { ducking: item.ducking } : {},
      ...item.duck_db !== void 0 ? { duck_db: item.duck_db } : {},
      ...item.duck_attack !== void 0 ? { duck_attack: item.duck_attack } : {},
      ...item.duck_release !== void 0 ? { duck_release: item.duck_release } : {}
    };
    return {
      item: {
        id: item.id,
        atFrames,
        durationFrames,
        at,
        duration,
        children: [],
        source,
        ...item.link !== void 0 ? { link: item.link } : {},
        declaration: {
          id: item.id,
          t: at,
          duration,
          path: resolvedPath,
          track: ref,
          in: inSeconds,
          ...item.source.out !== void 0 ? { out: item.source.out } : {},
          ...item.gain_db !== void 0 ? { gain_db: item.gain_db } : {},
          ...sourceClipFx,
          ...itemClipFx,
          ...item.keyframes !== void 0 ? { keyframes: structuredClone(item.keyframes) } : {},
          ...item.fade_in !== void 0 ? { fade_in: item.fade_in } : {},
          ...item.fade_out !== void 0 ? { fade_out: item.fade_out } : {},
          ...item.ducking !== void 0 ? { ducking: item.ducking } : {},
          ...item.duck_db !== void 0 ? { duck_db: item.duck_db } : {},
          ...item.duck_attack !== void 0 ? { duck_attack: item.duck_attack } : {},
          ...item.duck_release !== void 0 ? { duck_release: item.duck_release } : {}
        },
        legacy: { collection: "sfx", index: nextLegacyIndex(legacyIndexCounters, "sfx"), value }
      }
    };
  }
  function copyMediaSourceFields(source, captions) {
    return {
      ...source.framing !== void 0 ? { framing: source.framing } : {},
      ...source.transition_out !== void 0 ? { transition_out: source.transition_out } : {},
      ...source.freeze !== void 0 ? { freeze: source.freeze } : {},
      ...source.fx !== void 0 ? { fx: source.fx } : {},
      ...source.speed !== void 0 ? { speed: source.speed } : {},
      ...source.gain_db !== void 0 ? { gain_db: source.gain_db } : {},
      ...source.mute !== void 0 ? { mute: source.mute } : {},
      ...source.chroma_key !== void 0 ? { chroma_key: source.chroma_key } : {},
      ...captions !== void 0 ? { captions } : {}
    };
  }
  function addV2AudioItems(tracks, audioValue, fps, legacyIndexCounters) {
    const audio = isRecord3(audioValue) ? audioValue : void 0;
    if (!audio) return;
    const ensureTrack = (ref) => {
      let track = tracks.find((candidate) => candidate.lane === "audio" && (candidate.legacy.ref ?? 0) === ref);
      if (!track) {
        track = {
          id: `implicit-audio-${ref}`,
          lane: "audio",
          z: tracks.length,
          origin: "implicit",
          items: [],
          legacy: { kind: "audio", ref }
        };
        tracks.push(track);
      }
      return track;
    };
    const sfx = Array.isArray(audio.sfx) ? audio.sfx : [];
    sfx.forEach((entry, index) => {
      if (!isRecord3(entry) || typeof entry.path !== "string" || !entry.path.trim() || typeof entry.t !== "number") return;
      const ref = normalizeTrackNumber(entry.track);
      const start = typeof entry.in === "number" ? entry.in : 0;
      const end = typeof entry.out === "number" && entry.out > start ? entry.out : start + 1;
      const duration = Math.max(0, end - start);
      const value = {
        id: typeof entry.id === "string" ? entry.id : `sfx-${index}`,
        t: entry.t,
        duration,
        path: entry.path,
        track: ref,
        in: start,
        ...end > start ? { out: end } : {},
        ...typeof entry.gain_db === "number" ? { gainDb: entry.gain_db } : {},
        ...Array.isArray(entry.keyframes) ? { keyframes: structuredClone(entry.keyframes) } : {},
        ...typeof entry.ducking === "boolean" ? { ducking: entry.ducking } : {},
        ...typeof entry.duck_db === "number" ? { duck_db: entry.duck_db } : {},
        ...typeof entry.duck_attack === "number" ? { duck_attack: entry.duck_attack } : {},
        ...typeof entry.duck_release === "number" ? { duck_release: entry.duck_release } : {}
      };
      ensureTrack(ref).items.push({
        id: value.id,
        atFrames: Math.round(value.t * fps),
        durationFrames: Math.round(duration * fps),
        at: value.t,
        duration,
        children: [],
        source: { kind: "media", path: value.path, in: start, out: end },
        declaration: entry,
        legacy: { collection: "sfx", index: nextLegacyIndex(legacyIndexCounters, "sfx"), value }
      });
    });
    const narration = Array.isArray(audio.narration) ? audio.narration : [];
    narration.forEach((entry, index) => {
      if (!isRecord3(entry) || typeof entry.path !== "string" || typeof entry.t !== "number") return;
      const start = typeof entry.in === "number" ? entry.in : 0;
      const end = typeof entry.out === "number" ? entry.out : start;
      const duration = Math.max(0, end - start);
      const value = {
        id: typeof entry.id === "string" ? entry.id : `n-${String(index + 1).padStart(4, "0")}`,
        t: entry.t,
        path: entry.path,
        ...typeof entry.gain_db === "number" ? { gainDb: entry.gain_db } : {},
        ...Array.isArray(entry.keyframes) ? { keyframes: structuredClone(entry.keyframes) } : {},
        ...typeof entry.ducking === "boolean" ? { ducking: entry.ducking } : {},
        ...typeof entry.duck_db === "number" ? { duck_db: entry.duck_db } : {},
        ...typeof entry.duck_attack === "number" ? { duck_attack: entry.duck_attack } : {},
        ...typeof entry.duck_release === "number" ? { duck_release: entry.duck_release } : {},
        ...typeof entry.in === "number" ? { in: entry.in } : {},
        ...typeof entry.out === "number" ? { out: entry.out } : {},
        ...typeof entry.script === "string" ? { script: entry.script } : {},
        ...typeof entry.reading === "string" ? { reading: entry.reading } : {},
        ...isRecord3(entry.provenance) ? { provenance: structuredClone(entry.provenance) } : {}
      };
      ensureTrack(0).items.push({
        id: value.id,
        atFrames: Math.round(value.t * fps),
        durationFrames: Math.round(duration * fps),
        at: value.t,
        duration,
        children: [],
        source: { kind: "media", path: value.path, in: start, out: end },
        declaration: entry,
        legacy: { collection: "narration", index: nextLegacyIndex(legacyIndexCounters, "narration"), value }
      });
    });
    if (isRecord3(audio.bgm) && typeof audio.bgm.path === "string") {
      const entry = audio.bgm;
      const value = {
        id: "bgm",
        path: entry.path,
        ...typeof entry.fadeIn === "number" ? { fadeIn: entry.fadeIn } : {},
        ...typeof entry.fadeOut === "number" ? { fadeOut: entry.fadeOut } : {},
        ...typeof entry.gain_db === "number" ? { gainDb: entry.gain_db } : {},
        ...typeof entry.ducking === "boolean" ? { ducking: entry.ducking } : {},
        ...Array.isArray(entry.keyframes) ? { keyframes: structuredClone(entry.keyframes) } : {},
        ...typeof entry.duck_db === "number" ? { duck_db: entry.duck_db } : {},
        ...typeof entry.duck_attack === "number" ? { duck_attack: entry.duck_attack } : {},
        ...typeof entry.duck_release === "number" ? { duck_release: entry.duck_release } : {}
      };
      ensureTrack(0).items.push({
        id: "bgm",
        atFrames: 0,
        durationFrames: 0,
        at: 0,
        duration: 0,
        children: [],
        source: { kind: "media", path: value.path, in: 0, out: 0 },
        declaration: entry,
        legacy: { collection: "bgm", index: 0, value }
      });
    }
    tracks.forEach((track, index) => {
      track.z = index;
    });
  }
  function projectLegacyEdit(internal) {
    const cuts = [];
    const overlays = [];
    const layers = [];
    const audioSfx = [];
    const audioNarration = [];
    const audioSpeech = [];
    const audioBgms = [];
    const flattened = flattenGroupDescendants(internal);
    const hasGroupMedia = flattened.some((entry) => entry.descendant && entry.item.source.kind === "media");
    const byTrack = new Map(internal.tracks.map((track) => [track, []]));
    for (const entry of flattened) byTrack.get(entry.track)?.push(entry);
    for (const track of internal.tracks) {
      if (track.lane === "audio" && !isAudioItemAudible(track, void 0)) continue;
      for (const { item, descendant, order } of byTrack.get(track) ?? []) {
        if (descendant && item.source.kind !== "media") continue;
        const value = item.legacy.value;
        if (value === void 0) {
          if (item.source.kind === "telop" || item.source.kind === "filter") {
            layers.push({
              index: hasGroupMedia ? order : item.legacy.index,
              value: item.declaration
            });
          }
          continue;
        }
        switch (item.source.kind) {
          case "media":
            switch (item.legacy.collection) {
              case "sfx":
                audioSfx.push({ index: item.legacy.index, value });
                break;
              case "narration":
                audioNarration.push({ index: item.legacy.index, value });
                break;
              case "speech":
                audioSpeech.push({ index: item.legacy.index, value });
                break;
              case "bgm":
                audioBgms.push(value);
                break;
              case "layers":
                layers.push({
                  index: hasGroupMedia ? order : item.legacy.index,
                  value: track.lane === "visual" && track.muted === true ? { ...value, mute: true } : value
                });
                break;
              default:
                cuts.push({
                  index: item.legacy.index,
                  value: track.lane === "visual" && track.muted === true ? { ...value, mute: true } : value
                });
                break;
            }
            break;
          case "html":
            overlays.push({ index: item.legacy.index, value });
            break;
          case "telop":
          case "filter":
            layers.push({ index: hasGroupMedia ? order : item.legacy.index, value });
            break;
          default:
            break;
        }
      }
    }
    const declaredTracks = internal.tracks.filter((track) => track.origin === "declared").map(toLegacyTrack);
    return {
      cuts: byDeclarationOrder(cuts),
      ...internal.sourceTableDeclared ? {
        sources: internal.sources.filter((entry) => entry.path !== void 0).map((entry) => ({ id: entry.id, path: entry.path, proxy: entry.proxy }))
      } : {},
      overlays: byDeclarationOrder(overlays),
      ...internal.beats !== void 0 ? { beats: internal.beats } : {},
      layers: byDeclarationOrder(layers),
      audioSfx: byDeclarationOrder(audioSfx),
      audioNarration: byDeclarationOrder(audioNarration),
      ...audioSpeech.length ? { audioSpeech: byDeclarationOrder(audioSpeech) } : {},
      audioBgms: audioBgms.sort((a, b) => (a.t ?? 0) - (b.t ?? 0)),
      ...audioBgms.length ? { audioBgm: audioBgms[0] } : {},
      ...internal.tracksDeclared ? { timeline: { tracks: declaredTracks } } : {},
      fps: internal.output.fps,
      warnings: internal.warnings
    };
  }
  function toLegacyTrack(track) {
    return {
      id: track.id,
      kind: track.legacy.kind,
      ...track.legacy.ref === void 0 ? {} : { ref: track.legacy.ref },
      ...track.name === void 0 ? {} : { label: track.name },
      ...track.muted === void 0 ? {} : { muted: track.muted },
      ...track.hidden === void 0 ? {} : { hidden: track.hidden },
      ...track.locked === void 0 ? {} : { locked: track.locked }
    };
  }
  function byDeclarationOrder(entries) {
    return [...entries].sort((left, right) => left.index - right.index).map((entry) => entry.value);
  }
  function isRecord3(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }
  function normalizeTrackNumber(value) {
    return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
  }

  // src/item-anchor.ts
  function toAnchorCaptions(raw) {
    const rows = Array.isArray(raw) ? raw : isRecord4(raw) && Array.isArray(raw.captions) ? raw.captions : [];
    return rows.filter((row) => isRecord4(row) && typeof row.id === "string" && row.id.trim().length > 0 && typeof row.start === "number" && Number.isFinite(row.start) && typeof row.end === "number" && Number.isFinite(row.end)).map((row) => ({
      id: row.id,
      start: row.start,
      end: row.end,
      ...row.timeDomain === "output" || row.timeDomain === void 0 && row.time_domain === "output" ? { timeDomain: "output" } : {}
    }));
  }
  function resolveItemAnchor(item, context) {
    const start = item.anchor.range?.start ?? context.caption.start;
    const end = item.anchor.range?.end ?? context.caption.end;
    const startOut = context.caption.timeDomain === "output" ? start : sourceToOutput(context.segments, start);
    const endOut = context.caption.timeDomain === "output" ? end : sourceToOutput(context.segments, end);
    if (startOut === null || endOut === null) {
      return { unresolvable: "no-source-segments" };
    }
    if (startOut === endOut) {
      return { unresolvable: "removed-range" };
    }
    const startFrames = Math.round(startOut * context.fps);
    const endFrames = Math.round(endOut * context.fps);
    return {
      at: (item.anchor.edge === "end" ? endFrames : startFrames) + (item.anchor.offset ?? 0) - context.parentAtFrames,
      duration: (item.anchor.duration ?? "caption") === "caption" ? Math.max(1, endFrames - startFrames) : item.duration
    };
  }
  function withoutItemAnchors(edit) {
    if (!isRecord4(edit) || !Array.isArray(edit.tracks)) return edit;
    let tracksChanged = false;
    const tracks = edit.tracks.map((track) => {
      if (!isRecord4(track) || !Array.isArray(track.items)) return track;
      const items = stripItems(track.items);
      if (items === track.items) return track;
      tracksChanged = true;
      return { ...track, items };
    });
    return tracksChanged ? { ...edit, tracks } : edit;
  }
  function removeStyleAttachedItems(edit, captionId) {
    let changed = false;
    const prune = (items) => items.flatMap((item) => {
      if (item.anchor?.attached_by?.caption === captionId) {
        changed = true;
        return [];
      }
      if ("items" in item && Array.isArray(item.items)) {
        const children = prune(item.items);
        if (children.length !== item.items.length || children.some((child, index) => child !== item.items[index])) {
          changed = true;
          return [{ ...item, items: children }];
        }
      }
      return [item];
    });
    const tracks = edit.tracks.map((track) => "items" in track ? { ...track, items: prune(track.items) } : track);
    return changed ? { ...edit, tracks } : edit;
  }
  function resolveItemAnchors(edit, captions, options) {
    if (!hasItemAnchor(edit)) return { edit, changes: [], warnings: [] };
    const fps = validFps(options?.fps) ?? validFps(edit.output?.fps) ?? 30;
    const anchorFreeEdit = withoutItemAnchors(edit);
    const internal = readInternalEdit(anchorFreeEdit);
    const legacy = projectLegacyEdit(internal);
    const segments = buildTimelineMap(legacy.cuts, { fps: legacy.fps }).segments;
    const captionById = new Map(captions.map((caption) => [caption.id, caption]));
    const changes = [];
    const warnings = [];
    let tracksChanged = false;
    const tracks = edit.tracks.map((track) => {
      if (!("items" in track) || !Array.isArray(track.items)) return track;
      const items = resolveItems(track.items, 0, captionById, segments, fps, changes, warnings);
      if (items === track.items) return track;
      tracksChanged = true;
      return { ...track, items };
    });
    return {
      edit: tracksChanged ? { ...edit, tracks } : edit,
      changes,
      warnings
    };
  }
  function resolveItems(items, parentAtFrames, captionById, segments, fps, changes, warnings) {
    let changed = false;
    const result = items.map((item) => {
      let next = item;
      if (item.anchor) {
        if (item.source.kind === "captions" || item.source.kind === "caption") {
          warnings.push({ id: item.id, reason: "unsupported-kind" });
        } else {
          const caption = captionById.get(item.anchor.caption);
          if (!caption) {
            warnings.push({ id: item.id, reason: "caption-not-found" });
          } else {
            const resolution = resolveItemAnchor(item, {
              caption,
              segments,
              fps,
              parentAtFrames
            });
            if ("unresolvable" in resolution) {
              warnings.push({ id: item.id, reason: resolution.unresolvable });
            } else if (item.at !== resolution.at || item.duration !== resolution.duration) {
              changes.push({
                id: item.id,
                before: { at: item.at, duration: item.duration },
                after: resolution
              });
              next = { ...item, ...resolution };
              changed = true;
            }
          }
        }
      }
      const absoluteAtFrames = parentAtFrames + next.at;
      if ("items" in next && Array.isArray(next.items)) {
        const children = resolveItems(
          next.items,
          absoluteAtFrames,
          captionById,
          segments,
          fps,
          changes,
          warnings
        );
        if (children !== next.items) {
          next = { ...next, items: children };
          changed = true;
        }
      }
      return next;
    });
    return changed ? result : items;
  }
  function stripItems(items) {
    let changed = false;
    const result = items.map((item) => {
      if (!isRecord4(item)) return item;
      let next = item;
      if (Object.prototype.hasOwnProperty.call(item, "anchor")) {
        const { anchor: _anchor, ...rest } = item;
        next = rest;
        changed = true;
      }
      if (Array.isArray(next.items)) {
        const children = stripItems(next.items);
        if (children !== next.items) {
          next = { ...next, items: children };
          changed = true;
        }
      }
      return next;
    });
    return changed ? result : items;
  }
  function hasItemAnchor(edit) {
    const visit = (items) => items.some(
      (item) => item.anchor !== void 0 || "items" in item && Array.isArray(item.items) && visit(item.items)
    );
    return edit.tracks.some((track) => "items" in track && visit(track.items));
  }
  function validFps(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
  }
  function isRecord4(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  // src/adjust-css-visual.ts
  function computeAdjustCssVisual(adjust, transitionFilter, blurScale = 1) {
    const source = adjust && typeof adjust === "object" && !Array.isArray(adjust) ? adjust : null;
    const rawBasic = source && source.sections?.basic !== false ? source.basic : null;
    const basic = rawBasic && typeof rawBasic === "object" && !Array.isArray(rawBasic) ? rawBasic : null;
    const rawFx = source && source.sections?.fx !== false ? source.fx : null;
    const fx = Array.isArray(rawFx) ? rawFx : [];
    const rawTransition = typeof transitionFilter === "string" ? transitionFilter.trim() : "";
    const transition = rawTransition === "none" ? "" : rawTransition;
    const clamp01 = (value) => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
    const hasWheels = source?.sections?.wheels !== false && ["lift", "gamma", "gain", "offset"].some((wheel) => ["r", "g", "b"].some((channel) => {
      const value = source?.wheels?.[wheel]?.[channel];
      return Number.isFinite(value) && value !== 0;
    }));
    const hasCurves = source?.sections?.curves !== false && ["master", "r", "g", "b"].some((channel) => {
      const raw = source?.curves?.[channel];
      if (raw == null) return false;
      const points = raw.map((point2) => ({ in: clamp01(point2.in), out: clamp01(point2.out) })).sort((a, b) => a.in - b.in);
      return !(points.length === 2 && Math.abs(points[0].in) < 1e-5 && Math.abs(points[0].out) < 1e-5 && Math.abs(points[1].in - 1) < 1e-5 && Math.abs(points[1].out - 1) < 1e-5);
    });
    const hasHue = source?.sections?.hue !== false && ["hue", "sat", "luma"].some((channel) => (source?.hue?.[channel] ?? []).some((point2) => Math.abs((Number.isFinite(point2.value) ? clamp01(point2.value) : 0.5) - 0.5) > 1e-4));
    const hasUnsupportedSection = hasWheels || hasCurves || hasHue || fx.some((effect) => effect.id !== "blur");
    if (!basic && !transition && !hasUnsupportedSection && fx.length === 0) return null;
    const exposure = basic && Number.isFinite(basic.exposure) ? basic.exposure : 0;
    const contrast = basic && Number.isFinite(basic.contrast) ? basic.contrast : 0;
    const saturation = basic && Number.isFinite(basic.saturation) ? basic.saturation : 0;
    const temperature = basic && Number.isFinite(basic.temperature) ? basic.temperature : 0;
    const parts = [];
    if (Math.abs(exposure) > 5e-3) {
      parts.push("brightness(" + Math.pow(2, exposure).toFixed(2) + ")");
    }
    if (Math.abs(contrast) > 5e-3) {
      parts.push("contrast(" + (1 + contrast).toFixed(2) + ")");
    }
    if (Math.abs(saturation) > 5e-3) {
      parts.push("saturate(" + (1 + saturation).toFixed(2) + ")");
    }
    if (temperature > 5e-3) {
      parts.push("sepia(" + (temperature * 0.3).toFixed(2) + ")");
    } else if (temperature < -5e-3) {
      parts.push("hue-rotate(" + (-temperature * 20).toFixed(0) + "deg)");
    }
    const scale = Number.isFinite(blurScale) ? blurScale : 1;
    for (const effect of fx) {
      if (effect.id === "blur") {
        const px = typeof effect.px === "number" && Number.isFinite(effect.px) ? effect.px : 8;
        if (px > 0) parts.push("blur(" + (px * scale).toFixed(2) + "px)");
      }
    }
    if (transition) parts.push(transition);
    const unsupportedKeys = ["tint", "highlights", "shadows", "blacks", "whites", "vibrance"];
    const hasApproximation = hasUnsupportedSection || Boolean(basic) && unsupportedKeys.some((key) => {
      const value = basic?.[key];
      return Number.isFinite(value) && value !== 0;
    });
    return { filter: parts.join(" "), hasApproximation };
  }

  // src/webview-kernel.ts
  function findActiveResolvedCaption(cues, outputTime) {
    return cues.find((cue) => cue.start <= outputTime && outputTime < cue.end);
  }
  return __toCommonJS(webview_kernel_exports);
})();
