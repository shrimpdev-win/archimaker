import type { NormPoint, Region } from "@/lib/spatial";

// Pure helpers between the analysis model's regions (fractions 0–1 of the
// image) and the mask canvas (source pixels). No DOM.

export type PixelPoint = { x: number; y: number };

// NaN → 0; everything else (±Infinity included) is clamped into 0–1.
const unit = (v: number) => (Number.isNaN(v) ? 0 : Math.min(1, Math.max(0, v)));

// One outline in source pixels. Clamped to the image so a point the model put
// slightly outside never paints past the canvas edge; null when fewer than
// three points remain (nothing fillable).
export function toPixelPolygon(
  polygon: readonly NormPoint[],
  width: number,
  height: number,
): PixelPoint[] | null {
  if (!(width > 0) || !(height > 0)) return null;
  const pts = polygon.map((p) => ({ x: unit(p.x) * width, y: unit(p.y) * height }));
  return pts.length >= 3 ? pts : null;
}

// The selected regions' outlines in source pixels, in list order.
export function selectedPixelPolygons(
  regions: readonly Region[],
  selected: ReadonlySet<string>,
  width: number,
  height: number,
): PixelPoint[][] {
  const out: PixelPoint[][] = [];
  for (const r of regions) {
    if (!selected.has(r.id)) continue;
    const poly = toPixelPolygon(r.polygon, width, height);
    if (poly) out.push(poly);
  }
  return out;
}

// SVG `points` attribute for an outline drawn in a `0 0 width height` viewBox.
export function svgPoints(points: readonly PixelPoint[]): string {
  return points.map((p) => `${round(p.x)},${round(p.y)}`).join(" ");
}

const round = (v: number) => Math.round(v * 10) / 10;

// "92%" — the model's confidence as shown on a region chip.
export function confidencePercent(confidence: number): string {
  return `${Math.round(unit(confidence) * 100)}%`;
}
