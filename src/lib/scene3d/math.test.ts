import { describe, expect, it } from "vitest";
import { pickModelFile, resourceKey } from "@/lib/scene3d/files";
import {
  cameraSpecFromView,
  canCorrectVerticals,
  lensShiftNdc,
  verticalFovDeg,
} from "@/lib/scene3d/math";

describe("verticalFovDeg", () => {
  it("matches full-frame values for landscape frames", () => {
    // 36 mm film width at 3:2 → 24 mm film height; 50 mm → ~26.99° vertical
    // (three.js applies filmGauge to the frame's long side only when aspect ≥ 1,
    // so landscape uses 36 / aspect).
    expect(verticalFovDeg(50, 1.5)).toBeCloseTo(26.99, 1);
    expect(verticalFovDeg(24, 1)).toBeCloseTo(73.74, 1);
  });

  it("uses the full gauge vertically for portrait frames", () => {
    expect(verticalFovDeg(36, 0.5)).toBeCloseTo(53.13, 1);
  });
});

describe("lensShiftNdc", () => {
  it("moves a point at the top edge of the frustum back to center", () => {
    const vfov = 60;
    const forward = 10;
    const up = forward * Math.tan((vfov / 2) * (Math.PI / 180)); // exactly on the top edge
    expect(lensShiftNdc(up, forward, vfov)).toBeCloseTo(1, 6);
    expect(lensShiftNdc(-up / 2, forward, vfov)).toBeCloseTo(-0.5, 6);
  });

  it("is zero for points behind the camera", () => {
    expect(lensShiftNdc(3, -1, 50)).toBe(0);
  });
});

describe("cameraSpecFromView", () => {
  it("reports a corrected eye-level shot as two-point", () => {
    expect(
      cameraSpecFromView({ heightM: 1.6, focalMm: 24, pitchDeg: 8, verticalsCorrected: true }),
    ).toEqual({ height: "eye", lens: "wide", verticals: "corrected", projection: "two-point" });
  });

  it("falls back to natural verticals when the camera is too steep to correct", () => {
    expect(canCorrectVerticals(-55)).toBe(false);
    expect(
      cameraSpecFromView({ heightM: 30, focalMm: 35, pitchDeg: -55, verticalsCorrected: true }),
    ).toEqual({ height: "drone", lens: "normal", verticals: "natural", projection: "three-point" });
  });

  it("calls a straight-down camera top-down regardless of height", () => {
    expect(
      cameraSpecFromView({ heightM: 40, focalMm: 50, pitchDeg: -89, verticalsCorrected: true }),
    ).toEqual({ height: "top", lens: "standard" });
  });

  it("never reports 'top' for a high camera that is not looking down", () => {
    const spec = cameraSpecFromView({
      heightM: 280,
      focalMm: 35,
      pitchDeg: -30,
      verticalsCorrected: false,
    });
    expect(spec.height).toBe("aerial");
  });
  it("keeps a steep view with visible facades oblique", () => {
    const spec = cameraSpecFromView({
      heightM: 150,
      focalMm: 35,
      pitchDeg: -80,
      verticalsCorrected: false,
    });
    expect(spec.height).toBe("aerial");
    expect(spec.projection).toBe("three-point");
  });
});

describe("model file selection", () => {
  it("prefers GLB, then glTF, then OBJ and ignores sidecar files", () => {
    const files = [{ name: "colormap.png" }, { name: "house.obj" }, { name: "house.GLB" }];
    expect(pickModelFile(files)?.format).toBe("glb");
    expect(pickModelFile([{ name: "a.bin" }, { name: "a.gltf" }])?.format).toBe("gltf");
    expect(pickModelFile([{ name: "a.mtl" }, { name: "a.png" }])).toBeNull();
  });

  it("resolves relative references by case-insensitive file name", () => {
    expect(resourceKey("Textures/ColorMap.png")).toBe("colormap.png");
    expect(resourceKey("..\\tex\\a%20b.JPG?v=2")).toBe("a b.jpg");
  });
});
