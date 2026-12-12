"use client";

import { useSearchParams } from "next/navigation";
import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { useToast } from "@/components/shell/Toast";
import { abortError } from "@/lib/ai/tauri";
import { getHistory } from "@/lib/client/history";
import { loadSource, releaseSource, type SourceImage } from "@/lib/client/image";
import { clearResults, resultSession, sourceSession } from "@/lib/client/toolSession";
import { translate } from "@/lib/i18n";

// Keep the handoff id and the decode generation with the source, so a
// remount can join an outstanding lookup without starting a second one.
export function useSource(sessionKey?: string) {
  const toast = useToast();
  const fromId = useSearchParams().get("from");
  const store = useMemo(() => sourceSession(sessionKey), [sessionKey]);
  const state = useSyncExternalStore(store.subscribe, store.get, store.server);
  const { source, sourceId } = state;
  const pending = state.loading;

  useLayoutEffect(() => {
    if (sessionKey) return;
    const current = store.get();
    if (current.lifetime.signal.aborted) store.set({ ...current, lifetime: new AbortController() });
    return () => {
      const last = store.get();
      last.lifetime.abort();
      releaseSource(last.source);
      store.set({ ...store.server(), lifetime: last.lifetime, generation: last.generation + 1 });
    };
  }, [store, sessionKey]);

  const replace = (next: SourceImage | null, handoff: string | null, loading = false) => {
    const prev = store.get();
    if (prev.lifetime.signal.aborted) {
      releaseSource(next);
      return;
    }
    prev.lifetime.abort();
    if (next !== prev.source) {
      if (prev.source) releaseSource(prev.source);
      if (sessionKey) clearResults(resultSession(sessionKey));
    }
    store.set({
      source: next,
      sourceId: prev.sourceId + 1,
      generation: prev.generation + 1,
      lifetime: new AbortController(),
      fromId: handoff,
      loading,
    });
  };
  const setSource = (next: SourceImage | null) => replace(next, null);

  const load = async (blob: Blob, handoff: string | null = null): Promise<SourceImage | null> => {
    const current = store.get();
    if (current.lifetime.signal.aborted) return null;
    const mine = current.generation + 1;
    current.lifetime.abort();
    store.set({ ...current, lifetime: new AbortController(), loading: true, generation: mine });
    try {
      const image = await loadSource(blob);
      if (store.get().generation !== mine) {
        releaseSource(image);
        return null;
      }
      replace(image, handoff);
      return image;
    } catch (err) {
      if (store.get().generation === mine) {
        store.set({ ...store.get(), fromId: handoff ? null : current.fromId, loading: false });
        toast.error(
          err instanceof Error ? err.message : translate("이미지를 불러오지 못했습니다."),
        );
      }
      return null;
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: only URL changes initiate a handoff
  useLayoutEffect(() => {
    if (!fromId || fromId === store.get().fromId) return;
    // A missing handoff must not leave a previous drawing runnable.
    replace(null, fromId, true);
    const mine = store.get().generation;
    getHistory(fromId)
      .then((item) => {
        if (store.get().generation !== mine) return;
        if (item) void load(item.blob, fromId);
        else {
          replace(null, null);
          toast.error(translate("갤러리에서 해당 이미지를 찾을 수 없습니다."));
        }
      })
      .catch((err: unknown) => {
        if (store.get().generation !== mine) return;
        console.error(err);
        replace(null, null);
        toast.error(translate("갤러리를 읽지 못했습니다."));
      });
  }, [fromId, store]);

  const bindSource = (taskSignal: AbortSignal) => {
    if (pending || store.get() !== state || state.lifetime.signal.aborted) throw abortError();
    return AbortSignal.any([taskSignal, state.lifetime.signal]);
  };

  return {
    source,
    sourceId,
    setSource,
    load: (blob: Blob) => load(blob),
    loading: pending,
    bindSource,
  };
}
