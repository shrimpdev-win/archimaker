import { z } from "zod";
import {
  AZIMUTH_DEG,
  type CameraSpec,
  DISTANCE_FILL,
  HEIGHT_M,
  LENS_MM,
  normalizeCamera,
} from "@/lib/camera/spec";
import {
  CAMERA_AZIMUTHS,
  CAMERA_COMPOSITIONS,
  CAMERA_DISTANCES,
  CAMERA_HEIGHTS,
  CAMERA_LENSES,
  CAMERA_PROJECTIONS,
  CAMERA_VERTICALS,
  PRESET_IDS,
  type Preset,
} from "@/lib/presets";

function withUnknown<T extends [string, ...string[]]>(ids: T): [string, ...string[]] {
  return [...ids, "unknown"];
}

// Every field is required (using "unknown" when uncertain) because OpenAI
// strict structured output rejects optional keys.
export const CameraBucketExtractSchema = z.object({
  projection: z
    .enum(withUnknown(PRESET_IDS.cameraProjection))
    .describe("Perspective/projection type, or 'unknown'"),
  height: z
    .enum(withUnknown(PRESET_IDS.cameraHeight))
    .describe("Camera elevation bucket, or 'unknown'"),
  azimuth: z
    .enum(withUnknown(PRESET_IDS.cameraAzimuth))
    .describe("Viewing direction relative to the main facade, or 'unknown'"),
  lens: z
    .enum(withUnknown(PRESET_IDS.cameraLens))
    .describe("Approximate full-frame equivalent lens bucket, or 'unknown'"),
  distance: z
    .enum(withUnknown(PRESET_IDS.cameraDistance))
    .describe("Subject framing distance, or 'unknown'"),
  composition: z
    .enum(withUnknown(PRESET_IDS.cameraComposition))
    .describe("Primary compositional device, or 'unknown'"),
  verticals: z
    .enum(withUnknown(PRESET_IDS.cameraVerticals))
    .describe("Whether vertical lines are perspective-corrected or converging, or 'unknown'"),
});
export type CameraBucketExtract = z.infer<typeof CameraBucketExtractSchema>;

const NearFace = z.enum(["front", "rear", "side", "none", "unknown"]);

// Plain observations the model reports; `reconcileExtract` derives azimuth,
// verticals and parallel projection from them. In the 2026-11-16 evaluation
// the model often read the face order correctly and still mapped it to the
// opposite azimuth, and left visibly parallel verticals 'unknown'.
export const CameraObservationSchema = z.object({
  nearCornerLeftFace: NearFace.describe(
    "Face seen on the screen-left of the building's nearest vertical corner: the main 'front' facade, the 'rear', a 'side', 'none' (head-on view or plan) or 'unknown'",
  ),
  nearCornerRightFace: NearFace.describe(
    "Face seen on the screen-right of the building's nearest vertical corner (same values); for a head-on view put the facing face here and 'none' on the left",
  ),
  verticalEdges: z
    .enum(["parallel", "converging", "none-visible", "unknown"])
    .describe(
      "Upright building edges: 'parallel' when they stay parallel on screen, 'converging' when they visibly lean toward a vanishing point",
    ),
  horizontalEdges: z
    .enum(["converging", "parallel", "unknown"])
    .describe(
      "Horizontal edges that recede in depth (not those parallel to a head-on facade): 'converging' toward vanishing points or 'parallel' over the whole building",
    ),
  farCornerHeight: z
    .enum(["shorter", "equal", "unknown"])
    .describe(
      "On one wall, the on-screen height of its far vertical corner compared with its near corner: 'shorter' (perspective depth) or 'equal' (parallel projection)",
    ),
  roofTopVisible: z
    .enum(["no", "sliver", "clearly", "unknown"])
    .describe(
      "How much of the top surface of the main roof is seen from above: 'no', a thin 'sliver', or 'clearly' (looking down onto the roof plane)",
    ),
});

