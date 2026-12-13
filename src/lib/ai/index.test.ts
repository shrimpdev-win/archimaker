import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AiError,
  blobToInline,
  DecomposePartialError,
  decomposeLayers,
  describe as describeImage,
  edit,
  extractPropLayer,
  generate,
  planLayers,
} from "@/lib/ai";
import { codexProvider } from "@/lib/ai/codex";
import { geminiProvider } from "@/lib/ai/gemini";
import * as settings from "@/lib/ai/settings";
import { normalizeCamera } from "@/lib/camera/spec";
import { DEFAULT_ARCH_LAYER_PLAN } from "@/lib/layers";
import { cameraSpecFromView } from "@/lib/scene3d/math";

describe.each([codexProvider, geminiProvider])("3D control request via $id", (provider) => {
  afterEach(() => vi.restoreAllMocks());

  it.each(["perspective", undefined])("reaches the provider with view=%s", async (view) => {
    const imageData =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=";
    const image = new Blob([Buffer.from(imageData, "base64")], { type: "image/png" });
    const output = { images: [{ mimeType: "image/png", data: imageData }], model: "test" };
    const editImage = vi.spyOn(provider, "editImage").mockResolvedValue(output);
    const camera = normalizeCamera(
      cameraSpecFromView({ heightM: 35, focalMm: 24, pitchDeg: -30, verticalsCorrected: true }),
    );

    const initial = {
      ...settings.DEFAULT_SETTINGS,
      openaiMode: "cli" as const,
      geminiMode: "cli" as const,
    };
    const get = vi.spyOn(settings, "getSettings").mockReturnValue(initial);
    const pending = edit(
      {
        mode: "control",
        provider: provider.id,
        prompt: "3D 모델의 구도를 유지한 주택",
        control: "sketch",
        adherence: "balanced",
        ...(view ? { view } : {}),
        camera,
        quality: "standard",
        count: 1,
      },
      { image, references: [] },
    );

    get.mockReturnValue({
      ...settings.DEFAULT_SETTINGS,
      openaiMode: "api_key",
      geminiMode: "api_key",
    });
    const result = await pending;
    expect(editImage).toHaveBeenCalledExactlyOnceWith({
      snapshot: expect.objectContaining({ settings: initial }),
      prompt: expect.stringContaining("Camera: drone (30 m)"),
      image: { mimeType: "image/png", data: imageData },
      guide: undefined,
      references: [],
      quality: "standard",
      count: 1,
      signal: undefined,
    });
    expect(result).toMatchObject({ ...output, provider: provider.id });
    expect(result.prompt).toContain("24 mm wide-angle lens");
    if (view) expect(result.prompt).toContain("View: eye-level exterior perspective");
    else expect(result.prompt).not.toContain("View:");
  });
});

describe("inpaint mask contract", () => {
  afterEach(() => vi.restoreAllMocks());
  const png1x1 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=";
  const png2x1 =
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAAAAADRSSBWAAAAC0lEQVR4nGNgYAAAAAMAAbitOmMAAAAASUVORK5CYII=";
  const blob = (b64: string) => new Blob([Buffer.from(b64, "base64")], { type: "image/png" });
  const params = {
    mode: "inpaint",
    provider: "gemini",
    prompt: "창호 변경",
    quality: "standard",
    count: 1,
  } as const;

  it("passes a same-size PNG mask with its size to the provider", async () => {
    const editImage = vi
      .spyOn(geminiProvider, "editImage")
      .mockResolvedValue({ images: [{ mimeType: "image/png", data: png1x1 }], model: "m" });
    await edit(params, { image: blob(png1x1), guide: blob(png1x1), mask: blob(png1x1) });
    expect(editImage.mock.calls[0][0].mask).toEqual({
      mimeType: "image/png",
      data: png1x1,
      width: 1,
      height: 1,
    });
  });

  it("rejects a mask without a guide, outside inpaint, or of another size", async () => {
    const editImage = vi.spyOn(geminiProvider, "editImage");
    const cases: [unknown, Parameters<typeof edit>[1]][] = [
      [params, { image: blob(png1x1), mask: blob(png1x1) }],
      [
        { ...params, mode: "control", control: "sketch" },
        { image: blob(png1x1), mask: blob(png1x1) },
      ],
      [params, { image: blob(png1x1), guide: blob(png1x1), mask: blob(png2x1) }],
    ];
    for (const [p, files] of cases) {
      await expect(edit(p, files)).rejects.toMatchObject({ code: "bad_params" });
    }
    expect(editImage).not.toHaveBeenCalled();
  });
});

