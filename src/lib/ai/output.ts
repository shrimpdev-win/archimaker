import { AiError, abortError } from "@/lib/ai/tauri";
import { translate } from "@/lib/i18n";
import type { PartialFailure } from "@/lib/schemas";

// Provider-neutral handling of provider replies; codex.ts and gemini.ts only
// decide what a single request looks like.

function reasonOf(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return typeof err === "string" && err ? err : translate("알 수 없는 오류");
}

function isUsageLimit(err: unknown): err is AiError {
  return err instanceof AiError && err.code === "usage_limit";
}

// The latest reset among usage-limit failures: before then at least one of
// the failed requests would still hit the limit.
function latestReset(errors: unknown[]): number | undefined {
  let latest: number | undefined;
  for (const e of errors) {
    if (isUsageLimit(e) && e.resetsAt && (latest === undefined || e.resetsAt > latest)) {
      latest = e.resetsAt;
    }
  }
  return latest;
}

// When every request failed, the usage-limit error wins: its reset time is
// the one thing the user can act on, and it must not be hidden behind
// whichever request happened to fail first.
export function pickFatalError(errors: unknown[]): unknown {
  const limits = errors.filter(isUsageLimit);
  if (limits.length > 0) {
    const reset = latestReset(limits);
    return limits.find((e) => e.resetsAt === reset) ?? limits[0];
  }
  return errors[0];
}

/**
 * Neither provider takes an image count, so N images are N independent
 * requests: runs `count` copies of `one` in parallel. Keeps whatever succeeded and only
 * throws when all of them failed; partial failures are reported (with their
 * reasons) instead of silently dropped.
 */
export async function fanOut<T>(
  count: number,
  one: () => Promise<T>,
  signal?: AbortSignal,
): Promise<{ results: T[]; partialFailure?: PartialFailure }> {
  const settled = await Promise.allSettled(Array.from({ length: count }, () => one()));
  if (signal?.aborted) {
    for (const entry of settled) {
      if (
        entry.status === "rejected" &&
        entry.reason instanceof AiError &&
        entry.reason.code === "cancel_failed"
      )
        throw entry.reason;
    }
    throw abortError();
  }
  const results: T[] = [];
  const errors: unknown[] = [];
  for (const s of settled) {
    if (s.status === "fulfilled") results.push(s.value);
    else errors.push(s.reason);
  }
  if (results.length === 0) throw pickFatalError(errors);
  if (errors.length === 0) return { results };

  const resetsAt = latestReset(errors);
  return {
    results,
    partialFailure: {
      requested: count,
      failed: errors.length,
      reasons: [...new Set(errors.map(reasonOf))],
      ...(resetsAt ? { resetsAt } : {}),
    },
  };
}

export function parseJsonReply(text: string): unknown {
  const trimmed = text.trim();
  const fence = /^```(?:json)?[^\S\r\n]*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
  try {
    return JSON.parse(fence ? fence[1] : trimmed);
  } catch {
    throw new AiError(
      "bad_json",
      trimmed
        ? translate("모델 응답이 완전한 JSON 형식이 아닙니다.")
        : translate("모델이 빈 응답을 반환했습니다."),
    );
  }
}