export const CameraExtractSchema = CameraBucketExtractSchema.extend({
  ...CameraObservationSchema.shape,
  confidence: z
    .enum(["low", "medium", "high"])
    .describe("Overall confidence in the camera estimate"),
  note: z
    .string()
    .describe("Short note explaining the estimated camera viewpoint and any ambiguity"),
});
export type CameraExtractResult = z.infer<typeof CameraExtractSchema>;

function formatAxisCatalog(name: string, list: readonly Preset[]): string {
  const items = list.map((p) => `${p.id} (${p.prompt})`).join("; ");
  return `- ${name}: ${items}; or "unknown" if not applicable/unclear.`;
}

/**
 * Shares preset IDs and descriptions, while distinguishing the full projection
 * category used for analysis from the guide's supported elevation/plan examples.
 */
export function buildCameraBucketCatalog(): string {
  return [
    "Camera & composition buckets (choose the closest id for each axis, or 'unknown'):",
    formatAxisCatalog(
      "projection",
      CAMERA_PROJECTIONS.map((preset) =>
        preset.id === "orthographic"
          ? {
              ...preset,
              prompt:
                "parallel projection without depth-related convergence, including plan, elevation and oblique axonometric views",
            }
          : preset,
      ),
    ),
    formatAxisCatalog("height", CAMERA_HEIGHTS),
    formatAxisCatalog("azimuth (observer facing main facade)", CAMERA_AZIMUTHS),
    formatAxisCatalog("lens", CAMERA_LENSES),
    formatAxisCatalog("distance", CAMERA_DISTANCES),
    formatAxisCatalog("composition", CAMERA_COMPOSITIONS),
    formatAxisCatalog("verticals", CAMERA_VERTICALS),
  ].join("\n");
}

