import { translate } from "@/lib/i18n";
// Edge-map preprocessors for structure control, implemented as pure functions
// over grayscale Float32Arrays so they run in the browser without OpenCV and
// are unit-testable in Node. Thresholds use the same scale as OpenCV's Canny
// (L2 Sobel magnitude on 0-255 input), so familiar values like 100/200 apply.

import { pixelCount } from "@/lib/image/budget";

function requireLength(length: number, w: number, h: number, channels = 1) {
  if (length !== pixelCount(w, h) * channels)
    throw new RangeError(translate("이미지 픽셀 수가 올바르지 않습니다."));
}

export function toGray(rgba: Uint8ClampedArray, w: number, h: number): Float32Array {
  requireLength(rgba.length, w, h, 4);
  const out = new Float32Array(w * h);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) {
    out[i] = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
  }
  return out;
}

export function gaussianBlur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  requireLength(src.length, w, h);
  if (!Number.isFinite(sigma) || sigma > 16 || sigma < 0)
    throw new RangeError(translate("흐림 범위가 올바르지 않습니다."));
  if (sigma === 0) return src.slice();
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + radius] = v;
    sum += v;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;

  const clamp = (v: number, max: number) => (v < 0 ? 0 : v > max ? max : v);
  const tmp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++)
        acc += src[row + clamp(x + k, w - 1)] * kernel[k + radius];
      tmp[row + x] = acc;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++)
        acc += tmp[clamp(y + k, h - 1) * w + x] * kernel[k + radius];
      out[y * w + x] = acc;
    }
  }
  return out;
}

// Sobel gradient magnitude plus direction quantized to 0/45/90/135 degrees
// (encoded 0..3) for non-maximum suppression. Border pixels stay 0.
export function sobel(src: Float32Array, w: number, h: number) {
  requireLength(src.length, w, h);
  const mag = new Float32Array(w * h);
  const dir = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const tl = src[i - w - 1];
      const t = src[i - w];
      const tr = src[i - w + 1];
      const l = src[i - 1];
      const r = src[i + 1];
      const bl = src[i + w - 1];
      const b = src[i + w];
      const br = src[i + w + 1];
      const gx = tr + 2 * r + br - tl - 2 * l - bl;
      const gy = bl + 2 * b + br - tl - 2 * t - tr;
      mag[i] = Math.hypot(gx, gy);
      let angle = (Math.atan2(gy, gx) * 180) / Math.PI;
      if (angle < 0) angle += 180;
      dir[i] = angle < 22.5 || angle >= 157.5 ? 0 : angle < 67.5 ? 1 : angle < 112.5 ? 2 : 3;
    }
  }
  return { mag, dir };
}

export type CannyOptions = { low: number; high: number; sigma?: number };

// Returns 255 for edge pixels, 0 elsewhere.
export function canny(gray: Float32Array, w: number, h: number, opts: CannyOptions): Uint8Array {
  if (![opts.low, opts.high].every((n) => Number.isFinite(n) && n >= 0))
    throw new RangeError(translate("윤곽 임계값이 올바르지 않습니다."));
  const low = Math.min(opts.low, opts.high);
  const high = Math.max(opts.low, opts.high);
  const { mag, dir } = sobel(gaussianBlur(gray, w, h, opts.sigma ?? 1.4), w, h);

  // Non-maximum suppression: keep a pixel only if it's the peak along its
  // gradient direction.
  const nms = new Float32Array(w * h);
  const offsets = [
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
  ];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const m = mag[i];
      if (m < low) continue;
      // Gradient y points down the image, so the 45° neighbor pair is (x+1,y+1)/(x-1,y-1).
      const [dx, dy] = offsets[dir[i]];
      const a = mag[(y + dy) * w + (x + dx)];
      const b = mag[(y - dy) * w + (x - dx)];
      if (m >= a && m >= b) nms[i] = m;
    }
  }

  // Hysteresis: grow strong edges through connected weak ones.
  const out = new Uint8Array(w * h);
  const stack: number[] = [];
  for (let i = 0; i < nms.length; i++) {
    if (nms[i] > 0 && nms[i] >= high) {
      out[i] = 255;
      stack.push(i);
    }
  }
  while (stack.length > 0) {
    const i = stack.pop() as number;
    const x = i % w;
    const y = (i - x) / w;
    for (let ny = y - 1; ny <= y + 1; ny++) {
      if (ny < 0 || ny >= h) continue;
      for (let nx = x - 1; nx <= x + 1; nx++) {
        if (nx < 0 || nx >= w) continue;
        const j = ny * w + nx;
        if (out[j] === 0 && nms[j] > 0 && nms[j] >= low) {
          out[j] = 255;
          stack.push(j);
        }
      }
    }
  }
  return out;
}

export type LineartOptions = { sigma?: number; strength: number };

// Soft pencil-style line drawing: dark lines on white, line darkness
// proportional to gradient magnitude. `strength` ~0.5-3.
export function lineart(
  gray: Float32Array,
  w: number,
  h: number,
  opts: LineartOptions,
): Uint8Array {
  const { mag } = sobel(gaussianBlur(gray, w, h, opts.sigma ?? 1), w, h);
  const out = new Uint8Array(w * h);
  if (!Number.isFinite(opts.strength) || opts.strength < 0)
    throw new RangeError(translate("윤곽 강도가 올바르지 않습니다."));
  const k = opts.strength / 4;
  for (let i = 0; i < out.length; i++) {
    const v = 255 - mag[i] * k;
    out[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return out;
}

export function grayToRgba(values: Uint8Array, invert = false): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(values.length * 4);
  for (let i = 0, j = 0; i < values.length; i++, j += 4) {
    const v = invert ? 255 - values[i] : values[i];
    out[j] = v;
    out[j + 1] = v;
    out[j + 2] = v;
    out[j + 3] = 255;
  }
  return out;
}
