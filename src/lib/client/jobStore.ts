"use client";

import { useSyncExternalStore } from "react";

export type JobStatus = "running" | "done" | "error" | "cancelled";

export type AppJob = {
  id: string;
  key: string;
  tool: string;
  slot: string;
  title: string;
  detail: string;
  status: JobStatus;
  startedAt: number;
  finishedAt?: number;
  expected?: number;
  aspectRatio?: string;
  error?: string;
  historyIds?: string[];
  unread?: boolean;
};

type JobParams = Pick<AppJob, "tool" | "title" | "expected" | "aspectRatio"> &
  Partial<Pick<AppJob, "key" | "detail" | "slot">>;

const empty: readonly AppJob[] = [];
let jobs = empty;
const controllers = new Map<string, AbortController>();
const listeners = new Set<() => void>();

function summarize(detail: string) {
  const line = detail.trim().replace(/\s+/g, " ");
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publish(next: AppJob[]) {
  jobs = next;
  for (const notify of listeners) notify();
}

export function getAllJobs() {
  return jobs;
}

export function isCurrentTool(tool: string) {
  return typeof window !== "undefined" && window.location.pathname.replace(/\/$/, "") === tool;
}

// Settle by id, never by slot. Late callbacks cannot touch a replacement.
function finish(
  id: string,
  status: Exclude<JobStatus, "running">,
  error?: string,
  historyIds?: string[],
) {
  const controller = controllers.get(id);
  const job = jobs.find((j) => j.id === id);
  if (!controller || !job) return;
  controllers.delete(id);
  const finished = {
    ...job,
    status,
    error,
    historyIds,
    finishedAt: Date.now(),
    unread: status !== "cancelled" && !isCurrentTool(job.tool),
  };
  publish([
    ...jobs.filter((j) => j.status === "running" && j.id !== id),
    finished,
    ...jobs.filter((j) => j.status !== "running").slice(0, 11),
  ]);
  if (status === "cancelled") controller.abort();
}

export function cancelJob(idOrKey: string) {
  const running = jobs.find(
    (j) => j.status === "running" && (j.id === idOrKey || j.key === idOrKey),
  );
  if (running) finish(running.id, "cancelled");
}

export function startJob({
  tool,
  title,
  slot = "main",
  key = `${tool}:${slot}`,
  detail = "",
  expected,
  aspectRatio,
}: JobParams) {
  cancelJob(key);
  const id = crypto.randomUUID();
  const controller = new AbortController();
  controllers.set(id, controller);
  publish([
    {
      id,
      tool,
      title,
      key,
      slot,
      detail: summarize(detail),
      expected,
      aspectRatio,
      startedAt: Date.now(),
      status: "running",
    },
    ...jobs,
  ]);
  return {
    jobId: id,
    signal: controller.signal,
    setDetail(text: string) {
      if (controllers.has(id))
        publish(jobs.map((j) => (j.id === id ? { ...j, detail: summarize(text) } : j)));
    },
    complete: (historyIds?: string[]) => finish(id, "done", undefined, historyIds),
    fail: (error: string) => finish(id, "error", error),
    cancel: () => finish(id, "cancelled"),
    cancelFailed(error: string) {
      // A native cancellation can fail after the UI has already stopped waiting.
      publish(
        jobs.map((j) =>
          j.id === id && j.status === "cancelled"
            ? { ...j, status: "error", error, unread: !isCurrentTool(tool) }
            : j,
        ),
      );
    },
  };
}

export function dismissJob(id: string) {
  if (jobs.some((j) => j.id === id && j.status !== "running"))
    publish(jobs.filter((j) => j.id !== id));
}

export function markToolSeen(tool: string) {
  if (jobs.some((j) => j.tool === tool && j.unread)) {
    publish(jobs.map((j) => (j.tool === tool && j.unread ? { ...j, unread: false } : j)));
  }
}

export function useAllJobs() {
  return useSyncExternalStore(subscribe, getAllJobs, () => empty);
}
export function useRunningJobs() {
  return useAllJobs().filter((j) => j.status === "running");
}
export function useToolJobs(tool: string) {
  return useAllJobs().filter((j) => j.tool === tool);
}
export function useSlotJob(key: string) {
  return useSyncExternalStore(
    subscribe,
    () => jobs.find((j) => j.key === key),
    () => undefined,
  );
}