export function buildExtractCameraSystem(): string {
  return [
    "You are an architectural photographer and visualization expert.",
    "Analyze the input image and estimate its camera viewpoint, lens, perspective and composition",
    "by mapping supported visual evidence to the predefined buckets. Estimate each axis independently; use 'unknown' rather than guessing when evidence is insufficient.",
    "Follow these visual decision rules:",
    "1. Projection & Verticals:",
    "   - Trace parallel line families on the same rectilinear building mass and their vanishing points. Distinguish perspective convergence from sloped roofs, tapered walls, lens distortion or differently oriented structures.",
    "   - 'orthographic' covers parallel projection without depth-related convergence, including plans, elevations and oblique axonometric views. Within parallel projection, choose the more specific 'isometric' only when all three axes show equal foreshortening and the ground axes follow the approximately 30°/30° arrangement; other axonometric angles remain 'orthographic'. Background color or scenery does not determine projection.",
    "   - Establish parallel projection from visible line families and depth relationships, not merely an inability to locate vanishing points. A cropped or distant perspective view can look nearly parallel; use 'unknown' if the visible evidence cannot distinguish them.",
    "   - 'one-point': one receding line family converges while the frontal plane's horizontal and vertical families remain parallel. Horizontal window headers or a symmetric facade alone are insufficient evidence.",
    "   - 'two-point': two horizontal line families converge toward distinct vanishing points while building verticals remain parallel. 'three-point': the building verticals also converge toward a third vanishing point. If these distinctions are not visible, report 'unknown'.",
    "   - In perspective images, use verticals='corrected' for visibly parallel upright building verticals and 'natural' for observed vertical convergence; this describes the image, not proof of a particular editing workflow. This applies even when one- versus two-point cannot be decided (projection='unknown'): if receding lines converge, it is a perspective image, so report the verticals you see. Camera height alone does not determine vertical convergence: a high or low viewpoint can have corrected verticals. Upright parallel edges alone do not imply perspective correction in a parallel projection.",
    "   - If each horizontal edge family stays parallel across the whole building (no convergence even over its full length), it is a parallel projection, not two-point.",
    "2. Height:",
    "   - For perspective images, use the horizon or sightline relative to ground and floor levels, visible roof/underside surfaces, viewing angle and credible architectural scale. Choose 'worm', 'eye', 'elevated', 'drone' or 'aerial' only when these cues support the corresponding catalog bucket; the listed meter values are approximate, not measurable from an uncalibrated image.",
    "   - 'top' requires a straight-down view. Camera tilt, building size in the frame and landscape content do not establish camera altitude by themselves. If adjacent height buckets cannot be distinguished, use 'unknown'.",
    "   - Use the ground-floor scale to separate 'worm' and 'eye': a low camera whose horizon crosses the ground floor is 'eye' when the sightline is near human eye height. A clearly visible roof on a low building can also occur at second-floor height; roof visibility alone cannot distinguish elevated, drone or aerial.",
    "0. Observations first (these fields drive the final azimuth and verticals):",
    "   - nearCornerLeftFace / nearCornerRightFace: find the building's nearest vertical corner and name the face on each side of it on screen: 'front' (main facade), 'rear', or 'side'. Head-on: the facing face on the right, 'none' on the left. Do not convert to left/right sides yourself.",
    "   - verticalEdges: 'parallel' if upright building edges stay parallel on screen (true in most corrected or level shots), 'converging' only for a visible lean. horizontalEdges: look only at edges that recede in depth; 'parallel' only if they stay parallel across the whole building (axonometric).",
    "   - farCornerHeight: on a wall seen at an angle, compare the on-screen height of its far vertical corner with its near corner: 'shorter' in perspective, 'equal' in a parallel (axonometric) view.",
    "   - roofTopVisible: 'clearly' when you look down onto the roof plane, 'sliver' for a thin strip, 'no' when only fascias/soffits show.",
    "3. Azimuth (relative to the main facade):",
    "   - Identify the main facade (the face with the entrance or the largest living-area glazing) and which connected faces are visible. Then read the screen order of the two visible faces at the near corner: left side face | main facade = front-left; main facade | right side face = front-right; rear | left side = back-left; right side | rear = back-right. Loose objects (trees, furniture) do not identify the side.",
    "   - If the main facade or its left/right sides cannot be identified, use azimuth='unknown'. Materials, amenities, vegetation and site objects alone do not establish front versus rear or left versus right.",
    "4. Lens, Distance & Composition:",
    "   - Estimate lens only when field of view and depth relationships provide credible evidence. Focal length, camera distance, sensor size and cropping can produce similar appearances; a cropped detail does not establish a telephoto lens. Use lens='unknown' when these alternatives cannot be distinguished.",
    "   - Determine 'detail', 'full' or 'context' from how much of the building and surroundings fit within the image, independently of lens and height.",
    "   - Determine composition from the visible layout: centered/symmetric placement, off-center thirds, lines directing attention, foreground enclosure, or generous negative space. Use the closest catalog definition only when that compositional device is evident; no composition requires a particular height or lens.",
    buildCameraBucketCatalog(),
    "Final consistency check before returning JSON:",
    "- For both orthographic and isometric, set lens and verticals to 'unknown': parallel projection has no recoverable photographic focal length, and its parallel edges do not establish perspective correction.",
    "- On an orthographic roof/site plan, retain height='top' only when the view is clearly straight down: 'top' denotes viewing direction, not physical altitude. For oblique orthographic views and elevations, use height='unknown'; parallel projection does not establish camera altitude. For isometric, use height='unknown'. Explain viewing direction in note, and use azimuth='unknown' on an orthographic top-down plan.",
    "- Ground every non-unknown axis in visible evidence. Do not force one axis to fit an unsupported assumption about another.",
    "- Set confidence to reflect ambiguity and explain the decisive geometric evidence and uncertain axes in note. Do not substitute scene content for missing geometric evidence.",
  ].join("\n");
}

type Face = z.infer<typeof NearFace>;

// Screen order of the two faces at the near corner → azimuth. Verified
// geometrically (from behind, the order flips); see prompts.ts SCREEN_ORDER.
function azimuthFromFaces(left: Face, right: Face): string | undefined {
  const pair = `${left}|${right}`;
  const table: Record<string, string> = {
    "side|front": "front-left",
    "front|side": "front-right",
    "rear|side": "back-left",
    "side|rear": "back-right",
    "none|front": "front",
    "front|none": "front",
    "none|rear": "back",
    "rear|none": "back",
  };
  return table[pair];
}

