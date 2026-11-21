import assert from "node:assert/strict";
import test from "node:test";

import { unpremultiplyBgraInPlace } from "../src/premultiplied.mjs";

function buffer(entries) {
  return Buffer.from(entries.flat());
}

test("premultiplied BGRA is converted to straight BGRA at every opacity", () => {
  // Chromium の capture bitmap（NativeImage.toBitmap）は乗算済み。ProRes 4444 の
  // alpha は乗算前なので、焼く前に戻す。値は実測（evidence 2026-11-21-bake-alpha-parity）と同じ。
  const frame = buffer([
    [0, 191, 0, 191], // green @0.75（乗算済み）
    [191, 191, 191, 191], // white @0.75
    [96, 96, 96, 191], // gray @0.75
    [0, 64, 0, 64], // green @0.25
    [64, 64, 64, 64], // white @0.25
    [32, 32, 32, 64], // gray @0.25
    [0, 128, 0, 128], // green @0.5
  ]);
  unpremultiplyBgraInPlace(frame);
  assert.deepEqual([...frame], [
    0, 255, 0, 191,
    255, 255, 255, 191,
    128, 128, 128, 191,
    0, 255, 0, 64,
    255, 255, 255, 64,
    128, 128, 128, 64,
    0, 255, 0, 128,
  ]);
});

test("opaque pixels are left byte-identical and alpha never changes", () => {
  const original = buffer([[12, 34, 56, 255], [7, 8, 9, 255]]);
  const frame = Buffer.from(original);
  unpremultiplyBgraInPlace(frame);
  assert.deepEqual([...frame], [...original]);
});

test("fully transparent pixels keep no colour", () => {
  const frame = buffer([[99, 88, 77, 0]]);
  unpremultiplyBgraInPlace(frame);
  assert.deepEqual([...frame], [0, 0, 0, 0]);
});

test("rounding stays within the quantization bound for every 8-bit alpha and value", () => {
  // 8bit の乗算で失われる情報は alpha に反比例する。round(v * 255 / a) は
  // 復元誤差が 255 / (2a) 以下になる（a が小さいほど粗い）。
  for (let alpha = 1; alpha < 255; alpha += 1) {
    const maximumError = 255 / (2 * alpha);
    for (let straight = 0; straight <= 255; straight += 1) {
      const premultiplied = Math.round((straight * alpha) / 255);
      const frame = buffer([[premultiplied, premultiplied, premultiplied, alpha]]);
      unpremultiplyBgraInPlace(frame);
      assert.ok(Math.abs(frame[0] - straight) <= maximumError + 0.5,
        `alpha=${alpha} straight=${straight} premultiplied=${premultiplied} restored=${frame[0]}`);
      assert.equal(frame[3], alpha);
    }
  }
});

test("a buffer length that is not a multiple of four is rejected", () => {
  assert.throws(() => unpremultiplyBgraInPlace(Buffer.alloc(6)), /multiple of 4/u);
});
