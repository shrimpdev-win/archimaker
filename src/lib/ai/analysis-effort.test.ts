import { beforeEach, expect, it, vi } from "vitest";
import { codexProvider } from "@/lib/ai/codex";

const { invokeCancellable, settings } = vi.hoisted(() => ({
  invokeCancellable: vi.fn(),
  settings: {
    openaiMode: "cli",
    customCodexPath: "",
    codexModel: "test-model",
    codexEffort: "low",
    agyModel: "unused",
  },
}));
vi.mock("@/lib/ai/tauri", async (original) => ({
  ...(await original<typeof import("@/lib/ai/tauri")>()),
  invokeCancellable,
}));
vi.mock("@/lib/ai/settings", async (original) => ({
  ...(await original<typeof import("@/lib/ai/settings")>()),
  getSettings: () => settings,
}));
vi.mock("@/lib/ai/status", async (original) => ({
  ...(await original<typeof import("@/lib/ai/status")>()),
  loadCodexModels: async () => [{ id: "test-model", hidden: false }],
}));

beforeEach(() => {
  invokeCancellable.mockReset();
  invokeCancellable.mockResolvedValue({ text: "{}", model: "test-model" });
});

it.each([
  ["low", "medium"],
  ["medium", "medium"],
  ["high", "high"],
])("uses %s preference as %s reasoning for image analysis", async (preference, expected) => {
  settings.codexEffort = preference;
  await codexProvider.analyzeImage({
    system: "Inspect visible geometry.",
    prompt: "Describe the view.",
    image: { mimeType: "image/png", data: "fixture" },
    jsonSchema: { type: "object" },
  });
  expect(invokeCancellable.mock.calls[0][2]).toMatchObject({
    model: "test-model",
    effort: expected,
    wantImage: false,
  });
});

it("raises camera-style analyses to high when the caller asks for it", async () => {
  settings.codexEffort = "low";
  await codexProvider.analyzeImage({
    system: "Inspect visible geometry.",
    prompt: "Describe the view.",
    image: { mimeType: "image/png", data: "fixture" },
    jsonSchema: { type: "object" },
    minEffort: "high",
  });
  expect(invokeCancellable.mock.calls[0][2]).toMatchObject({ effort: "high" });
});
