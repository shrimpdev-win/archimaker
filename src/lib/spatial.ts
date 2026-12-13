import { z } from "zod";
import { ProviderIdSchema } from "@/lib/schemas";

// Spatial reasoning asked of the analysis model (either provider, subscription
// CLI or API): find regions named in words ("창문 전부", "하늘") and read the
// scene's ground geometry (horizon, eye height) for perspective-correct
// placement. Schemas, prompts and the pure normalizers live here; the
// `segment()` / `analyzeScene()` entry points in `lib/ai` call the model.

// --- Model output (wire) ---
// Coordinates are numbers normalized to 0–1000 on each axis (the convention
// Gemini's detection training uses), with named keys so neither model has to
// remember an axis order. Every key is required (OpenAI strict mode); the
// normalizers below clamp and repair what comes back.
const MAX_POINTS = 40;
const WirePoint = z.object({
  x: z.number().describe("0 = left edge, 1000 = right edge"),
  y: z.number().describe("0 = top edge, 1000 = bottom edge"),
});
const WireBox = z.object({
  ymin: z.number(),
  xmin: z.number(),
  ymax: z.number(),
  xmax: z.number(),
});

export const SegmentModelSchema = z.object({
  regions: z.array(
    z.object({
      label: z
        .string()
        .describe("Short Korean name of this one instance, e.g. '창문 3', '왼쪽 가로수'"),
      group: z
        .string()
        .describe(
          "Exactly one of the requested group names, or an empty string when no groups were given",
        ),
      box: WireBox.describe("Tight bounding box of the visible part, each value 0–1000"),
      polygon: z
        .array(WirePoint)
        .max(MAX_POINTS)
        .describe(
          "Outline of the visible part, 3–40 points in order around it, 0–1000. Empty only when just the box is known",
        ),
      confidence: z
        .number()
        .describe("0–1: how sure this region is the target and its outline is right"),
    }),
  ),
});
export type SegmentModel = z.infer<typeof SegmentModelSchema>;

export const SceneModelSchema = z.object({
  horizonY: z
    .number()
    .describe(
      "Vertical position of the eye-level horizon line (where the ground plane's parallel lines vanish), 0 = top edge, 1000 = bottom edge. It may lie outside the frame: negative for steep downward/aerial views, above 1000 for worm's-eye views",
    ),
  cameraHeightM: z
    .number()
    .describe(
      "Estimated camera eye height above the main ground plane, in meters (≈1.6 for a standing person)",
    ),
  ground: z
    .array(
      z.object({
        label: z.string().describe("Short Korean name, e.g. '앞 광장', '보도', '도로', '잔디'"),
        polygon: z.array(WirePoint).max(MAX_POINTS).describe("Outline, 3–40 points, 0–1000"),
      }),
    )
    .describe(
      "Up to 4 visible walkable or drivable ground areas where people, trees or cars could stand",
    ),
  scaleReferences: z
    .array(
      z.object({
        label: z.string().describe("What it is, e.g. 'person', 'door', 'car'"),
        footY: z.number().describe("Where it meets the ground, 0–1000"),
        topY: z.number().describe("Its top, 0–1000"),
        heightM: z
          .number()
          .describe("Its real height in meters (person ≈1.7, door ≈2.1, car ≈1.5)"),
      }),
    )
    .describe(
      "Up to 4 upright objects of known size standing on the main ground plane, for a scale check",
    ),
  confidence: z.number().describe("0–1"),
  notes: z
    .string()
    .describe("One short Korean sentence on the view (e.g. '보행자 눈높이 2점 투시')"),
});
export type SceneModel = z.infer<typeof SceneModelSchema>;

// --- Params ---

export const SegmentParamsSchema = z.object({
  provider: ProviderIdSchema,
  query: z.string().trim().min(1, "찾을 대상을 입력하세요.").max(200),
  // When set, the image is partitioned into these groups (layer split)
  // instead of finding instances of `query`.
  groups: z.array(z.string().trim().min(1).max(40)).min(1).max(8).optional(),
  maxRegions: z.number().int().min(1).max(24).default(12),
});
export type SegmentParams = z.infer<typeof SegmentParamsSchema>;

