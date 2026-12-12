import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  buildCameraBucketCatalog,
  buildExtractCameraSystem,
  CameraExtractSchema,
  extractedToCameraSpec,
  reconcileExtract,
} from "@/lib/camera/extract";
import {
  CAMERA_AZIMUTHS,
  CAMERA_COMPOSITIONS,
  CAMERA_DISTANCES,
  CAMERA_HEIGHTS,
  CAMERA_LENSES,
  CAMERA_PROJECTIONS,
  CAMERA_VERTICALS,
} from "@/lib/presets";

describe("camera extraction (Phase 4)", () => {
  it("strips 'unknown' fields and preserves existing axes on base spec", () => {
    const base = { lens: "normal" as const, composition: "thirds" as const };
    const spec = extractedToCameraSpec(
      {
        projection: "two-point",
        height: "eye",
        azimuth: "front-left",
        lens: "unknown",
        distance: "full",
        composition: "unknown",
        verticals: "corrected",
      },
      base,
    );
    expect(spec).toEqual({
      projection: "two-point",
      height: "eye",
      azimuth: "front-left",
      lens: "normal",
      distance: "full",
      composition: "thirds",
      verticals: "corrected",
    });
  });

  it("normalizes conflicting extracted buckets", () => {
    const spec = extractedToCameraSpec({
      projection: "isometric",
      height: "eye",
      azimuth: "front",
      lens: "tele",
      distance: "full",
      composition: "center",
      verticals: "corrected",
    });
    expect(spec).toEqual({
      projection: "isometric",
      distance: "full",
      composition: "center",
    });
  });

  it("generates system prompt containing every preset id from presets.ts", () => {
    const sys = buildExtractCameraSystem();
    const catalog = buildCameraBucketCatalog();
    expect(sys).toContain(catalog);

    const allPresets = [
      ...CAMERA_PROJECTIONS,
      ...CAMERA_HEIGHTS,
      ...CAMERA_AZIMUTHS,
      ...CAMERA_LENSES,
      ...CAMERA_DISTANCES,
      ...CAMERA_COMPOSITIONS,
      ...CAMERA_VERTICALS,
    ];
    for (const p of allPresets) {
      expect(sys).toContain(`${p.id} (`);
      if (p.id !== "orthographic") expect(sys).toContain(`${p.id} (${p.prompt})`);
    }
  });

  it("requires geometric evidence instead of scene-specific projection shortcuts", () => {
    const rules = buildExtractCameraSystem().replace(buildCameraBucketCatalog(), "");
    expect(rules).toContain("parallel line families");
    expect(rules).toContain("vanishing points");
    expect(rules).toContain("Background color or scenery does not determine projection");
    expect(rules).toContain("Camera height alone does not determine vertical convergence");
    expect(rules).not.toMatch(/parked car|garage\/carport|pine trees|swimming pool|sea\/island/i);
    expect(rules).not.toMatch(/projection MUST|azimuth MUST|verticals MUST/);
  });

  it("classifies oblique parallel views without requiring isometric axes or a flat elevation", () => {
    const system = buildExtractCameraSystem();
    expect(system).toContain("oblique axonometric views");
    expect(system).toContain("equal foreshortening");
    expect(system).toContain("approximately 30°/30°");
    expect(system).not.toContain("'orthographic': a flat plan/elevation");
    expect(system).not.toContain("orthographic projection like an elevation drawing");
  });

  it("keeps physical camera parameters unknown for parallel projection", () => {
    const rules = buildExtractCameraSystem().replace(buildCameraBucketCatalog(), "");
    expect(rules).toContain(
      "For both orthographic and isometric, set lens and verticals to 'unknown'",
    );
    expect(rules).toContain("For oblique orthographic views and elevations, use height='unknown'");
    expect(rules).toContain("For isometric, use height='unknown'");
    expect(rules).toContain("retain height='top' only when the view is clearly straight down");
    expect(rules).toContain("In perspective images, use verticals='corrected'");
    expect(rules).toContain("Upright parallel edges alone do not imply perspective correction");
  });

  it("maps the on-screen face order to azimuth and keeps observable verticals", () => {
    const rules = buildExtractCameraSystem().replace(buildCameraBucketCatalog(), "");
    expect(rules).toContain("left side face | main facade = front-left");
    expect(rules).toContain("main facade | right side face = front-right");
    expect(rules).toContain("rear | left side = back-left");
    expect(rules).toContain("right side | rear = back-right");
    expect(rules).toContain("even when one- versus two-point cannot be decided");
    expect(rules).toContain("it is a parallel projection, not two-point");
    expect(rules).toContain("a low camera whose horizon crosses the ground floor is 'eye'");
  });

  it.each(["top", "unknown"] as const)(
    "preserves orthographic direction height=%s through normalization",
    (height) => {
      const extracted = CameraExtractSchema.parse({
        nearCornerLeftFace: "unknown",
        nearCornerRightFace: "unknown",
        verticalEdges: "unknown",
        horizontalEdges: "unknown",
        farCornerHeight: "unknown",
        roofTopVisible: "unknown",
        projection: "orthographic",
        height,
        azimuth: "unknown",
        lens: "unknown",
        distance: "full",
        composition: "center",
        verticals: "unknown",
        confidence: "high",
        note:
          height === "top"
            ? "Straight-down roof plan."
            : "Oblique parallel view; physical altitude is not recoverable.",
      });
      expect(extractedToCameraSpec(extracted)).toEqual({
        projection: "orthographic",
        ...(height === "top" ? { height: "top" } : {}),
        distance: "full",
        composition: "center",
      });
    },
  );

  it("keeps uncertain orientation and focal length separate from framing", () => {
    const rules = buildExtractCameraSystem().replace(buildCameraBucketCatalog(), "");
    expect(rules).toContain("If the main facade or its left/right sides cannot be identified");
    expect(rules).toContain("a cropped detail does not establish a telephoto lens");
    expect(rules).toContain("Estimate each axis independently");
    expect(rules).toContain("use 'unknown' rather than guessing");
  });

  it("accepts uncertain lens and azimuth without inventing them in the camera spec", () => {
    const extracted = CameraExtractSchema.parse({
      nearCornerLeftFace: "unknown",
      nearCornerRightFace: "unknown",
      verticalEdges: "unknown",
      horizontalEdges: "unknown",
      farCornerHeight: "unknown",
      roofTopVisible: "unknown",
      projection: "two-point",
      height: "drone",
      azimuth: "unknown",
      lens: "unknown",
      distance: "full",
      composition: "center",
      verticals: "corrected",
      confidence: "medium",
      note: "Verticals are parallel, but the main facade and focal length are ambiguous.",
    });
    expect(extractedToCameraSpec(extracted)).toEqual({
      projection: "two-point",
      height: "drone",
      distance: "full",
      composition: "center",
      verticals: "corrected",
    });
  });

  it("produces an OpenAI strict-mode compatible JSON schema", () => {
    const schema = z.toJSONSchema(CameraExtractSchema, { io: "output" }) as {
      properties: Record<string, unknown>;
      required: string[];
      additionalProperties: unknown;
    };
    expect(schema.additionalProperties).toBe(false);
    expect([...schema.required].sort()).toEqual(Object.keys(schema.properties).sort());
  });
});

