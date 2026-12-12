import { describe, expect, it } from "vitest";
import {
  alphaToBinary,
  countSet,
  dilateBinary,
  marginPixels,
  outlineBinary,
  paintBinary,
} from "@/lib/image/mask-ops";

function grid(rows: string[]): { mask: Uint8Array; w: number; h: number } {
  const w = rows[0].length;
  return {
    mask: Uint8Array.from(rows.join("").split(""), (c) => (c === "#" ? 1 : 0)),
    w,
    h: rows.length,
  };
}
const show = (m: Uint8Array, w: number) =>
  Array.from({ length: m.length / w }, (_, y) =>
    Array.from(m.subarray(y * w, y * w + w), (v) => (v ? "#" : ".")).join(""),
  );

// Reference: a pixel is set if any set pixel lies within the square window.
function naiveDilate(m: Uint8Array, w: number, h: number, r: number) {
  const out = new Uint8Array(m.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let dy = -r; dy <= r && !out[y * w + x]; dy++)
        for (let dx = -r; dx <= r; dx++) {
          const yy = y + dy,
            xx = x + dx;
          if (yy >= 0 && yy < h && xx >= 0 && xx < w && m[yy * w + xx]) {
            out[y * w + x] = 1;
            break;
          }
        }
  return out;
}

describe("mask ops", () => {
  it("counts any painted alpha, including antialiased edges", () => {
    const rgba = new Uint8ClampedArray([9, 9, 9, 0, 0, 0, 0, 1, 255, 0, 0, 255]);
    expect(Array.from(alphaToBinary(rgba))).toEqual([0, 1, 1]);
  });

  it("dilates by a square radius and clips at the edges", () => {
    const { mask, w, h } = grid([".....", ".....", "..#..", ".....", "#...."]);
    expect(show(dilateBinary(mask, w, h, 1), w)).toEqual([
      ".....",
      ".###.",
      ".###.",
      "####.",
      "##...",
    ]);
    expect(dilateBinary(mask, w, h, 0)).toEqual(mask);
    expect(dilateBinary(mask, w, h, 0)).not.toBe(mask);
  });

  it("matches a brute-force dilation on random masks and radii", () => {
    let seed = 7;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    for (let n = 0; n < 25; n++) {
      const w = 3 + Math.floor(rand() * 14);
      const h = 3 + Math.floor(rand() * 14);
      const r = Math.floor(rand() * 6);
      const m = Uint8Array.from({ length: w * h }, () => (rand() < 0.08 ? 1 : 0));
      expect(dilateBinary(m, w, h, r)).toEqual(naiveDilate(m, w, h, r));
    }
  });

  it("outlines only the band outside the region", () => {
    const { mask, w, h } = grid([".....", ".##..", ".##..", "....."]);
    const ring = outlineBinary(mask, w, h, 1);
    expect(show(ring, w)).toEqual(["####.", "#..#.", "#..#.", "####."]);
    expect(countSet(ring) + countSet(mask)).toBe(countSet(dilateBinary(mask, w, h, 1)));
  });

  it("paints a black-and-white mask and rejects a size mismatch", () => {
    const out = new Uint8ClampedArray(8);
    paintBinary(Uint8Array.from([1, 0]), out, [255, 255, 255, 255], [0, 0, 0, 255]);
    expect(Array.from(out)).toEqual([255, 255, 255, 255, 0, 0, 0, 255]);
    expect(() => paintBinary(Uint8Array.from([1]), out, [0, 0, 0, 0], [0, 0, 0, 0])).toThrow();
    expect(() => dilateBinary(new Uint8Array(3), 2, 2, 1)).toThrow();
  });

  it("scales margins with the long edge", () => {
    expect(marginPixels("none", 2048, 1152)).toBe(0);
    expect(marginPixels("tight", 2048, 1152)).toBe(12);
    expect(marginPixels("wide", 1152, 2048)).toBe(31);
    expect(marginPixels("tight", 200, 100)).toBe(2);
  });
});
