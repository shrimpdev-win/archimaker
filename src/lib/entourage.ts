import { translate } from "@/lib/i18n";
import { DEFAULT_EYE_HEIGHT_M, heightAtFoot } from "@/lib/spatial";

// Entourage (people, trees, cars) placed at a perspective-correct size.
// The user clicks a ground point; the box above it is sized from the scene's
// horizon and eye height (similar triangles, see `heightAtFoot`), then the
// boxes become one inpaint mask and the model draws into them. Everything
// here is pure so the geometry and the prompt can be unit-tested.

export type SilhouetteId =
  | "walk"
  | "stand"
  | "child"
  | "group"
  | "bike"
  | "car"
  | "tree"
  | "conifer"
  | "shrub";

export type EntourageKind = {
  id: string; // stable: stored with placements, never rename
  label: string;
  heightM: number;
  // Box width as a multiple of its height (the silhouette's aspect).
  widthRatio: number;
  // English description sent to the image model.
  prompt: string;
  silhouette: SilhouetteId;
};

// One table drives the palette, the box sizes, the preview and the prompt.
export const ENTOURAGE_KINDS = [
  {
    id: "person-walk",
    label: "사람 걷기",
    heightM: 1.7,
    widthRatio: 0.42,
    prompt: "an adult pedestrian walking",
    silhouette: "walk",
  },
  {
    id: "person-stand",
    label: "사람 서 있기",
    heightM: 1.7,
    widthRatio: 0.32,
    prompt: "an adult standing still",
    silhouette: "stand",
  },
  {
    id: "child",
    label: "아이",
    heightM: 1.2,
    widthRatio: 0.4,
    prompt: "a child walking",
    silhouette: "child",
  },
  {
    id: "group",
    label: "사람 2–3명",
    heightM: 1.7,
    widthRatio: 1.05,
    prompt: "a small group of two or three adults walking together",
    silhouette: "group",
  },
  {
    id: "bike",
    label: "자전거",
    heightM: 1.7,
    widthRatio: 1,
    prompt: "a person riding a bicycle, seen from the side",
    silhouette: "bike",
  },
  {
    id: "car",
    label: "승용차",
    heightM: 1.5,
    widthRatio: 2.8,
    prompt: "a modern passenger car, seen from the side or at a slight angle",
    silhouette: "car",
  },
  {
    id: "tree-broad",
    label: "활엽수",
    heightM: 6,
    widthRatio: 0.8,
    prompt: "a mature broadleaf deciduous tree",
    silhouette: "tree",
  },
  {
    id: "tree-conifer",
    label: "침엽수",
    heightM: 8,
    widthRatio: 0.42,
    prompt: "a tall conifer tree",
    silhouette: "conifer",
  },
  {
    id: "shrub",
    label: "관목",
    heightM: 1,
    widthRatio: 1.5,
    prompt: "a low clipped shrub",
    silhouette: "shrub",
  },
] as const satisfies readonly EntourageKind[];

export type EntourageKindId = (typeof ENTOURAGE_KINDS)[number]["id"];

export function kindOf(id: string): EntourageKind {
  return ENTOURAGE_KINDS.find((k) => k.id === id) ?? ENTOURAGE_KINDS[0];
}

export const ENTOURAGE_STYLES = [
  {
    id: "realistic",
    label: "사실적",
    prompt:
      "Render them photorealistically, matching the image's own rendering style, sharpness and grain.",
  },
  {
    id: "silhouette",
    label: "실루엣",
    prompt:
      "Render them as flat, uniform mid-grey cut-out silhouettes without faces or detail, as in an architectural diagram; trees as soft grey shapes.",
  },
  {
    id: "motion",
    label: "모션 블러",
    prompt:
      "Render them realistically but with a long-exposure motion blur on people and vehicles (direction of travel), trees sharp.",
  },
  {
    id: "sketch",
    label: "스케치",
    prompt:
      "Render them as loose hand-drawn ink-and-wash figures that sit naturally in an architectural sketch.",
  },
] as const;
export type EntourageStyleId = (typeof ENTOURAGE_STYLES)[number]["id"];

