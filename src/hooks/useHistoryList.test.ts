// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHistoryImage, useHistoryList, useHistoryOriginal } from "@/hooks/useHistoryList";
import type { HistoryPreview } from "@/lib/client/history";

const { deleteHistory, listHistoryPage, listHistoryActivity, getHistory, onHistoryChange } =
  vi.hoisted(() => ({
    deleteHistory: vi.fn(),
    getHistory: vi.fn(),
    listHistoryActivity: vi.fn(),
    listHistoryPage: vi.fn(),
    onHistoryChange: vi.fn(),
  }));
vi.mock("@/lib/client/history", () => ({
  deleteHistory,
  getHistory,
  listHistoryActivity,
  listHistoryPage,
  onHistoryChange,
  isDbBlockedError: (err: Error) => err.name === "Blocked",
}));

let root: Root;
let state: ReturnType<typeof useHistoryList>;
let refresh: () => void;
function Harness({ limit = 36, seek = null }: { limit?: number; seek?: string | null }) {
  state = useHistoryList(limit, seek);
  useHistoryImage(state.entries[0]?.thumbnail);
  return null;
}
const item: HistoryPreview = {
  id: "new",
  createdAt: 10,
  tool: "generate",
  prompt: "house",
  provider: "codex",
  model: "test",
  thumbnail: new Blob(),
  width: 10,
  height: 10,
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:new"), revokeObjectURL: vi.fn() });
  vi.resetAllMocks();
  listHistoryActivity.mockResolvedValue([{ tool: "generate", createdAt: 10 }]);
  onHistoryChange.mockImplementation((cb: () => void) => {
    refresh = cb;
    return () => {};
  });
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("gallery refresh ordering", () => {
  it("removes a single local record without scanning the database again", async () => {
    listHistoryPage.mockResolvedValueOnce({ entries: [item], nextCursor: null });
    deleteHistory.mockImplementationOnce(async () => refresh());
    await act(async () => root.render(createElement(Harness)));
    await act(async () => {
      await state.remove(item.id);
    });
    expect(state.entries).toEqual([]);
    expect(state.total).toBe(0);
    expect(listHistoryPage).toHaveBeenCalledTimes(1);
  });

  it("reconciles concurrent changes when deleting a local record", async () => {
    const another = { ...item, id: "another" };
    listHistoryPage
      .mockResolvedValueOnce({ entries: [item], nextCursor: null })
      .mockResolvedValueOnce({ entries: [another], nextCursor: null });
    deleteHistory.mockImplementationOnce(async () => {
      refresh();
      refresh();
    });
    await act(async () => root.render(createElement(Harness)));
    await act(async () => {
      await state.remove(item.id);
    });
    expect(state.entries).toEqual([another]);
    expect(listHistoryPage).toHaveBeenCalledTimes(2);
  });

  it("keeps a newer gallery refresh when an older database read finishes later", async () => {
    let finishOld: (value: { entries: HistoryPreview[]; nextCursor: null }) => void = () => {};
    listHistoryPage
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishOld = resolve;
          }),
      )
      .mockResolvedValueOnce({ entries: [item], nextCursor: null });
    await act(async () => root.render(createElement(Harness)));
    await act(async () => refresh());
    expect(state.entries[0].id).toBe("new");
    await act(async () => finishOld({ entries: [], nextCursor: null }));
    expect(state.total).toBe(1);
    expect(state.entries[0].id).toBe("new");
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });

  it("does not let an obsolete failure replace a successful refresh", async () => {
    let failOld: (reason: Error) => void = () => {};
    listHistoryPage
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            failOld = reject;
          }),
      )
      .mockResolvedValueOnce({ entries: [item], nextCursor: null });
    await act(async () => root.render(createElement(Harness)));
    await act(async () => refresh());
    await act(async () => failOld(new Error("old read failed")));
    expect(state.error).toBeNull();
    expect(state.loaded).toBe(true);
    expect(state.entries[0].id).toBe("new");
  });

  it("retries blocked reads and keeps the same thumbnail across unrelated changes", async () => {
    listHistoryPage
      .mockRejectedValueOnce(Object.assign(new Error(), { name: "Blocked" }))
      .mockResolvedValueOnce({ entries: [item], nextCursor: null })
      .mockResolvedValueOnce({ entries: [{ ...item, thumbnail: new Blob() }], nextCursor: null });
    await act(async () => root.render(createElement(Harness)));
    expect(state.error).toContain("다른 ArchiMaker 창");
    await act(async () => state.retry());
    expect(state.error).toBeNull();
    expect(state.total).toBe(1);
    await act(async () => refresh());
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(state.counts.generate).toBe(1);
  });
});

