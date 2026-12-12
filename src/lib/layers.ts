import { translate } from "@/lib/i18n";
import { pixelCount } from "@/lib/image/budget";
import type { NormPoint, Region } from "@/lib/spatial";

export type LayerRole = "background" | "prop" | "polygon";
export type LayerPlanItem = {
  id: string;
  name: string;
  role: "background" | "prop";
  description: string;
};

export type RgbaLayer = {
  id: string;
  name: string;
  role: LayerRole;
  width: number;
  height: number;
  rgba: Uint8ClampedArray<ArrayBuffer>; // straight alpha
  visible: boolean;
  opacity: number; // 0..1
  offsetX: number; // integer pixels
  offsetY: number;
  coverage: number; // fraction with alpha > 16
  usedMatting?: boolean;
};

export const DEFAULT_ARCH_LAYER_PLAN: LayerPlanItem[] = [
  {
    id: "bg",
    name: "배경 (하늘·원경·지면)",
    role: "background",
    description: "Sky, distant horizon and ground without the building or foreground objects",
  },
  { id: "prop-1", name: "메인 건물", role: "prop", description: "Main building and facade" },
  { id: "prop-2", name: "조경·수목", role: "prop", description: "Trees, shrubs and planters" },
  {
    id: "prop-3",
    name: "사람·차량·소품",
    role: "prop",
    description: "People, vehicles and foreground street furniture",
  },
];

export function computeRgbaCoverage(rgba: Uint8ClampedArray): number {
  let count = 0;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] > 16) count++;
  return rgba.length ? (count * 4) / rgba.length : 0;
}

export function reorderLayer<T>(list: readonly T[], fromIndex: number, toIndex: number): T[] {
  const next = list.slice();
  if (
    fromIndex !== toIndex &&
    [fromIndex, toIndex].every((i) => Number.isInteger(i) && i >= 0 && i < list.length)
  ) {
    const [item] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, item);
  }
  return next;
}

// Clip in source coordinates so a negative offset never wraps across scanlines.
function clippedBounds(layer: RgbaLayer, width: number, height: number) {
  const { offsetX, offsetY } = layer;
  if (layer.rgba.length !== pixelCount(layer.width, layer.height) * 4)
    throw new Error(translate("이미지 크기가 레이어와 다릅니다."));
  return {
    left: Math.max(0, -offsetX),
    right: Math.min(layer.width, width - offsetX),
    top: Math.max(0, -offsetY),
    bottom: Math.min(layer.height, height - offsetY),
  };
}

export function shiftLayerRgba(layer: RgbaLayer): Uint8ClampedArray<ArrayBuffer> {
  const { rgba, width, height, offsetX, offsetY } = layer;
  const { left, right, top, bottom } = clippedBounds(layer, width, height);
  if (!offsetX && !offsetY) return rgba;
  const out = new Uint8ClampedArray(rgba.length);
  if (left >= right) return out;
  for (let y = top; y < bottom; y++) {
    const src = (y * width + left) * 4;
    const dst = ((y + offsetY) * width + left + offsetX) * 4;
    out.set(rgba.subarray(src, src + (right - left) * 4), dst);
  }
  return out;
}

// Bottom to top, straight-alpha source-over. Read shifted rows in place to
// avoid allocating a second full canvas per layer on every drag event.
export function composeRgbaLayers(
  layers: readonly RgbaLayer[],
  width: number,
  height: number,
): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(pixelCount(width, height) * 4);
  for (const layer of layers) {
    if (!layer.visible || layer.opacity <= 0) continue;
    const { rgba, offsetX, offsetY } = layer;
    const opacity = Math.min(1, layer.opacity);
    const { left, right, top, bottom } = clippedBounds(layer, width, height);
    for (let y = top; y < bottom; y++) {
      let s = (y * layer.width + left) * 4;
      let d = ((y + offsetY) * width + left + offsetX) * 4;
      for (let x = left; x < right; x++, s += 4, d += 4) {
        if (!rgba[s + 3]) continue;
        const src = rgba[s + 3] * opacity;
        if (src === 255 || !out[d + 3]) {
          out[d] = rgba[s];
          out[d + 1] = rgba[s + 1];
          out[d + 2] = rgba[s + 2];
          out[d + 3] = src;
          continue;
        }
        const dst = out[d + 3] * (1 - src / 255);
        const alpha = src + dst;
        out[d] = (rgba[s] * src + out[d] * dst) / alpha;
        out[d + 1] = (rgba[s + 1] * src + out[d + 1] * dst) / alpha;
        out[d + 2] = (rgba[s + 2] * src + out[d + 2] * dst) / alpha;
        out[d + 3] = alpha;
      }
    }
  }
  return out;
}