export const SceneParamsSchema = z.object({ provider: ProviderIdSchema });

// --- Normalized results (fractions 0–1 of width/height) ---

export type NormPoint = { x: number; y: number };
export type NormBox = { x: number; y: number; w: number; h: number };
export type Region = {
  id: string;
  label: string;
  group: string; // "" unless groups were requested
  box: NormBox;
  polygon: NormPoint[]; // ≥3 points; the box corners when the model gave no usable outline
  confidence: number;
};
export type SegmentResponse = {
  regions: Region[];
  query: string;
  provider: z.infer<typeof ProviderIdSchema>;
  model: string;
};

export type SceneGeometry = {
  horizonY: number; // fraction of image height, may be < 0 or > 1
  cameraHeightM: number;
  // "references" when the eye height was re-derived from objects of known
  // size because the model's own estimate disagreed with them.
  heightSource: "model" | "references" | "default";
  ground: { label: string; polygon: NormPoint[] }[];
  confidence: number;
  notes: string;
};
export type SceneResponse = {
  scene: SceneGeometry;
  provider: z.infer<typeof ProviderIdSchema>;
  model: string;
};

// A standing eye height, used when nothing better is known.
export const DEFAULT_EYE_HEIGHT_M = 1.6;

const clamp = (v: number, lo: number, hi: number) =>
  Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo;
const frac = (v: number) => clamp(v, 0, 1000) / 1000;

function polygonArea(points: NormPoint[]): number {
  let a = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    a += (points[j].x + points[i].x) * (points[j].y - points[i].y);
  }
  return Math.abs(a) / 2;
}

function boxCorners(b: NormBox): NormPoint[] {
  return [
    { x: b.x, y: b.y },
    { x: b.x + b.w, y: b.y },
    { x: b.x + b.w, y: b.y + b.h },
    { x: b.x, y: b.y + b.h },
  ];
}

// Regions smaller than this (fraction of the image area) are noise.
const MIN_AREA = 0.00002;

function side(a: NormPoint, b: NormPoint, p: NormPoint) {
  const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  return Math.abs(cross) < 1e-12 ? 0 : Math.sign(cross);
}

function onSegment(a: NormPoint, b: NormPoint, p: NormPoint) {
  return (
    p.x >= Math.min(a.x, b.x) &&
    p.x <= Math.max(a.x, b.x) &&
    p.y >= Math.min(a.y, b.y) &&
    p.y <= Math.max(a.y, b.y)
  );
}

// Bounded by MAX_POINTS. Reject crossings, non-adjacent touches and backtracking.
function selfIntersects(points: NormPoint[]) {
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const a = points[i],
      b = points[(i + 1) % n],
      next = points[(i + 2) % n];
    if (side(a, b, next) === 0 && !onSegment(a, next, b)) return true;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = points[j],
        d = points[(j + 1) % n];
      const ac = side(a, b, c),
        ad = side(a, b, d),
        ca = side(c, d, a),
        cb = side(c, d, b);
      if (
        (ac * ad < 0 && ca * cb < 0) ||
        (!ac && onSegment(a, b, c)) ||
        (!ad && onSegment(a, b, d)) ||
        (!ca && onSegment(c, d, a)) ||
        (!cb && onSegment(c, d, b))
      )
        return true;
    }
  }
  return false;
}

function cleanPolygon(raw: { x: number; y: number }[]): NormPoint[] {
  if (raw.length > MAX_POINTS) return [];
  const pts: NormPoint[] = [];
  for (const p of raw) {
    const q = { x: frac(p.x), y: frac(p.y) };
    const last = pts[pts.length - 1];
    if (!last || last.x !== q.x || last.y !== q.y) pts.push(q);
  }
  if (pts.length > 1) {
    const [first, last] = [pts[0], pts[pts.length - 1]];
    if (first.x === last.x && first.y === last.y) pts.pop();
  }
  return pts.length >= 3 && !selfIntersects(pts) && polygonArea(pts) >= MIN_AREA ? pts : [];
}

