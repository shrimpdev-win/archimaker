import { translate } from "@/lib/i18n";
import { pixelCount } from "@/lib/image/budget";

type Color = [number, number, number];
type MatteOptions = {
  keyColor?: Color;
  tolerance?: number; // Euclidean RGB distance
  softness?: number; // width of the transition in pixels, zero for a hard key
};

function checkSize(rgba: Uint8ClampedArray, width: number, height: number) {
  if (rgba.length !== 4 * pixelCount(width, height))
    throw new RangeError(translate("이미지 픽셀 수가 올바르지 않습니다."));
}

export function hasNativeAlpha(rgba: Uint8ClampedArray): boolean {
  const total = rgba.length / 4;
  let transparent = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] < 250 && ++transparent * 100 >= total * 3) return true;
  }
  return false;
}

function distanceSq(rgba: Uint8ClampedArray, p: number, key: Color) {
  return (rgba[p] - key[0]) ** 2 + (rgba[p + 1] - key[1]) ** 2 + (rgba[p + 2] - key[2]) ** 2;
}

function perimeter(w: number, h: number) {
  const indices: number[] = [];
  for (let x = 0; x < w; x++) {
    indices.push(x);
    if (h > 1) indices.push((h - 1) * w + x);
  }
  for (let y = 1; y < h - 1; y++) {
    indices.push(y * w);
    if (w > 1) indices.push(y * w + w - 1);
  }
  return indices;
}

// A subject may touch one or more corners. Find the dominant border color
// and refine it with nearby samples, including ones across bin boundaries.
function inferKey(
  rgba: Uint8ClampedArray,
  border: number[],
  expected: Color = [255, 0, 255],
): Color {
  const bins = new Uint32Array(4096);
  let votes = 0;
  let best = 0;
  let hits = 0;
  for (const i of border) {
    const p = i * 4;
    const bin = ((rgba[p] >> 4) << 8) | ((rgba[p + 1] >> 4) << 4) | (rgba[p + 2] >> 4);
    if (++bins[bin] > votes) {
      votes = bins[bin];
      best = p;
    }
    if (distanceSq(rgba, p, expected) <= 24 ** 2) hits++;
  }
  if (hits >= border.length / 4) return expected;
  const sample: Color = [rgba[best], rgba[best + 1], rgba[best + 2]];
  let r = 0,
    g = 0,
    b = 0,
    count = 0;
  for (const i of border) {
    const p = i * 4;
    if (distanceSq(rgba, p, sample) > 28 ** 2) continue;
    r += rgba[p];
    g += rgba[p + 1];
    b += rgba[p + 2];
    count++;
  }
  if (count < border.length / 3)
    throw new Error(
      translate("투명 배경이나 균일한 단색 배경을 찾지 못했습니다. 프랍을 다시 분리하세요."),
    );
  return [Math.round(r / count), Math.round(g / count), Math.round(b / count)];
}

export function matteSolidBackground(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: MatteOptions = {},
): Uint8ClampedArray<ArrayBuffer> {
  checkSize(rgba, width, height);
  const border = perimeter(width, height);
  const key = options.keyColor ?? inferKey(rgba, border);
  const threshold = Math.max(0, options.tolerance ?? 24) ** 2;
  const radius = Math.min(8, Math.max(0, Math.round(options.softness ?? 2)));
  const out = rgba.slice();

  // Walk inward from a known background pixel. Estimate the clean foreground
  // from the strongest nearby sample on the same ray. Project the observed
  // color onto the key-to-foreground line to recover subpixel coverage.
  function feather(first: number, step: number, available: number) {
    const length = Math.min(available, radius + 1);
    let peak = threshold;
    let ref = first;
    let n = 0;
    for (; n < length; n++) {
      const p = first + n * step;
      const d = distanceSq(rgba, p, key);
      if (d <= threshold) break;
      if (d > peak) {
        peak = d;
        ref = p;
      }
    }
    const dr = rgba[ref] - key[0],
      dg = rgba[ref + 1] - key[1],
      db = rgba[ref + 2] - key[2];
    for (let j = 0; j < Math.min(radius, n); j++) {
      const p = first + j * step;
      const dot =
        (rgba[p] - key[0]) * dr + (rgba[p + 1] - key[1]) * dg + (rgba[p + 2] - key[2]) * db;
      const mix = dot / peak;
      // A color change within the subject is not a key-colored fringe.
      if (mix <= 0 || distanceSq(rgba, p, key) - dot * mix > 24 ** 2) break;
      const weight = n > 1 ? 1 - 0.12 * (1 - j / Math.max(1, radius - 1)) ** 2 : 1;
      const alpha = Math.round(rgba[p + 3] * Math.min(mix, weight));
      if (alpha >= out[p + 3]) continue;
      out[p + 3] = alpha;
      // Undo the key contribution in straight RGB, independently of the
      // small spatial feather that softens an otherwise hard silhouette.
      for (let c = 0; c < 3; c++) {
        out[p + c] = key[c] + (rgba[p + c] - key[c]) / Math.max(0.05, mix);
      }
    }
  }

  // Only flood four-connected background from the perimeter. A matching
  // patch enclosed by the subject must retain its original color and alpha.
  const seen = new Uint8Array(width * height);
  const queue = new Uint32Array(width * height);
  let tail = 0;
  function visit(i: number, step: number, available: number) {
    if (seen[i]) return;
    const p = i * 4;
    if (distanceSq(rgba, p, key) > threshold) {
      if (radius && step) feather(p, step * 4, available);
      return;
    }
    seen[i] = 1;
    queue[tail++] = i;
    out[p] = out[p + 1] = out[p + 2] = out[p + 3] = 0;
  }
  for (const i of border) visit(i, 0, 0);
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    const x = i % width;
    const y = (i - x) / width;
    if (x) visit(i - 1, -1, x);
    if (x + 1 < width) visit(i + 1, 1, width - x - 1);
    if (y) visit(i - width, -width, y);
    if (y + 1 < height) visit(i + width, width, height - y - 1);
  }
  return out;
}

export function ensureTransparentProp(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  expectedKey?: Color,
): { rgba: Uint8ClampedArray<ArrayBuffer>; usedMatting: boolean } {
  checkSize(rgba, width, height);
  if (hasNativeAlpha(rgba)) return { rgba: rgba.slice(), usedMatting: false };
  const keyColor = inferKey(rgba, perimeter(width, height), expectedKey);
  return { rgba: matteSolidBackground(rgba, width, height, { keyColor }), usedMatting: true };
}
