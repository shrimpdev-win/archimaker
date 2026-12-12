import { translate } from "@/lib/i18n";
import {
  ASPECT_RATIOS,
  type AspectRatio,
  CAMERA_AZIMUTHS,
  CAMERA_COMPOSITIONS,
  CAMERA_DISTANCES,
  CAMERA_HEIGHTS,
  CAMERA_LENSES,
  CAMERA_PROJECTIONS,
  CAMERA_VERTICALS,
  findPreset,
} from "@/lib/presets";

export type CameraProjection = (typeof CAMERA_PROJECTIONS)[number]["id"];
export type CameraHeight = (typeof CAMERA_HEIGHTS)[number]["id"];
export type CameraAzimuth = (typeof CAMERA_AZIMUTHS)[number]["id"];
export type CameraLens = (typeof CAMERA_LENSES)[number]["id"];
export type CameraDistance = (typeof CAMERA_DISTANCES)[number]["id"];
export type CameraComposition = (typeof CAMERA_COMPOSITIONS)[number]["id"];
export type CameraVerticals = (typeof CAMERA_VERTICALS)[number]["id"];

export type OrbitValues = {
  azimuthDeg: number; // -180..180
  heightM: number; // 0.3..300 (log scale)
  focalMm: number; // 14..135
  fill: number; // 0.15..1.5 (frame occupancy)
};

export type CameraSpec = {
  projection?: CameraProjection;
  height?: CameraHeight;
  azimuth?: CameraAzimuth;
  lens?: CameraLens;
  distance?: CameraDistance;
  composition?: CameraComposition;
  verticals?: CameraVerticals;
  orbit?: OrbitValues;
};

export type CameraAxis =
  | "projection"
  | "height"
  | "azimuth"
  | "lens"
  | "distance"
  | "composition"
  | "verticals";

export type GuideMode = "off" | "balanced" | "strict";
export type GuideSource = "generated" | "photo-edges" | "photo";

export const VIEW_CAMERA_DEFAULTS: Record<string, Partial<CameraSpec>> = {
  exterior: {
    projection: "two-point",
    height: "eye",
    azimuth: "front-left",
    verticals: "corrected",
  },
  aerial: {
    height: "aerial",
    azimuth: "front-left",
    distance: "context",
  },
  interior: {
    height: "eye",
    lens: "wide",
    verticals: "corrected",
  },
  elevation: {
    projection: "orthographic",
    azimuth: "front",
  },
  section: {
    projection: "one-point",
    height: "eye",
  },
  isometric: {
    projection: "isometric",
    azimuth: "front-left",
  },
  sketch: {},
  model: {},
};

const DIAGONAL_AZIMUTHS = new Set<CameraAzimuth>([
  "front-right",
  "back-right",
  "back-left",
  "front-left",
]);

const CARDINAL_AZIMUTHS = new Set<CameraAzimuth>(["front", "right", "back", "left"]);

const PERSPECTIVE_PROJECTIONS = new Set<CameraProjection>([
  "one-point",
  "two-point",
  "three-point",
]);

export const AZIMUTH_DEG: Record<CameraAzimuth, number> = {
  front: 0,
  "front-right": 45,
  right: 90,
  "back-right": 135,
  back: 180,
  "back-left": -135,
  left: -90,
  "front-left": -45,
};

export const HEIGHT_M: Record<CameraHeight, number> = {
  worm: 0.3,
  eye: 1.6,
  elevated: 6,
  drone: 30,
  aerial: 150,
  top: 300,
};

export const LENS_MM: Record<CameraLens, number> = {
  "ultra-wide": 17,
  wide: 24,
  normal: 35,
  standard: 50,
  tele: 85,
};

