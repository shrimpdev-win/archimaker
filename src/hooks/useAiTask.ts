"use client";

import { useEffect, useRef, useState } from "react";
import { emitToast, useToast } from "@/components/shell/Toast";
import { formatReset } from "@/lib/ai/status";
import { AiError } from "@/lib/ai/tauri";
import { cancelJob, isCurrentTool, startJob, useSlotJob } from "@/lib/client/jobStore";
import { translate } from "@/lib/i18n";

export type AiTaskOptions = {
  tool: string;
  slot?: string;
  title: string;
  detail?: string;
  expected?: number;
  aspectRatio?: string;
};
type RunMeta = Pick<AiTaskOptions, "detail" | "expected" | "aspectRatio"> & {
  doneMessage?: string;
};
type Helpers = {
  setDetail: (text: string) => void;
  success: (message: string, items?: { id: string | null }[]) => void;
};

function errorMessage(err: unknown) {
  if (err instanceof AiError && err.code === "usage_limit") {
    const reset = formatReset(err.resetsAt, Date.now());
    return err.message + (reset ? ` ${translate("{0}에 다시 사용할 수 있습니다.", reset)}` : "");
  }
  console.error(err);
  return err instanceof Error ? err.message : translate("알 수 없는 오류가 발생했습니다.");
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

// Runs one AI request at a time with cancel support. Errors are shown as a
// toast and resolve to undefined so callers only handle the success path.
export function useAiTask(opts?: AiTaskOptions) {
  const key = opts ? `${opts.tool}:${opts.slot ?? "main"}` : "";
  const job = useSlotJob(key);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const ctrlRef = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ctrlRef.current?.abort();
      ctrlRef.current = null;
    };
  }, []);

  const run = async <T>(
    fn: (signal: AbortSignal, helpers: Helpers) => Promise<T>,
    meta: RunMeta = {},
  ): Promise<T | undefined> => {
    if (opts) {
      const handle = startJob({ ...opts, ...meta, key });
      const { tool, title } = opts;
      const action = { label: translate("이동"), href: tool };
      const { signal, setDetail } = handle;
      signal.addEventListener(
        "abort",
        () => {
          if (!isCurrentTool(tool))
            emitToast("info", translate("{0} 작업 취소를 요청했습니다.", title), action);
          else toast.info(translate("취소를 요청했습니다."));
        },
        { once: true },
      );
      try {
        let historyIds: string[] | undefined;
        let message: string | undefined;
        const value = await fn(signal, {
          setDetail,
          success(text, items) {
            message = text;
            historyIds = items?.flatMap((item) => (item.id ? [item.id] : []));
          },
        });
        if (signal.aborted) return undefined;
        handle.complete(historyIds);
        if (!isCurrentTool(tool)) {
          emitToast(
            "success",
            meta.doneMessage ?? translate("{0} 작업이 완료되었습니다.", title),
            action,
          );
        } else if (message) toast.success(message);
        return value;
      } catch (err) {
        if (signal.aborted) {
          if (err instanceof AiError && err.code === "cancel_failed") {
            handle.cancelFailed(err.message);
            if (isCurrentTool(tool)) toast.error(err.message);
            else emitToast("error", err.message, action);
          }
          return undefined;
        }
        if (isAbort(err) || (err instanceof AiError && err.code === "aborted")) {
          handle.cancel();
        } else {
          const message = errorMessage(err);
          handle.fail(message);
          if (isCurrentTool(tool)) toast.error(message);
          else emitToast("error", translate("{0} 작업 실패 — {1}", title, message), action);
        }
        return undefined;
      }
    }

    ctrlRef.current?.abort();
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    setBusy(true);
    setStartedAt(Date.now());
    try {
      return await fn(ctrl.signal, { setDetail: () => {}, success: toast.success });
    } catch (err) {
      if (!mounted.current || ctrlRef.current !== ctrl) return undefined;
      if (isAbort(err)) {
        toast.info(translate("요청을 취소했습니다."));
      } else {
        toast.error(errorMessage(err));
      }
      return undefined;
    } finally {
      if (ctrlRef.current === ctrl) {
        ctrlRef.current = null;
        setBusy(false);
        setStartedAt(null);
      }
    }
  };

  const active = job?.status === "running" ? job : undefined;
  const cancel = () => {
    if (opts) cancelJob(key);
    else ctrlRef.current?.abort();
  };
  return {
    busy: opts ? Boolean(active) : busy,
    startedAt: opts ? (active?.startedAt ?? null) : startedAt,
    detail: active?.detail,
    run,
    cancel,
  };
}
