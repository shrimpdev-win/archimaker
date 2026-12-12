import { describe, expect, it } from "vitest";
import {
  ASPECT_TOLERANCE,
  aspectDrift,
  buildGuide,
  compositeOverSource,
  maskCoverage,
} from "@/lib/client/mask";

it("rejects zero-dimensional and mismatched mask coordinates before drawing", async () => {
  const source = { width: 8, height: 6 } as HTMLCanvasElement;
  const mask = { width: 4, height: 3 } as HTMLCanvasElement;
  expect(() => buildGuide(source, mask)).toThrow("크기");
  await expect(compositeOverSource(source, mask, new Blob())).rejects.toThrow("크기");
  expect(() => maskCoverage({ width: 0, height: 4 } as HTMLCanvasElement)).toThrow("크기");
  expect(() => aspectDrift(0, 2, 2, 1)).toThrow("크기");
});

describe("aspectDrift", () => {
  it("treats a pure resize as the same frame", () => {
    expect(aspectDrift(1600, 1200, 1024, 768)).toBe(0);
  });

  it("tolerates rounding of fixed output sizes", () => {
    expect(aspectDrift(1000, 667, 1536, 1024)).toBeLessThan(ASPECT_TOLERANCE);
  });

  it("flags a re-framed result", () => {
    // 4:3 source, 3:2 output.
    expect(aspectDrift(1600, 1200, 1536, 1024)).toBeGreaterThan(ASPECT_TOLERANCE);
    // Symmetric: portrait vs square.
    expect(aspectDrift(1024, 1536, 1024, 1024)).toBeCloseTo(aspectDrift(1024, 1024, 1024, 1536));
  });
});
