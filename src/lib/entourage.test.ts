import { describe, expect, it } from "vitest";
import {
  buildEntouragePrompt,
  clampFoot,
  depthOf,
  ENTOURAGE_KINDS,
  ENTOURAGE_STYLES,
  eyeToSlider,
  formatHorizon,
  kindOf,
  MAX_PLACEMENTS,
  maskRect,
  type Placement,
  placementBox,
  placementSummary,
  positionLabel,
  sliderToEye,
} from "@/lib/entourage";

const size = { width: 1000, height: 800 };
const scene = { horizonY: 0.5, eyeHeightM: 1.6 };
const at = (kind: string, footX: number, footY: number, note = ""): Placement => ({
  id: `${kind}-${footX}-${footY}`,
  kind,
  footX,
  footY,
  note,
});

describe("placementBox", () => {
  it("sizes a standing person at eye level: head on the horizon", () => {
    // Eye 1.7 m = person 1.7 m → the head touches the horizon wherever they stand.
    const { box } = placementBox(at("person-walk", 0.5, 0.9), { ...scene, eyeHeightM: 1.7 }, size);
    expect(box.y).toBeCloseTo(0.5 * size.height);
    expect(box.y + box.h).toBeCloseTo(0.9 * size.height);
  });

  it("scales linearly with distance below the horizon", () => {
    const near = placementBox(at("person-walk", 0.5, 0.9), scene, size).box;
    const far = placementBox(at("person-walk", 0.5, 0.6), scene, size).box;
    // 0.4 vs 0.1 of the image height below the horizon → 4× taller.
    expect(near.h / far.h).toBeCloseTo(4);
    expect(near.h).toBeCloseTo((0.4 * 800 * 1.7) / 1.6);
  });

  it("uses the kind's height and aspect, feet at the bottom center", () => {
    const tree = placementBox(at("tree-broad", 0.3, 0.7), scene, size).box;
    const person = placementBox(at("person-stand", 0.3, 0.7), scene, size).box;
    expect(tree.h / person.h).toBeCloseTo(6 / 1.7);
    expect(tree.w / tree.h).toBeCloseTo(kindOf("tree-broad").widthRatio);
    expect(tree.x + tree.w / 2).toBeCloseTo(300);
    expect(tree.y + tree.h).toBeCloseTo(560);
  });

  it("gets smaller as the camera rises", () => {
    const low = placementBox(at("car", 0.5, 0.8), scene, size).box.h;
    const high = placementBox(at("car", 0.5, 0.8), { ...scene, eyeHeightM: 30 }, size).box.h;
    expect(high).toBeLessThan(low / 10);
  });

  it("clips boxes to the image and flags it", () => {
    const edge = placementBox(at("tree-broad", 0.02, 0.98), scene, size);
    expect(edge.isClipped).toBe(true);
    expect(edge.clipped.x).toBe(0);
    expect(edge.clipped.y).toBe(0);
    expect(edge.clipped.x + edge.clipped.w).toBeLessThanOrEqual(size.width);
    const inside = placementBox(at("person-walk", 0.5, 0.7), scene, size);
    expect(inside.isClipped).toBe(false);
    for (const k of ["x", "y", "w", "h"] as const)
      expect(inside.clipped[k]).toBeCloseTo(inside.box[k]);
  });

  it("flags boxes too small to draw and zero at the horizon", () => {
    expect(placementBox(at("person-walk", 0.5, 0.505), scene, size).tooSmall).toBe(true);
    expect(placementBox(at("person-walk", 0.5, 0.5), scene, size).box.h).toBe(0);
    expect(placementBox(at("person-walk", 0.5, 0.8), scene, size).tooSmall).toBe(false);
  });

  it("falls back to the first kind for an unknown id", () => {
    expect(kindOf("nope").id).toBe(ENTOURAGE_KINDS[0].id);
  });
});

describe("maskRect", () => {
  it("grows sideways for the shadow, keeps the top and barely extends below", () => {
    const box = { x: 100, y: 200, w: 50, h: 100 };
    const r = maskRect(box, size);
    expect(r.x).toBeLessThan(box.x);
    expect(r.x + r.w).toBeGreaterThan(box.x + box.w);
    expect(r.y).toBe(box.y);
    const below = r.y + r.h - (box.y + box.h);
    expect(below).toBeGreaterThan(0);
    expect(below).toBeLessThanOrEqual(Math.ceil(box.h * 0.03));
    const edge = maskRect({ x: 980, y: 700, w: 40, h: 120 }, size);
    expect(edge.x + edge.w).toBe(size.width);
    expect(edge.y + edge.h).toBe(size.height);
  });
});

