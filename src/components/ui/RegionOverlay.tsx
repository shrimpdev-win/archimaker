"use client";

import { svgPoints, toPixelPolygon } from "@/lib/image/region-geometry";
import type { Region } from "@/lib/spatial";

// Outlines of the found regions over the mask canvas. Display only: the mask
// (the AI input) is changed solely through "마스크에 추가/빼기". Uses the
// source's pixel viewBox like the polygon tool, so it lines up with the mask.
export function RegionOverlay({
  regions,
  selected,
  highlight,
  width,
  height,
}: {
  regions: readonly Region[];
  selected: ReadonlySet<string>;
  highlight: string | null;
  width: number;
  height: number;
}) {
  if (!regions.length) return null;
  // The highlighted outline is drawn last so it sits on top of its neighbours.
  const ordered = [...regions].sort(
    (a, b) => Number(a.id === highlight) - Number(b.id === highlight),
  );
  return (
    <svg
      className="rf-overlay"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {ordered.map((r) => {
        const poly = toPixelPolygon(r.polygon, width, height);
        if (!poly) return null;
        const points = svgPoints(poly);
        const cls = [selected.has(r.id) ? "on" : "off", r.id === highlight ? "hot" : ""].join(" ");
        return (
          <g key={r.id} className={cls}>
            <polygon className="rf-halo" points={points} />
            <polygon className="rf-line" points={points} />
          </g>
        );
      })}
    </svg>
  );
}
