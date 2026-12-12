// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { codexProvider } from "@/lib/ai/codex";
import { geminiProvider, MASK_LEAD } from "@/lib/ai/gemini";
import { saveSettings } from "@/lib/ai/settings";
import { setCachedApiKeyStatus } from "@/lib/ai/status";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));
// jsdom has no canvas; the conversions themselves run in tests/mask.spec.ts.
vi.mock("@/lib/client/mask", () => ({
  alphaHoleMask: vi.fn(async () => ({ mimeType: "image/png", data: "alpha-hole" })),
  pngImage: vi.fn(async () => ({ mimeType: "image/png", data: "source-png" })),
}));

const keys = {
  openaiConfigured: true,
  openaiHint: null,
  geminiConfigured: true,
  geminiHint: null,
};
const image = { mimeType: "image/jpeg", data: "source" };
const guide = { mimeType: "image/jpeg", data: "red-guide" };
const reference = { mimeType: "image/png", data: "camera-guide" };
const result = { images: [{ mimeType: "image/png", data: "out" }], text: "", model: "actual" };

function edit(width = 1024, height = 768) {
  return {
    prompt: "칠한 부분을 통창으로",
    image,
    guide,
    mask: { mimeType: "image/png", data: "binary", width, height },
    references: [reference],
    quality: "standard" as const,
    count: 1,
  };
}
const sent = () => invoke.mock.calls.find((c) => String(c[0]).endsWith("_run"))?.[1].req;

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(result);
  localStorage.clear();
  setCachedApiKeyStatus(keys);
});

describe("inpaint mask routing", () => {
  it("sends Nano Banana 3 the binary mask instead of the red guide", async () => {
    saveSettings({ geminiMode: "api_key" });
    const out = await geminiProvider.editImage(edit());
    const req = sent();
    expect(invoke.mock.calls[0][0]).toBe("gemini_api_run");
    expect(req.model).toBe("gemini-nano-banana-3");
    expect(req.mask).toEqual({ mimeType: "image/png", data: "binary" });
    expect(req.images).toEqual([image, reference]);
    expect(req.prompt).toContain(MASK_LEAD);
    expect(req.prompt).toContain("칠한 부분을 통창으로");
    expect(req.prompt).not.toContain("outlined in solid red");
    expect(out.model).toBe("actual · 정밀 마스크");
  });

  it("keeps the red guide for other Gemini models, out-of-range sizes and the CLI", async () => {
    for (const [settings, size, command] of [
      [
        { geminiMode: "api_key", geminiImageModel: "gemini-nano-banana-2.1" },
        [1024, 768],
        "gemini_api_run",
      ],
      [{ geminiMode: "api_key" }, [400, 300], "gemini_api_run"],
      [{ geminiMode: "api_key" }, [4096, 400], "gemini_api_run"],
      [{ geminiMode: "cli" }, [1024, 768], "agy_run"],
    ] as const) {
      invoke.mockClear();
      localStorage.clear();
      saveSettings(settings);
      const out = await geminiProvider.editImage(edit(size[0], size[1]));
      const req = sent();
      expect(invoke.mock.calls.at(-1)?.[0]).toBe(command);
      expect(req).not.toHaveProperty("mask");
      expect(req.images).toEqual([image, guide, reference]);
      expect(out.model).not.toContain("정밀 마스크");
    }
  });

  it("adds an alpha mask to GPT Image edits without changing the prompt or images", async () => {
    saveSettings({ openaiMode: "api_key" });
    const out = await codexProvider.editImage(edit());
    const req = sent();
    expect(invoke.mock.calls[0][0]).toBe("openai_api_run");
    expect(req.mask).toEqual({ mimeType: "image/png", data: "alpha-hole" });
    // Same format as the mask, as OpenAI requires; guide and reference unchanged.
    expect(req.images).toEqual([{ mimeType: "image/png", data: "source-png" }, guide, reference]);
    expect(req.prompt).toContain("outlined in solid red");
    expect(out.model).toBe("actual · 정밀 마스크");
  });
});

describe("4K upscale", () => {
  it("sends only the image to Nano Banana 3 over the API", async () => {
    saveSettings({ geminiMode: "api_key" });
    const out = await geminiProvider.upscaleImage({ image });
    expect(invoke.mock.calls[0][0]).toBe("gemini_api_run");
    expect(sent()).toMatchObject({ task: "upscale", images: [image], prompt: "", wantImage: true });
    expect(out.model).toBe("actual · 4K 업스케일");
  });

  it("refuses without a model call on the CLI, older models and OpenAI", async () => {
    for (const [provider, settings] of [
      [geminiProvider, { geminiMode: "cli" }],
      [geminiProvider, { geminiMode: "api_key", geminiImageModel: "gemini-nano-banana-2.1" }],
      [codexProvider, { openaiMode: "api_key" }],
    ] as const) {
      invoke.mockClear();
      localStorage.clear();
      saveSettings(settings);
      await expect(provider.upscaleImage({ image })).rejects.toMatchObject({
        code: "model_unsupported",
      });
      expect(invoke.mock.calls.some((c) => String(c[0]).endsWith("_run"))).toBe(false);
    }
  });
});
