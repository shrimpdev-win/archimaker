// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useResults } from "@/hooks/useResults";
import { releaseSavedFile, useUnsavedResults } from "@/hooks/useUnsavedResults";
import type { ImageResponse } from "@/lib/schemas";

const { addHistory, deleteHistory, blobSize, error } = vi.hoisted(() => ({
  addHistory: vi.fn(),
  deleteHistory: vi.fn(),
  blobSize: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/lib/client/history", () => ({
  addHistory,
  deleteHistory,
  isQuotaError: (err: Error) => err.name === "QuotaExceededError",
  isDbBlockedError: (err: Error) => err.name === "Blocked",
}));
vi.mock("@/lib/client/image", () => ({
  blobSize,
  base64ToBlob: () => new Blob(),
  extensionFor: () => "png",
}));
vi.mock("@/components/shell/Toast", () => ({ useToast: () => ({ error }) }));

let root: Root;
let state: ReturnType<typeof useResults>;
let recoverable: ReturnType<typeof useUnsavedResults>;
function Harness() {
  state = useResults("generate");
  recoverable = useUnsavedResults();
  return null;
}
const result: ImageResponse = {
  images: [{ data: "test", mimeType: "image/png" }],
  provider: "codex",
  model: "test",
  prompt: "house",
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:result"), revokeObjectURL: vi.fn() });
  blobSize.mockResolvedValue({ width: 10, height: 10 });
  addHistory.mockResolvedValue([{ id: "saved" }]);
  deleteHistory.mockResolvedValue(undefined);
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("result lifetime", () => {
  it("clears metadata along with images and releases display URLs", async () => {
    await act(async () => {
      await state.ingest(result, "house");
    });
    expect(state.items).toHaveLength(1);
    expect(state.meta?.prompt).toBe("house");
    await act(async () => state.clear());
    expect(state.items).toEqual([]);
    expect(state.meta).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:result");
  });

  it("does not repopulate results cleared while an image is being decoded", async () => {
    let finish: (value: { width: number; height: number }) => void = () => {};
    blobSize.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    let pending: Promise<unknown>;
    await act(async () => {
      pending = state.ingest(result, "house");
      state.clear();
    });
    await act(async () => {
      finish({ width: 10, height: 10 });
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    });
    expect(state.items).toEqual([]);
    expect(addHistory).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("finishes an in-flight gallery save without allocating display URLs after unmount", async () => {
    let finish: (value: { id: string }[]) => void = () => {};
    addHistory.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    let pending: Promise<unknown>;
    await act(async () => {
      pending = state.ingest(result, "house");
    });
    expect(addHistory).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
    await act(async () => {
      finish([{ id: "saved" }]);
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    });
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(deleteHistory).not.toHaveBeenCalled();
  });

  it("removes the gallery copy when cancelled while it is being saved", async () => {
    const controller = new AbortController();
    let finish: (value: { id: string }[]) => void = () => {};
    addHistory.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    let pending: Promise<unknown>;
    await act(async () => {
      pending = state.ingest(result, "house", undefined, undefined, controller.signal);
    });
    expect(addHistory).toHaveBeenCalledTimes(1);
    controller.abort();
    await act(async () => {
      finish([{ id: "saved" }]);
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    });
    expect(deleteHistory).toHaveBeenCalledWith("saved");
    expect(state.items).toEqual([]);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("honors cancellation during image processing before saving the result", async () => {
    const controller = new AbortController();
    let finish: (value: { width: number; height: number }) => void = () => {};
    blobSize.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    let pending: Promise<unknown>;
    await act(async () => {
      pending = state.ingest(result, "house", undefined, undefined, controller.signal);
      controller.abort();
    });
    await act(async () => {
      finish({ width: 10, height: 10 });
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    });
    expect(addHistory).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("keeps downloadable results when gallery storage fails", async () => {
    addHistory.mockRejectedValueOnce(new DOMException("storage unavailable", "QuotaExceededError"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await act(async () => {
        await state.ingest(result, "house");
      });
      expect(state.items[0].id).toBeNull();
      expect(state.items[0].url).toBe("blob:result");
      expect(error).toHaveBeenCalledWith(expect.stringContaining("갤러리 저장에 실패"));
      const file = state.items[0].blob;
      expect(recoverable.find((r) => r.blob === file)?.reason).toContain("공간이 부족");
      await act(async () => state.clear());
      expect(recoverable.some((r) => r.blob === file)).toBe(true);
      await act(async () => releaseSavedFile(file));
      expect(recoverable.some((r) => r.blob === file)).toBe(false);
    } finally {
      log.mockRestore();
    }
  });
});

describe("partial failures", () => {
  it("tells the user how many of the requested images failed and why", async () => {
    await act(async () => {
      await state.ingest(
        {
          ...result,
          partialFailure: { requested: 3, failed: 2, reasons: ["시간 초과"] },
        },
        "house",
      );
    });
    expect(state.items).toHaveLength(1);
    expect(error).toHaveBeenCalledWith("3장 중 2장은 실패했습니다 — 시간 초과");
  });

  it("stays quiet when every requested image arrived", async () => {
    await act(async () => {
      await state.ingest(result, "house");
    });
    expect(error).not.toHaveBeenCalled();
  });
});

function Background() {
  state = useResults("generate", "/generate");
  return null;
}
it("saves a result decoded after navigation and keeps the URL until clear", async () => {
  let finish!: (size: { width: number; height: number }) => void;
  blobSize.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  let pending!: Promise<unknown>;
  await act(async () => root.render(createElement(Background)));
  await act(async () => {
    state.setExpected(4);
    pending = state.ingest(result, "house");
  });
  await act(async () => root.render(null));
  finish({ width: 12, height: 8 });
  await pending;
  expect(addHistory).toHaveBeenCalledOnce();
  expect(URL.createObjectURL).toHaveBeenCalledOnce();
  await act(async () => root.render(createElement(Background)));
  expect(state.expected).toBe(4);
  expect(state.items[0]).toMatchObject({ id: "saved", url: "blob:result", width: 12 });
  expect(state.meta?.prompt).toBe("house");
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  await act(async () => state.clear());
  expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
});
it("prevents a previous mount's delayed decode overwriting a newer run", async () => {
  let finish!: (size: { width: number; height: number }) => void;
  blobSize.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  let pending!: Promise<unknown>;
  await act(async () => root.render(createElement(Background)));
  await act(async () => {
    pending = state.ingest(result, "old");
  });
  await act(async () => root.render(null));
  await act(async () => root.render(createElement(Background)));
  await act(async () => {
    await state.ingest({ ...result, prompt: "new" }, "new");
  });
  finish({ width: 12, height: 8 });
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(state.meta?.prompt).toBe("new");
  expect(addHistory).toHaveBeenCalledOnce();
  await act(async () => state.clear());
});
