"use client";

import { useSyncExternalStore } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { useProvider } from "@/components/shell/ProviderContext";
import { useToast } from "@/components/shell/Toast";
import type { ResultItem } from "@/hooks/useResults";
import { useSaveImage } from "@/hooks/useSaveImage";
import { AiError, isNanoBanana3, upscale } from "@/lib/ai";
import { formatReset } from "@/lib/ai/status";
import { addHistory, getHistory } from "@/lib/client/history";
import { base64ToBlob, blobSize, extensionFor } from "@/lib/client/image";

// Upscale jobs outlive the result card that started them: a new run, the
// compare/result toggle or "continue editing" remounts or drops the card, and
// a paid 4K result must still reach the gallery and the save dialog. Keyed by
// the result's blob so a remounted card shows (and can cancel) its job.
const jobs = new Map<Blob, AbortController>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function setJob(blob: Blob, ctrl: AbortController | null) {
  if (ctrl) jobs.set(blob, ctrl);
  else jobs.delete(blob);
  for (const listener of listeners) listener();
}

function isAbort(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof AiError && err.code === "aborted")
  );
}

// Nano Banana 3 over the Gemini API: re-renders a finished result at 4K, keeps
// it in the gallery next to the original and offers it as a file right away.
export function UpscaleButton({
  item,
  className,
  fileName,
}: {
  item: ResultItem;
  className: string;
  // Called on click so the timestamp in the name is the save time.
  fileName: () => string;
}) {
  const tr = useTranslate();
  const { current } = useProvider();
  const save = useSaveImage();
  const toast = useToast();
  const busy = useSyncExternalStore(
    subscribe,
    () => jobs.has(item.blob),
    () => false,
  );
  if (
    current?.id !== "gemini" ||
    current.activeMode !== "api_key" ||
    !isNanoBanana3(current.imageModel)
  ) {
    return null;
  }
  const provider = current.id;

  const run = async (source: ResultItem, name: string, signal: AbortSignal) => {
    const res = await upscale(provider, source.blob, signal);
    const image = res.images[0];
    const blob = base64ToBlob(image.data, image.mimeType);
    const { width, height } = await blobSize(blob);
    signal.throwIfAborted();
    let kept = false;
    // The result failed to reach the gallery earlier: no entry to sit beside.
    if (source.id) {
      try {
        const original = await getHistory(source.id);
        if (!original) throw new Error(tr("갤러리에서 원본 결과를 찾을 수 없습니다."));
        await addHistory([
          {
            tool: original.tool,
            prompt: original.prompt,
            provider: res.provider,
            model: res.model,
            blob,
            width,
            height,
            ...(original.recipe ? { recipe: original.recipe } : {}),
          },
        ]);
        kept = true;
      } catch (err) {
        console.error(err);
      }
    }
    signal.throwIfAborted();
    if (kept) toast.success(tr("{0}×{1}로 키워 갤러리에 보관했습니다.", width, height));
    else
      toast.error(
        tr("{0}×{1}로 키웠지만 갤러리에 보관하지 못했습니다. 파일로 저장하세요.", width, height),
      );
    await save(blob, `${name.replace(/\.[a-z0-9]+$/i, "")}-4k.${extensionFor(blob.type)}`);
  };

  const start = () => {
    const key = item.blob;
    if (jobs.has(key)) return;
    const ctrl = new AbortController();
    setJob(key, ctrl);
    run(item, fileName(), ctrl.signal)
      .catch((err: unknown) => {
        if (isAbort(err)) toast.info(tr("4K 업스케일을 취소했습니다."));
        else if (err instanceof AiError && err.code === "usage_limit") {
          const reset = formatReset(err.resetsAt, Date.now());
          toast.error(
            `${err.message}${reset ? ` ${tr("{0}에 다시 사용할 수 있습니다.", reset)}` : ""}`,
          );
        } else {
          console.error(err);
          toast.error(
            err instanceof Error ? err.message : tr("4K 업스케일을 완료하지 못했습니다."),
          );
        }
      })
      .finally(() => setJob(key, null));
  };

  return busy ? (
    <button
      type="button"
      className={className}
      onClick={() => jobs.get(item.blob)?.abort()}
      data-tip={tr("4K 업스케일 취소")}
      aria-label={tr("4K 업스케일 취소")}
    >
      <span className="spinner sm" /> {tr("4K 변환 중")}
    </button>
  ) : (
    <button
      type="button"
      className={className}
      onClick={start}
      data-tip={tr("Nano Banana 3로 4K 업스케일해 갤러리에 보관하고 파일로 저장")}
    >
      <Icons.ZoomIn size={14} /> 4K
    </button>
  );
}
