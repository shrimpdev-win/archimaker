"use client";

import { invoke, isTauri } from "@tauri-apps/api/core";
import { translate } from "@/lib/i18n";

// Errors from Rust commands arrive as { code, message, resetsAt? } (see
// src-tauri/src/error.rs). Everything AI-related throws AiError so the UI
// can show `message` and branch on `code`.
export class AiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly resetsAt?: number,
  ) {
    super(translate(message));
    this.name = "AiError";
  }
}

export function abortError(): DOMException {
  return new DOMException(translate("요청을 취소했습니다."), "AbortError");
}

export function inDesktopApp(): boolean {
  return typeof window !== "undefined" && isTauri();
}

function safeMessage(value: unknown): string {
  if (typeof value !== "string" || !value.trim())
    return translate("알 수 없는 오류가 발생했습니다.");
  return value
    .replace(/(?:sk-[\w-]{8,}|AIza[\w-]{20,}|Bearer\s+[\w.+/=:-]+)/gi, translate("[숨김]"))
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 600);
}

export function toAiError(e: unknown): AiError {
  const record = e && typeof e === "object" ? (e as Record<string, unknown>) : {};
  const code =
    typeof record.code === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(record.code)
      ? record.code
      : "unknown";
  const resetsAt =
    typeof record.resetsAt === "number" && Number.isFinite(record.resetsAt)
      ? record.resetsAt
      : undefined;
  return new AiError(code, safeMessage(typeof e === "string" ? e : record.message), resetsAt);
}

export async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!inDesktopApp()) {
    throw new AiError(
      "not_desktop",
      translate("ArchiMaker 데스크톱 앱에서 실행해야 AI 기능을 쓸 수 있습니다."),
    );
  }
  try {
    return args === undefined ? await invoke<T>(cmd) : await invoke<T>(cmd, args);
  } catch (e) {
    throw toAiError(e);
  }
}

// Runs a long Rust command that supports cancellation by request id: abort
// on the signal calls `cancelCmd`, and an "aborted" error from Rust surfaces
// as a DOM AbortError so the UI treats it as a cancel, not a failure.
export async function invokeCancellable<T>(
  cmd: string,
  cancelCmd: string,
  req: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) throw abortError();
  const requestId = crypto.randomUUID();
  let rejectAbort: (reason: Error) => void = () => {};
  const cancellation = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const onAbort = () => {
    // Resolve the user's cancellation from the native acknowledgement, independently of
    // any result already in transit. Failure must not look like a confirmed interruption.
    const unconfirmed = () =>
      rejectAbort(
        new AiError(
          "cancel_failed",
          translate("공급자의 작업 중단을 확인하지 못했습니다. 작업이 계속 실행 중일 수 있습니다."),
        ),
      );
    const timer = setTimeout(unconfirmed, 5000);
    void call<void>(cancelCmd, { requestId })
      .then(() => rejectAbort(abortError()), unconfirmed)
      .finally(() => clearTimeout(timer));
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const result = await Promise.race([call<T>(cmd, { req: { ...req, requestId } }), cancellation]);
    if (signal?.aborted) return await cancellation;
    return result;
  } catch (e) {
    if (signal?.aborted) return await cancellation;
    if (e instanceof AiError && e.code === "aborted") throw abortError();
    throw e;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}
