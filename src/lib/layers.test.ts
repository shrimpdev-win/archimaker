import { describe, expect, it } from "vitest";
import {
  assignLayers,
  composeRgbaLayers,
  composeVisible,
  computeRgbaCoverage,
  coverageLabel,
  extractPart,
  fillPolygon,
  LAYER_IDS,
  PARTS,
  partIndex,
  partsMask,
  type RgbaLayer,
  reorderLayer,
  shiftLayerRgba,
} from "@/lib/layers";
import { buildSegmentSystem } from "@/lib/spatial";

const pixel = (values: number[], patch: Partial<RgbaLayer> = {}): RgbaLayer => ({
  id: "prop-1",
  name: "화분",
  role: "prop",
  width: 1,
  height: 1,
  rgba: new Uint8ClampedArray(values),
  opacity: 1,
  offsetX: 0,
  offsetY: 0,
  visible: true,
  coverage: 1,
  ...patch,
});

describe("RGBA layers", () => {
  const red = pixel([255, 0, 0, 128]);
  const blue = pixel([0, 0, 255, 128]);
  it("composites translucent straight-alpha colors in stack order", () => {
    expect([...composeRgbaLayers([red, blue], 1, 1)]).toEqual([85, 0, 170, 192]);
    expect([...composeRgbaLayers([blue, red], 1, 1)]).toEqual([170, 0, 85, 192]);
    expect([...red.rgba]).toEqual([255, 0, 0, 128]);
  });

  it("multiplies opacity by source alpha and skips hidden or empty contributions", () => {
    const white = pixel([255, 255, 255, 255]);
    const overlay = { ...blue, opacity: 0.5 };
    const stack = [
      overlay,
      { ...red, visible: false },
      { ...white, opacity: 0 },
      pixel([1, 2, 3, 0]),
    ];
    expect([...composeRgbaLayers(stack, 1, 1)]).toEqual([0, 0, 255, 64]);
    expect([...composeRgbaLayers([white, ...stack], 1, 1)]).toEqual([191, 191, 255, 255]);
    expect([...composeRgbaLayers([], 1, 1)]).toEqual([0, 0, 0, 0]);
  });

  it("clips both axes identically for compositing and export, without wrapping", () => {
    const layer = pixel([...red.rgba, ...blue.rgba, ...blue.rgba, ...red.rgba], {
      width: 2,
      height: 2,
    });
    expect(shiftLayerRgba(layer)).toBe(layer.rgba);
    for (const [offsetX, offsetY, at] of [
      [-1, 1, 8],
      [1, -1, 4],
      [3, 0, -1],
      [0, -3, -1],
    ]) {
      const moved = { ...layer, offsetX, offsetY };
      const expected = new Uint8ClampedArray(16);
      if (at >= 0) expected.set(blue.rgba, at);
      expect(shiftLayerRgba(moved)).toEqual(expected);
      expect(composeRgbaLayers([moved], 2, 2)).toEqual(expected);
    }
    expect([...composeRgbaLayers([{ ...red, offsetX: 1 }], 2, 1)]).toEqual([
      0,
      0,
      0,
      0,
      ...red.rgba,
    ]);
    expect(() => composeRgbaLayers([{ ...red, width: 2 }], 2, 1)).toThrow();
  });

  it("counts only alpha above the coverage threshold", () => {
    const rgba = new Uint8ClampedArray([255, 255, 255, 0, 0, 0, 0, 16, 0, 0, 0, 17, 0, 0, 0, 255]);
    expect(computeRgbaCoverage(rgba)).toBe(0.5);
    expect(computeRgbaCoverage(new Uint8ClampedArray())).toBe(0);
  });

  it("moves a layer immutably, leaving invalid indices alone", () => {
    const list = Object.freeze(["a", "b", "c"]);
    expect(reorderLayer(list, 0, 2)).toEqual(["b", "c", "a"]);
    expect(reorderLayer(list, 2, 0)).toEqual(["c", "a", "b"]);
    expect(reorderLayer(list, -1, 1)).toEqual(list);
    expect(reorderLayer(list, 0, 3)).toEqual(list);
    expect(reorderLayer(list, 0, 0)).not.toBe(list);
  });
});

const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

function noise(w: number, h: number) {
  const out = new Uint8ClampedArray(w * h * 4);
  let s = 7;
  for (let i = 0; i < out.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    out[i] = s >> 16;
  }
  return out;
}

