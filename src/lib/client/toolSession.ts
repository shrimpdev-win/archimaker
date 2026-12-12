"use client";

import { type SetStateAction, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { ResultItem, ResultMeta } from "@/hooks/useResults";
import type { PhotoGuide } from "@/lib/camera/guide";
import { fromCanvas, releaseSource, type SourceImage } from "@/lib/client/image";

export type SourceSession = {
  source: SourceImage | null;
  sourceId: number;
  fromId: string | null;
  lifetime: AbortController;
  loading: boolean;
  generation: number;
};

export type ResultSession = {
  items: ResultItem[];
  meta: ResultMeta | null;
  expected: number;
  generation: number;
};

function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    server: () => initial,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: T) {
      if (Object.is(next, value)) return;
      value = next;
      for (const notify of listeners) notify();
    },
  };
}

// Private stores preserve the unkeyed hooks' component lifetime. A keyed
// client store also accepts writes from a previous mount's async callbacks.
function sessionPool<T>(initial: () => T) {
  const sessions = new Map<string, ReturnType<typeof createStore<T>>>();
  return (key?: string) => {
    if (!key || typeof window === "undefined") return createStore(initial());
    let store = sessions.get(key);
    if (!store) {
      store = createStore(initial());
      sessions.set(key, store);
    }
    return store;
  };
}

export const sourceSession = sessionPool<SourceSession>(() => ({
  source: null,
  sourceId: 0,
  fromId: null,
  lifetime: new AbortController(),
  loading: false,
  generation: 0,
}));
export const resultSession = sessionPool<ResultSession>(() => ({
  items: [],
  meta: null,
  expected: 1,
  generation: 0,
}));

export function replaceResults(store: ReturnType<typeof resultSession>, next: ResultSession) {
  const previous = store.get();
  if (previous.items !== next.items) {
    for (const item of previous.items) URL.revokeObjectURL(item.url);
  }
  store.set(next);
}

export function clearResults(store: ReturnType<typeof resultSession>) {
  replaceResults(store, { ...store.server(), generation: store.get().generation + 1 });
}

// A wrapper distinguishes a deliberately cleared selection (undefined)
// from a field that should still show its initial value.
const drafts = sessionPool<{ value: unknown } | null>(() => null);

export function getToolDraft<T>(key: string): T | undefined {
  return drafts(key).get()?.value as T | undefined;
}

export function setToolDraft<T>(key: string, value: T) {
  const store = drafts(key);
  const previous = store.get();
  if (!previous || !Object.is(previous.value, value)) store.set({ value });
}

export function useToolState<T>(key: string, initial: T) {
  const [fallback] = useState(() => initial);
  const store = drafts(key);
  const snapshot = useSyncExternalStore(store.subscribe, store.get, store.server);
  const set = useCallback(
    (update: SetStateAction<T>) => {
      const current = store.get();
      const previous = current ? (current.value as T) : fallback;
      setToolDraft(
        key,
        typeof update === "function" ? (update as (prev: T) => T)(previous) : update,
      );
    },
    [key, store, fallback],
  );
  return [snapshot ? (snapshot.value as T) : fallback, set] as const;
}

// CameraPanel owns its URLs and revokes them on unmount. The canvases
// survive, so a returning screen can make its own pair of previews.
export function useSessionPhotoGuide(tool: string) {
  const key = `${tool}:photo`;
  const [photo, setPhoto] = useState<PhotoGuide | null>(null);
  const [saved] = useState(() => getToolDraft<PhotoGuide | null>(key));
  const [restoring, setRestoring] = useState(Boolean(saved));
  useEffect(() => {
    if (!saved) return;
    let alive = true;
    const previews: SourceImage[] = [];
    async function restore(guide: PhotoGuide) {
      try {
        for (const img of [guide.source, guide.edges]) {
          const preview = await fromCanvas(img.canvas);
          if (!alive) {
            releaseSource(preview);
            return;
          }
          previews.push(preview);
        }
        if (getToolDraft(key) === guide)
          setPhoto({ source: previews[0], edges: previews[1], mode: guide.mode });
      } catch (error) {
        console.error("Photo preview restoration failed", error);
        if (alive && getToolDraft(key) === guide) setPhoto(guide);
      } finally {
        if (alive) setRestoring(false);
      }
    }
    void restore(saved);
    return () => {
      alive = false;
      for (const image of previews) releaseSource(image);
    };
  }, [key, saved]);
  function change(next: PhotoGuide | null) {
    setToolDraft(key, next);
    setPhoto(next);
  }
  return { photoGuide: photo, setPhotoGuide: change, restoringPhoto: restoring };
}
