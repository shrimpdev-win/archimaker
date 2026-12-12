"use client";

import { ctx2d, makeCanvas } from "@/lib/client/image";
import { pixelCount } from "@/lib/image/budget";
import { canny, grayToRgba, lineart, toGray } from "@/lib/image/edges";

export type EdgeSettings =
  | { kind: "canny"; low: number; high: number }
  | { kind: "lineart"; strength: number };

// Runs on the main thread; a 2048px image takes a few hundred ms, which is
// acceptable for an explicit "apply" with a busy indicator.
export function edgeMap(source: HTMLCanvasElement, settings: EdgeSettings): HTMLCanvasElement {
  const { width: w, height: h } = source;
  pixelCount(w, h);
  const { data } = ctx2d(source).getImageData(0, 0, w, h);
  const gray = toGray(data, w, h);
  const values =
    settings.kind === "canny"
      ? canny(gray, w, h, { low: settings.low, high: settings.high })
      : lineart(gray, w, h, { strength: settings.strength });
  const out = makeCanvas(w, h);
  ctx2d(out).putImageData(new ImageData(grayToRgba(values), w, h), 0, 0);
  return out;
}