export const EYE_PRESETS = [
  { id: "walk", label: "보행자", meters: DEFAULT_EYE_HEIGHT_M },
  { id: "floor2", label: "2층", meters: 6 },
  { id: "drone", label: "드론", meters: 30 },
  { id: "aerial", label: "항공", meters: 120 },
] as const;

export const MAX_PLACEMENTS = 12;
// Smaller than this (source pixels) the model cannot draw a recognizable figure.
export const MIN_BOX_PX = 12;
export const DEFAULT_HORIZON = 0.5;

export type Scene = { horizonY: number; eyeHeightM: number };
export type Size = { width: number; height: number };

// Foot point as fractions of the image; `note` is the user's optional detail.
export type Placement = {
  id: string;
  kind: string;
  footX: number;
  footY: number;
  note: string;
};

export type PixelBox = { x: number; y: number; w: number; h: number };

export type PlacedBox = {
  // The full object box (may extend past the image edges).
  box: PixelBox;
  // The part inside the image — what the mask and the prompt use.
  clipped: PixelBox;
  isClipped: boolean;
  tooSmall: boolean;
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// The object's box from its foot point: height from perspective, width from
// the kind's aspect, feet at the bottom center.
export function placementBox(p: Placement, scene: Scene, size: Size): PlacedBox {
  const kind = kindOf(p.kind);
  const h = heightAtFoot(p.footY, scene.horizonY, scene.eyeHeightM, kind.heightM, size.height);
  const w = h * kind.widthRatio;
  const footX = p.footX * size.width;
  const footY = p.footY * size.height;
  const box = { x: footX - w / 2, y: footY - h, w, h };
  const x0 = clamp(box.x, 0, size.width);
  const y0 = clamp(box.y, 0, size.height);
  const x1 = clamp(box.x + w, 0, size.width);
  const y1 = clamp(box.y + h, 0, size.height);
  const clipped = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  const eps = 0.5;
  return {
    box,
    clipped,
    isClipped: clipped.w < w - eps || clipped.h < h - eps,
    tooSmall: h < MIN_BOX_PX,
  };
}

// The mask rectangle for a box: wider than the object so the model can draw
// its contact shadow on the ground beside it, clamped to the image. Its top is
// the object's top and it reaches only slightly below the feet: models tend to
// fill the red area, so extra height would grow the object or sink its feet.
export function maskRect(box: PixelBox, size: Size): PixelBox {
  const side = Math.max(2, box.w * 0.18);
  const below = Math.max(2, box.h * 0.03);
  const x0 = clamp(Math.floor(box.x - side), 0, size.width);
  const y0 = clamp(Math.floor(box.y), 0, size.height);
  const x1 = clamp(Math.ceil(box.x + box.w + side), 0, size.width);
  const y1 = clamp(Math.ceil(box.y + box.h + below), 0, size.height);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// Lowest usable foot point just below the horizon (as a fraction of height):
// a foot on the horizon has zero size.
export function minFootY(horizonY: number): number {
  return clamp(horizonY + 0.005, 0, 1);
}

// Clamps a foot point into the image and below the horizon. Returns null when
// the point cannot be ground at all (the horizon is at or below the bottom).
export function clampFoot(
  x: number,
  y: number,
  horizonY: number,
): { footX: number; footY: number } | null {
  const lo = minFootY(horizonY);
  if (lo >= 1) return null;
  return { footX: clamp(x, 0, 1), footY: clamp(y, lo, 1) };
}

export type Depth = "near" | "mid" | "far";
export const DEPTH_LABEL: Record<Depth, string> = { near: "가까움", mid: "중간", far: "멀리" };

// Depth from how tall a standing adult would appear at that foot point —
// independent of what is placed there, so a tree and a person on the same
// line read the same distance.
export function depthOf(footY: number, scene: Scene): Depth {
  const person = heightAtFoot(footY, scene.horizonY, scene.eyeHeightM, 1.7, 1);
  if (person >= 0.3) return "near";
  if (person >= 0.1) return "mid";
  return "far";
}

type Side = "left" | "center" | "right";
const SIDE_LABEL: Record<Side, string> = { left: "왼쪽", center: "가운데", right: "오른쪽" };
const sideOf = (x: number): Side => (x < 1 / 3 ? "left" : x > 2 / 3 ? "right" : "center");

// Short Korean position label for the list, e.g. "왼쪽 · 가까움".
export function positionLabel(p: Placement, scene: Scene): string {
  return `${SIDE_LABEL[sideOf(p.footX)]} · ${DEPTH_LABEL[depthOf(p.footY, scene)]}`;
}

const DEPTH_EN: Record<Depth, string> = {
  near: "foreground, close to the camera",
  mid: "middle ground",
  far: "background, far away",
};
const SIDE_EN: Record<Side, string> = { left: "left", center: "center", right: "right" };

export function positionPhrase(p: Placement, scene: Scene): string {
  return `${SIDE_EN[sideOf(p.footX)]} side, ${DEPTH_EN[depthOf(p.footY, scene)]}`;
}

// Eye height slider: logarithmic, so 1.6 m and 120 m are both adjustable.
export const EYE_MIN_M = 0.5;
export const EYE_MAX_M = 300;
export function eyeToSlider(m: number): number {
  return Math.round(Math.log10(clamp(m, EYE_MIN_M, EYE_MAX_M)) * 100);
}
export function sliderToEye(v: number): number {
  const m = clamp(10 ** (v / 100), EYE_MIN_M, EYE_MAX_M);
  return m < 10 ? Math.round(m * 10) / 10 : Math.round(m);
}
// Horizon position label from a percentage of the image height (from the top);
// shared by the inspector slider and the canvas handle's aria-valuetext.
export function formatHorizon(pct: number): string {
  if (pct < 0) return translate("화면 위 {0}%", -pct);
  if (pct > 100) return translate("화면 아래 {0}%", pct - 100);
  return translate("위에서 {0}%", pct);
}
export function formatMeters(m: number): string {
  return `${m < 10 ? m.toFixed(1) : Math.round(m)} m`;
}

const pct = (v: number) => Math.round(clamp(v, 0, 1) * 100);
// Keeps a full 12-object prompt under the 4000-character request limit.
export const NOTE_MAX = 60;

// The edit instruction for one run. English for the model; user notes stay in
// their own words. Each object gets its box in percent of the image, so the
// model can tell the red regions apart even where they touch.
export function buildEntouragePrompt(
  placements: readonly Placement[],
  scene: Scene,
  size: Size,
  styleId: EntourageStyleId,
): string {
  const style = ENTOURAGE_STYLES.find((s) => s.id === styleId) ?? ENTOURAGE_STYLES[0];
  const lines = placements.map((p, i) => {
    const kind = kindOf(p.kind);
    const { clipped } = placementBox(p, scene, size);
    const x0 = pct(clipped.x / size.width);
    const x1 = pct((clipped.x + clipped.w) / size.width);
    const y0 = pct(clipped.y / size.height);
    const y1 = pct((clipped.y + clipped.h) / size.height);
    const note = p.note.trim().replace(/\s+/g, " ").slice(0, NOTE_MAX);
    return (
      `${i + 1}. ${kind.prompt}, about ${kind.heightM} m tall, at the ${positionPhrase(p, scene)}` +
      ` — box x ${x0}–${x1}%, y ${y0}–${y1}% of the image.` +
      (note ? ` Details (may be in Korean): ${note}.` : "")
    );
  });
  return [
    `Add ${placements.length === 1 ? "this object" : `these ${placements.length} objects`} to the scene, one inside each red-marked region:`,
    ...lines,
    "Each object's feet, wheels or trunk base stand on the ground at the bottom edge of its box, and the object fills the box height — the boxes are already sized for the scene's perspective, so do not scale them up or down.",
    "The red regions are wider than the boxes and reach slightly below them only to leave room for contact shadows; each object's height is its box height given above, not the height of its red region.",
    "Match the scene's perspective, light direction, shadow length and colour temperature; cast soft contact shadows consistent with the existing shadows.",
    style.prompt,
    "Outside the red regions, change nothing (building, ground, sky). Leave no red marks, outlines or boxes in the result.",
  ].join("\n");
}

// Gallery/history label in Korean, e.g. "엔투라지: 사람 걷기 2 · 활엽수 1".
export function placementSummary(placements: readonly Placement[]): string {
  const counts = new Map<string, number>();
  for (const p of placements) {
    const label = kindOf(p.kind).label;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return translate("엔투라지: {0}", [...counts].map(([l, n]) => `${l} ${n}`).join(" · "));
}
