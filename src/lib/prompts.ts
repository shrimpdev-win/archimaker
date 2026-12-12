import { buildCameraBucketCatalog } from "@/lib/camera/extract";
import { cameraLayout } from "@/lib/camera/layout";
import {
  type CameraSpec,
  effectiveCamera,
  type GuideMode,
  type GuideSource,
  isCameraEmpty,
} from "@/lib/camera/spec";
import {
  ADHERENCE,
  BUILDING_TYPES,
  CAMERA_COMPOSITIONS,
  CONTROL_TYPES,
  findPreset,
  LIGHTINGS,
  STYLES,
  TRANSFORM_GROUPS,
  VIEWS,
} from "@/lib/presets";
import type { EditParams, EnhanceParams, GenerateParams } from "@/lib/schemas";

// Turns validated request params into the final instruction sent to the image
// model. Provider-specific wording (e.g. how a mask is communicated) lives in
// the providers; everything here is provider-neutral.

const RENDER_QUALITY =
  "Professional architectural visualization: accurate proportions, straight structural edges consistent with the requested projection, " +
  "physically plausible materials and lighting, crisp detail.";

const AVOID = "Avoid warped geometry, melted details, text, labels, watermarks and logos.";

type DesignFields = Pick<
  GenerateParams,
  "buildingType" | "view" | "style" | "lighting" | "camera" | "guide" | "guideSource"
>;

function usesPhotoGuide(f: { guide?: GuideMode; guideSource?: GuideSource }): boolean {
  return Boolean(
    f.guide && f.guide !== "off" && (f.guideSource === "photo" || f.guideSource === "photo-edges"),
  );
}

// Which faces appear on the left and right of the image for each corner view
// (verified geometrically; from behind, the order flips).
const SCREEN_ORDER: Record<string, string> = {
  "front-left": "left side, front",
  "front-right": "front, right side",
  "back-left": "rear, left side",
  "back-right": "right side, rear",
};