describe("clampFoot", () => {
  it("keeps the foot inside the image and just below the horizon", () => {
    expect(clampFoot(-0.2, 0.3, 0.5)).toEqual({ footX: 0, footY: 0.505 });
    expect(clampFoot(1.4, 1.2, 0.5)).toEqual({ footX: 1, footY: 1 });
    expect(clampFoot(0.5, 0.4, -0.3)).toEqual({ footX: 0.5, footY: 0.4 });
  });
  it("refuses when the horizon is below the frame", () => {
    expect(clampFoot(0.5, 0.9, 1.2)).toBeNull();
  });
});

describe("position labels", () => {
  it("names side and depth", () => {
    expect(positionLabel(at("car", 0.1, 0.95), scene)).toBe("왼쪽 · 가까움");
    expect(positionLabel(at("car", 0.5, 0.6), scene)).toBe("가운데 · 중간");
    expect(positionLabel(at("car", 0.9, 0.52), scene)).toBe("오른쪽 · 멀리");
  });
  it("depth does not depend on the object kind", () => {
    expect(depthOf(0.6, scene)).toBe("mid");
  });
});

describe("formatHorizon", () => {
  it("describes positions inside and outside the frame", () => {
    expect(formatHorizon(40)).toBe("위에서 40%");
    expect(formatHorizon(-20)).toBe("화면 위 20%");
    expect(formatHorizon(130)).toBe("화면 아래 30%");
  });
});

describe("eye height slider", () => {
  it("round-trips the presets", () => {
    for (const m of [1.6, 6, 30, 120]) expect(sliderToEye(eyeToSlider(m))).toBeCloseTo(m, 0);
  });
  it("clamps to the supported range", () => {
    expect(sliderToEye(-500)).toBe(0.5);
    expect(sliderToEye(900)).toBe(300);
  });
});

describe("buildEntouragePrompt", () => {
  const placements = [
    at("person-walk", 0.2, 0.9, "빨간 코트를 입은 여성"),
    at("tree-broad", 0.8, 0.65),
  ];
  const prompt = buildEntouragePrompt(placements, scene, size, "realistic");

  it("lists each object with kind, height, position, box and note", () => {
    expect(prompt).toContain("these 2 objects");
    expect(prompt).toContain("1. an adult pedestrian walking, about 1.7 m tall, at the left side");
    expect(prompt).toContain("foreground");
    expect(prompt).toContain("빨간 코트를 입은 여성");
    expect(prompt).toContain("2. a mature broadleaf deciduous tree, about 6 m tall");
    expect(prompt).toMatch(/box x \d+–\d+%, y \d+–\d+%/);
  });

  it("states the shared rules", () => {
    expect(prompt).toContain("bottom edge of its box");
    expect(prompt).toContain("fills the box height");
    expect(prompt).toMatch(/perspective, light direction, shadow/);
    expect(prompt).toContain("Outside the red regions, change nothing (building, ground, sky)");
    expect(prompt).not.toContain("Do not change the building");
    expect(prompt).toContain("not the height of its red region");
    expect(prompt).toContain("Leave no red marks");
    expect(prompt).toContain(ENTOURAGE_STYLES[0].prompt);
  });

  it("applies the chosen style", () => {
    const s = buildEntouragePrompt(placements, scene, size, "silhouette");
    expect(s).toContain("silhouettes");
    expect(s).not.toContain(ENTOURAGE_STYLES[0].prompt);
  });

  it("stays within the 4000-character prompt limit at the maximum", () => {
    const longNote = "아주 긴 메모 ".repeat(40);
    const many = Array.from({ length: MAX_PLACEMENTS }, (_, i) =>
      at("group", (i + 0.5) / MAX_PLACEMENTS, 0.55, longNote),
    );
    expect(buildEntouragePrompt(many, scene, size, "motion").length).toBeLessThanOrEqual(4000);
  });

  it("summarizes kinds for the gallery", () => {
    expect(placementSummary([...placements, at("person-walk", 0.4, 0.8)])).toBe(
      "엔투라지: 사람 걷기 2 · 활엽수 1",
    );
  });
});
