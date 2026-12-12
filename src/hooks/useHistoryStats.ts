"use client";

import { useEffect, useState } from "react";
import {
  type HistoryPreview,
  type HistoryTool,
  listHistoryActivity,
  listHistoryPage,
  onHistoryChange,
  TOOL_LABEL,
} from "@/lib/client/history";
import { translate } from "@/lib/i18n";

export type DayCount = { date: Date; count: number };

export type HistoryStats = {
  total: number;
  last7: number;
  prev7: number;
  byTool: Record<HistoryTool, number>;
  days: DayCount[]; // last 14 calendar days, oldest first; the last entry is today
  lastAt: number | null;
};

const DAYS = 14;

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function computeStats(items: { createdAt: number; tool: HistoryTool }[], now = new Date()) {
  const byTool = Object.fromEntries(
    (Object.keys(TOOL_LABEL) as HistoryTool[]).map((t) => [t, 0]),
  ) as Record<HistoryTool, number>;
  const today = startOfDay(now);
  const days: DayCount[] = Array.from({ length: DAYS }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() - (DAYS - 1 - i));
    return { date: d, count: 0 };
  });
  const firstDay = days[0].date.getTime();
  let lastAt: number | null = null;

  for (const it of items) {
    byTool[it.tool] = (byTool[it.tool] ?? 0) + 1;
    if (lastAt === null || it.createdAt > lastAt) lastAt = it.createdAt;
    const day = startOfDay(new Date(it.createdAt));
    if (day >= firstDay && day <= today) {
      const idx = days.findIndex((d) => d.date.getTime() === day);
      if (idx >= 0) days[idx].count += 1;
    }
  }

  const last7 = days.slice(DAYS - 7).reduce((n, d) => n + d.count, 0);
  const prev7 = days.slice(0, DAYS - 7).reduce((n, d) => n + d.count, 0);
  return { total: items.length, last7, prev7, byTool, days, lastAt } satisfies HistoryStats;
}

// Refresh cards independently: legacy records can need a thumbnail migration,
// while the activity index already has everything required by the charts.
export function useHistoryStats(recent = 0) {
  const [stats, setStats] = useState<HistoryStats | null>(null);
  const [entries, setEntries] = useState<HistoryPreview[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [recentError, setRecentError] = useState<string | null>(null);

  useEffect(() => {
    let generation = 0;
    let activity: Awaited<ReturnType<typeof listHistoryActivity>> | null = null;
    const load = () => {
      const mine = ++generation;
      listHistoryActivity().then(
        (next) => {
          if (mine !== generation) return;
          activity = next;
          setStats(computeStats(next));
          setError(null);
        },
        () => {
          if (mine === generation) setError(translate("작업 기록을 읽지 못했습니다."));
        },
      );
      if (recent <= 0) {
        setEntries([]);
        setRecentError(null);
        return;
      }
      listHistoryPage(recent).then(
        ({ entries: next }) => {
          if (mine !== generation) return;
          setEntries((previous) => {
            // IndexedDB returns a fresh Blob handle for each read of an immutable thumbnail.
            const prior = new Map(previous.map((row) => [row.id, row]));
            return next.map((row) => {
              const old = prior.get(row.id);
              if (
                row.thumbnail &&
                old?.thumbnail &&
                old.createdAt === row.createdAt &&
                old.thumbnail.type === row.thumbnail.type &&
                old.thumbnail.size === row.thumbnail.size
              )
                return { ...row, thumbnail: old.thumbnail };
              return row;
            });
          });
          setRecentError(null);
        },
        () => {
          if (mine === generation) setRecentError(translate("최근 작업을 불러오지 못했습니다."));
        },
      );
    };
    // Recount after midnight using the cached activity index without reloading thumbnails.
    const recount = () => {
      if (activity) setStats(computeStats(activity));
    };
    load();
    const off = onHistoryChange(load);
    window.addEventListener("focus", recount);
    return () => {
      generation++;
      off();
      window.removeEventListener("focus", recount);
    };
  }, [recent]);

  return { stats, recent: entries, error, recentError };
}
