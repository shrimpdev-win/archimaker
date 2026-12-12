// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHistoryImage } from "@/hooks/useHistoryList";
import { computeStats, useHistoryStats } from "@/hooks/useHistoryStats";
import { usageTone } from "@/lib/ai/status";

import type { HistoryPreview } from "@/lib/client/history";

const db = vi.hoisted(() => ({
  listHistoryActivity: vi.fn(),
  listHistoryPage: vi.fn(),
  onHistoryChange: vi.fn(),
  listHistory: vi.fn(),
  getHistory: vi.fn(),
}));
vi.mock("@/lib/client/history", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/client/history")>()),
  ...db,
}));

const NOW = new Date(2026, 9, 30, 15, 0, 0); // 30 Oct 2026, 15:00 local
const at = (daysAgo: number, hour = 12) => new Date(2026, 9, 30 - daysAgo, hour, 0, 0).getTime();

describe("computeStats", () => {
  it("buckets items into the last 14 calendar days, oldest first, today last", () => {
    const stats = computeStats(
      [
        { createdAt: at(0, 9), tool: "generate" },
        { createdAt: at(0, 14), tool: "generate" },
        { createdAt: at(1), tool: "inpaint" },
        { createdAt: at(13), tool: "control" },
        { createdAt: at(14), tool: "control" }, // outside the window
      ],
      NOW,
    );

    expect(stats.days).toHaveLength(14);
    expect(stats.days.at(-1)?.date.getDate()).toBe(30);
    expect(stats.days[0].date.getDate()).toBe(17);
    expect(stats.days.at(-1)?.count).toBe(2);
    expect(stats.days.at(-2)?.count).toBe(1);
    expect(stats.days[0].count).toBe(1);
    expect(stats.total).toBe(5);
  });

  it("splits the window into the current and previous 7 days", () => {
    const stats = computeStats(
      [
        { createdAt: at(0), tool: "generate" },
        { createdAt: at(6), tool: "generate" },
        { createdAt: at(7), tool: "transform" },
        { createdAt: at(12), tool: "transform" },
        { createdAt: at(12), tool: "scene3d" },
      ],
      NOW,
    );
    expect(stats.last7).toBe(2);
    expect(stats.prev7).toBe(3);
  });

  it("counts every tool, including ones never used, and tracks the latest item", () => {
    const stats = computeStats(
      [
        { createdAt: at(3), tool: "depth" },
        { createdAt: at(2), tool: "generate" },
      ],
      NOW,
    );
    expect(stats.byTool).toEqual({
      generate: 1,
      scene3d: 0,
      inpaint: 0,
      control: 0,
      transform: 0,
      layers: 0,
      depth: 1,
    });
    expect(stats.lastAt).toBe(at(2));
  });

  it("handles an empty gallery", () => {
    const stats = computeStats([], NOW);
    expect(stats.total).toBe(0);
    expect(stats.lastAt).toBeNull();
    expect(stats.days.every((d) => d.count === 0)).toBe(true);
  });
});

describe("usageTone", () => {
  it("escalates from accent to warning to danger", () => {
    expect(usageTone(0)).toBe("");
    expect(usageTone(74)).toBe("");
    expect(usageTone(75)).toBe("warn");
    expect(usageTone(89)).toBe("warn");
    expect(usageTone(90)).toBe("bad");
    expect(usageTone(100)).toBe("bad");
  });
});

describe("dashboard gallery reads", () => {
  let root: Root;
  let current: ReturnType<typeof useHistoryStats>;
  let reload: () => void;
  const row: HistoryPreview = {
    id: "hall",
    tool: "generate",
    createdAt: at(0),
    prompt: "Hall",
    provider: "codex",
    model: "m",
    width: 400,
    height: 300,
    thumbnail: new Blob(["preview"], { type: "image/webp" }),
  };

  function Reader({ limit }: { limit: number }) {
    current = useHistoryStats(limit);
    useHistoryImage(current.recent[0]?.thumbnail ?? undefined);
    return null;
  }
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn(() => "blob:thumbnail"),
      revokeObjectURL: vi.fn(),
    });
    db.onHistoryChange.mockImplementation((cb) => {
      reload = cb;
      return () => {};
    });
    root = createRoot(document.createElement("div"));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("uses only the activity index for stats and recounts on focus across midnight", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    db.listHistoryActivity.mockResolvedValue([row]);
    await act(async () => root.render(createElement(Reader, { limit: 0 })));
    expect(current.stats?.days.at(-1)?.count).toBe(1);
    vi.setSystemTime(new Date(2026, 9, 31, 1));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(current.stats?.days.at(-1)?.count).toBe(0);
    expect(current.stats?.days.at(-2)?.count).toBe(1);
    expect(db.listHistoryActivity).toHaveBeenCalledTimes(1);
    expect(db.listHistoryPage).not.toHaveBeenCalled();
    expect(db.listHistory).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("loads a bounded page, reuses existing thumbnail URLs, and releases them when they disappear", async () => {
    db.listHistoryActivity.mockResolvedValue([]);
    db.listHistoryPage
      .mockResolvedValueOnce({ entries: [row] })
      .mockResolvedValueOnce({
        entries: [{ ...row, thumbnail: row.thumbnail?.slice(0, undefined, "image/webp") }],
      })
      .mockResolvedValueOnce({ entries: [{ ...row, thumbnail: null }] });
    await act(async () => root.render(createElement(Reader, { limit: 6 })));
    expect(db.listHistoryPage).toHaveBeenCalledWith(6);
    expect(URL.createObjectURL).toHaveBeenCalledWith(row.thumbnail);
    await act(async () => reload());
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    await act(async () => reload());
    expect(current.recent[0].thumbnail).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:thumbnail");
    expect(db.getHistory).not.toHaveBeenCalled();
    expect(db.listHistory).not.toHaveBeenCalled();
  });

  it("shows stats before thumbnails resolve and discards both stale success and stale failure", async () => {
    let failOldActivity!: (error: Error) => void;
    let finishOldPage!: (value: { entries: HistoryPreview[] }) => void;
    db.listHistoryActivity
      .mockReturnValueOnce(
        new Promise((_, reject) => {
          failOldActivity = reject;
        }),
      )
      .mockResolvedValueOnce([row, row]);
    db.listHistoryPage
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishOldPage = resolve;
        }),
      )
      .mockRejectedValueOnce(new Error("page read failed"));
    await act(async () => root.render(createElement(Reader, { limit: 6 })));
    await act(async () => reload());
    expect(current.stats?.total).toBe(2);
    expect(current.recentError).toBeTruthy();
    await act(async () => {
      failOldActivity(new Error("obsolete"));
      finishOldPage({ entries: [row] });
    });
    expect(current.error).toBeNull();
    expect(current.recentError).toBeTruthy();
    expect(current.recent).toEqual([]);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});
