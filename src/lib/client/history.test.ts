import { describe, expect, it } from "vitest";
import { type GenerateRecipe, parseRecipe } from "@/lib/client/history";

describe("parseRecipe", () => {
  it("restores legacy 3D perspective recipes as exterior without changing their camera", () => {
    const raw = {
      v: 1,
      prompt: "3D 프랍 배치 뷰",
      promptMode: "compose",
      view: "perspective",
      camera: { height: "drone", azimuth: "front-left", lens: "wide" },
      aspectRatio: "16:9",
      quality: "standard",
    };

    expect(parseRecipe(raw)).toEqual({ ...raw, view: "exterior" });
    expect(raw.view).toBe("perspective");
  });

  it("round-trips a valid recipe including camera and continuous orbit values", () => {
    const recipe: GenerateRecipe = {
      v: 1,
      prompt: "경사지 주택",
      promptMode: "compose",
      buildingType: "house",
      view: "exterior",
      style: "modern",
      lighting: "golden",
      camera: {
        projection: "two-point",
        height: "eye",
        azimuth: "front-left",
        lens: "normal",
        distance: "full",
        composition: "thirds",
        verticals: "corrected",
        orbit: {
          azimuthDeg: -38,
          heightM: 1.8,
          focalMm: 35,
          fill: 0.6,
        },
      },
      aspectRatio: "16:9",
      quality: "standard",
      guide: "balanced",
      guideSource: "generated",
    };

    expect(parseRecipe(JSON.parse(JSON.stringify(recipe)))).toEqual(recipe);
  });

  it("strips only unknown preset IDs while keeping valid fields", () => {
    const raw = {
      v: 1,
      prompt: "한강변 미술관",
      promptMode: "compose",
      buildingType: "museum",
      style: "deprecated-baroque-id",
      camera: {
        height: "drone",
        lens: "deprecated-200mm",
        azimuth: "front-right",
      },
      aspectRatio: "4:3",
      quality: "high",
    };

    expect(parseRecipe(raw)).toEqual({
      v: 1,
      prompt: "한강변 미술관",
      promptMode: "compose",
      buildingType: "museum",
      camera: {
        height: "drone",
        azimuth: "front-right",
      },
      aspectRatio: "4:3",
      quality: "high",
    });
  });

  it("returns undefined for completely corrupted inputs", () => {
    expect(parseRecipe(null)).toBeUndefined();
    expect(parseRecipe(undefined)).toBeUndefined();
    expect(parseRecipe("not-an-object")).toBeUndefined();
    expect(parseRecipe({ v: 2, prompt: "future" })).toBeUndefined();
    expect(parseRecipe({ v: 1, prompt: "" })).toBeUndefined();
  });
});