// Layer split of one architectural image: the analysis model returns outlines
// per group (see `segment()` with `groups`), and everything below turns them
// into an exclusive per-pixel label map. Pure functions, no DOM — the screen
// and the PSD encoder build on these and the tests check them directly.

// Back to front. `id` is what the model gets as a group name and must return
// verbatim, so keep it plain English; `name` is shown to the user and used as
// the PSD layer name.
export const LAYERS = [
  { id: "sky", name: "하늘" },
  { id: "background", name: "원경" },
  { id: "ground", name: "지면" },
  { id: "building", name: "건물" },
  { id: "landscape", name: "조경" },
  { id: "people", name: "사람" },
  { id: "vehicles", name: "차량" },
] as const;

export type LayerId = (typeof LAYERS)[number]["id"];
export const LAYER_IDS: string[] = LAYERS.map((l) => l.id);

// Pixels no outline covered. Kept as its own layer so that turning every
// layer on reproduces the source exactly.
export const OTHER = { id: "other", name: "기타" } as const;
// The AI-restored backdrop (people and cars removed), stacked below all parts.
export const RESTORED = { id: "restored", name: "배경(복원)" } as const;

// Label map index → layer. Index 0 is the residual "other"; 1… follow LAYERS.
export const PARTS = [OTHER, ...LAYERS] as const;
export type PartId = (typeof PARTS)[number]["id"];

export type LayerSplit = {
  width: number;
  height: number;
  labels: Uint8Array; // one PARTS index per pixel
  pixels: number[]; // pixel count per PARTS index
};

// Union of polygons (fractions 0–1) as a binary mask, nonzero winding rule,
// sampling each pixel at its center. Writes 1s into `out` (OR), so several
// calls accumulate a union.
export function fillPolygon(
  polygon: readonly NormPoint[],
  width: number,
  height: number,
  out: Uint8Array,
): void {
  if (out.length !== width * height) throw new Error(translate("마스크 크기가 올바르지 않습니다."));
  const n = polygon.length;
  if (n < 3) return;
  const xs = polygon.map((p) => p.x * width);
  const ys = polygon.map((p) => p.y * height);
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const y of ys) {
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  const rowStart = Math.max(0, Math.ceil(top - 0.5));
  const rowEnd = Math.min(height - 1, Math.floor(bottom - 0.5));
  const cross: { x: number; dir: number }[] = [];
  for (let row = rowStart; row <= rowEnd; row++) {
    const cy = row + 0.5;
    cross.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const y0 = ys[j];
      const y1 = ys[i];
      // Half-open in y so a vertex shared by two edges is counted once.
      if (y0 <= cy && y1 > cy) {
        cross.push({ x: xs[j] + ((cy - y0) / (y1 - y0)) * (xs[i] - xs[j]), dir: 1 });
      } else if (y1 <= cy && y0 > cy) {
        cross.push({ x: xs[j] + ((cy - y0) / (y1 - y0)) * (xs[i] - xs[j]), dir: -1 });
      }
    }
    if (cross.length < 2) continue;
    cross.sort((a, b) => a.x - b.x);
    const base = row * width;
    let winding = 0;
    for (let k = 0; k < cross.length - 1; k++) {
      winding += cross[k].dir;
      if (winding === 0) continue;
      // Pixels whose center lies in [x_k, x_{k+1}).
      const c0 = Math.max(0, Math.ceil(cross[k].x - 0.5));
      const c1 = Math.min(width - 1, Math.ceil(cross[k + 1].x - 0.5) - 1);
      for (let c = c0; c <= c1; c++) out[base + c] = 1;
    }
  }
}

