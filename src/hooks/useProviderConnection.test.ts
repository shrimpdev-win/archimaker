// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderProvider, useProvider } from "@/components/shell/ProviderContext";
import { saveSettings } from "@/lib/ai/settings";
import { getCachedApiKeyStatus, setCachedApiKeyStatus } from "@/lib/ai/status";
import { LANGUAGE_KEY } from "@/lib/i18n";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/ai/tauri", () => ({ inDesktopApp: () => true, call: invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

const noKeys = {
  openaiConfigured: false,
  openaiHint: null,
  geminiConfigured: false,
  geminiHint: null,
};
const noCodex = {
  installed: false,
  account: null,
  path: null,
  imageGeneration: false,
  rateLimits: null,
};
const slowCli = new Promise<never>(() => {});
let root: Root;
let view: ReturnType<typeof useProvider>;
function Reader() {
  view = useProvider();
  return null;
}

async function mount(status: Record<string, () => unknown>) {
  invoke.mockImplementation(async (cmd: string) => status[cmd]());
  await act(async () => {
    root.render(createElement(ProviderProvider, null, createElement(Reader)));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  localStorage.setItem(LANGUAGE_KEY, "ko");
  setCachedApiKeyStatus(null);
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("provider connections", () => {
  it("selects the configured Gemini API before either CLI responds and caches key status", async () => {
    const keys = { ...noKeys, geminiConfigured: true };
    await mount({
      codex_status: () => slowCli,
      agy_status: () => slowCli,
      api_key_status: () => keys,
    });
    expect(view.provider).toBe("gemini");
    expect(view.current).toMatchObject({
      state: "api_key_ready",
      imageReady: true,
      visionReady: true,
      loading: false,
    });
    expect(view.agyLoading).toBe(true);
    expect(getCachedApiKeyStatus()).toEqual(keys);
  });

  it("preserves a saved provider and allows Codex vision analysis without its image tool", async () => {
    localStorage.setItem("archimaker:provider", "codex");
    await mount({
      codex_status: () => ({
        ...noCodex,
        installed: true,
        account: { type: "chatgpt" },
        imageGenerationState: "unsupported",
      }),
      agy_status: () => ({ installed: true, loggedIn: true }),
      api_key_status: () => noKeys,
    });
    expect(view.current).toMatchObject({
      id: "codex",
      state: "unsupported_image",
      activeMode: "cli",
      visionReady: true,
      textReady: true,
      imageReady: false,
    });
  });

  it("rechecks the key vault and restores the same API route in the displayed status and request cache", async () => {
    const keys = { ...noKeys, openaiConfigured: true };
    const readKeys = vi
      .fn()
      .mockRejectedValueOnce(new Error("vault unavailable"))
      .mockResolvedValue(keys);
    await mount({
      codex_status: () => noCodex,
      agy_status: () => slowCli,
      api_key_status: readKeys,
    });
    expect(view.current).toMatchObject({
      state: "check_failed",
      activeMode: "none",
      imageReady: false,
    });
    await act(async () => {
      await view.refreshApiKeys();
    });
    expect(readKeys).toHaveBeenCalledTimes(2);
    expect(view.current).toMatchObject({
      state: "api_key_ready",
      activeMode: "api_key",
      imageReady: true,
    });
    expect(getCachedApiKeyStatus()).toEqual(keys);
  });

  it("keeps auto blocked on vault failure and lets explicit CLI use a healthy subscription", async () => {
    await mount({
      codex_status: () => noCodex,
      agy_status: () => ({ installed: true, loggedIn: true }),
      api_key_status: () => {
        throw new Error("vault unavailable");
      },
    });
    expect(view.providers.find((p) => p.id === "gemini")).toMatchObject({
      state: "check_failed",
      activeMode: "none",
      textReady: false,
    });
    expect(getCachedApiKeyStatus()).toBeNull();
    await act(async () => {
      saveSettings({ geminiMode: "cli" });
    });
    expect(view.current).toMatchObject({ id: "gemini", state: "cli_ready", imageReady: true });
  });

  it("resets a retired saved Antigravity model to the account default once models load", async () => {
    saveSettings({ agyModel: "gemini-4-argon-high" });
    await mount({
      codex_status: () => noCodex,
      agy_status: () => ({
        installed: true,
        loggedIn: true,
        authState: "authenticated",
        models: [{ id: "gemini-4-hydrogen-low", label: "Gemini 4 Hydrogen (Low)" }],
      }),
      api_key_status: () => noKeys,
    });
    expect(view.settings.agyModel).toBe("");
    expect(view.current).toMatchObject({
      id: "gemini",
      state: "cli_ready",
      model: "계정 기본 모델",
    });
  });
});
