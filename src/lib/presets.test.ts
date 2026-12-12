import { describe, expect, it } from "vitest";
import { parseRecipe } from "@/lib/client/history";
import { ASPECT_RATIOS, PRESET_IDS, QUALITY_IDS } from "@/lib/presets";

// Gallery recipes store these ids (IndexedDB, no migration). parseRecipe
// silently drops ids it no longer knows, so renaming one would quietly strip
// that setting from every saved image's "이 설정으로 다시". Change labels and
// prompt wording freely; adding ids is fine; renaming or removing is not.
const STORED_IDS = {
  buildingType: [
    "house",
    "apartment",
    "office",
    "cafe",
    "museum",
    "library",
    "hotel",
    "pavilion",
    "church",
    "tower",
  ],
  view: ["exterior", "aerial", "interior", "elevation", "section", "isometric", "sketch", "model"],
  style: [
    "modern",
    "minimal",
    "brutalism",
    "parametric",
    "scandinavian",
    "hanok",
    "japanese",
    "biophilic",
    "industrial",
    "deconstructivism",
  ],
  lighting: ["day", "golden", "blue", "night", "overcast"],
  cameraProjection: ["one-point", "two-point", "three-point", "isometric", "orthographic"],
  cameraHeight: ["worm", "eye", "elevated", "drone", "aerial", "top"],
  cameraAzimuth: [
    "front",
    "front-right",
    "right",
    "back-right",
    "back",
    "back-left",
    "left",
    "front-left",
  ],
  cameraLens: ["ultra-wide", "wide", "normal", "standard", "tele"],
  cameraDistance: ["detail", "full", "context"],
  cameraComposition: ["center", "thirds", "leading", "framed", "minimal"],
  cameraVerticals: ["corrected", "natural"],
} as const;

describe("preset ids stored in gallery recipes", () => {
  it.each(Object.entries(STORED_IDS))("keeps every stored %s id", (group, ids) => {
    const current = PRESET_IDS[group as keyof typeof PRESET_IDS] as readonly string[];
    for (const id of ids) expect(current).toContain(id);
  });

  it("keeps the stored quality and aspect ratio ids", () => {
    for (const id of ["draft", "standard", "high"]) expect(QUALITY_IDS).toContain(id);
    for (const id of ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9"]) {
      expect(ASPECT_RATIOS).toContain(id);
    }
  });

  it("restores a recipe saved with each stored design id", () => {
    const { buildingType, view, style, lighting } = STORED_IDS;
    const rows = Math.max(buildingType.length, view.length, style.length, lighting.length);
    for (let i = 0; i < rows; i++) {
      const raw = {
        v: 1,
        prompt: "보존 확인",
        promptMode: "compose",
        buildingType: buildingType[i % buildingType.length],
        view: view[i % view.length],
        style: style[i % style.length],
        lighting: lighting[i % lighting.length],
        aspectRatio: "16:9",
        quality: "standard",
      };
      expect(parseRecipe(raw)).toEqual(raw);
    }
  });

  it("restores a recipe saved with each stored camera axis id", () => {
    for (const projection of STORED_IDS.cameraProjection) {
      expect(parseRecipe(recipeWithCamera({ projection }))?.camera?.projection).toBe(projection);
    }
    const axes = [
      ["height", STORED_IDS.cameraHeight],
      ["azimuth", STORED_IDS.cameraAzimuth],
      ["lens", STORED_IDS.cameraLens],
      ["distance", STORED_IDS.cameraDistance],
      ["composition", STORED_IDS.cameraComposition],
      ["verticals", STORED_IDS.cameraVerticals],
    ] as const;
    for (const [axis, ids] of axes) {
      for (const id of ids) {
        expect(parseRecipe(recipeWithCamera({ [axis]: id }))?.camera?.[axis]).toBe(id);
      }
    }
  });
});

function recipeWithCamera(camera: Record<string, string>) {
  return {
    v: 1,
    prompt: "카메라 보존",
    promptMode: "compose",
    camera,
    aspectRatio: "16:9",
    quality: "standard",
  };
}
