import { describe, expect, it } from "vitest";
import { aspectDimensions, photoDirectionMarks } from "@/lib/camera/guide";

describe("photo direction guide", () => {
  const side = 128;
  // Windows at different positions within a tile have the same camera direction.
  function facadeEdges(offsets: number[]) {
    const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        if (offsets.includes(x % 16)) pixels.fill(0, (y * side + x) * 4, (y * side + x) * 4 + 3);
      }
    }
    return pixels;
  }

  it("preserves line direction without copying the positions or number of openings", () => {
    const first = photoDirectionMarks(facadeEdges([3]), side, side);
    const second = photoDirectionMarks(facadeEdges([6, 10]), side, side);
    expect(first.length).toBe(64);
    expect(second).toEqual(first);
    expect(first.every(({ dx, dy }) => Math.abs(dx) < 1e-6 && Math.abs(dy) > 0)).toBe(true);
  });

  it("leaves tiles with no evidence empty", () => {
    expect(photoDirectionMarks(facadeEdges([]), side, side)).toEqual([]);
  });

  it("requires positive coordinate dimensions and a matching buffer", () => {
    expect(() => photoDirectionMarks(new Uint8ClampedArray(0), 0, 1)).toThrow(RangeError);
    expect(() => photoDirectionMarks(new Uint8ClampedArray(1), 1, 1)).toThrow(RangeError);
    expect(() => aspectDimensions("16:9", Number.NaN)).toThrow(RangeError);
  });
});