/**
 * Applies the deterministic mappings from the reported observations. A
 * derived value replaces the model's own bucket; when the observations are
 * missing or contradictory the bucket is left as the model returned it.
 */
export function reconcileExtract(r: CameraExtractResult): CameraExtractResult {
  const out = { ...r };
  const faces = [r.nearCornerLeftFace, r.nearCornerRightFace];
  if (out.height !== "top" && !faces.includes("unknown")) {
    out.azimuth = azimuthFromFaces(r.nearCornerLeftFace, r.nearCornerRightFace) ?? "unknown";
  }
  // Only corner views: on a head-on facade the frontal horizontals are
  // parallel in any projection, so they prove nothing.
  const cornerView = !faces.includes("none") && !faces.includes("unknown");
  // A distant perspective can have nearly equal corner heights. Require
  // agreement across both cues before overriding the projection bucket.
  const parallel =
    r.verticalEdges === "parallel" &&
    r.horizontalEdges === "parallel" &&
    r.farCornerHeight === "equal";
  if (cornerView && parallel && ["two-point", "three-point"].includes(out.projection)) {
    out.projection = "orthographic";
  }
  // Roof visibility alone cannot establish altitude: a low building can be
  // viewed from the second floor. Keep the independently estimated height.
  const isParallelProjection = out.projection === "orthographic" || out.projection === "isometric";
  if (isParallelProjection) {
    // Same rule as the system prompt: no focal length or correction to recover.
    out.lens = "unknown";
    out.verticals = "unknown";
    if (out.projection === "orthographic" && out.height === "top") out.azimuth = "unknown";
    else out.height = "unknown";
  } else if (
    r.verticalEdges === "parallel" &&
    (r.horizontalEdges === "converging" ||
      r.farCornerHeight === "shorter" ||
      out.projection !== "unknown")
  ) {
    out.verticals = "corrected";
    if (out.projection === "three-point") out.projection = "two-point";
  } else if (r.verticalEdges === "converging") {
    out.verticals = "natural";
    if (r.horizontalEdges === "converging") out.projection = "three-point";
  }
  return out;
}

/**
 * Converts extracted bucket values into a normalized `CameraSpec`, stripping
 * `"unknown"` axes. When `base` is provided, `"unknown"` axes leave `base`
 * untouched instead of clearing it.
 */
export function extractedToCameraSpec(
  extracted:
    | (Partial<CameraBucketExtract> & { confidence?: "low" | "medium" | "high" })
    | undefined,
  base: CameraSpec = {},
): CameraSpec {
  if (!extracted || extracted.confidence === "low") return normalizeCamera(base);
  const next: CameraSpec = { ...base };
  const assign = <K extends keyof CameraBucketExtract>(key: K, val: string | undefined) => {
    if (val && val !== "unknown") {
      (next as Record<string, unknown>)[key] = val;
    }
  };
  assign("projection", extracted.projection);
  assign("height", extracted.height);
  assign("azimuth", extracted.azimuth);
  assign("lens", extracted.lens);
  assign("distance", extracted.distance);
  assign("composition", extracted.composition);
  assign("verticals", extracted.verticals);

  if (base.orbit) {
    const orbit = { ...base.orbit };
    // Preserve exact controls for both unobserved and already matching buckets.
    if (
      extracted.azimuth &&
      extracted.azimuth !== "unknown" &&
      next.azimuth &&
      next.azimuth !== base.azimuth
    )
      orbit.azimuthDeg = AZIMUTH_DEG[next.azimuth];
    if (
      extracted.height &&
      extracted.height !== "unknown" &&
      next.height &&
      next.height !== base.height
    )
      orbit.heightM = HEIGHT_M[next.height];
    if (extracted.lens && extracted.lens !== "unknown" && next.lens && next.lens !== base.lens)
      orbit.focalMm = LENS_MM[next.lens];
    if (
      extracted.distance &&
      extracted.distance !== "unknown" &&
      next.distance &&
      next.distance !== base.distance
    )
      orbit.fill = DISTANCE_FILL[next.distance];
    next.orbit = orbit;
  }
  return normalizeCamera(next);
}
