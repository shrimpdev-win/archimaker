// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decomposeLayers } from "@/lib/ai";
import { codexProvider } from "@/lib/ai/codex";
import { geminiProvider } from "@/lib/ai/gemini";
import { saveSettings } from "@/lib/ai/settings";
import {
  type ApiGuardStatus,
  acceptApiConsent,
  apiGuardRemaining,
  apiGuardTone,
  loadApiGuardStatus,
  onApiGuardEvents,
  setApiDailyLimit,
  setApiEmergencyStop,
  setCachedApiKeyStatus,
} from "@/lib/ai/status";
import { AiError } from "@/lib/ai/tauri";

const { invoke, listen } = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));

const guard: ApiGuardStatus = {
  dayKey: "2026-12-13",
  usedToday: 14,
  dailyLimit: 200,
  emergencyStopped: false,
  consentAccepted: false,
  recent: [],
};
const image = {
  mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=",
};

beforeEach(() => {
  invoke.mockReset();
  listen.mockReset();
  localStorage.clear();
  setCachedApiKeyStatus(null);
});
afterEach(() => vi.restoreAllMocks());

describe("direct API guard", () => {
  it("reads status and forwards each settings change to its native command", async () => {
    const limited = { ...guard, dailyLimit: 50 };
    const consented = { ...limited, dailyLimit: null, consentAccepted: true };
    const stopped = { ...consented, emergencyStopped: true };
    invoke
      .mockResolvedValueOnce(guard)
      .mockResolvedValueOnce(limited)
      .mockResolvedValueOnce(consented)
      .mockResolvedValueOnce(stopped)
      .mockResolvedValueOnce(consented);
    await expect(loadApiGuardStatus()).resolves.toEqual(guard);
    await expect(setApiDailyLimit(50)).resolves.toEqual(limited);
    await expect(acceptApiConsent(null)).resolves.toEqual(consented);
    await expect(setApiEmergencyStop(true)).resolves.toEqual(stopped);
    await expect(setApiEmergencyStop(false)).resolves.toEqual(consented);
    expect(invoke.mock.calls).toEqual([
      ["api_guard_status"],
      ["api_guard_set_daily_limit", { dailyLimit: 50 }],
      ["api_guard_accept_consent", { dailyLimit: null }],
      ["api_guard_set_emergency_stop", { stopped: true }],
      ["api_guard_set_emergency_stop", { stopped: false }],
    ]);
  });

  it.each([
    [null, null, ""],
    [{ ...guard, dailyLimit: null }, null, ""],
    [{ ...guard, dailyLimit: null, emergencyStopped: true }, null, "bad"],
    [{ ...guard, usedToday: 159 }, 41, ""],
    [{ ...guard, usedToday: 160 }, 40, "warn"],
    [{ ...guard, usedToday: 200 }, 0, "bad"],
    [{ ...guard, usedToday: 201 }, 0, "bad"],
  ] as const)("computes remaining requests and chip tone for %j", (state, remaining, tone) => {
    expect(apiGuardRemaining(state)).toBe(remaining);
    expect(apiGuardTone(state)).toBe(tone);
  });

  it("forwards native update payloads and exposes the unsubscribe function", async () => {
    const callback = vi.fn();
    const unsubscribe = vi.fn();
    listen.mockResolvedValue(unsubscribe);
    const off = await onApiGuardEvents(callback);
    expect(listen).toHaveBeenCalledWith("api-guard://updated", expect.any(Function));
    listen.mock.calls[0][1]({ payload: guard });
    expect(callback).toHaveBeenCalledWith(guard);
    off();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});

describe.each([
  { provider: codexProvider, api: "openai_api_run", cli: "codex_run" },
  { provider: geminiProvider, api: "gemini_api_run", cli: "agy_run" },
])("batch accounting at the $api boundary", ({ provider, api, cli }) => {
  const options = { prompt: "house", count: 2, aspectRatio: "4:3", quality: "draft" } as const;
  it.each(["api_key", "cli"] as const)("sends the expected metadata in %s mode", async (mode) => {
    saveSettings({ openaiMode: mode, geminiMode: mode });
    setCachedApiKeyStatus({
      openaiConfigured: true,
      openaiHint: null,
      geminiConfigured: true,
      geminiHint: null,
    });
    invoke.mockResolvedValue({ images: [image], model: "fixture", text: "" });
    const run = () => provider.generateImage({ ...options, references: [] });
    await run();
    await run();
    const requests = invoke.mock.calls.map(([command, { req }]) => {
      expect(command).toBe(mode === "api_key" ? api : cli);
      return req;
    });
    expect(requests).toHaveLength(4);
    expect(new Set(requests.map((req) => req.requestId)).size).toBe(4);
    if (mode === "cli") {
      for (const req of requests) {
        for (const field of ["jobId", "batchSize", "taskLabel"])
          expect(req).not.toHaveProperty(field);
      }
      return;
    }
    for (const req of requests) {
      expect(req).toMatchObject({
        jobId: expect.stringMatching(/\S/),
        batchSize: 2,
        taskLabel: "generate",
      });
    }
    expect(requests[0].jobId).toBe(requests[1].jobId);
    expect(requests[2].jobId).toBe(requests[3].jobId);
    expect(requests[0].jobId).not.toBe(requests[2].jobId);
  });
});

describe("layer extraction after a prop request fails", () => {
  const layers = ["background", "lamp", "chair", "table", "door"].map((name, index) => ({
    id: name,
    name,
    description: name,
    role: index === 0 ? ("background" as const) : ("prop" as const),
  }));
  function splitWithFailure(code: string) {
    const result = { image, model: "fixture", nativeAlpha: true };
    vi.spyOn(geminiProvider, "canDecompose").mockResolvedValue(false);
    const extract = vi
      .spyOn(geminiProvider, "extractLayerImage")
      .mockResolvedValueOnce(result)
      .mockRejectedValueOnce(new AiError(code, "fixture error"))
      .mockResolvedValue(result);
    const bytes = Uint8Array.from(Buffer.from(image.data, "base64"));
    // jsdom's Blob lacks the browser arrayBuffer() method used by the image reader.
    const blob = Object.assign(new Blob([bytes], { type: image.mimeType }), {
      arrayBuffer: async () => bytes.buffer,
    });
    const work = decomposeLayers({ provider: "gemini", layers }, blob);
    return { extract, work };
  }
  it.each([
    "auth_invalid",
    "usage_limit",
    "model_access_denied",
    "api_emergency_stopped",
    "daily_limit_reached",
  ])("stops before the next pair on %s", async (code) => {
    const { extract, work } = splitWithFailure(code);
    await expect(work).rejects.toMatchObject({ code });
    expect(extract).toHaveBeenCalledTimes(3);
  });
  it("continues with the next pair and retains partial results on a temporary error", async () => {
    const { extract, work } = splitWithFailure("provider_unavailable");
    const result = await work;
    expect(extract).toHaveBeenCalledTimes(5);
    expect(result.layers.map(({ id }) => id)).toEqual(["background", "chair", "table", "door"]);
    expect(result.partialWarnings).toEqual([expect.stringContaining("lamp")]);
  });
});
