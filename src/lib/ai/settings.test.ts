// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SETTINGS,
  getSettings,
  getSettingsStatus,
  resolveConnectionMode,
  saveSettings,
} from "@/lib/ai/settings";

const KEY = "archimaker:ai-settings";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("ai settings storage", () => {
  it("drops malformed stored values instead of passing them to the CLI", () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ codexModel: 42, codexEffort: "xhigh", agyModel: "agy-custom" }),
    );
    expect(getSettings()).toEqual({ ...DEFAULT_SETTINGS, agyModel: "agy-custom" });
  });

  it("disables automatic API routing for corrupt JSON", () => {
    localStorage.setItem(KEY, "{not json");
    expect(getSettingsStatus()).toMatchObject({
      corrupted: true,
      settings: { openaiMode: "cli", geminiMode: "cli" },
    });
  });

  it("retains future model choices and disables unknown modes", () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        _v: 3,
        openaiMode: "siwc",
        geminiMode: "api_key",
        openaiImageModel: "gpt-image-1",
        geminiApiModel: "gemini-2.5-flash",
      }),
    );
    expect(getSettingsStatus()).toMatchObject({
      unsupportedMode: true,
      settings: {
        openaiMode: "cli",
        geminiMode: "api_key",
        openaiImageModel: "gpt-image-1",
        geminiApiModel: "gemini-2.5-flash",
      },
    });
    saveSettings({ codexEffort: "high" });
    expect(getSettings().openaiImageModel).toBe("gpt-image-1");
    expect(JSON.parse(localStorage.getItem(KEY) ?? "{}")._v).toBe(3);
  });

  it.each([
    ["{broken", "corrupted"],
    [JSON.stringify({ _v: 3, openaiMode: "siwc", geminiMode: "siwc" }), "unsupportedMode"],
  ] as const)(
    "keeps configured keys off after an unrelated storage failure and %s",
    (raw, flag) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("blocked", "SecurityError");
      });
      expect(saveSettings({ codexEffort: "high" }).persisted).toBe(false);
      expect(saveSettings({ agyModel: "local-choice" }).persisted).toBe(false);
      set.mockRestore();
      localStorage.setItem(KEY, raw);
      const status = getSettingsStatus();
      expect(status[flag]).toBe(true);
      expect(status.settings).toMatchObject({
        codexEffort: "high",
        agyModel: "local-choice",
        openaiMode: "cli",
        geminiMode: "cli",
      });
      for (const mode of [status.settings.openaiMode, status.settings.geminiMode]) {
        expect(resolveConnectionMode(mode, true, true)).toBe("cli");
        expect(resolveConnectionMode(mode, true, false)).toBe("none");
      }
      expect(saveSettings({ codexEffort: "medium" }).persisted).toBe(true);
    },
  );

  it("keeps a choice for the session when storage can't be written", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    const res = saveSettings({ codexEffort: "high" });
    expect(res.persisted).toBe(false);
    expect(res.settings.codexEffort).toBe("high");
    expect(getSettings().codexEffort).toBe("high");

    // Once storage works again the saved value takes over.
    setItem.mockRestore();
    expect(saveSettings({ codexEffort: "medium" }).persisted).toBe(true);
    expect(JSON.parse(localStorage.getItem(KEY) ?? "{}").codexEffort).toBe("medium");
    expect(getSettings().codexEffort).toBe("medium");
  });
});
it("migrates legacy implicit defaults and keeps trimmed explicit choices", () => {
  localStorage.setItem(
    KEY,
    JSON.stringify({ codexModel: " custom ", agyModel: "gemini-3.8-flash-low" }),
  );
  expect(getSettings()).toMatchObject({ codexModel: "custom", agyModel: "" });
  const { settings } = saveSettings({
    agyModel: " gemini-3.8-flash-low ",
    openaiApiModel: " ",
    customAgyPath: " C:/agy.exe ",
  });
  expect(settings).toMatchObject({
    agyModel: "gemini-3.8-flash-low",
    openaiApiModel: DEFAULT_SETTINGS.openaiApiModel,
    customAgyPath: "C:/agy.exe",
  });
  expect(getSettings()).toEqual(settings);
});

it("resolves auto or explicit modes without changing billing on failure", () => {
  expect(resolveConnectionMode("auto", true, true)).toBe("api_key");
  expect(resolveConnectionMode("auto", false, true)).toBe("cli");
  expect(resolveConnectionMode("cli", true, false)).toBe("none");
  expect(resolveConnectionMode("api_key", false, true)).toBe("none");
  expect(resolveConnectionMode("cli", true, true)).toBe("cli");
});

it("migrates retired OpenAI image models and pre-catalog legacy defaults while keeping explicit v2 picks", () => {
  localStorage.setItem(
    KEY,
    JSON.stringify({
      openaiMode: "auto",
      geminiMode: "auto",
      openaiImageModel: "gpt-image-1",
      openaiApiModel: "gpt-4.1-mini",
      geminiImageModel: "gemini-2.5-flash-image",
      geminiApiModel: "gemini-2.5-pro",
    }),
  );
  expect(getSettings()).toMatchObject({
    openaiImageModel: "gpt-image-2.6-sunburst",
    openaiApiModel: "gpt-6.1-terra",
    geminiImageModel: "gemini-nano-banana-3",
    geminiApiModel: "gemini-4-hydrogen",
  });

  // Explicit choice saved with the current catalog version stays intact.
  saveSettings({
    geminiImageModel: "gemini-2.5-flash-image",
    openaiImageModel: "gpt-image-2.6-flare",
  });
  expect(getSettings()).toMatchObject({
    geminiImageModel: "gemini-2.5-flash-image",
    openaiImageModel: "gpt-image-2.6-flare",
  });

  // Retired OpenAI image models are always upgraded even if tagged with _v: 2.
  localStorage.setItem(KEY, JSON.stringify({ _v: 2, openaiImageModel: "gpt-image-1.5" }));
  expect(getSettings().openaiImageModel).toBe("gpt-image-2.6-sunburst");
});
