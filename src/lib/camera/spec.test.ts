import { describe, expect, it } from "vitest";
import {
  applyViewCameraDefaults,
  type CameraSpec,
  decodeCamera,
  encodeCamera,
  isCameraOptionDisabled,
  normalizeCamera,
  quantize,
  setCameraAxis,
  summarizeCamera,
  updateCameraOrbit,
} from "@/lib/camera/spec";

describe("normalizeCamera conflict rules", () => {
  it("isometric drops height, lens, verticals and allows only diagonal azimuths", () => {
    expect(
      normalizeCamera({
        projection: "isometric",
        height: "eye",
        lens: "tele",
        verticals: "corrected",
        azimuth: "front",
        distance: "full",
      }),
    ).toEqual({
      projection: "isometric",
      distance: "full",
    });

    expect(
      normalizeCamera({
        projection: "isometric",
        azimuth: "front-left",
      }),
    ).toEqual({
      projection: "isometric",
      azimuth: "front-left",
    });
  });

  it("orthographic drops lens and verticals, keeps only top height, and allows only cardinal azimuths", () => {
    expect(
      normalizeCamera({
        projection: "orthographic",
        height: "eye",
        lens: "wide",
        verticals: "corrected",
        azimuth: "front-right",
      }),
    ).toEqual({
      projection: "orthographic",
    });

    expect(
      normalizeCamera({
        projection: "orthographic",
        height: "top",
        azimuth: "front",
      }),
    ).toEqual({
      projection: "orthographic",
      height: "top",
      azimuth: "front",
    });
  });

  it("one-point allows only cardinal azimuths", () => {
    expect(
      normalizeCamera({
        projection: "one-point",
        azimuth: "back-left",
      }),
    ).toEqual({
      projection: "one-point",
    });

    expect(
      normalizeCamera({
        projection: "one-point",
        azimuth: "right",
      }),
    ).toEqual({
      projection: "one-point",
      azimuth: "right",
    });
  });

  it("resolves contradictory verticals according to the last explicit control", () => {
    expect(normalizeCamera({ projection: "two-point", verticals: "natural" })).toEqual({
      projection: "two-point",
      verticals: "corrected",
    });
    expect(setCameraAxis({ projection: "two-point" }, "verticals", "natural")).toEqual({
      projection: "three-point",
    });
    expect(setCameraAxis({ verticals: "natural" }, "projection", "two-point")).toEqual({
      projection: "two-point",
      verticals: "corrected",
    });
  });

  it("three-point removes verticals", () => {
    expect(
      normalizeCamera({
        projection: "three-point",
        verticals: "corrected",
        height: "worm",
      }),
    ).toEqual({
      projection: "three-point",
      height: "worm",
    });
  });

  it("top height removes verticals and 1/2/3-point projections", () => {
    expect(
      normalizeCamera({
        height: "top",
        projection: "two-point",
        verticals: "corrected",
      }),
    ).toEqual({
      height: "top",
    });
  });

  it("disables conflicting chips in the UI via isCameraOptionDisabled", () => {
    const iso: CameraSpec = { projection: "isometric" };
    expect(isCameraOptionDisabled(iso, "lens", "tele")).toBe(true);
    expect(isCameraOptionDisabled(iso, "azimuth", "front")).toBe(true);
    expect(isCameraOptionDisabled(iso, "azimuth", "front-left")).toBe(false);

    const top: CameraSpec = { height: "top" };
    expect(isCameraOptionDisabled(top, "projection", "two-point")).toBe(true);
    expect(isCameraOptionDisabled(top, "projection", "orthographic")).toBe(false);
    expect(isCameraOptionDisabled(top, "verticals", "corrected")).toBe(true);
  });
});

describe("view defaults & summary", () => {
  it("merges only defined axes from VIEW_CAMERA_DEFAULTS and preserves others", () => {
    const initial: CameraSpec = { lens: "normal", composition: "thirds" };
    const afterAerial = applyViewCameraDefaults(initial, "aerial");
    expect(afterAerial).toEqual({
      height: "aerial",
      azimuth: "front-left",
      distance: "context",
      lens: "normal",
      composition: "thirds",
    });

    // sketch has no camera defaults — keeps current spec untouched
    expect(applyViewCameraDefaults(afterAerial, "sketch")).toEqual(afterAerial);
  });

  it("formats Korean summary string", () => {
    expect(
      summarizeCamera({
        height: "eye",
        azimuth: "front-left",
        lens: "normal",
        composition: "thirds",
        verticals: "corrected",
      }),
    ).toBe("아이레벨 · 정면 좌 45° · 35mm · 삼분할 · 수직 보정");
  });
});

