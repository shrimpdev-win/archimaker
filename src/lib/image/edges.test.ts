import { describe, expect, it } from "vitest";
import { canny, lineart } from "@/lib/image/edges";

// 40x40 gray image: dark background with a bright 20x20 square in the middle.
function squareImage() {
  const w = 40;
  const h = 40;
  const g = new Float32Array(w * h).fill(20);
  for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) g[y * w + x] = 230;
  return { g, w, h };
}

describe("canny", () => {
  it("finds the square outline and nothing in flat areas", () => {
    const { g, w, h } = squareImage();
    const e = canny(g, w, h, { low: 50, high: 150 });
    const at = (x: number, y: number) => e[y * w + x];
    expect(at(3, 3)).toBe(0);
    expect(at(20, 20)).toBe(0);
    // Each side of the square has edge pixels within ±1px of the boundary.
    const near = (x: number, y: number) =>
      [-1, 0, 1].some((d) => at(x + d, y) === 255 || at(x, y + d) === 255);
    expect(near(10, 20)).toBe(true);
    expect(near(29, 20)).toBe(true);
    expect(near(20, 10)).toBe(true);
    expect(near(20, 29)).toBe(true);
  });

  it("returns no edges for a flat image", () => {
    const g = new Float32Array(30 * 30).fill(128);
    expect(canny(g, 30, 30, { low: 10, high: 20 }).some((v) => v !== 0)).toBe(false);
  });
});

it.each([
  [0, 0],
  [0, 50],
])("keeps flat background out of zero-threshold edges", (low, high) => {
  const { g, w, h } = squareImage();
  expect(canny(g, w, h, { low, high })[0]).toBe(0);
  expect(canny(new Float32Array(100).fill(42), 10, 10, { low, high }).some(Boolean)).toBe(false);
});
it("rejects invalid pixel dimensions, length and non-finite thresholds", () => {
  expect(() => canny(new Float32Array(5), 2, 2, { low: 0, high: 1 })).toThrow();
  expect(() => canny(new Float32Array(), 0, 1, { low: 0, high: 1 })).toThrow();
  expect(() => canny(new Float32Array(4), 2, 2, { low: NaN, high: 1 })).toThrow();
});

describe("lineart", () => {
  it("is white on flat areas and darker on edges", () => {
    const { g, w, h } = squareImage();
    const l = lineart(g, w, h, { strength: 2 });
    expect(l[3 * w + 3]).toBe(255);
    expect(l[20 * w + 10]).toBeLessThan(128);
  });
});