// Assigns every pixel to the front-most layer whose outlines cover it, or to
// "other" when none does. Painting back to front lets the front layers win
// overlaps — the model is told to draw background outlines generously behind
// foreground objects.
export function assignLayers(
  regions: readonly Pick<Region, "group" | "polygon">[],
  width: number,
  height: number,
): LayerSplit {
  const total = width * height;
  if (!Number.isSafeInteger(total) || total <= 0)
    throw new Error(translate("이미지 크기가 올바르지 않습니다."));
  const labels = new Uint8Array(total); // 0 = other
  const mask = new Uint8Array(total);
  for (let part = 1; part < PARTS.length; part++) {
    const id = PARTS[part].id;
    const mine = regions.filter((r) => r.group === id);
    if (!mine.length) continue;
    mask.fill(0);
    for (const r of mine) fillPolygon(r.polygon, width, height, mask);
    for (let i = 0; i < total; i++) if (mask[i]) labels[i] = part;
  }
  const pixels = new Array<number>(PARTS.length).fill(0);
  for (let i = 0; i < total; i++) pixels[labels[i]]++;
  return { width, height, labels, pixels };
}

export function partIndex(id: PartId): number {
  return PARTS.findIndex((p) => p.id === id);
}

// Binary mask (1 = member) of the given parts.
export function partsMask(split: LayerSplit, ids: readonly PartId[]): Uint8Array {
  const want = new Uint8Array(PARTS.length);
  for (const id of ids) want[partIndex(id)] = 1;
  const out = new Uint8Array(split.labels.length);
  for (let i = 0; i < out.length; i++) out[i] = want[split.labels[i]];
  return out;
}

function checkRgba(split: LayerSplit, rgba: ArrayLike<number>) {
  if (rgba.length !== split.labels.length * 4)
    throw new Error(translate("이미지 크기가 레이어와 다릅니다."));
}

// One part's pixels from the source, transparent elsewhere.
export function extractPart(
  split: LayerSplit,
  source: Uint8ClampedArray,
  part: number,
): Uint8ClampedArray<ArrayBuffer> {
  checkRgba(split, source);
  const out = new Uint8ClampedArray(source.length);
  const { labels } = split;
  for (let i = 0, p = 0; i < labels.length; i++, p += 4) {
    if (labels[i] !== part) continue;
    out[p] = source[p];
    out[p + 1] = source[p + 1];
    out[p + 2] = source[p + 2];
    out[p + 3] = source[p + 3];
  }
  return out;
}

// What the visible layers show together. Parts are exclusive, so each pixel
// comes from its own part when that part is visible; otherwise from the
// restored backdrop when it is shown; otherwise transparent.
export function composeVisible(
  split: LayerSplit,
  source: Uint8ClampedArray,
  visible: readonly boolean[], // per PARTS index
  restored?: Uint8ClampedArray | null,
): Uint8ClampedArray<ArrayBuffer> {
  checkRgba(split, source);
  if (restored) checkRgba(split, restored);
  const out = new Uint8ClampedArray(source.length);
  const { labels } = split;
  for (let i = 0, p = 0; i < labels.length; i++, p += 4) {
    const from = visible[labels[i]] ? source : restored;
    if (!from) continue;
    out[p] = from[p];
    out[p + 1] = from[p + 1];
    out[p + 2] = from[p + 2];
    out[p + 3] = from[p + 3];
  }
  return out;
}

// Share of the image a part covers, as a display percentage.
export function coverageLabel(pixels: number, total: number): string {
  if (!pixels) return "0%";
  const pct = (pixels / total) * 100;
  return pct < 0.1 ? "<0.1%" : `${pct < 10 ? pct.toFixed(1) : Math.round(pct)}%`;
}