describe("orbit quantization & sync (Phase 3)", () => {
  it("quantizes continuous orbit values to closest buckets", () => {
    expect(
      quantize({
        azimuthDeg: -38,
        heightM: 1.8,
        focalMm: 26,
        fill: 0.58,
      }),
    ).toEqual({
      azimuth: "front-left",
      height: "eye",
      lens: "wide",
      distance: "full",
    });

    expect(
      quantize({
        azimuthDeg: 179,
        heightM: 140,
        focalMm: 80,
        fill: 0.3,
      }),
    ).toEqual({
      azimuth: "back",
      height: "aerial",
      lens: "tele",
      distance: "context",
    });
  });

  it("snaps orbit axis when a discrete chip is clicked", () => {
    const withOrbit = updateCameraOrbit(
      {},
      { azimuthDeg: 38, heightM: 12, focalMm: 28, fill: 0.6 },
    );
    expect(summarizeCamera(withOrbit)).toContain("방위 38° · 높이 12 m · 28 mm");

    const snapped = setCameraAxis(withOrbit, "azimuth", "front-left");
    expect(snapped.azimuth).toBe("front-left");
    expect(snapped.orbit?.azimuthDeg).toBe(-45);
  });
});

describe("encodeCamera / decodeCamera (Phase 4)", () => {
  it("round-trips a full camera spec with the PRD token format", () => {
    const spec: CameraSpec = {
      projection: "two-point",
      height: "eye",
      azimuth: "front-left",
      lens: "normal",
      distance: "full",
      composition: "thirds",
      verticals: "corrected",
    };
    const encoded = encodeCamera(spec);
    expect(encoded).toBe("p2.he.af-l.l35.dfull.cth.vc");
    expect(decodeCamera(encoded)).toEqual(spec);
  });

  it("rejects corrupted or duplicate tokens", () => {
    expect(decodeCamera("")).toBeUndefined();
    expect(decodeCamera("p2.unknown.he")).toBeUndefined();
    expect(decodeCamera("p1.p2")).toBeUndefined();
  });

  it("round-trips continuous orbit through URLs and rejects invalid suffixes", () => {
    const orbit = { azimuthDeg: 27.25, heightM: 4.3, focalMm: 42.5, fill: 0.71 };
    const camera = { orbit, composition: "center" as const };
    expect(decodeCamera(encodeCamera(camera))).toEqual(camera);
    expect(decodeCamera(encodeCamera({ orbit }))).toEqual({ orbit });
    for (const encoded of ["p2~1,2,,4", "~1000,1,14,0.2", "~~", "~0,2,30,NaN"])
      expect(decodeCamera(encoded)).toBeUndefined();
  });

  it("rejects inherited object keys instead of treating them as camera codes", () => {
    // `?camera=` is user-controlled URL text; prototype names must not
    // resolve to Object.prototype members.
    for (const token of ["constructor", "toString", "__proto__", "hasOwnProperty", "p2.valueOf"]) {
      expect(decodeCamera(token)).toBeUndefined();
    }
  });

  it("auto-resolves conflicts in setCameraAxis in favor of the newly clicked axis", () => {
    const iso: CameraSpec = { projection: "isometric", azimuth: "front-left" };
    expect(setCameraAxis(iso, "lens", "wide")).toEqual({
      projection: "two-point",
      azimuth: "front-left",
      lens: "wide",
    });
    expect(setCameraAxis(iso, "azimuth", "front")).toEqual({
      projection: "two-point",
      azimuth: "front",
    });

    const onePoint: CameraSpec = { projection: "one-point", azimuth: "front" };
    expect(setCameraAxis(onePoint, "azimuth", "front-right")).toEqual({
      projection: "two-point",
      azimuth: "front-right",
    });
  });
});
