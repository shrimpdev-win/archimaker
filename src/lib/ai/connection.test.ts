// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureConnection, guardLayerConnection } from "@/lib/ai";
import { codexProvider } from "@/lib/ai/codex";
import { AGY_ANALYSIS_MODEL, geminiProvider } from "@/lib/ai/gemini";
import { DEFAULT_SETTINGS, saveSettings } from "@/lib/ai/settings";
import {
  agyReady,
  codexReady,
  codexTextReady,
  deleteApiKey,
  getCachedApiKeyStatus,
  loadAgyStatus,
  loadApiKeyStatus,
  loadCodexModels,
  loadCodexStatus,
  openAgyLogin,
  openOfficialUrl,
  pickCliExecutable,
  saveApiKey,
  setCachedApiKeyStatus,
  startCodexLogin,
  testApiKey,
} from "@/lib/ai/status";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));
const noKeys = {
  openaiConfigured: false,
  openaiHint: null,
  geminiConfigured: false,
  geminiHint: null,
};
const bothKeys = { ...noKeys, openaiConfigured: true, geminiConfigured: true };
const image = { mimeType: "image/png", data: "fixture" };
const result = { images: [image], text: "{}", revisedPrompts: [], model: "actual" };
const options = {
  prompt: "house",
  aspectRatio: "4:3" as const,
  quality: "draft" as const,
  count: 2,
  references: [image],
};