describe("fillPolygon", () => {
  it("fills pixel centers inside a rectangle exactly", () => {
    const m = new Uint8Array(10 * 10);
    fillPolygon(rect(0.2, 0.3, 0.6, 0.5), 10, 10, m);
    let n = 0;
    for (let y = 0; y < 10; y++)
      for (let x = 0; x < 10; x++) {
        const inside = x >= 2 && x < 6 && y >= 3 && y < 5;
        expect(m[y * 10 + x]).toBe(inside ? 1 : 0);
        n += m[y * 10 + x];
      }
    expect(n).toBe(8);
  });

  it("covers the whole frame for a full-frame polygon and tiles without gaps", () => {
    const w = 37;
    const h = 23;
    const full = new Uint8Array(w * h);
    fillPolygon(rect(0, 0, 1, 1), w, h, full);
    expect(full.every((v) => v === 1)).toBe(true);
    // Two halves sharing an edge cover each pixel exactly once.
    const a = new Uint8Array(w * h);
    const b = new Uint8Array(w * h);
    fillPolygon(rect(0, 0, 0.43, 1), w, h, a);
    fillPolygon(rect(0.43, 0, 1, 1), w, h, b);
    for (let i = 0; i < a.length; i++) expect(a[i] + b[i]).toBe(1);
  });

  it("fills a triangle and a self-overlapping outline by nonzero winding", () => {
    const m = new Uint8Array(100 * 100);
    fillPolygon(
      [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 0, y: 1 },
      ],
      100,
      100,
      m,
    );
    expect(m[10 * 100 + 10]).toBe(1);
    expect(m[90 * 100 + 90]).toBe(0);
    // A rectangle traced twice stays filled (even-odd would empty it).
    const twice = new Uint8Array(100);
    fillPolygon([...rect(0.2, 0.2, 0.8, 0.8), ...rect(0.2, 0.2, 0.8, 0.8)], 10, 10, twice);
    expect(twice[5 * 10 + 5]).toBe(1);
  });

  it("ignores degenerate outlines and rejects a wrong buffer", () => {
    const m = new Uint8Array(16);
    fillPolygon([{ x: 0, y: 0 }], 4, 4, m);
    expect(m.every((v) => v === 0)).toBe(true);
    expect(() => fillPolygon(rect(0, 0, 1, 1), 4, 5, m)).toThrow();
  });
});

describe("assignLayers", () => {
  const w = 40;
  const h = 30;
  const regions = [
    { group: "sky", polygon: rect(0, 0, 1, 0.5) },
    { group: "building", polygon: rect(0.2, 0.2, 0.8, 0.9) },
    { group: "people", polygon: rect(0.5, 0.6, 0.6, 0.95) },
    { group: "unknown", polygon: rect(0, 0, 1, 1) },
  ];

  it("gives overlaps to the front-most layer and leftovers to 'other'", () => {
    const split = assignLayers(regions, w, h);
    const at = (x: number, y: number) => PARTS[split.labels[y * w + x]].id;
    expect(at(1, 1)).toBe("sky");
    expect(at(20, 10)).toBe("building"); // building in front of sky
    expect(at(22, 25)).toBe("people"); // people in front of building
    expect(at(1, 28)).toBe("other");
    expect(split.pixels.reduce((a, b) => a + b, 0)).toBe(w * h);
    expect(split.pixels[partIndex("vehicles")]).toBe(0);
  });

  it("reproduces the source pixel for pixel with every layer on", () => {
    const split = assignLayers(regions, w, h);
    const src = noise(w, h);
    const all = composeVisible(
      split,
      src,
      PARTS.map(() => true),
    );
    expect(Buffer.from(all)).toEqual(Buffer.from(src));
    // The parts are disjoint and together are the source.
    const sum = new Uint8ClampedArray(src.length);
    for (let p = 0; p < PARTS.length; p++) {
      const part = extractPart(split, src, p);
      for (let i = 0; i < part.length; i++) {
        if (part[i] && sum[i]) throw new Error("parts overlap");
        sum[i] += part[i];
      }
    }
    expect(Buffer.from(sum)).toEqual(Buffer.from(src));
  });

  it("shows the restored backdrop where a hidden part was", () => {
    const split = assignLayers(regions, w, h);
    const src = noise(w, h);
    const restored = new Uint8ClampedArray(src.length).fill(9);
    const visible = PARTS.map((p) => p.id !== "people");
    const out = composeVisible(split, src, visible, restored);
    const person = (25 * w + 22) * 4;
    expect(out[person]).toBe(9);
    expect(out[(1 * w + 1) * 4]).toBe(src[(1 * w + 1) * 4]);
    const none = composeVisible(split, src, visible);
    expect(none[person + 3]).toBe(0);
  });

  it("builds the removal mask from chosen parts", () => {
    const split = assignLayers(regions, w, h);
    const m = partsMask(split, ["people", "vehicles"]);
    expect(m.reduce((a, b) => a + b, 0)).toBe(split.pixels[partIndex("people")]);
  });
});

it("asks the model for the layer ids back to front", () => {
  expect(LAYER_IDS).toEqual([
    "sky",
    "background",
    "ground",
    "building",
    "landscape",
    "people",
    "vehicles",
  ]);
  expect(buildSegmentSystem({ groups: LAYER_IDS, maxRegions: 24 })).toContain(
    '"sky", "background"',
  );
});

it("formats coverage", () => {
  expect(coverageLabel(0, 100)).toBe("0%");
  expect(coverageLabel(1, 10000)).toBe("<0.1%");
  expect(coverageLabel(55, 1000)).toBe("5.5%");
  expect(coverageLabel(420, 1000)).toBe("42%");
});