it("only loads more thumbnails on demand, and scans the rest for a global search", async () => {
  const older = { ...item, id: "older" };
  const oldest = { ...item, id: "oldest", prompt: "needle" };
  listHistoryActivity.mockResolvedValue([item, older, oldest]);
  listHistoryPage
    .mockResolvedValueOnce({ entries: [item], nextCursor: { id: item.id, createdAt: 10 } })
    .mockResolvedValueOnce({ entries: [older], nextCursor: { id: older.id, createdAt: 9 } })
    .mockResolvedValueOnce({ entries: [oldest], nextCursor: null });
  await act(async () => root.render(createElement(Harness, { limit: 1 })));
  expect(state.total).toBe(3);
  expect(state.entries).toEqual([item]);
  expect(listHistoryPage).toHaveBeenCalledTimes(1);
  await act(async () => root.render(createElement(Harness, { limit: 2 })));
  expect(listHistoryPage).toHaveBeenLastCalledWith(36, { id: item.id, createdAt: 10 });
  expect(state.entries).toEqual([item, older]);
  await act(async () => root.render(createElement(Harness, { limit: Infinity })));
  expect(state.entries[2].prompt).toBe("needle");
  expect(listHistoryActivity).toHaveBeenCalledTimes(1);
  expect(getHistory).not.toHaveBeenCalled();
});

it("keeps only the selected original for viewing and export after rapid navigation", async () => {
  let finish!: (value: unknown) => void;
  getHistory
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce({ id: "second", blob: new Blob(["original"]) })
    .mockRejectedValueOnce(new Error("read failed"))
    .mockResolvedValueOnce({ id: "third", blob: new Blob(["retried"]) });
  let result!: ReturnType<typeof useHistoryOriginal>;
  function Viewer({ id }: { id: string | null }) {
    result = useHistoryOriginal(id);
    return null;
  }
  await act(async () => root.render(createElement(Viewer, { id: null })));
  expect(getHistory).not.toHaveBeenCalled();
  await act(async () => root.render(createElement(Viewer, { id: "first" })));
  await act(async () => root.render(createElement(Viewer, { id: "second" })));
  await act(async () => finish({ id: "first", blob: new Blob() }));
  expect(result.item?.id).toBe("second");
  expect(result.item?.blob.size).toBe(8);
  await act(async () => root.render(createElement(Viewer, { id: "third" })));
  expect(result.item).toBeUndefined();
  expect(result.error).toBeTruthy();
  await act(async () => result.retry());
  expect(result.item?.id).toBe("third");
});

it("locates a linked record beyond the first page and stops after its neighbour", async () => {
  const linked = { ...item, id: "linked" };
  const neighbour = { ...item, id: "neighbour" };
  listHistoryPage
    .mockResolvedValueOnce({ entries: [item], nextCursor: item })
    .mockResolvedValueOnce({ entries: [linked], nextCursor: linked })
    .mockResolvedValueOnce({ entries: [neighbour], nextCursor: neighbour });
  await act(async () => root.render(createElement(Harness, { limit: 1, seek: linked.id })));
  expect(state.entries).toEqual([item, linked, neighbour]);
  expect(listHistoryPage).toHaveBeenCalledTimes(3);
  expect(getHistory).not.toHaveBeenCalled();
});
