import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiError, invokeCancellable, toAiError } from "@/lib/ai/tauri";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));

beforeEach(() => {
  vi.stubGlobal("window", {});
  invoke.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe("native task cancellation", () => {
  it("does not start an already cancelled task", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(invokeCancellable("run", "cancel", {}, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("settles cancellation before a slow native task and ignores its late success", async () => {
    const controller = new AbortController();
    let finish: (value: string) => void = () => {};
    invoke.mockImplementation((command) => {
      if (command === "cancel") return Promise.resolve();
      return new Promise<string>((resolve) => {
        finish = resolve;
      });
    });
    const task = invokeCancellable("run", "cancel", { prompt: "house" }, controller.signal);
    const cancelled = expect(task).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await cancelled;
    const requestId = invoke.mock.calls[0][1].req.requestId;
    expect(invoke).toHaveBeenCalledWith("cancel", { requestId });
    finish("late result");
    await expect(task).rejects.toMatchObject({ name: "AbortError" });
  });

  it("removes the abort listener when the task completes", async () => {
    const controller = new AbortController();
    invoke.mockResolvedValue("result");
    await expect(invokeCancellable("run", "cancel", {}, controller.signal)).resolves.toBe("result");
    controller.abort();
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("maps native cancellation and preserves actionable native failures", async () => {
    invoke.mockRejectedValueOnce({ code: "aborted", message: "cancelled" });
    await expect(invokeCancellable("run", "cancel", {})).rejects.toMatchObject({
      name: "AbortError",
    });
    invoke.mockRejectedValueOnce({ code: "usage_limit", message: "limit", resetsAt: 123 });
    await expect(invokeCancellable("run", "cancel", {})).rejects.toEqual(
      new AiError("usage_limit", "limit", 123),
    );
  });
});

it("redacts sensitive error details and rejects invalid native fields", () => {
  expect(toAiError(new Error("offline"))).toMatchObject({ code: "unknown", message: "offline" });
  expect(
    toAiError({ code: 42, message: "request sk-fictionalvalue1234 failed", resetsAt: Infinity }),
  ).toMatchObject({ code: "unknown", message: "request [숨김] failed", resetsAt: undefined });
});
it("reports an unconfirmed native cancellation without logging its payload", async () => {
  const controller = new AbortController();
  invoke.mockImplementation((cmd) =>
    cmd === "cancel" ? Promise.reject(new Error("secret reason")) : new Promise(() => {}),
  );
  const work = invokeCancellable("run", "cancel", {}, controller.signal);
  const failure = expect(work).rejects.toMatchObject({ code: "cancel_failed" });
  controller.abort();
  await failure;
});