describe("input and output contracts", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const input = () =>
    new Blob(
      [
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=",
          "base64",
        ),
      ],
      { type: "image/png" },
    );
  it("preserves six recoverable camera fields", async () => {
    const cameraSpec = {
      height: "eye",
      projection: "typo",
      azimuth: "front",
      lens: "normal",
      distance: "full",
      composition: "center",
      verticals: "corrected",
    };
    vi.spyOn(codexProvider, "analyzeImage").mockResolvedValue({
      model: "test",
      json: {
        cameraSpec,
        summary: "집",
        imageKind: "photo",
        buildingType: "house",
        style: "",
        massing: "",
        facade: "",
        materials: [],
        colorPalette: [],
        lighting: "",
        camera: "",
        context: "",
        notableFeatures: [],
        promptEn: " a house ",
        promptKo: "  \n",
      },
    });
    const res = await describeImage({ provider: "codex" }, input());
    expect(res.result.cameraSpec).toEqual({ ...cameraSpec, projection: "unknown" });
    expect(res.result.promptEn).toBe("a house");
    expect(res.result.promptKo).toBe("");
  });
  it("checks byte budget before reading and pixels before decode", async () => {
    const arrayBuffer = vi.fn(),
      decode = vi.fn();
    vi.stubGlobal("createImageBitmap", decode);
    await expect(
      blobToInline({ size: 40 * 1024 * 1024, arrayBuffer } as unknown as Blob),
    ).rejects.toMatchObject({ code: "too_large" });
    expect(arrayBuffer).not.toHaveBeenCalled();
    const big = new Uint8Array(await input().arrayBuffer());
    new DataView(big.buffer).setUint32(16, 16385);
    await expect(blobToInline(new Blob([big]))).rejects.toMatchObject({ code: "too_large" });
    expect(decode).not.toHaveBeenCalled();
  });
  it("enforces the native total attachment budget before any read or decode", async () => {
    const arrayBuffer = vi.fn();
    const photo = { size: 22 * 1024 * 1024, arrayBuffer } as unknown as Blob;
    await expect(
      generate({ provider: "codex", prompt: "house" }, [photo, photo, photo]),
    ).rejects.toMatchObject({ code: "too_large" });
    await expect(
      edit(
        { provider: "codex", mode: "control", prompt: "house", control: "canny" },
        { image: photo, references: [photo, photo] },
      ),
    ).rejects.toMatchObject({ code: "too_large" });
    expect(arrayBuffer).not.toHaveBeenCalled();
  });
  it("uses display dimensions for EXIF-swapped axes and releases rejected bitmaps", async () => {
    const close = vi.fn();
    const decoder = vi
      .fn()
      .mockResolvedValueOnce({ width: 1, height: 2, close })
      .mockResolvedValueOnce({ width: 3, height: 2, close });
    vi.stubGlobal("createImageBitmap", decoder);
    const header = new Uint8Array(await input().arrayBuffer());
    new DataView(header.buffer).setUint32(16, 2);
    const blob = new Blob([header]);
    await expect(blobToInline(blob)).resolves.toMatchObject({ width: 1, height: 2 });
    await expect(blobToInline(blob)).rejects.toMatchObject({ code: "bad_type" });
    expect(close).toHaveBeenCalledTimes(2);
  });
  it("rejects corrupt compressed data when the desktop decoder fails", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("decode")));
    await expect(blobToInline(input())).rejects.toMatchObject({ code: "bad_type" });
  });
  it("checks edit attachment roles before invoking the provider", async () => {
    const run = vi.spyOn(codexProvider, "editImage");
    const params = { provider: "codex", prompt: "house", mode: "control", control: "canny" };
    await expect(edit({ ...params, guide: "strict" }, { image: input() })).rejects.toMatchObject({
      code: "bad_params",
    });
    await expect(edit(params, { image: input(), guide: input() })).rejects.toMatchObject({
      code: "bad_params",
    });
    await expect(
      edit({ provider: "codex", mode: "depth" }, { image: input(), references: [input()] }),
    ).rejects.toMatchObject({ code: "too_many" });
    expect(run).not.toHaveBeenCalled();
  });
});
describe("architectural layer planning and extraction", () => {
  afterEach(() => vi.restoreAllMocks());
  const image = {
    mimeType: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=",
  };
  const input = new Blob([Buffer.from(image.data, "base64")], { type: image.mimeType });
  const layers = DEFAULT_ARCH_LAYER_PLAN.slice(0, 3);
  const params = { provider: "gemini", layers } as const;
  const extracted = { image, model: "fixture", nativeAlpha: true };
  it("requests a strict plan, validates order, ids and user limits", async () => {
    const analyze = vi
      .spyOn(geminiProvider, "analyzeImage")
      .mockResolvedValue({ model: "m", json: { layers } });
    expect((await planLayers({ provider: "gemini", maxLayers: 3 }, input)).layers).toEqual(layers);
    expect(analyze.mock.calls[0][0].jsonSchema).toMatchObject({
      additionalProperties: false,
      properties: {
        layers: {
          maxItems: 3,
          items: { additionalProperties: false, required: ["id", "name", "role", "description"] },
        },
      },
    });
    for (const bad of [
      [...layers].reverse(),
      [layers[0], layers[1], layers[1]],
      layers.slice(0, 2),
      DEFAULT_ARCH_LAYER_PLAN,
    ]) {
      analyze.mockResolvedValueOnce({ model: "m", json: { layers: bad } });
      await expect(planLayers({ provider: "gemini", maxLayers: 3 }, input)).rejects.toMatchObject({
        code: "bad_json",
      });
    }
    await expect(
      decomposeLayers({ ...params, layers: layers.slice(1) }, input),
    ).rejects.toMatchObject({ code: "bad_params" });
  });
  it("maps all native images in order and flags missing outputs without re-billing", async () => {
    vi.spyOn(geminiProvider, "canDecompose").mockResolvedValue(true);
    const native = vi.spyOn(geminiProvider, "decomposeImage").mockResolvedValue({
      model: "NB3",
      images: [image, { ...image, data: "second" }],
      nativeMultiLayer: true,
    });
    const extract = vi.spyOn(geminiProvider, "extractLayerImage");
    const out = await decomposeLayers(params, input);
    expect(native).toHaveBeenCalledTimes(1);
    expect(native.mock.calls[0][0].prompt).toContain("Layer 2: ");
    expect(out.strategy).toBe("native");
    expect(out.layers.map((l) => l.name)).toEqual(layers.slice(0, 2).map((l) => l.name));
    expect(out.layers[1].image.data).toBe("second");
    expect(out.partialWarnings).toHaveLength(1);
    expect(extract).not.toHaveBeenCalled();
  });
  it("falls back on a single image, restores first, limits concurrency, keeps successful props", async () => {
    vi.spyOn(geminiProvider, "canDecompose").mockResolvedValue(true);
    vi.spyOn(geminiProvider, "decomposeImage").mockResolvedValue({
      model: "NB3",
      images: [image],
      nativeMultiLayer: false,
    });
    let live = 0,
      peak = 0;
    const extract = vi
      .spyOn(geminiProvider, "extractLayerImage")
      .mockImplementation(async ({ prompt, background }) => {
        peak = Math.max(peak, ++live);
        await Promise.resolve();
        live--;
        if (background === "transparent" && prompt.includes("조경·수목")) throw new Error("failed");
        return extracted;
      });
    const progress = vi.fn();
    const out = await decomposeLayers(
      { ...params, layers: DEFAULT_ARCH_LAYER_PLAN },
      input,
      progress,
    );
    expect(out.strategy).toBe("individual");
    expect(peak).toBe(2);
    expect(extract.mock.calls.map(([v]) => v.background)).toEqual([
      "opaque",
      "transparent",
      "transparent",
      "transparent",
    ]);
    expect(out.layers.map((l) => l.id)).toEqual(["bg", "prop-1", "prop-3"]);
    expect(out.partialWarnings[0]).toContain("조경·수목");
    expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ done: 4, total: 4 }));
  });
  it("asks before switching to per-layer calls and honours a decline", async () => {
    vi.spyOn(geminiProvider, "canDecompose").mockResolvedValue(true);
    vi.spyOn(geminiProvider, "decomposeImage").mockResolvedValue({
      images: [image],
      model: "NB3",
      nativeMultiLayer: false,
    });
    const extract = vi.spyOn(geminiProvider, "extractLayerImage");
    const confirm = vi.fn().mockResolvedValue(false);
    await expect(
      decomposeLayers(params, input, undefined, undefined, { onConfirmIndividual: confirm }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(confirm).toHaveBeenCalledExactlyOnceWith(layers.length);
    expect(extract).not.toHaveBeenCalled();
  });

  it("returns the background and the successful sibling of a fatal request", async () => {
    vi.spyOn(geminiProvider, "canDecompose").mockResolvedValue(false);
    vi.spyOn(geminiProvider, "extractLayerImage")
      .mockResolvedValueOnce(extracted)
      .mockRejectedValueOnce(new AiError("api_consent_required", "consent"))
      .mockResolvedValue(extracted);
    const work = decomposeLayers(params, input);
    await expect(work).rejects.toBeInstanceOf(DecomposePartialError);
    await expect(work).rejects.toBeInstanceOf(AiError);
    await expect(work).rejects.toMatchObject({
      code: "api_consent_required",
      partialLayers: [{ id: layers[0].id }, { id: layers[2].id }],
      partialWarnings: [],
    });
  });

  it.each([0, 1])(
    "preserves successful siblings on native cancellation at position %i",
    async (position) => {
      const ctrl = new AbortController();
      vi.spyOn(geminiProvider, "canDecompose").mockResolvedValue(false);
      const extract = vi
        .spyOn(geminiProvider, "extractLayerImage")
        .mockResolvedValueOnce(extracted);
      if (position === 1) extract.mockResolvedValueOnce(extracted);
      extract
        .mockRejectedValueOnce(
          position === 0
            ? new DOMException("native", "AbortError")
            : new AiError("aborted", "native"),
        )
        .mockResolvedValue(extracted);
      const work = decomposeLayers(params, input, undefined, ctrl.signal);
      await expect(work).rejects.toBeInstanceOf(DecomposePartialError);
      await expect(work).rejects.toMatchObject({
        code: "aborted",
        partialLayers: [{ id: layers[0].id }, { id: layers[2 - position].id }],
        partialWarnings: [],
      });
      expect(ctrl.signal.aborted).toBe(false);
      expect(extract).toHaveBeenCalledTimes(3);
    },
  );

  it("does not publish partial results on caller cancellation during a pair", async () => {
    const ctrl = new AbortController();
    vi.spyOn(geminiProvider, "canDecompose").mockResolvedValue(false);
    vi.spyOn(geminiProvider, "extractLayerImage")
      .mockResolvedValueOnce(extracted)
      .mockResolvedValueOnce(extracted)
      .mockImplementationOnce(async () => {
        ctrl.abort();
        throw new DOMException("caller", "AbortError");
      });
    const work = decomposeLayers(params, input, undefined, ctrl.signal);
    await expect(work).rejects.toMatchObject({ name: "AbortError" });
    await expect(work).rejects.not.toBeInstanceOf(DecomposePartialError);
  });

  it("stops before billing the next batch if the connection changes", async () => {
    const get = vi
      .spyOn(settings, "getSettings")
      .mockReturnValue({ ...settings.DEFAULT_SETTINGS, geminiMode: "cli" });
    vi.spyOn(geminiProvider, "canDecompose").mockResolvedValue(false);
    const extract = vi.spyOn(geminiProvider, "extractLayerImage").mockImplementation(async () => {
      get.mockReturnValue({ ...settings.DEFAULT_SETTINGS, geminiMode: "api_key" });
      return extracted;
    });
    await expect(decomposeLayers(params, input)).rejects.toMatchObject({
      code: "connection_changed",
    });
    expect(extract).toHaveBeenCalledTimes(1);
  });
  it("does not retry errors or continue after abort", async () => {
    vi.spyOn(geminiProvider, "canDecompose").mockResolvedValueOnce(true).mockResolvedValue(false);
    vi.spyOn(geminiProvider, "decomposeImage").mockRejectedValue(new Error("quota"));
    const ctrl = new AbortController();
    const extract = vi.spyOn(geminiProvider, "extractLayerImage").mockImplementation(async () => {
      ctrl.abort();
      return extracted;
    });
    await expect(decomposeLayers(params, input)).rejects.toThrow("quota");
    expect(extract).not.toHaveBeenCalled();
    await expect(decomposeLayers(params, input, undefined, ctrl.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(extract).toHaveBeenCalledTimes(1);
  });
  it("isolates one named prop and rejects blank names", async () => {
    const extract = vi.spyOn(codexProvider, "extractLayerImage").mockResolvedValue(extracted);
    await expect(
      extractPropLayer({ provider: "codex", propName: "  " }, input),
    ).rejects.toMatchObject({ code: "bad_params" });
    const out = await extractPropLayer({ provider: "codex", propName: "오른쪽 벤치" }, input);
    expect(out).toMatchObject({ name: "오른쪽 벤치", image, role: "prop" });
    expect(extract).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        background: "transparent",
        prompt: expect.stringContaining("오른쪽 벤치"),
      }),
    );
  });
});
describe("generate() guide contract (Phase 2)", () => {
  it("throws bad_params when guide !== 'off' and no guide Blob is provided", async () => {
    await expect(
      generate(
        {
          provider: "gemini",
          prompt: "경사지 주택",
          guide: "balanced",
        },
        { references: [] },
      ),
    ).rejects.toMatchObject({
      code: "bad_params",
    } satisfies Partial<AiError>);
  });

  it("limits references to 3 when guide is enabled, 4 when disabled", async () => {
    const fakeBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    await expect(
      generate(
        {
          provider: "gemini",
          prompt: "경사지 주택",
          guide: "balanced",
        },
        { guide: fakeBlob, references: [fakeBlob, fakeBlob, fakeBlob, fakeBlob] },
      ),
    ).rejects.toMatchObject({
      code: "too_many",
    } satisfies Partial<AiError>);
  });
});
