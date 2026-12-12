"use client";

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useToast } from "@/components/shell/Toast";
import { retainUnsavedFile } from "@/hooks/useUnsavedResults";
import { describePartialFailure } from "@/lib/ai/status";
import { abortError } from "@/lib/ai/tauri";
import {
  addHistory,
  deleteHistory,
  type GenerateRecipe,
  type HistoryTool,
  isDbBlockedError,
  isQuotaError,
} from "@/lib/client/history";
import { base64ToBlob, blobSize, extensionFor } from "@/lib/client/image";
import { clearResults, replaceResults, resultSession } from "@/lib/client/toolSession";
import { translate } from "@/lib/i18n";
import type { ImageResponse } from "@/lib/schemas";

export type ResultItem = {
  id: string | null; // history id; null if saving to IndexedDB failed
  url: string;
  blob: Blob;
  width: number;
  height: number;
};

export type ResultMeta = {
  prompt: string;
  model: string;
  provider: ImageResponse["provider"];
  warnings?: string[];
};

// Converts an API image response into displayable results, saving each one
// to the gallery. `post` lets inpainting composite the raw model output over
// the source before it is shown or saved.
export function useResults(tool: HistoryTool, sessionKey?: string) {
  const toast = useToast();
  const store = useMemo(() => resultSession(sessionKey), [sessionKey]);
  const { items, meta, expected } = useSyncExternalStore(store.subscribe, store.get, store.server);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    if (sessionKey) return;
    return () => {
      mounted.current = false;
      clearResults(store);
    };
  }, [sessionKey, store]);

  const ingest = async (
    res: ImageResponse,
    historyPrompt: string,
    post?: (raw: Blob) => Promise<Blob>,
    recipe?: GenerateRecipe,
    signal?: AbortSignal,
  ): Promise<ResultItem[]> => {
    if (!mounted.current || signal?.aborted) throw abortError();
    const mine = store.get().generation + 1;
    store.set({ ...store.get(), generation: mine });
    const ensureCurrent = () => {
      if (!mounted.current || mine !== store.get().generation || signal?.aborted)
        throw abortError();
    };
    ensureCurrent();
    const blobs = await Promise.all(
      res.images.map(async (img) => {
        const raw = base64ToBlob(img.data, img.mimeType);
        const blob = post ? await post(raw) : raw;
        return { blob, ...(await blobSize(blob)) };
      }),
    );
    ensureCurrent();

    let ids: (string | null)[] = blobs.map(() => null);
    try {
      const saved = await addHistory(
        blobs.map((b) => ({
          tool,
          prompt: historyPrompt,
          provider: res.provider,
          model: res.model,
          blob: b.blob,
          width: b.width,
          height: b.height,
          ...(recipe ? { recipe } : {}),
        })),
      );
      ids = saved.map((s) => s.id);
    } catch (err) {
      const reason = isQuotaError(err)
        ? translate("갤러리 저장 공간이 부족합니다.")
        : isDbBlockedError(err)
          ? translate("다른 창이 갤러리 저장소를 사용하고 있습니다.")
          : translate("갤러리 저장소에 쓸 수 없습니다.");
      if (!signal?.aborted || !mounted.current) {
        for (const { blob } of blobs) {
          const key = crypto.randomUUID();
          retainUnsavedFile({
            key,
            blob,
            tool,
            reason,
            name: `archimaker-${tool}-${key.slice(0, 8)}.${extensionFor(blob.type)}`,
          });
        }
      }
      if (mounted.current && mine === store.get().generation) {
        toast.error(
          translate("갤러리 저장에 실패했습니다. {0} 앱을 닫기 전에 파일로 저장하세요.", reason),
        );
      }
    }

    if (mounted.current && signal?.aborted) {
      // Cancelled while the gallery write was in flight: the user chose not
      // to keep this result, so it must not linger in the gallery either.
      // (Leaving the screen mid-save still keeps it — that run did finish.)
      await Promise.allSettled(ids.flatMap((id) => (id ? [deleteHistory(id)] : [])));
    }
    ensureCurrent();
    const next = blobs.map((b, i) => ({ ...b, id: ids[i], url: URL.createObjectURL(b.blob) }));
    replaceResults(store, {
      ...store.get(),
      items: next,
      meta: {
        prompt: res.prompt,
        model: res.model,
        provider: res.provider,
        warnings: res.warnings,
      },
    });
    // Every screen funnels through here, so the shortfall is reported once
    // for all of them instead of a bare "N장 생성" success.
    if (res.partialFailure) toast.error(describePartialFailure(res.partialFailure, Date.now()));
    return next;
  };

  const clear = () => clearResults(store);
  const setExpected = (count: number) => store.set({ ...store.get(), expected: count });
  return { items, meta, expected, setExpected, ingest, clear };
}
