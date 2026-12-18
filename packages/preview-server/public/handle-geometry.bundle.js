(() => {
  // ../overlay-runtime/src/handle-geometry.js
  globalThis.akariHandleGeometry = /* @__PURE__ */ (() => {
    const normalizeAngle = (angle) => ((angle + 180) % 360 + 360) % 360 - 180;
    function snapAngle(angle, disabled = false, step = 45, tolerance = 4) {
      const value = normalizeAngle(angle);
      const target = normalizeAngle(Math.round(value / step) * step);
      return !disabled && Math.abs(normalizeAngle(value - target)) <= tolerance ? target : value;
    }
    function axisLock(dx, dy, enabled) {
      if (!enabled) return { x: dx, y: dy };
      return Math.abs(dx) >= Math.abs(dy) ? { x: dx, y: 0 } : { x: 0, y: dy };
    }
    function rotationAroundPoint(pose, pivot, fixed, deltaDegrees) {
      const radians = deltaDegrees * Math.PI / 180;
      const c = Math.cos(radians), s = Math.sin(radians);
      const dx = fixed.x - pivot.x, dy = fixed.y - pivot.y;
      return {
        x: pose.x + dx - (c * dx - s * dy),
        y: pose.y + dy - (s * dx + c * dy)
      };
    }
    function anchoredScales({ anchor, dragged, pointer, rotation = 0, scaleX = 1, scaleY = 1, edge = null, min = 0.2, max = 4 }) {
      const radians = rotation * Math.PI / 180;
      const c = Math.cos(radians), s = Math.sin(radians);
      const local = (point) => ({
        x: c * (point.x - anchor.x) + s * (point.y - anchor.y),
        y: -s * (point.x - anchor.x) + c * (point.y - anchor.y)
      });
      const original = local(dragged), now = local(pointer);
      const clamp = (n) => Math.min(max, Math.max(min, Number.isFinite(n) ? n : 1));
      if (edge === "e" || edge === "w") return { scaleX: clamp(scaleX * now.x / original.x), scaleY };
      if (edge === "n" || edge === "s") return { scaleX, scaleY: clamp(scaleY * now.y / original.y) };
      const ratio = (now.x * original.x + now.y * original.y) / (original.x * original.x + original.y * original.y);
      const uniform = clamp(Math.min(scaleX, scaleY) * ratio) / Math.min(scaleX, scaleY);
      return { scaleX: clamp(scaleX * uniform), scaleY: clamp(scaleY * uniform) };
    }
    function anchorPreservingPosition({ anchor, pivot, rotation = 0, ratioX = 1, ratioY = 1 }) {
      const radians = rotation * Math.PI / 180;
      const c = Math.cos(radians), s = Math.sin(radians);
      const dx = anchor.x - pivot.x, dy = anchor.y - pivot.y;
      const lx = c * dx + s * dy, ly = -s * dx + c * dy;
      return {
        x: anchor.x - c * ratioX * lx + s * ratioY * ly,
        y: anchor.y - s * ratioX * lx - c * ratioY * ly
      };
    }
    const ITEM_PAIRS = /* @__PURE__ */ new Set(["0:0", "1:1", "2:2", "0:2", "2:0"]);
    const CENTER_EDGE_PAIRS = /* @__PURE__ */ new Set(["1:0", "1:2", "0:1", "2:1"]);
    const CANVAS_EDGE_TOLERANCE = 4;
    const ITEM_TOLERANCE = 6;
    const SWITCH_MARGIN = 2;
    function snapBounds(moving, others, canvas, displayScale = 1, tolerance = 6, options = {}) {
      const edgeTolerance = Number.isFinite(options.edgeTolerance) ? options.edgeTolerance : Math.min(tolerance, CANVAS_EDGE_TOLERANCE);
      const itemTolerance = Number.isFinite(options.itemTolerance) ? options.itemTolerance : Math.min(tolerance, ITEM_TOLERANCE);
      const coordinates = (b, axis) => axis === "x" ? [b.left, (b.left + b.right) / 2, b.right] : [b.top, (b.top + b.bottom) / 2, b.bottom];
      const pick = (axis) => {
        const own = coordinates(moving, axis);
        const coefficients = options.sourceCoefficients?.[axis];
        const size = axis === "x" ? canvas.width : canvas.height;
        const previous = options.previous?.[axis] ?? null;
        const fast = typeof options.fast === "object" && options.fast !== null ? Boolean(options.fast[axis]) : Boolean(options.fast);
        const targets = [
          ...[0, size / 2, size].map((value, targetIndex) => ({ value, kind: "canvas", bounds: null, targetIndex })),
          ...others.flatMap((bounds) => coordinates(bounds, axis).map((value, targetIndex) => ({ value, kind: "item", bounds, targetIndex })))
        ];
        const initial = options.initialBounds && coordinates(options.initialBounds, axis);
        const startedOnTarget = (sourceIndex, target) => initial && Math.abs(initial[sourceIndex] - target.value) * displayScale <= 0.5;
        const limitFor = (target) => target.kind === "item" ? itemTolerance : target.targetIndex === 1 ? tolerance : edgeTolerance;
        let held = null;
        if (previous && Number.isInteger(previous.sourceIndex) && Number.isFinite(previous.target) && (!coefficients || Math.abs(coefficients[previous.sourceIndex]) > 1e-9) && (!options.centerPriority?.[axis] || previous.sourceIndex === 1)) {
          const kept = targets.find((target) => target.kind === previous.kind && (!options.resizeEdgesOnly || target.targetIndex !== 1) && Math.abs(target.value - previous.target) <= 1e-6 && !startedOnTarget(previous.sourceIndex, target));
          const correction = previous.target - own[previous.sourceIndex];
          if (kept && Number.isFinite(correction) && Math.abs(correction) * displayScale <= limitFor(kept)) {
            held = { ...previous, correction, bounds: kept.bounds, distance: Math.abs(correction) * displayScale };
          }
        }
        const finish = (snap) => snap && { ...snap, guide: guideFor(axis, moving, snap.bounds, canvas) };
        if (fast) return finish(held);
        const candidates = [];
        own.forEach((source, sourceIndex) => targets.forEach((target) => {
          if (coefficients && !(Math.abs(coefficients[sourceIndex]) > 1e-9)) return;
          if (options.resizeEdgesOnly && target.targetIndex === 1) return;
          if (startedOnTarget(sourceIndex, target)) return;
          if (target.kind === "item" && !ITEM_PAIRS.has(sourceIndex + ":" + target.targetIndex) && !(options.centerToItemEdges && CENTER_EDGE_PAIRS.has(sourceIndex + ":" + target.targetIndex))) return;
          const correction = target.value - source;
          const distance = Math.abs(correction) * displayScale;
          if (distance > limitFor(target)) return;
          candidates.push({
            correction,
            target: target.value,
            sourceIndex,
            targetIndex: target.targetIndex,
            kind: target.kind,
            bounds: target.bounds,
            distance
          });
        }));
        if (options.preferMatchingItem) {
          const matching = candidates.filter((candidate) => candidate.kind === "item" && candidate.sourceIndex === 1 && candidate.targetIndex === 1 && Math.abs(own[2] - own[0] - (coordinates(candidate.bounds, axis)[2] - coordinates(candidate.bounds, axis)[0])) * displayScale <= 0.5);
          if (matching.length) {
            const closest = matching.reduce((best2, candidate) => candidate.distance < best2.distance ? candidate : best2);
            return finish(closest);
          }
        }
        const eligible = options.centerPriority?.[axis] && candidates.some((candidate) => candidate.sourceIndex === 1) ? candidates.filter((candidate) => candidate.sourceIndex === 1) : candidates;
        const pool = held && !options.nearest ? eligible.filter((candidate) => candidate.distance + SWITCH_MARGIN <= held.distance || candidate.kind === "canvas" && held.kind !== "canvas" && candidate.distance < held.distance) : eligible;
        if (held && pool.length === 0) return finish(held);
        let best = null;
        const equalDistance = options.nearest ? 1e-6 : 0.5;
        for (const candidate of pool) {
          const visiblyEqual = best && Math.abs(candidate.distance - best.distance) <= equalDistance;
          const edge = (snap) => snap.sourceIndex !== 1 || snap.targetIndex !== 1;
          if (!best || candidate.distance < best.distance - equalDistance || visiblyEqual && candidate.kind === "canvas" && best.kind !== "canvas" || visiblyEqual && candidate.kind === best.kind && edge(candidate) && !edge(best)) best = candidate;
        }
        return finish(best);
      };
      return { x: pick("x"), y: pick("y") };
    }
    function snapScale({
      scale,
      at,
      others = [],
      canvas,
      displayScale = 1,
      tolerance = 6,
      previous = null,
      initialBounds = null,
      movingEdges = null,
      options = {},
      clamp = (value) => value
    }) {
      if (!Number.isFinite(scale) || typeof at !== "function") return null;
      const bounds = at(scale);
      const next = at(scale + 1);
      if (!bounds || !next) return null;
      const coefficients = {};
      for (const [axis, first, last] of [["x", "left", "right"], ["y", "top", "bottom"]]) {
        const a = next[first] - bounds[first], b = next[last] - bounds[last];
        const edge = movingEdges?.[axis] ?? (Math.abs(a) > Math.abs(b) ? 0 : 2);
        coefficients[axis] = edge === 0 ? [a, 0, 0] : [0, 0, b];
      }
      const snaps = snapBounds(
        bounds,
        others,
        canvas,
        displayScale,
        tolerance,
        {
          ...options,
          previous,
          initialBounds,
          sourceCoefficients: coefficients,
          resizeEdgesOnly: true,
          edgeTolerance: tolerance
        }
      );
      const choices = ["x", "y"].flatMap((axis) => {
        const snap = snaps[axis];
        if (!snap) return [];
        const coefficient = coefficients[axis][snap.sourceIndex];
        const solved = clamp(scale + snap.correction / coefficient);
        return Number.isFinite(solved) && Math.abs(solved - (scale + snap.correction / coefficient)) < 1e-6 ? [{ axis, snap, solved, distance: Math.abs(snap.correction) * displayScale }] : [];
      });
      choices.sort((a, b) => a.distance - b.distance);
      const chosen = choices[0];
      return {
        scale: chosen?.solved ?? scale,
        snapX: chosen?.axis === "x" ? chosen.snap : null,
        snapY: chosen?.axis === "y" ? chosen.snap : null
      };
    }
    function guideFor(axis, moving, other, canvas) {
      return axis === "x" ? {
        start: other ? Math.min(moving.top, other.top) : 0,
        end: other ? Math.max(moving.bottom, other.bottom) : canvas.height
      } : {
        start: other ? Math.min(moving.left, other.left) : 0,
        end: other ? Math.max(moving.right, other.right) : canvas.width
      };
    }
    function snapEndpoint(point, others, canvas, displayScale = 1, tolerance = 6, options = {}) {
      return snapBounds(
        { left: point.x, right: point.x, top: point.y, bottom: point.y },
        others,
        canvas,
        displayScale,
        tolerance,
        { itemTolerance: tolerance, edgeTolerance: tolerance, ...options }
      );
    }
    function solveLineEndpoint(fixed, pointer, others, canvas, displayScale = 1, disabled = false, anglePointer = pointer) {
      if (!disabled) {
        const snap = snapEndpoint(pointer, others, canvas, displayScale);
        if (snap.x || snap.y) return { point: {
          x: pointer.x + (snap.x?.correction ?? 0),
          y: pointer.y + (snap.y?.correction ?? 0)
        }, snap };
      }
      const dx = pointer.x - fixed.x, dy = pointer.y - fixed.y;
      const pointerAngle = normalizeAngle(Math.atan2(
        anglePointer.y - fixed.y,
        anglePointer.x - fixed.x
      ) * 180 / Math.PI);
      const target = normalizeAngle(Math.round(pointerAngle / 45) * 45);
      if (disabled || Math.abs(normalizeAngle(pointerAngle - target)) > 4) {
        return { point: pointer, snap: { x: null, y: null } };
      }
      const length = Math.hypot(dx, dy);
      return { point: {
        x: fixed.x + length * Math.cos(target * Math.PI / 180),
        y: fixed.y + length * Math.sin(target * Math.PI / 180)
      }, snap: { x: null, y: null } };
    }
    function lineTransform({ fixed, originalMoving, moving, movingEndpoint, stageCenter, pose }) {
      const oldLength = Math.hypot(originalMoving.x - fixed.x, originalMoving.y - fixed.y);
      const newLength = Math.hypot(moving.x - fixed.x, moving.y - fixed.y);
      if (!(oldLength > 0) || !(newLength > 0)) return null;
      const oldAngle = (pose.rotate ?? 0) * Math.PI / 180;
      const newAngle = Math.atan2(
        movingEndpoint === "start" ? fixed.y - moving.y : moving.y - fixed.y,
        movingEndpoint === "start" ? fixed.x - moving.x : moving.x - fixed.x
      );
      const oldScaleX = pose.scaleX ?? pose.scale ?? 1;
      const oldScaleY = pose.scaleY ?? pose.scale ?? 1;
      const newScaleX = oldScaleX * newLength / oldLength;
      const fx = fixed.x - stageCenter.x - (pose.x ?? 0);
      const fy = fixed.y - stageCenter.y - (pose.y ?? 0);
      const lx = (Math.cos(oldAngle) * fx + Math.sin(oldAngle) * fy) / oldScaleX;
      const ly = (-Math.sin(oldAngle) * fx + Math.cos(oldAngle) * fy) / oldScaleY;
      return {
        x: fixed.x - stageCenter.x - (Math.cos(newAngle) * newScaleX * lx - Math.sin(newAngle) * oldScaleY * ly),
        y: fixed.y - stageCenter.y - (Math.sin(newAngle) * newScaleX * lx + Math.cos(newAngle) * oldScaleY * ly),
        scaleX: newScaleX,
        scaleY: oldScaleY,
        rotate: normalizeAngle(newAngle * 180 / Math.PI)
      };
    }
    return {
      normalizeAngle,
      snapAngle,
      axisLock,
      rotationAroundPoint,
      anchoredScales,
      anchorPreservingPosition,
      snapBounds,
      snapScale,
      snapEndpoint,
      solveLineEndpoint,
      lineTransform
    };
  })();
})();
