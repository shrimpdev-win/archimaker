import { translate } from "@/lib/i18n";
// Perspective post-processing for generated images: straight lines stay
// straight (projective maps only). The view is cropped; this cannot reveal
// hidden surfaces or reproduce a physically different camera position.
//
// Why this exists: in the 2026-11-16 live evaluation neither provider ever
// produced converging verticals for a three-point request, and "straighten"
// re-rendered the building. A keystone warp adds visible convergence, and
// measuring/undoing the lean delivers the latter without an AI call.
//
// Pure functions on RGBA arrays (no DOM) so they run in unit tests.

import { pixelCount } from "@/lib/image/budget";

export type Mat3 = [number, number, number, number, number, number, number, number, number];
export type Pt = [number, number];
export type Rgba = { data: Uint8ClampedArray; width: number; height: number };

// Solves the 8 unknowns of H (h33 = 1) mapping src[i] → dst[i].
export function homography(src: Pt[], dst: Pt[]): Mat3 {
  const a: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  // Gaussian elimination with partial pivoting on the 8×9 augmented matrix.
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r;
    if (Math.abs(a[p][c]) < 1e-12) throw new Error("degenerate homography");
    [a[c], a[p]] = [a[p], a[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = a[r][c] / a[c][c];
      for (let k = c; k < 9; k++) a[r][k] -= f * a[c][k];
    }
  }
  const h = a.map((row, i) => row[8] / row[i]);
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

export function apply(h: Mat3, [x, y]: Pt): Pt {
  const w = h[6] * x + h[7] * y + h[8];
  return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
}

/**
 * Keystone that makes verticals converge: the top edge (or the bottom edge
 * for `direction: "down"`) is squeezed by `squeeze` around the center, then
 * the largest centered rectangle of the original aspect is cropped and scaled
 * back to full size. Returns the output→source map and the kept fraction.
 */
export function convergeMap(
  width: number,
  height: number,
  squeeze: number,
  direction: "up" | "down",
): { map: Mat3; kept: number } {
  const k = 1 - squeeze;
  const inset = (width * squeeze) / 2;
  const src: Pt[] = [
    [0, 0],
    [width, 0],
    [width, height],
    [0, height],
  ];
  const dst: Pt[] =
    direction === "up"
      ? [
          [inset, 0],
          [width - inset, 0],
          [width, height],
          [0, height],
        ]
      : [
          [0, 0],
          [width, 0],
          [width - inset, height],
          [inset, height],
        ];
  // Destination-space crop: width k·W (the narrow edge), same aspect, centered.
  const cw = width * k;
  const ch = height * k;
  const x0 = (width - cw) / 2;
  const y0 = (height - ch) / 2;
  const destToSrc = homography(dst, src);
  // Output pixel (u, v) → crop point → source point.
  const outToDest: Mat3 = [k, 0, x0, 0, k, y0, 0, 0, 1];
  return { map: multiply(destToSrc, outToDest), kept: k };
}

export function multiply(a: Mat3, b: Mat3): Mat3 {
  const r = new Array(9).fill(0) as Mat3;
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++)
      for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return r;
}

/** Resamples `src` through an output→source map (bilinear, edge-clamped). */
export function warp(src: Rgba, outToSrc: Mat3, width = src.width, height = src.height): Rgba {
  if (src.data.length !== pixelCount(src.width, src.height) * 4 || !outToSrc.every(Number.isFinite))
    throw new RangeError(translate("원근 보정 입력이 올바르지 않습니다."));
  const out = new Uint8ClampedArray(pixelCount(width, height) * 4);
  const { data, width: sw, height: sh } = src;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [fx, fy] = apply(outToSrc, [x + 0.5, y + 0.5]);
      const sx = Math.min(sw - 1, Math.max(0, fx - 0.5));
      const sy = Math.min(sh - 1, Math.max(0, fy - 0.5));
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(sw - 1, x0 + 1);
      const y1 = Math.min(sh - 1, y0 + 1);
      const tx = sx - x0;
      const ty = sy - y0;
      const o = (y * width + x) * 4;
      for (let c = 0; c < 4; c++) {
        const a = data[(y0 * sw + x0) * 4 + c];
        const b = data[(y0 * sw + x1) * 4 + c];
        const d = data[(y1 * sw + x0) * 4 + c];
        const e = data[(y1 * sw + x1) * 4 + c];
        out[o + c] = (a * (1 - tx) + b * tx) * (1 - ty) + (d * (1 - tx) + e * tx) * ty;
      }
    }
  }
  return { data: out, width, height };
}

/**
 * Edge lean (degrees, at the frame's left/right edge) to request for a
 * three-point view. Stronger for wider lenses, as a real tilted camera shows.
 */
export function threePointLean(lens: string | undefined): number {
  return lens === "ultra-wide" ? 8 : lens === "wide" ? 6.5 : 5;
}

/** Squeeze factor that gives `leanDeg` at the frame edges of a W×H image. */
export function squeezeForLean(width: number, height: number, leanDeg: number): number {
  // Preserve at least 85% of each dimension in portrait output.
  return Math.min(
    width < height ? 0.15 : 0.25,
    Math.max(0, (2 * height * Math.tan((leanDeg * Math.PI) / 180)) / width),
  );
}