export const DISTANCE_FILL: Record<CameraDistance, number> = {
  context: 0.33,
  full: 0.6,
  detail: 1.4,
};

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function wrapDeg180(deg: number): number {
  const wrapped = ((((deg + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 ? 180 : wrapped;
}

export function normalizeOrbit(orbit: OrbitValues): OrbitValues {
  return {
    azimuthDeg: wrapDeg180(Number.isFinite(orbit.azimuthDeg) ? orbit.azimuthDeg : 0),
    heightM: clamp(Number.isFinite(orbit.heightM) ? orbit.heightM : 1.6, 0.3, 300),
    focalMm: clamp(Number.isFinite(orbit.focalMm) ? orbit.focalMm : 35, 14, 135),
    fill: clamp(Number.isFinite(orbit.fill) ? orbit.fill : 0.6, 0.15, 1.5),
  };
}

/**
 * Pure conflict resolution function shared by the UI and prompt/guide builders.
 */
export function normalizeCamera(spec: CameraSpec | undefined): CameraSpec {
  if (!spec) return {};
  const out: CameraSpec = {};
  if (spec.projection) out.projection = spec.projection;
  if (spec.height) out.height = spec.height;
  if (spec.azimuth) out.azimuth = spec.azimuth;
  if (spec.lens) out.lens = spec.lens;
  if (spec.distance) out.distance = spec.distance;
  if (spec.composition) out.composition = spec.composition;
  if (spec.verticals) out.verticals = spec.verticals;
  if (spec.orbit) out.orbit = normalizeOrbit(spec.orbit);

  if (out.projection === "isometric") {
    delete out.height;
    delete out.lens;
    delete out.verticals;
    if (out.azimuth && !DIAGONAL_AZIMUTHS.has(out.azimuth)) {
      delete out.azimuth;
    }
  }

  if (out.projection === "orthographic") {
    delete out.lens;
    delete out.verticals;
    if (out.height && out.height !== "top") {
      delete out.height;
    }
    if (out.azimuth && !CARDINAL_AZIMUTHS.has(out.azimuth)) {
      delete out.azimuth;
    }
  }

  if (out.height === "top") {
    delete out.verticals;
    if (out.projection && PERSPECTIVE_PROJECTIONS.has(out.projection)) {
      delete out.projection;
    }
  }

  if (out.projection === "one-point") {
    if (out.azimuth && !CARDINAL_AZIMUTHS.has(out.azimuth)) {
      delete out.azimuth;
    }
  }

  if (out.projection === "three-point") {
    delete out.verticals;
  } else if (
    (out.projection === "one-point" || out.projection === "two-point") &&
    out.verticals === "natural"
  ) {
    out.verticals = "corrected";
  }

  return out;
}

export function isCameraOptionDisabled(
  spec: CameraSpec,
  axis: CameraAxis,
  optionId: string,
): boolean {
  const norm = normalizeCamera(spec);
  const candidate = normalizeCamera({ ...norm, [axis]: optionId as never });
  return candidate[axis] !== optionId;
}

export function isCameraEmpty(spec: CameraSpec | undefined): boolean {
  const norm = normalizeCamera(spec);
  return !(
    norm.projection ||
    norm.height ||
    norm.azimuth ||
    norm.lens ||
    norm.distance ||
    norm.composition ||
    norm.verticals ||
    norm.orbit
  );
}

/** Bucket labels for continuous values, subject to the chosen projection. */
export function effectiveCamera(spec: CameraSpec | undefined): CameraSpec {
  if (!spec?.orbit) return normalizeCamera(spec);
  return normalizeCamera({ ...quantize(spec.orbit), ...spec });
}

export function applyViewCameraDefaults(
  current: CameraSpec,
  viewId: string | undefined,
): CameraSpec {
  if (!viewId) return current;
  const defaults = VIEW_CAMERA_DEFAULTS[viewId];
  if (!defaults || Object.keys(defaults).length === 0) return current;

  const merged: CameraSpec = { ...current, ...defaults };
  if (merged.orbit) {
    const nextOrbit = { ...merged.orbit };
    if (defaults.azimuth) nextOrbit.azimuthDeg = AZIMUTH_DEG[defaults.azimuth];
    if (defaults.height) nextOrbit.heightM = HEIGHT_M[defaults.height];
    if (defaults.lens) nextOrbit.focalMm = LENS_MM[defaults.lens];
    if (defaults.distance) nextOrbit.fill = DISTANCE_FILL[defaults.distance];
    merged.orbit = nextOrbit;
  }
  return normalizeCamera(merged);
}

export function quantize(orbit: OrbitValues): {
  azimuth: CameraAzimuth;
  height: CameraHeight;
  lens: CameraLens;
  distance: CameraDistance;
} {
  const norm = normalizeOrbit(orbit);

  // Azimuth: closest 45° bucket
  let bestAzimuth: CameraAzimuth = "front";
  let bestAzimuthDiff = Number.POSITIVE_INFINITY;
  for (const [id, rep] of Object.entries(AZIMUTH_DEG) as [CameraAzimuth, number][]) {
    const diff = Math.abs(wrapDeg180(norm.azimuthDeg - rep));
    if (diff < bestAzimuthDiff) {
      bestAzimuthDiff = diff;
      bestAzimuth = id;
    }
  }

  // Height: closest in log space
  const logH = Math.log(norm.heightM);
  let bestHeight: CameraHeight = "eye";
  let bestHeightDiff = Number.POSITIVE_INFINITY;
  for (const [id, rep] of Object.entries(HEIGHT_M) as [CameraHeight, number][]) {
    const diff = Math.abs(logH - Math.log(rep));
    if (diff < bestHeightDiff) {
      bestHeightDiff = diff;
      bestHeight = id;
    }
  }

  // Lens: closest focal length
  let bestLens: CameraLens = "normal";
  let bestLensDiff = Number.POSITIVE_INFINITY;
  for (const [id, rep] of Object.entries(LENS_MM) as [CameraLens, number][]) {
    const diff = Math.abs(norm.focalMm - rep);
    if (diff < bestLensDiff) {
      bestLensDiff = diff;
      bestLens = id;
    }
  }

  // Distance: closest fill ratio
  let bestDistance: CameraDistance = "full";
  let bestDistDiff = Number.POSITIVE_INFINITY;
  for (const [id, rep] of Object.entries(DISTANCE_FILL) as [CameraDistance, number][]) {
    const diff = Math.abs(norm.fill - rep);
    if (diff < bestDistDiff) {
      bestDistDiff = diff;
      bestDistance = id;
    }
  }

  return {
    azimuth: bestAzimuth,
    height: bestHeight,
    lens: bestLens,
    distance: bestDistance,
  };
}

export function orbitFromSpec(spec: CameraSpec | undefined): OrbitValues {
  const norm = normalizeCamera(spec);
  if (norm.orbit) return normalizeOrbit(norm.orbit);
  return {
    azimuthDeg: norm.azimuth ? AZIMUTH_DEG[norm.azimuth] : 0,
    heightM: norm.height ? HEIGHT_M[norm.height] : 1.6,
    focalMm: norm.lens ? LENS_MM[norm.lens] : 35,
    fill: norm.distance ? DISTANCE_FILL[norm.distance] : 0.6,
  };
}

export function setCameraAxis<K extends CameraAxis>(
  spec: CameraSpec,
  axis: K,
  value: CameraSpec[K],
): CameraSpec {
  const next: CameraSpec = { ...spec, [axis]: value };
  if (!value) {
    delete next[axis];
    return normalizeCamera(next);
  }

  // Resolve conflicts in favor of the axis the user just clicked so no chip
  // is ever stuck or ignored.
  if (axis === "azimuth") {
    const az = value as CameraAzimuth;
    if (
      DIAGONAL_AZIMUTHS.has(az) &&
      (next.projection === "one-point" || next.projection === "orthographic")
    ) {
      next.projection = "two-point";
    } else if (CARDINAL_AZIMUTHS.has(az) && next.projection === "isometric") {
      next.projection = "two-point";
    }
  } else if (axis === "height") {
    const h = value as CameraHeight;
    if (h !== "top" && (next.projection === "isometric" || next.projection === "orthographic")) {
      next.projection = "two-point";
    }
  } else if (axis === "lens") {
    if (next.projection === "isometric" || next.projection === "orthographic") {
      next.projection = "two-point";
    }
  } else if (axis === "verticals") {
    if (value === "natural") {
      next.projection = "three-point";
    } else if (
      next.projection === "isometric" ||
      next.projection === "orthographic" ||
      next.projection === "three-point"
    ) {
      next.projection = "two-point";
    }
    if (next.height === "top") {
      next.height = "eye";
    }
  } else if (axis === "projection") {
    const proj = value as CameraProjection;
    if (PERSPECTIVE_PROJECTIONS.has(proj) && next.height === "top") {
      next.height = "eye";
    }
    if (proj === "isometric" && next.azimuth && !DIAGONAL_AZIMUTHS.has(next.azimuth)) {
      next.azimuth = "front-left";
    }
    if (
      (proj === "orthographic" || proj === "one-point") &&
      next.azimuth &&
      !CARDINAL_AZIMUTHS.has(next.azimuth)
    ) {
      next.azimuth = "front";
    }
  }

  if (next.orbit) {
    const orbit = { ...next.orbit };
    if (axis === "azimuth") orbit.azimuthDeg = AZIMUTH_DEG[value as CameraAzimuth];
    if (axis === "height") orbit.heightM = HEIGHT_M[value as CameraHeight];
    if (axis === "lens") orbit.focalMm = LENS_MM[value as CameraLens];
    if (axis === "distance") orbit.fill = DISTANCE_FILL[value as CameraDistance];
    next.orbit = orbit;
  }
  return normalizeCamera(next);
}

export function updateCameraOrbit(spec: CameraSpec, orbit: OrbitValues): CameraSpec {
  const normOrbit = normalizeOrbit(orbit);
  const q = quantize(normOrbit);
  return normalizeCamera({
    ...spec,
    azimuth: q.azimuth,
    height: q.height,
    lens: q.lens,
    distance: q.distance,
    orbit: normOrbit,
  });
}

function formatHeightM(h: number): string {
  return h < 10 ? String(Number(h.toFixed(1))) : String(Math.round(h));
}

export function summarizeCamera(spec: CameraSpec | undefined): string {
  const s = normalizeCamera(spec);
  const parts: string[] = [];

  if (s.orbit) {
    parts.push(translate("방위 {0}°", Math.round(s.orbit.azimuthDeg)));
    if (s.projection !== "isometric") {
      parts.push(translate("높이 {0} m", formatHeightM(s.orbit.heightM)));
    }
    if (s.projection !== "isometric" && s.projection !== "orthographic") {
      parts.push(`${Math.round(s.orbit.focalMm)} mm`);
    }
    const proj = findPreset(CAMERA_PROJECTIONS, s.projection);
    const dist = findPreset(CAMERA_DISTANCES, s.distance);
    const comp = findPreset(CAMERA_COMPOSITIONS, s.composition);
    const vert = findPreset(CAMERA_VERTICALS, s.verticals);
    if (proj) parts.push(translate(proj.label));
    if (dist) parts.push(translate(dist.label));
    if (comp) parts.push(translate(comp.label));
    if (vert) parts.push(translate(vert.label));
    return parts.join(" · ");
  }

  const height = findPreset(CAMERA_HEIGHTS, s.height);
  const azimuth = findPreset(CAMERA_AZIMUTHS, s.azimuth);
  const lens = findPreset(CAMERA_LENSES, s.lens);
  const proj = findPreset(CAMERA_PROJECTIONS, s.projection);
  const dist = findPreset(CAMERA_DISTANCES, s.distance);
  const comp = findPreset(CAMERA_COMPOSITIONS, s.composition);
  const vert = findPreset(CAMERA_VERTICALS, s.verticals);

  if (height) parts.push(translate(height.label));
  if (azimuth) parts.push(translate(azimuth.label));
  if (lens) parts.push(translate(lens.label));
  if (proj) parts.push(translate(proj.label));
  if (dist) parts.push(translate(dist.label));
  if (comp) parts.push(translate(comp.label));
  if (vert) parts.push(translate(vert.label));

  return parts.join(" · ");
}

// --- Compact URL encoding (Phase 4: e.g. p2.he.af-l.l35.dfull.cth.vc) ---

const PROJ_TO_CODE: Record<CameraProjection, string> = {
  "one-point": "p1",
  "two-point": "p2",
  "three-point": "p3",
  isometric: "piso",
  orthographic: "porth",
};

const HEIGHT_TO_CODE: Record<CameraHeight, string> = {
  worm: "hw",
  eye: "he",
  elevated: "hel",
  drone: "hdr",
  aerial: "ha",
  top: "ht",
};

const AZIMUTH_TO_CODE: Record<CameraAzimuth, string> = {
  front: "af",
  "front-right": "af-r",
  right: "ar",
  "back-right": "ab-r",
  back: "ab",
  "back-left": "ab-l",
  left: "al",
  "front-left": "af-l",
};

const LENS_TO_CODE: Record<CameraLens, string> = {
  "ultra-wide": "l17",
  wide: "l24",
  normal: "l35",
  standard: "l50",
  tele: "l85",
};

const DIST_TO_CODE: Record<CameraDistance, string> = {
  detail: "ddet",
  full: "dfull",
  context: "dctx",
};

const COMP_TO_CODE: Record<CameraComposition, string> = {
  center: "cc",
  thirds: "cth",
  leading: "cld",
  framed: "cfr",
  minimal: "cmin",
};

const VERT_TO_CODE: Record<CameraVerticals, string> = {
  corrected: "vc",
  natural: "vn",
};

function invertMap<K extends string>(map: Record<K, string>): Record<string, K> {
  return Object.fromEntries(Object.entries(map).map(([k, v]) => [v, k as K]));
}

const CODE_TO_PROJ = invertMap(PROJ_TO_CODE);
const CODE_TO_HEIGHT = invertMap(HEIGHT_TO_CODE);
const CODE_TO_AZIMUTH = invertMap(AZIMUTH_TO_CODE);
const CODE_TO_LENS = invertMap(LENS_TO_CODE);
const CODE_TO_DIST = invertMap(DIST_TO_CODE);
const CODE_TO_COMP = invertMap(COMP_TO_CODE);
const CODE_TO_VERT = invertMap(VERT_TO_CODE);

export function encodeCamera(spec: CameraSpec): string {
  const s = normalizeCamera(spec);
  const tokens: string[] = [];
  if (s.projection) tokens.push(PROJ_TO_CODE[s.projection]);
  if (s.height) tokens.push(HEIGHT_TO_CODE[s.height]);
  if (s.azimuth) tokens.push(AZIMUTH_TO_CODE[s.azimuth]);
  if (s.lens) tokens.push(LENS_TO_CODE[s.lens]);
  if (s.distance) tokens.push(DIST_TO_CODE[s.distance]);
  if (s.composition) tokens.push(COMP_TO_CODE[s.composition]);
  if (s.verticals) tokens.push(VERT_TO_CODE[s.verticals]);
  if (s.orbit) {
    // A separate suffix keeps the original discrete token grammar intact.
    const { azimuthDeg, heightM, focalMm, fill } = s.orbit;
    return `${tokens.join(".")}~${[azimuthDeg, heightM, focalMm, fill].join(",")}`;
  }
  return tokens.join(".");
}

export function decodeCamera(encoded: string | null | undefined): CameraSpec | undefined {
  if (!encoded || typeof encoded !== "string") return undefined;
  const trimmed = encoded.trim();
  if (!trimmed) return undefined;
  const [buckets, orbitText, ...extra] = trimmed.split("~");
  if (extra.length) return undefined;
  const tokens = buckets ? buckets.split(".") : [];
  const spec: CameraSpec = {};
  if (orbitText !== undefined) {
    const fields = orbitText.split(",");
    if (fields.length !== 4 || fields.some((field) => !field.trim())) return undefined;
    const [azimuthDeg, heightM, focalMm, fill] = fields.map(Number);
    if (
      ![azimuthDeg, heightM, focalMm, fill].every(Number.isFinite) ||
      Math.abs(azimuthDeg) > 180 ||
      heightM < 0.3 ||
      heightM > 300 ||
      focalMm < 14 ||
      focalMm > 135 ||
      fill < 0.15 ||
      fill > 1.5
    )
      return undefined;
    spec.orbit = { azimuthDeg, heightM, focalMm, fill };
  }
  const seenAxes = new Set<CameraAxis>();

  for (const t of tokens) {
    if (Object.hasOwn(CODE_TO_PROJ, t)) {
      if (seenAxes.has("projection")) return undefined;
      seenAxes.add("projection");
      spec.projection = CODE_TO_PROJ[t];
    } else if (Object.hasOwn(CODE_TO_HEIGHT, t)) {
      if (seenAxes.has("height")) return undefined;
      seenAxes.add("height");
      spec.height = CODE_TO_HEIGHT[t];
    } else if (Object.hasOwn(CODE_TO_AZIMUTH, t)) {
      if (seenAxes.has("azimuth")) return undefined;
      seenAxes.add("azimuth");
      spec.azimuth = CODE_TO_AZIMUTH[t];
    } else if (Object.hasOwn(CODE_TO_LENS, t)) {
      if (seenAxes.has("lens")) return undefined;
      seenAxes.add("lens");
      spec.lens = CODE_TO_LENS[t];
    } else if (Object.hasOwn(CODE_TO_DIST, t)) {
      if (seenAxes.has("distance")) return undefined;
      seenAxes.add("distance");
      spec.distance = CODE_TO_DIST[t];
    } else if (Object.hasOwn(CODE_TO_COMP, t)) {
      if (seenAxes.has("composition")) return undefined;
      seenAxes.add("composition");
      spec.composition = CODE_TO_COMP[t];
    } else if (Object.hasOwn(CODE_TO_VERT, t)) {
      if (seenAxes.has("verticals")) return undefined;
      seenAxes.add("verticals");
      spec.verticals = CODE_TO_VERT[t];
    } else {
      return undefined;
    }
  }

  return normalizeCamera(spec);
}

export function closestAspectRatio(width?: number, height?: number): AspectRatio {
  if (!width || !height || width <= 0 || height <= 0) return "16:9";
  const target = width / height;
  let best: AspectRatio = "16:9";
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const ar of ASPECT_RATIOS) {
    const [wStr, hStr] = ar.split(":");
    const r = Number(wStr) / Number(hStr);
    const diff = Math.abs(Math.log(target / r));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = ar;
    }
  }
  return best;
}
