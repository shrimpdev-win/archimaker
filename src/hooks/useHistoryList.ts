"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  deleteHistory,
  getHistory,
  type HistoryItem,
  type HistoryPageCursor,
  type HistoryPreview,
  type HistoryTool,
  isDbBlockedError,
  listHistoryActivity,
  listHistoryPage,
  onHistoryChange,
} from "@/lib/client/history";
import { translate } from "@/lib/i18n";

export const GALLERY_PAGE_SIZE = 36;

type GalleryPage = {
  revision: number;
  entries: HistoryPreview[];
  nextCursor: HistoryPageCursor | null;
  total: number;
  counts: Partial<Record<HistoryTool, number>>;
};

export function useHistoryList(limit = GALLERY_PAGE_SIZE, seekId: string | null = null) {
  const [revision, retry] = useReducer((n: number) => n + 1, 0);
  const [page, setPage] = useState<GalleryPage | null>(null);
  const cache = useRef<GalleryPage | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reading = useRef(false);
  const deleting = useRef<{ changes: number } | null>(null);

  useEffect(
    () =>
      onHistoryChange(() => {
        if (deleting.current) deleting.current.changes++;
        else retry();
      }),
    [],
  );

  useEffect(() => {
    let active = true;
    const load = async () => {
      let current = cache.current;
      reading.current = true;
      setLoaded(false);
      try {
        if (!current || current.revision !== revision) {
          const [first, activity] = await Promise.all([
            listHistoryPage(GALLERY_PAGE_SIZE),
            listHistoryActivity(),
          ]);
          if (!active) return;
          const counts: GalleryPage["counts"] = {};
          for (const { tool } of activity) counts[tool] = (counts[tool] ?? 0) + 1;
          const previous = new Map(current?.entries.map((entry) => [entry.id, entry]));
          current = {
            ...first,
            entries: first.entries.map((entry) => {
              const prior = previous.get(entry.id);
              if (
                prior?.thumbnail &&
                entry.thumbnail &&
                prior.createdAt === entry.createdAt &&
                prior.thumbnail.type === entry.thumbnail.type &&
                prior.thumbnail.size === entry.thumbnail.size
              )
                return { ...entry, thumbnail: prior.thumbnail };
              return entry;
            }),
            counts,
            revision,
            total: activity.length,
          };
          cache.current = current;
          setPage(current);
        }
        let entries = current.entries;
        let cursor = current.nextCursor;
        let found = seekId ? entries.findIndex((entry) => entry.id === seekId) : -1;
        // Keep one neighbour available for lightbox navigation and deletion.
        while (
          cursor &&
          (entries.length < limit || (seekId && (found < 0 || found === entries.length - 1)))
        ) {
          const next = await listHistoryPage(GALLERY_PAGE_SIZE, cursor);
          if (!active) return;
          if (seekId && found < 0) {
            const index = next.entries.findIndex((entry) => entry.id === seekId);
            if (index >= 0) found = entries.length + index;
          }
          if (entries === current.entries) entries = entries.slice();
          entries.push(...next.entries);
          cursor = next.nextCursor;
        }
        if (cursor !== current.nextCursor) {
          current = { ...current, entries, nextCursor: cursor };
          cache.current = current;
          setPage(current);
        }
        setError(null);
      } catch (err) {
        if (active)
          setError(
            isDbBlockedError(err)
              ? translate(
                  "다른 ArchiMaker 창이 갤러리를 사용하고 있습니다. 다른 창을 닫은 뒤 다시 시도하세요.",
                )
              : translate("갤러리를 불러오지 못했습니다. 저장소 접근을 확인한 뒤 다시 시도하세요."),
          );
      } finally {
        if (active) {
          reading.current = false;
          setLoaded(true);
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [limit, revision, seekId]);

  const remove = async (id: string) => {
    if (deleting.current) throw new Error(translate("다른 삭제 작업을 마친 뒤 다시 시도하세요."));
    const transaction = { changes: 0 };
    deleting.current = transaction;
    try {
      await deleteHistory(id);
      const current = cache.current;
      const removed = current?.entries.find((entry) => entry.id === id);
      if (transaction.changes === 1 && current && removed && !reading.current) {
        const next = {
          ...current,
          entries: current.entries.filter((entry) => entry.id !== id),
          total: current.total - 1,
          counts: { ...current.counts, [removed.tool]: (current.counts[removed.tool] ?? 1) - 1 },
        };
        cache.current = next;
        setPage(next);
      } else {
        retry();
      }
    } catch (err) {
      if (transaction.changes) retry();
      throw err;
    } finally {
      deleting.current = null;
    }
  };
  return {
    entries: page?.entries ?? [],
    total: page?.total ?? 0,
    counts: page?.counts ?? {},
    loaded,
    error,
    retry,
    remove,
  };
}

// The viewer and its download button share the same selected original.
export function useHistoryOriginal(id: string | null) {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const [result, setResult] = useState<{ id: string; item?: HistoryItem; error?: string } | null>(
    null,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry the same ID after an explicit user request
  useEffect(() => {
    let active = true;
    setResult(null);
    if (id) {
      void getHistory(id)
        .then((item) => {
          if (active)
            setResult(
              item
                ? { id, item }
                : { id, error: translate("갤러리에서 원본 이미지를 찾을 수 없습니다.") },
            );
        })
        .catch(() => {
          if (active) setResult({ id, error: translate("원본 이미지를 불러오지 못했습니다.") });
        });
    }
    return () => {
      active = false;
    };
  }, [id, attempt]);
  return {
    item: result?.id === id ? result?.item : undefined,
    error: result?.id === id ? result?.error : undefined,
    retry,
  };
}

export function useHistoryImage(blob?: Blob | null) {
  const [image, setImage] = useState<{ blob: Blob; url: string } | null>(null);
  useEffect(() => {
    if (!blob) {
      setImage(null);
      return;
    }
    const url = URL.createObjectURL(blob);
    setImage({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return blob && image?.blob === blob ? image.url : undefined;
}