describe("reconcileExtract", () => {
  const base = {
    projection: "two-point",
    height: "eye",
    azimuth: "front-right",
    lens: "wide",
    distance: "full",
    composition: "thirds",
    verticals: "unknown",
    nearCornerLeftFace: "side",
    nearCornerRightFace: "front",
    verticalEdges: "parallel",
    horizontalEdges: "converging",
    farCornerHeight: "shorter",
    roofTopVisible: "no",
    confidence: "medium",
    note: "",
  } as const;

  it.each([
    ["side", "front", "front-left"],
    ["front", "side", "front-right"],
    ["rear", "side", "back-left"],
    ["side", "rear", "back-right"],
    ["none", "front", "front"],
    ["none", "rear", "back"],
    ["side", "side", "unknown"],
    ["none", "side", "unknown"],
  ] as const)("maps %s | %s to %s", (left, right, azimuth) => {
    const r = reconcileExtract({ ...base, nearCornerLeftFace: left, nearCornerRightFace: right });
    expect(r.azimuth).toBe(azimuth);
  });

  it("keeps the model's azimuth when a face is unknown, and on plans", () => {
    expect(reconcileExtract({ ...base, nearCornerLeftFace: "unknown" }).azimuth).toBe(
      "front-right",
    );
    expect(
      reconcileExtract({ ...base, height: "top", azimuth: "unknown", projection: "orthographic" })
        .azimuth,
    ).toBe("unknown");
  });

  it("reports observable verticals in perspective views", () => {
    expect(reconcileExtract({ ...base, projection: "unknown" }).verticals).toBe("corrected");
    expect(reconcileExtract({ ...base, verticalEdges: "converging" }).verticals).toBe("natural");
  });

  it("does not infer altitude from roof visibility or projection from head-on lines", () => {
    const headOn = reconcileExtract({
      ...base,
      projection: "one-point",
      nearCornerLeftFace: "none",
      horizontalEdges: "parallel",
    });
    expect(headOn.projection).toBe("one-point");
    expect(headOn.verticals).toBe("corrected");
    expect(
      reconcileExtract({ ...base, height: "elevated", roofTopVisible: "clearly" }).height,
    ).toBe("elevated");
    expect(reconcileExtract({ ...base, height: "elevated", roofTopVisible: "sliver" }).height).toBe(
      "elevated",
    );
  });

  it("requires converging-line evidence to agree before changing projection", () => {
    expect(reconcileExtract({ ...base, farCornerHeight: "equal" }).projection).toBe("two-point");
    expect(reconcileExtract({ ...base, farCornerHeight: "shorter" }).projection).toBe("two-point");
    expect(
      reconcileExtract({ ...base, horizontalEdges: "parallel", farCornerHeight: "unknown" })
        .projection,
    ).toBe("two-point");
  });

  it("strips invented plan azimuth and physical isometric height", () => {
    expect(reconcileExtract({ ...base, projection: "orthographic", height: "top" }).azimuth).toBe(
      "unknown",
    );
    expect(reconcileExtract({ ...base, projection: "isometric", height: "top" }).height).toBe(
      "unknown",
    );
  });

  it("keeps continuous controls for uncertain axes when applying a photo", () => {
    const orbit = { azimuthDeg: 27, heightM: 4.3, focalMm: 43, fill: 0.74 };
    expect(extractedToCameraSpec({ height: "unknown", confidence: "high" }, { orbit })).toEqual({
      orbit,
    });
    expect(extractedToCameraSpec({ composition: "minimal" }, { orbit })).toEqual({
      orbit,
      composition: "minimal",
    });
    expect(extractedToCameraSpec({ azimuth: "back" }, { orbit }).orbit).toEqual({
      ...orbit,
      azimuthDeg: 180,
    });
  });

  it("turns all-parallel edges into a parallel projection without photographic axes", () => {
    const r = reconcileExtract({
      ...base,
      horizontalEdges: "parallel",
      farCornerHeight: "equal",
      height: "drone",
    });
    expect(r.projection).toBe("orthographic");
    expect(r.lens).toBe("unknown");
    expect(r.verticals).toBe("unknown");
    expect(r.height).toBe("unknown");
  });

  it("preserves all existing settings when extraction confidence is low", () => {
    const existing = {
      azimuth: "back-left" as const,
      orbit: { azimuthDeg: -135, heightM: 30, fill: 0.33, focalMm: 35 },
    };
    expect(extractedToCameraSpec({ ...base, confidence: "low" }, existing)).toEqual(existing);
    expect(extractedToCameraSpec({ ...base, confidence: "low" })).toEqual({});
  });
});