function boundsOf(points: NormPoint[]): NormBox {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

// Clamps coordinates, repairs swapped boxes, falls back to the box when the
// outline is unusable, maps groups to the requested names, drops noise and
// keeps the `maxRegions` most confident regions (in reading order per group).
export function normalizeRegions(
  raw: SegmentModel,
  params: Pick<SegmentParams, "query" | "groups" | "maxRegions">,
): Region[] {
  const groups = params.groups ?? [];
  const groupOf = (name: string) => {
    const key = name.trim().toLowerCase();
    return groups.find((g) => g.toLowerCase() === key) ?? "";
  };
  const regions: Region[] = [];
  raw.regions.forEach((r, i) => {
    const [y0, y1] = [frac(r.box.ymin), frac(r.box.ymax)].sort((a, b) => a - b);
    const [x0, x1] = [frac(r.box.xmin), frac(r.box.xmax)].sort((a, b) => a - b);
    let box: NormBox = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    let polygon = cleanPolygon(r.polygon);
    if (polygon.length) {
      // Trust the outline's extent over a box that disagrees with it.
      if (box.w * box.h < MIN_AREA) box = boundsOf(polygon);
    } else {
      if (box.w * box.h < MIN_AREA) return;
      polygon = boxCorners(box);
    }
    const group = groups.length ? groupOf(r.group) : "";
    if (groups.length && !group) return;
    regions.push({
      id: `r${i}`,
      label: r.label.trim().slice(0, 40) || `${params.query.slice(0, 20)} ${i + 1}`,
      group,
      box,
      polygon,
      confidence: Number.isFinite(r.confidence) ? clamp(r.confidence, 0, 1) : 0.5,
    });
  });
  const kept = regions.sort((a, b) => b.confidence - a.confidence).slice(0, params.maxRegions);
  const order = (g: string) => (groups.length ? groups.indexOf(g) : 0);
  return kept.sort(
    (a, b) => order(a.group) - order(b.group) || a.box.x - b.box.x || a.box.y - b.box.y,
  );
}

// On-screen height in pixels of an upright object standing at `footY` on a
// level ground plane, seen by a level camera at `cameraHeightM` with the
// horizon at `horizonY` (both fractions of `imageHeight`). Similar triangles:
// h_px / (foot_px − horizon_px) = objectHeight / eyeHeight. Approximate for
// tilted (3-point) views; 0 at or above the horizon (the point is not ground).
export function heightAtFoot(
  footY: number,
  horizonY: number,
  cameraHeightM: number,
  objectHeightM: number,
  imageHeight: number,
): number {
  const below = (footY - horizonY) * imageHeight;
  if (below <= 0 || cameraHeightM <= 0) return 0;
  return (below * objectHeightM) / cameraHeightM;
}

// Inverse of heightAtFoot: the eye height implied by an object of known size.
function eyeHeightFrom(ref: SceneModel["scaleReferences"][number], horizonY: number) {
  const foot = frac(ref.footY);
  const top = frac(ref.topY);
  if (!(foot > top) || !(foot > horizonY) || !(ref.heightM > 0.2 && ref.heightM < 50)) return null;
  return (ref.heightM * (foot - horizonY)) / (foot - top);
}

function median(values: number[]) {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function normalizeScene(raw: SceneModel): SceneGeometry {
  const horizonY = clamp(raw.horizonY, -1000, 2000) / 1000;
  const modelHeight =
    Number.isFinite(raw.cameraHeightM) && raw.cameraHeightM > 0
      ? clamp(raw.cameraHeightM, 0.3, 500)
      : null;
  const implied = raw.scaleReferences
    .slice(0, 4)
    .map((r) => eyeHeightFrom(r, horizonY))
    .filter((h): h is number => h !== null);
  let cameraHeightM = modelHeight ?? DEFAULT_EYE_HEIGHT_M;
  let heightSource: SceneGeometry["heightSource"] = modelHeight ? "model" : "default";
  // The horizon and the objects in the picture are measured, the eye height
  // is guessed: when they disagree by more than 1.5×, follow the geometry —
  // but only on two or more references that agree with each other. A lone
  // reference is often on another level: a door on a deck 0.8 m above the
  // terrace implied 0.94 m against the model's correct 1.6 m and drew every
  // figure on the terrace 1.8× too tall (live, 2026-12-11).
  if (implied.length) {
    const fromRefs = clamp(median(implied), 0.3, 500);
    const ratio = cameraHeightM / fromRefs;
    const agreeing = implied.length >= 2 && Math.max(...implied) / Math.min(...implied) <= 1.5;
    if (!modelHeight || (agreeing && (ratio > 1.5 || ratio < 1 / 1.5))) {
      cameraHeightM = fromRefs;
      heightSource = "references";
    }
  }
  const ground = raw.ground
    .slice(0, 4)
    .map((g) => ({ label: g.label.trim().slice(0, 40), polygon: cleanPolygon(g.polygon) }))
    .filter((g) => g.polygon.length >= 3);
  return {
    horizonY,
    cameraHeightM: Math.round(cameraHeightM * 100) / 100,
    heightSource,
    ground,
    confidence: Number.isFinite(raw.confidence) ? clamp(raw.confidence, 0, 1) : 0.5,
    notes: raw.notes.trim().slice(0, 200),
  };
}

// --- Prompts ---

const COORDS =
  "Coordinates are numbers normalized to 0–1000 on each axis of Image 1: x from the left edge, y from the top edge.";

export function buildSegmentSystem(p: Pick<SegmentParams, "groups" | "maxRegions">): string {
  const common = [
    "You are a precise visual grounding model for architectural images (renders, photos, sketches).",
    COORDS,
    "For each region give a tight box and a polygon that traces the visible outline in order (3–40 points). Follow straight architectural edges with few points and curved or organic edges (trees, people) with more. Include only the visible part; exclude anything in front of it.",
    "Write labels in Korean.",
  ];
  if (p.groups?.length) {
    return [
      ...common,
      `Partition Image 1 into these layers, back to front: ${p.groups.map((g) => `"${g}"`).join(", ")}.`,
      "Set `group` to one of those names exactly. Use one region per connected area of a layer (several when a layer is split, e.g. trees on both sides), at most " +
        `${p.maxRegions} regions in total.`,
      "Together the regions should cover every visible pixel: give the background layers generous outlines that pass behind the foreground objects, since overlaps are resolved front to back.",
      "Omit a layer that is not visible.",
    ].join("\n");
  }
  return [
    ...common,
    "Find every visible instance of the target the user names and return one region per instance (each window, each tree, each person) — unless the target is a single continuous surface such as the sky, the ground or one facade.",
    `Return at most ${p.maxRegions} regions; when there are more, keep the largest and most prominent. Set \`group\` to an empty string.`,
    "If the target is not visible, return an empty list. Do not return regions for things that merely resemble the target.",
  ].join("\n");
}

export function segmentPrompt(p: Pick<SegmentParams, "query" | "groups">): string {
  return p.groups?.length
    ? `Split Image 1 into the requested layers. Context from the user: ${JSON.stringify(p.query)}`
    : `Target to find in Image 1: ${JSON.stringify(p.query)}`;
}

export const SCENE_SYSTEM = [
  "You are an architectural photogrammetry assistant. Read the camera geometry of Image 1.",
  COORDS,
  "horizonY: find the eye-level horizon from the vanishing points of horizontal edges parallel to the ground (eaves, window rows, paving lines, kerbs) and the true horizon if visible. It may lie outside the frame.",
  "cameraHeightM: estimate the eye height above the main ground plane from the view (pedestrian ≈1.6 m, upper-floor window, drone, aerial).",
  "scaleReferences: list up to 4 upright objects of known size standing directly on that main ground plane (people, doors, cars) with where they touch the ground and their top. Leave out anything on a deck, terrace, step, balcony or upper floor. Return an empty list when there are none.",
  "ground: outline up to 4 visible areas where people, trees or cars could stand (plaza, sidewalk, road, lawn, deck). Return an empty list for views without visible ground.",
  "Write labels and notes in Korean.",
].join("\n");

export const SCENE_PROMPT = "Estimate the horizon, eye height and ground areas of Image 1.";
