import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AiError,
  captureConnection,
  LAYER_TRANSFORM_PRESETS,
  relightScene,
  transformSingleLayer,
} from "@/lib/ai";
import { codexProvider } from "@/lib/ai/codex";
import { geminiProvider } from "@/lib/ai/gemini";
import * as settings from "@/lib/ai/settings";
import { setCachedApiKeyStatus } from "@/lib/ai/status";
import * as tauri from "@/lib/ai/tauri";
import {
  DEFAULT_SCENE_ENV,
  describeSceneEnvironment,
  type SceneEnvironment,
} from "@/lib/scene-env";

const original = {
  mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
};
const preview = {
  mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
};
const png = (image: typeof original) =>
  new Blob([Buffer.from(image.data, "base64")], { type: image.mimeType });
const layer = {
  provider: "gemini",
  role: "prop",
  layerName: "입면",
  instruction: "수직 루버로 변경",
} as const;
const scene = { provider: "codex", env: DEFAULT_SCENE_ENV } as const;
const layerResult = { image: preview, model: "test", nativeAlpha: true };

afterEach(() => vi.restoreAllMocks());

describe("layer effect connection snapshots", () => {
  afterEach(() => setCachedApiKeyStatus(null));
  it.each(["cli", "api_key"] as const)(
    "keeps the initial %s transport while images are converted",
    async (mode) => {
      const read = vi
        .spyOn(settings, "getSettings")
        .mockReturnValue({ ...settings.DEFAULT_SETTINGS, openaiMode: mode });
      setCachedApiKeyStatus({
        openaiConfigured: true,
        openaiHint: "...1234",
        openaiRevision: "rev1",
        geminiConfigured: false,
        geminiHint: null,
      });
      const invoke = vi
        .spyOn(tauri, "invokeCancellable")
        .mockResolvedValue({ images: [preview], text: "", model: "fixture" });
      const transform = transformSingleLayer(
        { ...layer, provider: "codex" },
        { layerImage: png(original) },
      );
      const relight = relightScene(scene, {
        originalComposite: png(original),
        gradedPreview: png(preview),
      });
      read.mockReturnValue({
        ...settings.DEFAULT_SETTINGS,
        openaiMode: mode === "cli" ? "api_key" : "cli",
      });
      await Promise.all([transform, relight]);
      const cmd = mode === "cli" ? "codex_run" : "openai_api_run";
      expect(invoke.mock.calls.map(([command]) => command)).toEqual([cmd, cmd]);
    },
  );
  it("keeps a snapshot taken by the screen before layer preparation", async () => {
    const read = vi
      .spyOn(settings, "getSettings")
      .mockReturnValue({ ...settings.DEFAULT_SETTINGS, openaiMode: "cli" });
    const connection = captureConnection("codex");
    read.mockReturnValue({ ...settings.DEFAULT_SETTINGS, openaiMode: "api_key" });
    const invoke = vi
      .spyOn(tauri, "invokeCancellable")
      .mockResolvedValue({ images: [preview], text: "", model: "fixture" });
    await relightScene(scene, { originalComposite: png(original) }, undefined, connection);
    expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(["codex_run"]);
  });
});

