import { describe, expect, it } from "vitest";
import {
  apply,
  convergeMap,
  homography,
  measureVerticalLean,
  type Pt,
  type Rgba,
  squeezeForLean,
  straightenMap,
  threePointMap,
  warp,
} from "@/lib/client/perspective";

// White canvas with dark vertical stripes spread across the frame. `lean` is
// the dx/dy of a stripe at the frame edge (positive: stripes meet toward the
// top), scaled linearly with the stripe's offset from center.
function stripes(width: number, height: number, lean: number, roll = 0): Rgba {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let i = 1; i <= 15; i++) {
    const baseX = (width * i) / 16;
    const u = (baseX - width / 2) / (width / 2);
    for (let y = 0; y < height; y++) {
      // Anchored at the bottom row; moves toward the center going up.
      const x = baseX - (lean * u + roll) * (height - y);
      // Anti-aliased like a real render: coverage of each pixel by [x−2.5, x+2.5].
      for (let xi = Math.floor(x - 4); xi <= Math.ceil(x + 4); xi++) {
        if (xi < 0 || xi >= width) continue;
        const cover = Math.max(0, Math.min(xi + 1, x + 2.5) - Math.max(xi, x - 2.5));
        if (cover <= 0) continue;
        const o = (y * width + xi) * 4;
        const v = Math.min(data[o], 255 - 235 * cover);
        data[o] = data[o + 1] = data[o + 2] = v;
      }
    }
  }
  return { data, width, height };
}

const deg = (tan: number) => (Math.atan(tan) * 180) / Math.PI;

describe("homography", () => {
  it("maps the four control points exactly", () => {
    const src: Pt[] = [
      [0, 0],
      [100, 0],
      [100, 60],
      [0, 60],
    ];
    const dst: Pt[] = [
      [10, 0],
      [90, 0],
      [100, 60],
      [0, 60],
    ];
    const h = homography(src, dst);
    for (let i = 0; i < 4; i++) {
      const [x, y] = apply(h, src[i]);
      expect(x).toBeCloseTo(dst[i][0], 6);
      expect(y).toBeCloseTo(dst[i][1], 6);
    }
  });
});

describe("vertical lean", () => {
  it("reads upright stripes as upright", () => {
    const m = measureVerticalLean(stripes(320, 180, 0));
    expect(m).not.toBeNull();
    expect(Math.abs(deg(m?.slope ?? 1))).toBeLessThan(0.5);
  });

  it("measures stripes that converge toward the top", () => {
    const m = measureVerticalLean(stripes(320, 180, Math.tan((6 * Math.PI) / 180)));
    expect(deg(m?.slope ?? 0)).toBeGreaterThan(4.5);
    expect(deg(m?.slope ?? 0)).toBeLessThan(7.5);
  });

  it("does not infer convergence from structure on just one side", () => {
    const img = stripes(320, 180, 0.06);
    for (let y = 0; y < img.height; y++)
      img.data.fill(255, 4 * (y * img.width + 145), 4 * ((y + 1) * img.width));
    expect(measureVerticalLean(img)).toBeNull();
    expect(threePointMap(320, 180, undefined, 5, "up")).toBeNull();
  });

  it("removes pure roll using the measured tilt", () => {
    const img = stripes(320, 180, 0, Math.tan((3 * Math.PI) / 180));
    const before = measureVerticalLean(img)!;
    expect(deg(before.tilt)).toBeGreaterThan(2);
    const fix = straightenMap(320, 180, before.slope, before.tilt)!;
    const after = measureVerticalLean(warp(img, fix.map))!;
    expect(Math.abs(deg(after.tilt))).toBeLessThan(1);
  });

  it("returns null for an image without vertical structure", () => {
    const blank = { data: new Uint8ClampedArray(64 * 36 * 4).fill(200), width: 64, height: 36 };
    expect(measureVerticalLean(blank)).toBeNull();
  });
});

describe("keystone warps", () => {
  it("keeps matching convergence and bounds portrait crops", () => {
    expect(threePointMap(320, 180, Math.tan((6 * Math.PI) / 180), 6, "up")).toBeNull();
    expect(threePointMap(320, 180, -Math.tan((6 * Math.PI) / 180), 6, "down")).toBeNull();
    const squeeze = squeezeForLean(200, 2000, 8);
    expect(squeeze).toBeLessThanOrEqual(0.15);
    const { map, kept } = convergeMap(200, 2000, squeeze, "up");
    expect(kept).toBeGreaterThanOrEqual(0.85);
    for (const pt of [
      [0, 0],
      [200, 2000],
    ] as Pt[]) {
      expect(apply(map, pt).every(Number.isFinite)).toBe(true);
    }
  });
  it("adds the requested convergence to upright verticals", () => {
    const img = stripes(320, 180, 0);
    const { map, kept } = convergeMap(320, 180, squeezeForLean(320, 180, 6), "up");
    expect(kept).toBeGreaterThan(0.85);
    const m = measureVerticalLean(warp(img, map));
    // The crop rescales the frame, so the edge lean lands near, not at, 6°.
    expect(deg(m?.slope ?? 0)).toBeGreaterThan(3.5);
  });

  it("straightens converging verticals and leaves upright ones alone", () => {
    const lean = Math.tan((5 * Math.PI) / 180);
    const tilted = stripes(320, 180, lean);
    const before = measureVerticalLean(tilted);
    const fix = straightenMap(320, 180, before?.slope ?? 0);
    expect(fix).not.toBeNull();
    const after = measureVerticalLean(warp(tilted, fix?.map ?? convergeMap(1, 1, 0, "up").map));
    expect(Math.abs(deg(after?.slope ?? 1))).toBeLessThan(Math.abs(deg(before?.slope ?? 0)) / 3);
    expect(straightenMap(320, 180, 0.002)).toBeNull();
  });

  it("converges downward for high views", () => {
    const { map } = convergeMap(320, 180, squeezeForLean(320, 180, 6), "down");
    const m = measureVerticalLean(warp(stripes(320, 180, 0), map));
    expect(deg(m?.slope ?? 0)).toBeLessThan(-3.5);
  });
});