export function cameraLines(spec: CameraSpec | undefined, useGeneratedLayout = true): string[] {
  const s = effectiveCamera(spec);
  const layout = cameraLayout(s);
  // Compact joint constraints avoid repeating the longer, standalone preset copy.
  let projection = s.projection
    ? {
        "one-point": "one-point perspective, one vanishing point",
        "two-point": "two-point perspective, two horizon vanishing points",
        "three-point": "three-point perspective; verticals visibly converge (5–10° lean)",
        isometric:
          "isometric axonometric projection: camera 35.264° above horizontal; equal-axis scale, parallel edges, 30°/30° ground axes, upright verticals; no horizon or vanishing points",
        orthographic: "orthographic elevation, no perspective",
      }[s.projection]
    : undefined;
  if (s.projection === "orthographic" && s.height === "top") {
    projection = "orthographic roof/site plan, no perspective";
  } else if (s.projection === "two-point" && s.azimuth && Math.abs(layout.azimuthDeg % 90) < 0.01) {
    projection =
      "head-on two-point limit: one horizontal vanishing point at infinity; no corner rotation";
  }

  const azimuth = s.orbit
    ? `${Number(layout.azimuthDeg.toFixed(2))}° azimuth from front toward right (+), left (−)`
    : !s.azimuth
      ? undefined
      : s.height === "top"
        ? `${s.azimuth} plan orientation`
        : s.azimuth.includes("-")
          ? `${s.azimuth} 45° view, screen left→right: ${SCREEN_ORDER[s.azimuth]}${s.azimuth.startsWith("back") ? "; front faces away, hidden" : ""}`
          : `head-on ${s.azimuth === "back" ? "rear facade; front faces away, hidden" : `${s.azimuth} facade`}`;
  const height =
    s.orbit && s.height && s.height !== "top"
      ? `${Number(s.orbit.heightM.toFixed(2))} m camera height above ground`
      : s.height
        ? {
            worm: "ground-level (0.3 m) looking up; horizon at the building base",
            eye: "eye-level (1.6 m)",
            elevated: "second-floor height (6 m), visible upper surfaces",
            drone: "drone (30 m); upper surfaces/ground behind if visible",
            aerial: "aerial (150 m) looking steeply down; roofs/site dominant, small building",
            top: "top-down, vertically downward; roofs and ground only; vertical walls and their windows occluded",
          }[s.height]
        : undefined;
  const camParts = [
    height,
    azimuth,
    s.orbit && s.lens
      ? `${Number(s.orbit.focalMm.toFixed(2))} mm lens`
      : s.lens
        ? {
            "ultra-wide": "17 mm ultra-wide, strong depth",
            wide: "24 mm wide-angle lens",
            normal: "35 mm lens, natural perspective",
            standard: "50 mm lens, minimal distortion",
            tele: "85 mm telephoto, compressed depth",
          }[s.lens]
        : undefined,
    projection,
    s.verticals === "corrected"
      ? "parallel upright verticals"
      : s.verticals === "natural"
        ? "natural converging verticals"
        : undefined,
  ].filter((x): x is string => Boolean(x));

  const lines: string[] = [];
  if (camParts.length > 0) {
    lines.push(`Camera: ${camParts.join("; ")}.`);
  }
  if (s.azimuth && s.height !== "top") {
    lines.push(
      "Front = main facade (entrance, largest glazing); sides named from it; never mirror.",
    );
  }

  if (!useGeneratedLayout) return lines;
  const frameParts: string[] = [];
  const fill = Math.round(layout.fill * 100);
  if (s.distance === "detail") {
    frameParts.push("Framing: close-up detail; both building ends cut off by the frame.");
  } else if (s.distance || s.composition === "minimal") {
    frameParts.push(
      s.distance === "context"
        ? `Framing: small building amid site; its larger side ≈${fill}% of the frame.`
        : `Framing: whole building; its larger side ≈${fill}% of the frame.`,
    );
  }
  const center = `silhouette center at ${Math.round(layout.normX * 100)}% width, ${Math.round(layout.normY * 100)}% height`;
  if (s.composition === "thirds") {
    frameParts.push(
      `Composition: ${center}; ${layout.normX > 0.5 ? "right" : "left"} third, open space opposite; do not recenter.`,
    );
  } else if (s.composition === "center") {
    frameParts.push(
      `Composition: ${center}${s.distance === "detail" ? "; retain detail crop" : "; centered horizontally"}.`,
    );
  } else if (s.composition === "minimal") {
    frameParts.push(
      `Composition: ${center}; open background above${s.distance === "detail" ? "; detail crop wins over small scale" : ""}.`,
    );
  } else {
    const comp = findPreset(CAMERA_COMPOSITIONS, s.composition);
    if (comp) frameParts.push(`Composition: ${comp.prompt}.`);
  }
  if (frameParts.length > 0) {
    lines.push(frameParts.join(" "));
  }
  return lines;
}

function designLines(f: Partial<DesignFields>): string[] {
  const lines: string[] = [];
  const view = findPreset(VIEWS, f.view);
  const type = findPreset(BUILDING_TYPES, f.buildingType);
  const style = findPreset(STYLES, f.style);
  const lighting = findPreset(LIGHTINGS, f.lighting);
  if (view) lines.push(`View: ${view.prompt}.`);
  if (type) lines.push(`Building: ${type.prompt}.`);
  if (style) lines.push(`Style: ${style.prompt}.`);
  if (lighting) lines.push(`Lighting: ${lighting.prompt}.`);

  const cam = cameraLines(f.camera, !usesPhotoGuide(f));
  if (cam.length > 0) {
    lines.push(...cam);
    if (view) {
      lines.push("Camera overrides View.");
    }
  }
  return lines;
}

