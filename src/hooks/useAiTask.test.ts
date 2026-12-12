// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAiTask } from "@/hooks/useAiTask";
import { AiError } from "@/lib/ai/tauri";
import { getAllJobs } from "@/lib/client/jobStore";

const { error, info, emitToast } = vi.hoisted(() => ({
  emitToast: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
vi.mock("@/components/shell/Toast", () => ({ emitToast, useToast: () => ({ error, info }) }));

let root: Root;
let state: ReturnType<typeof useAiTask>;
function Harness() {
  state = useAiTask();
  return null;
}
function cancellable(signal: AbortSignal) {
  return new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(new DOMException("cancelled", "AbortError")), {
      once: true,
    });
  });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("AI task lifecycle", () => {
  it("stays busy for the current task when a replacement cancels the previous one", async () => {
    let previous: Promise<unknown>;
    let current: Promise<unknown>;
    await act(async () => {
      previous = state.run(cancellable);
      current = state.run(cancellable);
      await previous;
    });
    expect(state.busy).toBe(true);
    expect(info).not.toHaveBeenCalled();
    await act(async () => {
      state.cancel();
      await current;
    });
    expect(state.busy).toBe(false);
    expect(state.startedAt).toBeNull();
    expect(info).toHaveBeenCalledTimes(1);
  });

  it("cancels on unmount without showing a toast on a different screen", async () => {
    let pending: Promise<unknown>;
    await act(async () => {
      pending = state.run(cancellable);
    });
    await act(async () => {
      root.unmount();
      await pending;
    });
    expect(info).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("reports current failures and returns to idle", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await act(async () => {
        expect(
          await state.run(async () => {
            throw new Error("render failed");
          }),
        ).toBeUndefined();
      });
      expect(state.busy).toBe(false);
      expect(error).toHaveBeenCalledWith("render failed");
    } finally {
      log.mockRestore();
    }
  });
});

function Background() {
  state = useAiTask({ tool: "/generate", title: "생성" });
  return null;
}
describe("background AI tasks", () => {
  it("rejoins a live task and cancels it from the new mount", async () => {
    let pending!: Promise<unknown>;
    let signal!: AbortSignal;
    await act(async () => root.render(createElement(Background)));
    await act(async () => {
      pending = state.run(
        (s, { setDetail }) => {
          signal = s;
          setDetail("rendering");
          return cancellable(s);
        },
        { expected: 4, aspectRatio: "16:9" },
      );
    });
    const since = state.startedAt;
    expect(since).toEqual(expect.any(Number));
    await act(async () => root.render(null));
    expect(signal.aborted).toBe(false);
    await act(async () => root.render(createElement(Background)));
    expect(state).toMatchObject({ busy: true, startedAt: since, detail: "rendering" });
    expect(getAllJobs()[0]).toMatchObject({ expected: 4, aspectRatio: "16:9" });
    await act(async () => {
      state.cancel();
      await pending;
    });
    expect(signal.aborted).toBe(true);
    expect(state.busy).toBe(false);
    expect(getAllJobs()[0].status).toBe("cancelled");
    expect(emitToast).toHaveBeenCalledOnce();
  });

  it.each([true, false])("finishes and notifies after unmount (success %s)", async (success) => {
    let finish!: () => void;
    let pending!: Promise<unknown>;
    const wait = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await act(async () => root.render(createElement(Background)));
      await act(async () => {
        pending = state.run(
          async () => {
            await wait;
            if (!success) throw new Error("oops");
            return 42;
          },
          { detail: "house", doneMessage: "saved" },
        );
      });
      await act(async () => root.render(null));
      finish();
      expect(await pending).toBe(success ? 42 : undefined);
      expect(getAllJobs()[0]).toMatchObject({
        status: success ? "done" : "error",
        unread: true,
        detail: "house",
      });
      expect(emitToast).toHaveBeenCalledWith(
        success ? "success" : "error",
        success ? "saved" : expect.stringContaining("oops"),
        { label: "이동", href: "/generate" },
      );
    } finally {
      log.mockRestore();
    }
  });
  it("does not notify twice when the tool is visible", async () => {
    window.history.replaceState(null, "", "/generate");
    try {
      await act(async () => root.render(createElement(Background)));
      await act(async () => {
        await state.run(async () => true);
      });
      expect(getAllJobs()[0].unread).toBe(false);
      expect(emitToast).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });
});

it("surfaces native cancellation failures after navigation", async () => {
  await act(async () => root.render(createElement(Background)));
  let pending!: Promise<unknown>;
  await act(async () => {
    pending = state.run(async (signal) => {
      await cancellable(signal).catch(() => {
        throw new AiError("cancel_failed", "취소 실패");
      });
    });
  });
  await act(async () => root.render(null));
  state.cancel();
  await pending;
  expect(getAllJobs()[0]).toMatchObject({ status: "error", error: "취소 실패", unread: true });
  expect(emitToast).toHaveBeenLastCalledWith("error", "취소 실패", expect.anything());
});