/** Apply only the missing convergence, preserving an already matching view. */
export function threePointMap(
  width: number,
  height: number,
  currentSlope: number | undefined,
  leanDeg: number,
  direction: "up" | "down",
): Mat3 | null {
  const sign = direction === "up" ? 1 : -1;
  const target = Math.tan((leanDeg * Math.PI) / 180);
  if (currentSlope === undefined || !Number.isFinite(currentSlope)) return null;
  const existing = currentSlope * sign;
  if (existing >= target * 0.7) return null;
  const missingDegrees = (Math.atan(target - existing) * 180) / Math.PI;
  return convergeMap(width, height, squeezeForLean(width, height, missingDegrees), direction).map;
}

/**
 * Measures how upright edges lean across the frame. Returns the lean slope:
 * dx/dy of near-vertical edges grows linearly with the horizontal offset from
 * center (keystone), lean(x) ≈ slope · (x − cx) / (W/2), in tan units, plus a
 * global `tilt` (rotation). Weighted least squares over strong, near-vertical
 * gradient pixels. Returns null when there is too little vertical structure.
 */
export function measureVerticalLean(img: Rgba): { slope: number; tilt: number } | null {
  const { data, width: w, height: h } = img;
  if (data.length !== pixelCount(w, h) * 4)
    throw new RangeError(translate("수직선 측정용 픽셀 수가 올바르지 않습니다."));
  const luma = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++)
    luma[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  // A 5-tap vertical blur averages pixel staircases on slightly leaning edges
  // into a measurable gradient direction (and damps texture noise).
  const gray = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let sum = 0;
      let n = 0;
      for (let d = -2; d <= 2; d++) {
        const yy = y + d;
        if (yy < 0 || yy >= h) continue;
        sum += luma[yy * w + x];
        n++;
      }
      gray[y * w + x] = sum / n;
    }
  // Sums for weighted least squares of t = s·u + b, u = (x − cx)/(W/2), where
  // t = dx/dy of the edge (y grows downward): verticals that converge toward
  // the top give t > 0 on the right half and t < 0 on the left, so s > 0.
  let sw = 0;
  let su = 0;
  let suu = 0;
  let st = 0;
  let sut = 0;
  let stt = 0;
  let leftWeight = 0;
  let rightWeight = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx =
        gray[i - w + 1] +
        2 * gray[i + 1] +
        gray[i + w + 1] -
        (gray[i - w - 1] + 2 * gray[i - 1] + gray[i + w - 1]);
      const gy =
        gray[i + w - 1] +
        2 * gray[i + w] +
        gray[i + w + 1] -
        (gray[i - w - 1] + 2 * gray[i - w] + gray[i - w + 1]);
      const mag = Math.hypot(gx, gy);
      // Near-vertical edge: gradient mostly horizontal (within ~20°).
      if (mag < 60 || Math.abs(gy) > 0.36 * Math.abs(gx)) continue;
      // An edge tilted by angle a (dx/dy = tan a) has gradient (cos a, −sin a).
      const t = -gy / gx;
      const u = (x - w / 2) / (w / 2);
      const wt = mag;
      sw += wt;
      su += wt * u;
      suu += wt * u * u;
      st += wt * t;
      sut += wt * u * t;
      stt += wt * t * t;
      if (u < -0.2) leftWeight += wt;
      if (u > 0.2) rightWeight += wt;
    }
  }
  if (sw < 1e4 || Math.min(leftWeight, rightWeight) < sw * 0.1) return null;
  const det = sw * suu - su * su;
  if (Math.abs(det) < 1e-9) return null;
  const slope = (sw * sut - su * st) / det;
  const tilt = (st - slope * su) / sw;
  const residualVariance = (stt - slope * sut - tilt * st) / sw;
  return residualVariance <= 0.012 ? { slope, tilt } : null;
}

/**
 * Output→source map that removes a measured keystone: verticals end up
 * parallel. `slope` is the measured lean (tan) at the frame edges; positive
 * means the verticals converge toward the top (a camera tilted up).
 */
export function straightenMap(
  width: number,
  height: number,
  slope: number,
  tilt = 0,
): { map: Mat3; kept: number } | null {
  const lean = Math.abs(slope);
  const threshold = Math.tan((0.6 * Math.PI) / 180);
  const squeeze = lean < threshold ? 0 : (2 * height * lean) / width;
  const angle = Math.abs(tilt) >= threshold ? Math.atan(tilt) : 0;
  if (!squeeze && !angle) return null;
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const scale = Math.min(
    width / (width * c + height * Math.abs(s)),
    height / (height * c + width * Math.abs(s)),
  );
  const kept = (1 - squeeze) * scale;
  if (!Number.isFinite(kept) || kept < (width < height ? 0.85 : 0.75)) return null;
  const roll: Mat3 = [
    scale * c,
    scale * s,
    width / 2 - (scale * (c * width + s * height)) / 2,
    -scale * s,
    scale * c,
    height / 2 - (scale * (-s * width + c * height)) / 2,
    0,
    0,
    1,
  ];
  const map = squeeze
    ? multiply(convergeMap(width, height, squeeze, slope > 0 ? "down" : "up").map, roll)
    : roll;
  return { map, kept };
}
