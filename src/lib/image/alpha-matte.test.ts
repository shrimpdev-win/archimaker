import { describe, expect, it } from "vitest";
import {
  ensureTransparentProp,
  hasNativeAlpha,
  matteSolidBackground,
} from "@/lib/image/alpha-matte";

const pink: [number, number, number] = [255, 0, 255];
const leaf = [0, 255, 0, 255];
function solid(w: number, h: number, rgb = pink) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < rgba.length; i += 4) rgba.set([...rgb, 255], i);
  return rgba;
}

describe("native alpha", () => {
  it("requires at least 3% of the pixels strictly below 250", () => {
    const image = solid(10, 10);
    image[3] = 0;
    image[7] = 200;
    image[11] = 250;
    expect(hasNativeAlpha(image)).toBe(false);
    image[11] = 249;
    expect(hasNativeAlpha(image)).toBe(true);
    expect(hasNativeAlpha(new Uint8ClampedArray())).toBe(false);
  });

  it("preserves every native channel, including RGB beneath transparent pixels", () => {
    const image = solid(4, 4);
    image[3] = 0;
    image[7] = 173;
    image[11] = 1;
    const result = ensureTransparentProp(image, 4, 4, pink);
    expect(result.usedMatting).toBe(false);
    expect(result.rgba).toEqual(image);
  });
});

describe("solid background matting", () => {
  it("keys only connected background, retaining an enclosed island of the exact same color", () => {
    const image = solid(7, 7);
    for (let y = 1; y < 6; y++)
      for (let x = 1; x < 6; x++) if (x !== 3 || y !== 3) image.set(leaf, (y * 7 + x) * 4);
    const original = image.slice();
    const { rgba, usedMatting } = ensureTransparentProp(image, 7, 7, pink);
    expect(usedMatting).toBe(true);
    expect(image).toEqual(original);
    expect([...rgba.slice(0, 4)]).toEqual([0, 0, 0, 0]);
    expect([...rgba.slice(96, 100)]).toEqual([...pink, 255]);
    expect(rgba[4 * 8 + 3]).toBeGreaterThan(200);
    expect(rgba[4 * 8 + 3]).toBeLessThan(255);
  });

  it("recovers a two-pixel alpha ramp and removes magenta from mixed edge pixels", () => {
    const image = solid(10, 1);
    image.set(
      [191, 64, 191, 255, 64, 191, 64, 255, ...leaf, ...leaf, ...leaf, ...leaf, ...leaf],
      4,
    );
    const rgba = matteSolidBackground(image, 10, 1);
    expect([...rgba.slice(4, 12)]).toEqual([0, 255, 0, 64, 0, 255, 0, 191]);
    expect([...rgba.slice(16, 20)]).toEqual(leaf);
    expect(rgba[39]).toBe(0);
  });

  it("removes a noisy studio background even when the expected key was magenta", () => {
    const image = solid(6, 7, [236, 236, 236]);
    image.set(leaf, 0);
    image.set([230, 240, 238, 255], 4);
    image.set([244, 239, 234, 255], 8);
    image.set(leaf, 4 * 15);
    const { rgba, usedMatting } = ensureTransparentProp(image, 6, 7, pink);
    expect(usedMatting).toBe(true);
    expect([...rgba.slice(0, 4)]).toEqual(leaf);
    expect([...rgba.slice(4, 12)]).toEqual(Array(8).fill(0));
    expect([...rgba.slice(60, 64)]).toEqual(leaf);
  });

  it("unmixes a neutral backdrop without imposing magenta-specific channel rules", () => {
    const image = solid(1, 8, [240, 240, 240]);
    image.set([135, 145, 155, 255, 30, 50, 70, 255, 30, 50, 70, 255, 30, 50, 70, 255], 4);
    const rgba = matteSolidBackground(image, 1, 8);
    expect([...rgba.slice(4, 8)]).toEqual([30, 50, 70, 128]);
  });

  it("honors tolerance and hard-key mode with an explicit key", () => {
    const image = solid(5, 1);
    image.set([250, 0, 255, 255, ...leaf, ...leaf], 4);
    const exact = matteSolidBackground(image, 5, 1, { keyColor: pink, tolerance: 0, softness: 0 });
    expect(exact[7]).toBe(255);
    const keyed = matteSolidBackground(image, 5, 1, { keyColor: pink, tolerance: 5, softness: 0 });
    expect(keyed[7]).toBe(0);
    expect([...keyed.slice(8, 12)]).toEqual(leaf);
    expect([...matteSolidBackground(solid(1, 1), 1, 1)]).toEqual([0, 0, 0, 0]);
  });

  it("does not wrap a flood fill from the right edge into a different row", () => {
    const image = solid(5, 5);
    for (const i of [7, 11, 13, 17]) image.set(leaf, i * 4);
    const rgba = matteSolidBackground(image, 5, 5);
    expect(rgba[12 * 4 + 3]).toBe(255);
    expect(rgba[10 * 4 + 3]).toBe(0);
  });

  it("refuses to key a multicolor scene based on a single arbitrary sample", () => {
    const image = solid(3, 3);
    for (let i = 0; i < 9; i++) image.set([i * 31, 40, 40, 255], 4 * i);
    expect(() => ensureTransparentProp(image, 3, 3, pink)).toThrow(/단색/);
  });

  it("rejects an inconsistent buffer even when it already contains native alpha", () => {
    expect(() => ensureTransparentProp(new Uint8ClampedArray(4), 2, 1)).toThrow();
    expect(() => matteSolidBackground(solid(2, 2), 1, 2)).toThrow();
    expect(() => matteSolidBackground(new Uint8ClampedArray(), 0, 0)).toThrow();
  });
});
