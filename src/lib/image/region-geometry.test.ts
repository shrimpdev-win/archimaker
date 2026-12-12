import { describe, expect, it } from "vitest";
import type { Region } from "@/lib/spatial";
import {
  confidencePercent,
  selectedPixelPolygons,
  svgPoints,
  toPixelPolygon,
} from "./region-geometry";

const region = (id: string, polygon: Region["polygon"]): Region => ({
  id,
  label: id,
  group: "",
  box: { x: 0, y: 0, w: 1, h: 1 },
  polygon,
  confidence: 0.8,
});

describe("toPixelPolygon", () => {
  it("scales fractions to source pixels on each axis", () => {
    expect(
      toPixelPolygon(
        [
          { x: 0, y: 0 },
          { x: 0.5, y: 0.25 },
          { x: 1, y: 1 },
        ],
        2000,
        1000,
      ),
    ).toEqual([
      { x: 0, y: 0 },
      { x: 1000, y: 250 },
      { x: 2000, y: 1000 },
    ]);
  });

  it("clamps points outside the image, infinities to the edges and NaN to 0", () => {
    expect(
      toPixelPolygon(
        [
          { x: -0.2, y: 1.4 },
          { x: Number.NaN, y: 0.5 },
          { x: 0.5, y: Number.POSITIVE_INFINITY },
        ],
        100,
        200,
      ),
    ).toEqual([
      { x: 0, y: 200 },
      { x: 0, y: 100 },
      { x: 50, y: 200 },
    ]);
  });

  it("rejects outlines with fewer than three points or an empty image", () => {
    expect(
      toPixelPolygon(
        [
          { x: 0, y: 0 },
          { x: 1, y: 1 },
        ],
        100,
        100,
      ),
    ).toBeNull();
    expect(
      toPixelPolygon(
        [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 1, y: 1 },
        ],
        0,
        100,
      ),
    ).toBeNull();
  });
});

describe("selectedPixelPolygons", () => {
  const tri = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 0, y: 1 },
  ];
  it("keeps only selected regions, in list order, skipping unusable outlines", () => {
    const regions = [region("a", tri), region("b", tri.slice(0, 2)), region("c", tri)];
    const polys = selectedPixelPolygons(regions, new Set(["c", "a", "b"]), 10, 10);
    expect(polys).toEqual([
      [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 0, y: 10 },
      ],
      [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 0, y: 10 },
      ],
    ]);
    expect(selectedPixelPolygons(regions, new Set(), 10, 10)).toEqual([]);
  });
});

describe("svgPoints", () => {
  it("joins points with one decimal", () => {
    expect(
      svgPoints([
        { x: 1.234, y: 5 },
        { x: 10, y: 20.06 },
      ]),
    ).toBe("1.2,5 10,20.1");
  });
});

describe("confidencePercent", () => {
  it("rounds and clamps", () => {
    expect(confidencePercent(0.916)).toBe("92%");
    expect(confidencePercent(1.4)).toBe("100%");
    expect(confidencePercent(Number.NaN)).toBe("0%");
    expect(confidencePercent(Number.NEGATIVE_INFINITY)).toBe("0%");
  });
});