function guideRoleLines(
  guide: GuideMode | undefined,
  guideSource: GuideSource | undefined,
  referenceCount: number,
  camera?: CameraSpec,
): string[] {
  const mode = guide ?? "off";
  if (mode === "off") {
    if (referenceCount > 0) {
      return [
        "The attached images are style references only: match their materials, palette and " +
          "mood, but do not copy their geometry.",
      ];
    }
    return [];
  }

  const isPhotoRef = guideSource === "photo-edges" || guideSource === "photo";
  const base = isPhotoRef
    ? "Image 1 is a composition reference: transfer its viewing direction, camera height, " +
      "perspective convergence and framing to the building in the brief. Keep the subject's " +
      "relative scale, screen position and surrounding margins; do not zoom, recenter or " +
      "straighten converging verticals. Use only the brief for the new building's silhouette, " +
      "massing, floor count and details. Do not copy the reference architecture or add structures " +
      "to imitate its outline; ignore its materials, colors and style."
    : "Image 1 is a composition guide, not a design: match the gray box's position, scale, viewing " +
      "direction and projection. The plain ground and horizon describe the camera. Do not render the box or " +
      "diagram lines; use the brief for building geometry. " +
      (effectiveCamera(camera).distance === "detail"
        ? "Retain the cropped detail; both horizontal ends extend outside the image."
        : "Keep the complete requested building inside the guide silhouette's footprint on screen; do not zoom to fill the margins.");

  const mainLine = [
    base,
    guideSource === "photo-edges"
      ? "The strokes summarize local line directions only. Use their collective perspective and positioning; omit the strokes themselves."
      : "",
    mode === "strict" ? "Match them exactly." : "",
  ]
    .filter(Boolean)
    .join(" ");

  const lines = [mainLine];
  if (referenceCount > 0) {
    lines.push(
      "Images after the first are style references only: match their materials, palette and " +
        "mood, but do not copy their geometry.",
    );
  }
  return lines;
}

export function buildGeneratePrompt(p: GenerateParams, referenceCount: number): string {
  const mode = p.guide ?? "off";
  if (p.promptMode === "raw") {
    return [
      p.prompt,
      ...cameraLines(p.camera, !usesPhotoGuide(p)),
      ...guideRoleLines(mode, p.guideSource, referenceCount, p.camera),
    ].join("\n");
  }
  const lines = [
    "Create an architectural image.",
    `Design brief (may be in Korean): ${p.prompt}`,
    ...designLines(p),
    ...guideRoleLines(mode, p.guideSource, referenceCount, p.camera),
  ];
  lines.push(RENDER_QUALITY, AVOID);
  return lines.join("\n");
}

function editGuideLine(
  imageIndex: number,
  guide: GuideMode | undefined,
  guideSource: GuideSource | undefined,
  camera?: CameraSpec,
): string | null {
  if (!guide || guide === "off") return null;
  const roleLines = guideRoleLines(guide, guideSource, 0, camera);
  if (roleLines.length === 0) return null;
  return roleLines[0].replaceAll("Image 1", `Image ${imageIndex}`);
}

