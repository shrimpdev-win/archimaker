// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cancelJob, dismissJob, getAllJobs, markToolSeen, startJob } from "./jobStore";

const params = { tool: "/generate", title: "생성" };
afterEach(() => {
  for (const j of getAllJobs()) {
    cancelJob(j.id);
    dismissJob(j.id);
  }
});

describe("job store", () => {
  it("replaces a slot without disturbing other work and ignores stale callbacks", () => {
    const first = startJob(params);
    const other = startJob({ ...params, slot: "enhance" });
    const last = startJob(params);
    first.setDetail("stale");
    first.fail("stale");
    expect(first.signal.aborted).toBe(true);
    expect(other.signal.aborted).toBe(false);
    dismissJob(last.jobId);
    expect(getAllJobs().map((j) => j.status)).toEqual(["running", "running", "cancelled"]);
    cancelJob("/generate:main");
    expect(last.signal.aborted).toBe(true);
    cancelJob(other.jobId);
    expect(other.signal.aborted).toBe(true);
  });
  it("orders recent completions by finish and always retains active jobs", () => {
    const oldest = startJob({ ...params, slot: "enhance" });
    const active = startJob({ ...params, tool: "/control" });
    for (let i = 0; i < 15; ++i) startJob(params).complete();
    oldest.complete(["result"]);
    expect(getAllJobs()).toHaveLength(13);
    expect(getAllJobs()[0].id).toBe(active.jobId);
    expect(getAllJobs()[1]).toMatchObject({
      id: oldest.jobId,
      historyIds: ["result"],
      unread: true,
    });
    dismissJob(oldest.jobId);
    expect(getAllJobs()).toHaveLength(12);
  });
  it("marks only the visited tool as seen", () => {
    startJob(params).fail("failed");
    startJob({ ...params, tool: "/control" }).complete();
    markToolSeen("/control");
    expect(getAllJobs()[0].unread).toBe(false);
    expect(getAllJobs()[1]).toMatchObject({ status: "error", error: "failed", unread: true });
  });
});