describe("transformSingleLayer", () => {
  it("exposes unique presets for the intended layer roles", () => {
    const roles = Object.fromEntries(LAYER_TRANSFORM_PRESETS.map((p) => [p.id, p.role]));
    expect(Object.keys(roles)).toHaveLength(LAYER_TRANSFORM_PRESETS.length);
    expect(roles).toMatchObject({
      concrete: "prop",
      timber: "prop",
      brick: "prop",
      glass: "prop",
      "interior-lights": "prop",
      "autumn-foliage": "prop",
      "snow-covered": "all",
      "sunset-sky": "background",
      "night-sky": "background",
      "wet-rain-ground": "background",
    });
    for (const p of LAYER_TRANSFORM_PRESETS) {
      expect(p.label.trim()).toBeTruthy();
      expect(p.instruction.trim().length).toBeGreaterThan(0);
      expect(p.instruction.length).toBeLessThanOrEqual(800);
    }
  });

  it.each(["prop", "polygon"] as const)(
    "requests an aligned transparent %s without sending the scene",
    async (role) => {
      const extract = vi.spyOn(geminiProvider, "extractLayerImage").mockResolvedValue(layerResult);
      const signal = new AbortController().signal;
      const result = await transformSingleLayer(
        { ...layer, role },
        { layerImage: png(original), sceneContext: png(preview) },
        signal,
      );
      expect(result).toEqual(layerResult);
      expect(extract).toHaveBeenCalledExactlyOnceWith({
        snapshot: expect.objectContaining({ provider: "gemini" }),
        image: original,
        background: "transparent",
        quality: "standard",
        signal,
        prompt: expect.stringContaining(layer.instruction),
      });
      const { prompt } = extract.mock.calls[0][0];
      for (const term of [
        layer.layerName,
        "canvas dimensions",
        "pixel coordinates",
        "silhouette alignment",
        "zero alpha",
        "never draw a checkerboard",
      ]) {
        expect(prompt).toContain(term);
      }
    },
  );

  it("keeps a background opaque and protects the composition", async () => {
    const extract = vi.spyOn(codexProvider, "extractLayerImage").mockResolvedValue({
      ...layerResult,
      nativeAlpha: false,
    });
    const result = await transformSingleLayer(
      {
        provider: "codex",
        role: "background",
        layerName: "하늘",
        instruction: "노을",
        quality: "high",
      },
      { layerImage: png(original) },
    );
    expect(result.nativeAlpha).toBe(false);
    const request = extract.mock.calls[0][0];
    expect(request).toMatchObject({ background: "opaque", quality: "high", image: original });
    expect(request.prompt).toContain("composition, perspective");
    expect(request.prompt).toContain("Do not add foreground people or vehicles");
  });

  it.each([
    { layerName: " " },
    { layerName: "가".repeat(81) },
    { instruction: "" },
    { instruction: "a".repeat(801) },
    { role: "mask" },
    { quality: "low" },
    { provider: "other" },
  ])("rejects invalid transform parameters %# before reading the layer", async (patch) => {
    const params = { ...layer, ...patch } as Parameters<typeof transformSingleLayer>[0];
    await expect(transformSingleLayer(params, { layerImage: new Blob() })).rejects.toMatchObject({
      code: "bad_params",
    });
  });

  it("rejects corrupt image bytes before contacting the provider", async () => {
    const extract = vi.spyOn(geminiProvider, "extractLayerImage");
    await expect(
      transformSingleLayer(layer, { layerImage: new Blob(["bad"]) }),
    ).rejects.toMatchObject({ code: "bad_type" });
    expect(extract).not.toHaveBeenCalled();
  });

  it("stops before dispatch when cancelled during conversion", async () => {
    const controller = new AbortController();
    const extract = vi.spyOn(geminiProvider, "extractLayerImage");
    const task = transformSingleLayer(layer, { layerImage: png(original) }, controller.signal);
    controller.abort();
    await expect(task).rejects.toBe(controller.signal.reason);
    expect(extract).not.toHaveBeenCalled();
  });

  it("discards a late provider result after cancellation", async () => {
    const controller = new AbortController();
    vi.spyOn(geminiProvider, "extractLayerImage").mockImplementation(async ({ signal }) => {
      expect(signal).toBe(controller.signal);
      controller.abort();
      return layerResult;
    });
    await expect(
      transformSingleLayer(layer, { layerImage: png(original) }, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("relightScene", () => {
  it("uses Image 1 for geometry and Image 2 for lighting, preserving provider metadata", async () => {
    const env: SceneEnvironment = {
      ...DEFAULT_SCENE_ENV,
      lighting: { mode: "fixed", timeMinutes: 1252, ambient: 0.7, lightIntensity: 1.1 },
      lights: [
        {
          id: "entry",
          name: "현관",
          kind: "point",
          x: 0.26,
          y: 0.61,
          radius: 0.17,
          intensity: 1.4,
          color: "#ffb96b",
          depth: 0.6,
          enabled: true,
        },
      ],
      weather: (["rain", "snow", "fog"] as const).map((kind) => ({
        id: kind,
        kind,
        depth: "mid",
        intensity: 0.7,
        size: 1,
        wind: 0.3,
        enabled: true,
      })),
      grading: { ...DEFAULT_SCENE_ENV.grading, temperature: -15, fog: 0.3, nightGlow: 0.8 },
    };
    const output = {
      images: [preview],
      model: "test",
      text: "revised",
      partialFailure: { requested: 2, failed: 1, reasons: ["limit"] },
    };
    const edit = vi.spyOn(geminiProvider, "editImage").mockResolvedValue(output);
    const signal = new AbortController().signal;
    const extraPrompt = "입구의 조명은 부드럽게";
    const result = await relightScene(
      { provider: "gemini", env, extraPrompt, quality: "high", count: 2 },
      { originalComposite: png(original), gradedPreview: png(preview) },
      signal,
    );
    expect(edit).toHaveBeenCalledExactlyOnceWith({
      snapshot: expect.objectContaining({ provider: "gemini" }),
      image: original,
      references: [preview],
      quality: "high",
      count: 2,
      signal,
      prompt: result.prompt,
    });
    expect(result).toMatchObject({ ...output, provider: "gemini" });
    const description = describeSceneEnvironment(env);
    for (const term of ["20:52", "26%", "61%", "#ffb96b", "1.4", "rain", "snow", "fog"]) {
      expect(description).toContain(term);
    }
    expect(result.prompt).toContain(description);
    expect(result.prompt).toContain("Image 2 shows the exact target");
    expect(result.prompt).toContain("Strict:");
    expect(result.prompt).toContain("camera framing 100% identical");
    expect(result.prompt).toContain(extraPrompt);
  });

  it("allows richer surroundings in balanced mode without implying a missing preview", async () => {
    const edit = vi
      .spyOn(codexProvider, "editImage")
      .mockResolvedValue({ images: [preview], model: "test" });
    const result = await relightScene(
      { ...scene, adherence: "balanced" },
      { originalComposite: png(original) },
    );
    expect(edit.mock.calls[0][0]).toMatchObject({
      image: original,
      references: [],
      quality: "standard",
      count: 1,
    });
    expect(result.provider).toBe("codex");
    expect(result.prompt).toContain("major building masses");
    expect(result.prompt).toContain("foliage");
    expect(result.prompt).not.toMatch(/Strict:|Image 2/);
  });

  it.each([
    { count: 0 },
    { count: 3 },
    { count: 1.5 },
    { adherence: "loose" },
    { extraPrompt: "x".repeat(801) },
    {
      env: { ...DEFAULT_SCENE_ENV, lighting: { ...DEFAULT_SCENE_ENV.lighting, timeMinutes: 1440 } },
    },
  ])("rejects invalid relighting parameters %# before reading the composite", async (patch) => {
    const params = { ...scene, ...patch } as Parameters<typeof relightScene>[0];
    await expect(relightScene(params, { originalComposite: new Blob() })).rejects.toMatchObject({
      code: "bad_params",
    });
  });

  it("rejects a broken preview instead of silently dropping it", async () => {
    const edit = vi.spyOn(codexProvider, "editImage");
    await expect(
      relightScene(scene, { originalComposite: png(original), gradedPreview: new Blob() }),
    ).rejects.toMatchObject({ code: "bad_type" });
    expect(edit).not.toHaveBeenCalled();
  });

  it("preserves provider errors", async () => {
    const failure = new AiError("rate_limit", "한도 초과", 1234);
    vi.spyOn(codexProvider, "editImage").mockRejectedValue(failure);
    await expect(relightScene(scene, { originalComposite: png(original) })).rejects.toBe(failure);
  });
});