beforeEach(() => {
  invoke.mockReset();
  localStorage.clear();
  setCachedApiKeyStatus(null);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe.each([
  {
    p: codexProvider,
    key: "openai" as const,
    cli: "codex",
    mode: "openaiMode" as const,
    path: "customCodexPath" as const,
    apiText: DEFAULT_SETTINGS.openaiApiModel,
    apiImage: DEFAULT_SETTINGS.openaiImageModel,
  },
  {
    p: geminiProvider,
    key: "gemini" as const,
    cli: "agy",
    mode: "geminiMode" as const,
    path: "customAgyPath" as const,
    apiText: DEFAULT_SETTINGS.geminiApiModel,
    apiImage: DEFAULT_SETTINGS.geminiImageModel,
  },
])("$key transport", ({ p, key, cli, mode, path, apiText, apiImage }) => {
  it("loads key status once, selects the API image model and preserves attachment ordering", async () => {
    invoke.mockImplementation(async (cmd) => (cmd === "api_key_status" ? bothKeys : result));
    const out = await p.generateImage(options);
    expect(invoke.mock.calls.map((c) => c[0])).toEqual([
      "api_key_status",
      "register_input_images",
      `${key}_api_run`,
      `${key}_api_run`,
    ]);
    expect(invoke.mock.calls[2][1].req).toMatchObject({
      model: apiImage,
      images: [image],
      quality: "draft",
      aspectRatio: "4:3",
      wantImage: true,
    });
    expect(invoke.mock.calls[2][1].req.prompt).not.toMatch(
      /subagent|built-in image generation tool/,
    );
    expect(invoke.mock.calls[2][1].req).not.toHaveProperty("customPath");
    expect(out.images).toEqual([image, image]);
    expect(out.model).toBe("actual");
  });
  it("uses the API text model and native strict schema for visual analysis", async () => {
    saveSettings({ [mode]: "api_key" });
    setCachedApiKeyStatus(bothKeys);
    invoke.mockResolvedValue(result);
    const schema = { type: "object" };
    const out = await p.analyzeImage({
      prompt: "inspect",
      system: "architect",
      image,
      jsonSchema: schema,
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0][1].req).toMatchObject({
      prompt: "inspect",
      system: "architect",
      outputSchema: schema,
      images: [image],
      wantImage: false,
      model: apiText,
    });
    expect(out.json).toEqual({});
  });
  it("does not silently switch from explicitly chosen API billing when a key is absent", async () => {
    saveSettings({ [mode]: "api_key" });
    invoke.mockResolvedValue(noKeys);
    await expect(p.generateText({ prompt: "x", system: "y" })).rejects.toMatchObject({
      code: "api_key_missing",
    });
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(["api_key_status"]);
  });
  it("does not retry a failed API request on the subscription", async () => {
    setCachedApiKeyStatus(bothKeys);
    invoke.mockRejectedValue({ code: "provider_unavailable", message: "capacity" });
    await expect(p.generateText({ prompt: "x", system: "y" })).rejects.toMatchObject({
      code: "provider_unavailable",
    });
    expect(invoke.mock.calls.map((c) => c[0])).toEqual([`${key}_api_run`]);
  });
  it("uses CLI defaults and a custom path only when provided", async () => {
    saveSettings({ [mode]: "cli", [path]: "  C:/bin/local.exe  " });
    invoke.mockResolvedValue(result);
    await p.generateText({ prompt: "x", system: "y" });
    expect(invoke.mock.calls.map((c) => c[0])).toEqual([`${cli}_run`]);
    expect(invoke.mock.calls[0][1].req).not.toHaveProperty("model");
    expect(invoke.mock.calls[0][1].req.customPath).toBe("C:/bin/local.exe");
    saveSettings({ [mode]: "auto", [path]: "" });
    setCachedApiKeyStatus(noKeys);
    await p.generateText({ prompt: "x", system: "y" });
    expect(invoke.mock.calls[1][1].req).not.toHaveProperty("customPath");
  });
  it.each(["cli", "api_key"] as const)("shares one input for four %s calls", async (route) => {
    saveSettings({ [mode]: route });
    setCachedApiKeyStatus(bothKeys);
    invoke.mockImplementation(async (cmd) =>
      cmd === "register_input_images" ? "fixture-id" : result,
    );
    const out = await p.generateImage({ ...options, count: 4 });
    expect(out.images).toHaveLength(4);
    expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual([
      "register_input_images",
      ...Array(4).fill(route === "cli" ? `${cli}_run` : `${key}_api_run`),
      "release_input_images",
    ]);
    expect(invoke.mock.calls[0][1]).toEqual({ images: [image] });
    for (const [, args] of invoke.mock.calls.slice(1, 5))
      expect(args.req).toMatchObject({ images: [], inputHandle: "fixture-id" });
    expect(invoke.mock.calls.at(-1)?.[1]).toEqual({ handle: "fixture-id" });
  });

  it("releases registered input on cancellation during registration", async () => {
    setCachedApiKeyStatus(bothKeys);
    const ctrl = new AbortController();
    invoke.mockImplementation(async (cmd) => {
      if (cmd === "register_input_images") ctrl.abort();
      return "fixture-id";
    });
    await expect(p.generateImage({ ...options, signal: ctrl.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual([
      "register_input_images",
      "release_input_images",
    ]);
  });

  it("keeps a CLI snapshot across preparation and blocks a key replacement", async () => {
    saveSettings({ [mode]: "cli" });
    const snapshot = captureConnection(p.id);
    saveSettings({ [mode]: "api_key" });
    setCachedApiKeyStatus(bothKeys);
    invoke.mockResolvedValue(result);
    await p.generateImage({ ...options, count: 1, snapshot });
    expect(invoke.mock.calls[0][0]).toBe(`${cli}_run`);
    const direct = captureConnection(p.id);
    const check = guardLayerConnection(p.id);
    setCachedApiKeyStatus({ ...bothKeys, [`${key}Hint`]: "...1234" });
    expect(check).toThrowError(expect.objectContaining({ code: "connection_changed" }));
    await expect(p.generateImage({ ...options, count: 1, snapshot: direct })).rejects.toMatchObject(
      { code: "connection_changed" },
    );
    const checkModel = guardLayerConnection(p.id);
    saveSettings({ [`${key}ApiModel`]: "other" });
    expect(checkModel).toThrowError(expect.objectContaining({ code: "connection_changed" }));
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("rejects local replacement even if the masked key and status are identical", () => {
    setCachedApiKeyStatus(bothKeys);
    const check = guardLayerConnection(p.id);
    setCachedApiKeyStatus({ ...bothKeys }, key === "gemini" ? "openai" : "gemini");
    expect(check).not.toThrow();
    setCachedApiKeyStatus({ ...bothKeys }, key);
    expect(check).toThrowError(expect.objectContaining({ code: "connection_changed" }));
  });

  it("binds direct requests to the vault revision and rejects stale snapshots", async () => {
    const status = { ...bothKeys, [`${key}Hint`]: "...1234", [`${key}Revision`]: "r1" };
    setCachedApiKeyStatus(status);
    const snapshot = captureConnection(p.id);
    const check = guardLayerConnection(p.id);
    invoke.mockResolvedValue(result);
    await p.generateImage({ ...options, count: 1, snapshot });
    expect(invoke.mock.calls[0][1].req.expectedKeyRevision).toBe("r1");
    setCachedApiKeyStatus({ ...status, [`${key}Revision`]: "r2" });
    expect(check).toThrowError(expect.objectContaining({ code: "connection_changed" }));
    await expect(p.generateImage({ ...options, count: 1, snapshot })).rejects.toMatchObject({
      code: "connection_changed",
    });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("rechecks keys after registration and releases without sending", async () => {
    setCachedApiKeyStatus(bothKeys);
    invoke.mockImplementation(async (cmd) => {
      if (cmd === "register_input_images")
        setCachedApiKeyStatus({ ...bothKeys, [`${key}Hint`]: "...9999" });
      return "fixture-id";
    });
    await expect(p.generateImage(options)).rejects.toMatchObject({ code: "connection_changed" });
    expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual([
      "register_input_images",
      "release_input_images",
    ]);
  });

  it("isolates errors and refreshes of the other provider", async () => {
    setCachedApiKeyStatus(bothKeys);
    const snapshot = captureConnection(p.id);
    const other = key === "openai" ? "gemini" : "openai";
    setCachedApiKeyStatus({ ...bothKeys, [`${other}Error`]: true });
    invoke.mockResolvedValue(result);
    await p.generateImage({ ...options, count: 1, snapshot });
    expect(invoke.mock.calls[0][0]).toBe(`${key}_api_run`);
    setCachedApiKeyStatus({ ...bothKeys, [`${key}Error`]: true });
    await expect(p.generateImage(options)).rejects.toMatchObject({ code: "key_vault" });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("retains other successful turns when one turn returns extra images", async () => {
    setCachedApiKeyStatus(bothKeys);
    invoke
      .mockRejectedValueOnce(new Error("registration unavailable"))
      .mockResolvedValueOnce({ ...result, images: [image, image] })
      .mockResolvedValueOnce(result);
    const out = await p.generateImage(options);
    expect(out.images).toEqual([image]);
    expect(out.partialFailure).toMatchObject({ requested: 2, failed: 1 });
  });
  it("cancels the selected API command by its native request id", async () => {
    setCachedApiKeyStatus(bothKeys);
    const controller = new AbortController();
    invoke.mockImplementation((cmd) =>
      cmd.endsWith("_cancel") ? Promise.resolve() : new Promise(() => {}),
    );
    const work = p.generateText({ prompt: "x", system: "y", signal: controller.signal });
    const done = expect(work).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    controller.abort();
    await done;
    expect(invoke).toHaveBeenCalledWith(`${key}_api_cancel`, {
      requestId: invoke.mock.calls[0][1].req.requestId,
    });
  });
});
it("rejects hidden, text-only and effort-incompatible explicit CLI selections before a turn", async () => {
  saveSettings({ openaiMode: "cli", codexModel: "custom" });
  const analysis = () =>
    codexProvider.analyzeImage({ prompt: "q", system: "s", image, jsonSchema: {} });
  invoke.mockResolvedValueOnce([{ id: "custom", hidden: true }]);
  await expect(analysis()).rejects.toMatchObject({ code: "model_unavailable" });
  invoke.mockResolvedValueOnce([{ id: "custom", inputModalities: ["text"] }]);
  await expect(analysis()).rejects.toMatchObject({ code: "model_unsupported" });
  invoke.mockResolvedValueOnce([
    { id: "custom", supportedReasoningEfforts: [{ reasoningEffort: "low" }] },
  ]);
  await expect(analysis()).rejects.toMatchObject({ code: "unsupported_effort" });
  expect(invoke.mock.calls.every((c) => c[0] === "codex_models")).toBe(true);
  saveSettings({ geminiMode: "cli", agyModel: "old" });
  invoke.mockResolvedValueOnce({ installed: true, loggedIn: true, models: [{ id: "available" }] });
  await expect(geminiProvider.generateImage(options)).rejects.toMatchObject({
    code: "model_unavailable",
  });
});
it("reads and mutates only the native vault and keeps a later deletion over an earlier status read", async () => {
  let finish: (s: typeof noKeys) => void = () => {};
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const oldRead = loadApiKeyStatus();
  invoke.mockResolvedValueOnce(bothKeys).mockResolvedValueOnce(noKeys);
  await saveApiKey("openai", " fixture ");
  expect(invoke).toHaveBeenCalledWith("api_key_set", { provider: "openai", apiKey: "fixture" });
  await deleteApiKey("openai");
  finish(bothKeys);
  await expect(oldRead).resolves.toEqual(noKeys);
  expect(getCachedApiKeyStatus()).toEqual(noKeys);
  expect(localStorage.length).toBe(0);
});
it("forwards optional CLI paths without changing zero-argument IPCs", async () => {
  invoke.mockResolvedValue(null);
  await loadCodexStatus();
  await loadCodexModels("  ");
  await loadAgyStatus();
  await startCodexLogin(" C:/codex.exe ");
  await openAgyLogin("C:/agy.exe");
  await pickCliExecutable("codex");
  await openOfficialUrl("gemini_api_keys");
  await testApiKey("gemini");
  expect(invoke.mock.calls).toEqual([
    ["codex_status"],
    ["codex_models"],
    ["agy_status"],
    ["codex_login", { customPath: "C:/codex.exe" }],
    ["agy_open_login", { customPath: "C:/agy.exe" }],
    ["pick_cli_executable", { kind: "codex" }],
    ["open_official_url", { target: "gemini_api_keys" }],
    ["api_key_test", { provider: "gemini" }],
  ]);
});
it("distinguishes authenticated analysis access from image capability", () => {
  const status = {
    installed: true,
    path: null,
    account: { type: "chatgpt" },
    imageGeneration: false,
    rateLimits: null,
  };
  expect(codexTextReady(status)).toBe(true);
  expect(codexReady(status)).toBe(false);
  expect(
    agyReady({
      installed: true,
      path: null,
      models: [],
      loggedIn: true,
      authState: "check_failed",
      error: "timeout",
    }),
  ).toBe(false);
});
it("cancels during lazy lookup without starting a native turn", async () => {
  let finish: (status: typeof noKeys) => void = () => {};
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const controller = new AbortController();
  const result = codexProvider.generateImage({ ...options, signal: controller.signal });
  const done = expect(result).rejects.toMatchObject({ name: "AbortError" });
  controller.abort();
  await done;
  finish(bothKeys);
  await Promise.resolve();
  expect(invoke.mock.calls.map((c) => c[0])).toEqual(["api_key_status"]);
});

it("refreshes an invalidated pending key lookup and never exposes a rejected key", async () => {
  let finish: (status: typeof noKeys) => void = () => {};
  invoke
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(noKeys);
  const result = loadApiKeyStatus();
  setCachedApiKeyStatus(null);
  finish(bothKeys);
  await expect(result).resolves.toEqual(noKeys);
  invoke.mockRejectedValueOnce({ code: "key_store_failed", message: "fixture-original-value" });
  const record = await saveApiKey("openai", "fixture-original-value").catch((err) => err);
  expect(record.code).toBe("key_store_failed");
  expect(record.message).not.toContain("fixture-original-value");
});

describe("Gemini subscription analysis model", () => {
  const agy = (models: string[], loggedIn = true) => ({
    installed: true,
    path: null,
    loggedIn,
    models: models.map((id) => ({ id, label: id })),
    error: null,
  });
  const schema = { type: "object" };
  const analyze = () =>
    geminiProvider.analyzeImage({ prompt: "p", system: "s", image, jsonSchema: schema });
  // Each case uses its own CLI path: the lookup is cached per path for the session.
  const route = (path: string, status: ReturnType<typeof agy>) => {
    saveSettings({ geminiMode: "cli", customAgyPath: path });
    invoke.mockImplementation(async (cmd) => (cmd === "agy_status" ? status : result));
  };

  it("uses the fast analysis model when none is chosen, looked up once", async () => {
    route("C:/agy/a.exe", agy(["gemini-4-neon-xhigh", AGY_ANALYSIS_MODEL]));
    await analyze();
    await analyze();
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(["agy_status", "agy_run", "agy_run"]);
    expect(invoke.mock.calls[1][1].req.model).toBe(AGY_ANALYSIS_MODEL);
    expect(invoke.mock.calls[2][1].req.model).toBe(AGY_ANALYSIS_MODEL);
    // Images and free text keep the account default.
    await geminiProvider.generateText({ prompt: "x", system: "y" });
    expect(invoke.mock.calls.at(-1)?.[1].req).not.toHaveProperty("model");
  });

  it("keeps the account default when the account lacks it, and a chosen model always wins", async () => {
    route("C:/agy/b.exe", agy(["gemini-4-neon-xhigh"]));
    await analyze();
    expect(invoke.mock.calls.at(-1)?.[1].req).not.toHaveProperty("model");
    saveSettings({ agyModel: "gemini-4-neon-xhigh" });
    invoke.mockReset();
    invoke.mockImplementation(async (cmd) =>
      cmd === "agy_status" ? agy(["gemini-4-neon-xhigh"]) : result,
    );
    await analyze();
    expect(invoke.mock.calls.find((c) => c[0] === "agy_run")?.[1].req.model).toBe(
      "gemini-4-neon-xhigh",
    );
  });

  it("labels an image from the account default instead of a bare arrow", async () => {
    saveSettings({ geminiMode: "cli", customAgyPath: "C:/agy/d.exe" });
    invoke.mockResolvedValue({ ...result, model: "" });
    const out = await geminiProvider.generateImage({ ...options, count: 1 });
    expect(out.model).toBe("계정 기본 모델 → image-generator");
  });

  it("asks again after a failed or signed-out lookup", async () => {
    saveSettings({ geminiMode: "cli", customAgyPath: "C:/agy/c.exe" });
    invoke.mockImplementation(async (cmd) => {
      if (cmd === "agy_status") throw { code: "agy_status_failed", message: "x" };
      return result;
    });
    await analyze();
    expect(invoke.mock.calls.at(-1)?.[1].req).not.toHaveProperty("model");
    route("C:/agy/c.exe", agy([], false));
    await analyze();
    route("C:/agy/c.exe", agy([AGY_ANALYSIS_MODEL]));
    await analyze();
    expect(invoke.mock.calls.filter((c) => c[0] === "agy_status")).toHaveLength(3);
    expect(invoke.mock.calls.at(-1)?.[1].req.model).toBe(AGY_ANALYSIS_MODEL);
  });
});
