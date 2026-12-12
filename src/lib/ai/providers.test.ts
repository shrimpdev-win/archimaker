import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { edit } from "@/lib/ai";
import { codexProvider } from "@/lib/ai/codex";
import { geminiProvider } from "@/lib/ai/gemini";
import * as settings from "@/lib/ai/settings";
import { setCachedApiKeyStatus } from "@/lib/ai/status";
import { abortError } from "@/lib/ai/tauri";

const { call, invokeCancellable } = vi.hoisted(() => ({
  call: vi.fn(),
  invokeCancellable: vi.fn(),
}));
vi.mock("@/lib/ai/tauri", async (original) => ({
  ...(await original<typeof import("@/lib/ai/tauri")>()),
  call,
  invokeCancellable,
}));

const image = { mimeType: "image/png", data: "test-image" };
const result = { images: [image], text: "", revisedPrompts: [], model: "test" };
const request = {
  prompt: "house",
  aspectRatio: "16:9",
  quality: "draft",
  count: 2,
  references: [],
} as const;

beforeEach(() => {
  call.mockReset();
  invokeCancellable.mockReset();
  setCachedApiKeyStatus({
    openaiConfigured: false,
    geminiConfigured: false,
    openaiHint: null,
    geminiHint: null,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const keys = {
  openaiConfigured: true,
  geminiConfigured: true,
  openaiHint: null,
  geminiHint: null,
};
const layers = [image, { ...image, data: "tree" }, { ...image, data: "car" }];
const split = { image, prompt: "Return separate layers in order." };

describe("native layer decomposition", () => {
  it("resolves a cold API key cache and collects every NB3 layer in one turn", async () => {
    setCachedApiKeyStatus(null);
    call.mockResolvedValueOnce(keys);
    invokeCancellable.mockResolvedValueOnce({ ...result, images: layers, text: "layers" });
    expect(await geminiProvider.canDecompose()).toBe(true);
    expect(call).toHaveBeenCalledWith("api_key_status");
    expect(await geminiProvider.decomposeImage(split)).toEqual({
      images: layers,
      text: "layers",
      model: "test",
      nativeMultiLayer: true,
    });
    expect(call).toHaveBeenCalledTimes(1);
    expect(invokeCancellable).toHaveBeenCalledTimes(1);
    const [command, , payload] = invokeCancellable.mock.calls[0];
    expect(command).toBe("gemini_api_run");
    expect(payload).toMatchObject({
      task: "decompose",
      prompt: split.prompt,
      images: [image],
      wantImage: true,
    });
    expect(payload).not.toHaveProperty("background");
  });

  it("preserves one returned plate for fallback detection and rejects empty output", async () => {
    setCachedApiKeyStatus(keys);
    invokeCancellable
      .mockResolvedValueOnce(result)
      .mockResolvedValueOnce({ ...result, images: [] });
    expect(await geminiProvider.decomposeImage(split)).toMatchObject({
      images: [image],
      nativeMultiLayer: false,
    });
    await expect(geminiProvider.decomposeImage(split)).rejects.toMatchObject({
      code: "image_count_mismatch",
    });
  });

  it("does not advertise native decomposition for subscriptions, OpenAI or older Gemini", async () => {
    expect(await geminiProvider.canDecompose()).toBe(false);
    setCachedApiKeyStatus(keys);
    expect(await codexProvider.canDecompose()).toBe(false);
    const get = vi.spyOn(settings, "getSettings");
    get.mockReturnValue({ ...settings.DEFAULT_SETTINGS, geminiMode: "cli" });
    expect(await geminiProvider.canDecompose()).toBe(false);
    get.mockReturnValue({
      ...settings.DEFAULT_SETTINGS,
      geminiImageModel: "gemini-nano-banana-2.1",
    });
    expect(await geminiProvider.canDecompose()).toBe(false);
    invokeCancellable.mockResolvedValueOnce(result);
    await geminiProvider.extractLayerImage({ ...split, background: "transparent" });
    expect(invokeCancellable.mock.calls[0][2]).toMatchObject({
      model: "gemini-nano-banana-2.1",
      background: "transparent",
    });
  });

  it("respects cancellation while checking for native support", async () => {
    setCachedApiKeyStatus(null);
    call.mockImplementationOnce(() => new Promise(() => {}));
    const abort = new AbortController();
    const pending = geminiProvider.canDecompose(abort.signal);
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(invokeCancellable).not.toHaveBeenCalled();
  });

  it("opts in to multiple agy paths only for an explicit multi-image call", async () => {
    invokeCancellable.mockResolvedValueOnce({ ...result, images: layers });
    await geminiProvider.decomposeImage(split);
    const [command, , payload] = invokeCancellable.mock.calls[0];
    expect(command).toBe("agy_run");
    expect(payload.allowMultiple).toBe(true);
    expect(payload.prompt).toContain("in layer order");
    expect(payload.prompt).not.toContain("exactly one image");
  });
});

describe.each([codexProvider, geminiProvider])("$id individual layers", (provider) => {
  it.each(["transparent", "opaque"] as const)(
    "forwards %s only on the direct API",
    async (background) => {
      setCachedApiKeyStatus(keys);
      invokeCancellable.mockResolvedValue(result);
      const out = await provider.extractLayerImage({
        image,
        background,
        prompt: "tree",
        quality: "draft",
      });
      expect(out).toEqual({
        image,
        model: result.model,
        nativeAlpha: background === "transparent",
      });
      const [command, , payload] = invokeCancellable.mock.calls[0];
      expect(command).toBe(provider.id === "codex" ? "openai_api_run" : "gemini_api_run");
      expect(payload).toMatchObject({
        background,
        quality: "draft",
        images: [image],
        wantImage: true,
      });
      expect(payload).not.toHaveProperty("task");
      expect(payload.prompt).not.toContain("#FF00FF");
    },
  );

  it.each(["transparent", "opaque"] as const)(
    "requests %s in the CLI render prompt",
    async (background) => {
      invokeCancellable.mockResolvedValue(result);
      const out = await provider.extractLayerImage({ image, background, prompt: "tree" });
      expect(out.nativeAlpha).toBe(false);
      const [command, , payload] = invokeCancellable.mock.calls[0];
      expect(command).toBe(provider.id === "codex" ? "codex_run" : "agy_run");
      expect(payload).not.toHaveProperty("background");
      expect(payload).not.toHaveProperty("allowMultiple");
      expect(payload.prompt).toContain("same aspect ratio and framing");
      if (background === "transparent") {
        expect(payload.prompt).toContain("transparent PNG");
        expect(payload.prompt).toContain("#FF00FF");
      } else {
        expect(payload.prompt).toContain("fully opaque");
        expect(payload.prompt).not.toContain("#FF00FF");
      }
    },
  );

  it("rejects a multi-image reply to a single prop request", async () => {
    invokeCancellable.mockResolvedValue({ ...result, images: layers });
    await expect(
      provider.extractLayerImage({ ...split, background: "transparent" }),
    ).rejects.toMatchObject({
      code: "image_count_mismatch",
    });
  });
});

describe.each([codexProvider, geminiProvider])("$id image batches", (provider) => {
  it("retains completed images when a different image fails", async () => {
    invokeCancellable
      .mockResolvedValueOnce(result)
      .mockRejectedValueOnce(new Error("generation failed"));
    const output = await provider.generateImage({ ...request, references: [] });
    expect(output.images).toEqual([image]);
  });

  it("rejects a cancelled batch even if one image completed before cancellation", async () => {
    const controller = new AbortController();
    let fail: (reason: DOMException) => void = () => {};
    invokeCancellable.mockResolvedValueOnce(result).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    const output = provider.generateImage({
      ...request,
      references: [],
      signal: controller.signal,
    });
    const cancelled = expect(output).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    fail(abortError());
    await cancelled;
  });

  it("surfaces an error when all image requests fail", async () => {
    const failure = new Error("generation failed");
    invokeCancellable.mockRejectedValue(failure);
    await expect(provider.generateImage({ ...request, references: [] })).rejects.toBe(failure);
  });
});

describe.each([codexProvider, geminiProvider])("$id edit framing at IPC", (provider) => {
  const source = () =>
    new Blob(
      [
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=",
          "base64",
        ),
      ],
      { type: "image/png" },
    );

  async function requestEdit(params: Record<string, unknown>, mask = false) {
    invokeCancellable.mockResolvedValue(result);
    await edit(
      { provider: provider.id, ...params },
      { image: source(), ...(mask ? { guide: source() } : {}) },
    );
    return invokeCancellable.mock.calls[0][2].prompt as string;
  }

  it.each(["closer", "wider", "frontal"])("allows %s through the final wrapper", async (camera) => {
    const prompt = await requestEdit({ mode: "transform", selections: { camera } });
    expect(prompt).toContain("Follow the requested viewpoint and framing changes");
    expect(prompt).toContain("same aspect ratio as the first attached image");
    expect(prompt).not.toContain("same aspect ratio and framing");
    expect(prompt).not.toContain("camera position, framing and composition unchanged");
  });

  it("allows a camera spec to reframe the source", async () => {
    const prompt = await requestEdit({ mode: "transform", camera: { distance: "context" } });
    expect(prompt).toContain("Follow the requested viewpoint and framing changes");
    expect(prompt).not.toContain("same aspect ratio and framing");
  });

  it("allows a free-text camera request without inferring intent from language", async () => {
    const prompt = await requestEdit({
      mode: "transform",
      prompt: "건물 가까이 다가가서 입구를 확대해 주세요",
    });
    expect(prompt).toContain("건물 가까이 다가가서 입구를 확대해 주세요");
    expect(prompt).toContain("unless a change above explicitly requires otherwise");
    expect(prompt).toContain("Follow the requested viewpoint and framing changes");
    expect(prompt).not.toContain("same aspect ratio and framing");
  });

  it("preserves the camera and source framing for a lighting-only transform", async () => {
    const prompt = await requestEdit({ mode: "transform", selections: { time: "night" } });
    expect(prompt).toContain("camera position, framing and composition unchanged");
    expect(prompt).toContain("unless a change above explicitly requires otherwise");
    expect(prompt).toContain("Preserve unrequested framing");
  });

  it("retains inpaint region and framing protections", async () => {
    const prompt = await requestEdit({ mode: "inpaint", prompt: "wood door" }, true);
    expect(prompt).toContain("ONLY inside the marked region");
    expect(prompt).toContain("same framing and no red marks");
    expect(prompt).toContain("same aspect ratio and framing as the first attached image");
  });

  it("keeps a depth map aligned with the source", async () => {
    const prompt = await requestEdit({ mode: "depth" });
    expect(prompt).toContain("exactly the same framing and aspect ratio as the input");
    expect(prompt).toContain("same aspect ratio and framing as the first attached image");
  });
});

describe("guide diagram warning", () => {
  const guide = { mimeType: "image/png", data: "guide" };
  const sentPrompt = () => (invokeCancellable.mock.calls[0][2] as { prompt: string }).prompt;

  it("tells Gemini not to draw the guide's grid, outlines or frame blocks", async () => {
    invokeCancellable.mockResolvedValue(result);
    await geminiProvider.generateImage({
      ...request,
      references: [],
      count: 1,
      guide,
      guideSource: "generated",
    });
    expect(sentPrompt()).toContain("Image 1 is only a camera diagram");
  });

  it.each(["photo", "photo-edges", undefined] as const)(
    "avoids diagram instructions for %s",
    async (guideSource) => {
      invokeCancellable.mockResolvedValue(result);
      await geminiProvider.generateImage({
        ...request,
        references: [],
        count: 1,
        guide,
        guideSource,
      });
      expect(sentPrompt()).not.toContain("camera diagram");
    },
  );

  it("adds nothing without a guide, and leaves Codex unchanged", async () => {
    invokeCancellable.mockResolvedValue(result);
    await geminiProvider.generateImage({ ...request, references: [], count: 1 });
    expect(sentPrompt()).not.toContain("camera diagram");
    invokeCancellable.mockClear();
    await codexProvider.generateImage({ ...request, references: [], count: 1, guide });
    expect(sentPrompt()).not.toContain("camera diagram");
  });
});
