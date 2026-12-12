import { translate } from "@/lib/i18n";
// Pure operations on binary masks (one byte per pixel, 0 or 1), shared by the
// inpaint screen's model inputs and its composite. No DOM, so unit-testable.

// Any painted alpha counts: brush edges are antialiased and the user meant
// them to be part of the region.
export function alphaToBinary(rgba: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(rgba.length >> 2);
  for (let i = 0, p = 3; i < out.length; i++, p += 4) out[i] = rgba[p] > 0 ? 1 : 0;
  return out;
}

// One sliding-window pass along every row (step 1) or column (step width).
function maxPass(
  src: Uint8Array,
  dst: Uint8Array,
  lines: number,
  length: number,
  lineStride: number,
  step: number,
  r: number,
) {
  for (let line = 0; line < lines; line++) {
    const base = line * lineStride;
    let count = 0;
    for (let i = 0; i < r && i < length; i++) count += src[base + i * step];
    for (let i = 0; i < length; i++) {
      if (i + r < length) count += src[base + (i + r) * step];
      if (i - r - 1 >= 0) count -= src[base + (i - r - 1) * step];
      dst[base + i * step] = count > 0 ? 1 : 0;
    }
  }
}

// Grows the region by `radius` pixels (square kernel). Two separable passes
// keep it linear in the pixel count whatever the radius, so a 2048² mask
// stays fast even for wide margins.
export function dilateBinary(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number,
): Uint8Array {
  if (mask.length !== width * height)
    throw new Error(translate("마스크 크기가 올바르지 않습니다."));
  const r = Math.max(0, Math.round(radius));
  if (r === 0) return mask.slice();
  const rows = new Uint8Array(mask.length);
  const out = new Uint8Array(mask.length);
  maxPass(mask, rows, height, width, width, 1, r);
  maxPass(rows, out, width, height, 1, width, r);
  return out;
}

// The band just outside the region — drawn as a solid outline on the guide
// image so models that only see a tint still get a crisp boundary.
export function outlineBinary(
  mask: Uint8Array,
  width: number,
  height: number,
  thickness: number,
): Uint8Array {
  const grown = dilateBinary(mask, width, height, thickness);
  for (let i = 0; i < grown.length; i++) grown[i] &= mask[i] ^ 1;
  return grown;
}

export function countSet(mask: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < mask.length; i++) n += mask[i];
  return n;
}

// Writes `on` where the mask is set and `off` elsewhere (RGBA each).
export function paintBinary(
  mask: Uint8Array,
  out: Uint8ClampedArray,
  on: readonly [number, number, number, number],
  off: readonly [number, number, number, number],
) {
  if (out.length !== mask.length * 4)
    throw new Error(translate("마스크 크기가 올바르지 않습니다."));
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    const c = mask[i] ? on : off;
    out[p] = c[0];
    out[p + 1] = c[1];
    out[p + 2] = c[2];
    out[p + 3] = c[3];
  }
}

// Margin presets as a fraction of the long edge, so "a little" means the same
// on a phone photo and a 2048 px render.
export const MASK_MARGINS = {
  none: 0,
  tight: 0.006,
  wide: 0.015,
} as const;
export type MaskMargin = keyof typeof MASK_MARGINS;

export function marginPixels(margin: MaskMargin, width: number, height: number): number {
  const ratio = MASK_MARGINS[margin];
  return ratio === 0 ? 0 : Math.max(2, Math.round(Math.max(width, height) * ratio));
}