export function buildEditPrompt(p: EditParams, referenceCount: number): string {
  switch (p.mode) {
    case "inpaint": {
      const cam = cameraLines(p.camera, !usesPhotoGuide(p));
      const guideLine = editGuideLine(3, p.guide, p.guideSource, p.camera);
      return [
        `Edit instruction (may be in Korean): ${p.prompt}`,
        ...cam,
        ...(guideLine ? [guideLine] : []),
        "Blend the edit seamlessly: match the existing perspective, lighting, shadows, " +
          "materials and image grain of the surrounding area.",
      ].join("\n");
    }

    case "control": {
      const control = findPreset(CONTROL_TYPES, p.control);
      const adherence = findPreset(ADHERENCE, p.adherence);
      const useGuide = Boolean(p.guide && p.guide !== "off");
      const guideLine = editGuideLine(2, p.guide, p.guideSource, p.camera);
      const lines = [
        `The first image is ${control?.prompt ?? "a structural guide"}. Use it as the structural guide for a new architectural image.`,
        adherence?.prompt ?? "",
        "Do not reproduce the guide's look (no edge lines, no grayscale depth shading, no " +
          "sketch strokes unless asked) — produce a fully rendered image.",
        `Design brief (may be in Korean): ${p.prompt}`,
        ...designLines(p),
        ...(guideLine ? [guideLine] : []),
      ];
      if (useGuide) {
        if (referenceCount > 1) {
          lines.push(
            "Any images after the second are style references only: match their materials, " +
              "palette and mood, not their geometry.",
          );
        }
      } else if (referenceCount > 0) {
        lines.push(
          "Any images after the first are style references only: match their materials, " +
            "palette and mood, not their geometry.",
        );
      }
      lines.push(RENDER_QUALITY, AVOID);
      return lines.filter(Boolean).join("\n");
    }

    case "transform": {
      const changes = TRANSFORM_GROUPS.flatMap((g) => {
        const id = p.selections[g.id];
        const preset = id ? g.presets.find((x) => x.id === id) : undefined;
        if (!preset) return [];
        const cue =
          g.id === "camera" && id === "higher"
            ? "; show more visible roof and upper surfaces and the ground behind the building"
            : g.id === "camera" && id === "lower"
              ? "; lower the visible horizon and emphasize the ground-level facade and visible overhang undersides"
              : "";
        return [`- ${preset.prompt}${cue}`];
      });
      const cam = cameraLines(p.camera, !usesPhotoGuide(p));
      for (const line of cam) {
        changes.push(`- ${line}`);
      }
      if (p.prompt) changes.push(`- ${p.prompt}`);
      const guideLine = editGuideLine(2, p.guide, p.guideSource, p.camera);
      const hasCameraMove = Boolean(p.selections.camera) || cam.length > 0 || Boolean(guideLine);
      const keepLine = hasCameraMove
        ? "Preserve the building's design, proportions, materials, openings and site except for explicitly requested changes. " +
          "Apply only the listed changes and viewpoint movement; newly visible surfaces must remain consistent with the unchanged design. " +
          "Keep every visible corner and side face: openings stay on the face they belong to; never unfold the building into one plane. " +
          "Keep the count, order, relative height and proportions of known windows, doors and louvers on each visible facade unless explicitly edited. Allow newly occluded openings to disappear behind their corner; do not move them to the front."
        : "Keep the building's geometry, camera position, framing and composition unchanged " +
          "unless a change above explicitly requires otherwise.";
      return [
        "Edit this architectural image with the following changes:",
        ...changes,
        ...(guideLine ? [guideLine] : []),
        keepLine,
        AVOID,
      ].join("\n");
    }

    case "depth":
      return [
        "Estimate the 3D depth of this scene and output only its monocular depth map,",
        "with exactly the same framing and aspect ratio as the input.",
        "Grayscale only: nearest surfaces pure white, farthest surfaces black, smooth gradients.",
        "No textures, colors, outlines, text or labels.",
      ].join(" ");
  }
}

// True when a transform request has nothing to do — caught before spending a
// model call.
export function isEmptyTransform(p: EditParams): boolean {
  return (
    p.mode === "transform" &&
    !p.prompt &&
    Object.keys(p.selections).length === 0 &&
    isCameraEmpty(p.camera) &&
    !p.camera?.orbit &&
    (!p.guide || p.guide === "off")
  );
}

export const ENHANCE_SYSTEM = [
  "You are an expert architectural visualization prompt writer.",
  "Rewrite the user's design brief (often Korean) into one rich English prompt for an",
  "image generation model. Specify building program, massing, facade and materials,",
  "site context, camera/viewpoint, lighting and atmosphere, and rendering quality.",
  "Respect every explicit constraint in the brief; invent only plausible supporting detail.",
  "Output only the prompt text, 60-140 words, no preamble, no quotes, no markdown.",
].join(" ");

export function buildEnhanceInput(p: EnhanceParams): string {
  return [`Brief: ${p.prompt}`, ...designLines(p)].join("\n");
}

export function describeSystem(language: "ko" | "en"): string {
  const lang = language === "ko" ? "Korean" : "English";
  return [
    "You are a senior architect and architectural photographer analyzing an image.",
    "The image may be a photo, a render, a sketch, a physical model or a drawing such as a",
    "floor plan or section — identify which and analyze accordingly.",
    `Write every descriptive field in ${lang}, using precise architectural vocabulary.`,
    "Use an empty string or empty array when a field does not apply.",
    "promptEn must be English; promptKo must be Korean; both should be detailed enough to",
    "recreate the image with an image generation model.",
    "For cameraSpec, pick the closest bucket id for each axis or 'unknown':",
    buildCameraBucketCatalog(),
  ].join(" ");
}
