"use client";

import { listen } from "@tauri-apps/api/event";
import { getSettings } from "@/lib/ai/settings";
import { AiError, call } from "@/lib/ai/tauri";
import { localeTag, translate } from "@/lib/i18n";
import type { PartialFailure } from "@/lib/schemas";

export type ApiKeyProvider = "openai" | "gemini";
export type ApiKeyStatus = {
  openaiConfigured: boolean;
  openaiError?: boolean;
  openaiRevision?: string | null;
  openaiHint: string | null;
  geminiConfigured: boolean;
  geminiError?: boolean;
  geminiRevision?: string | null;
  geminiHint: string | null;
};
export type ApiKeyTestResult = {
  ok: boolean;
  provider: ApiKeyProvider;
  message: string;
  modelCount?: number;
};
export type OfficialUrlTarget =
  | "openai_api_keys"
  | "gemini_api_keys"
  | "openai_billing_limits"
  | "gemini_billing_limits"
  | "codex_docs"
  | "agy_docs"
  | "openai_privacy"
  | "google_ai_terms"
  | "webview2_runtime";

export type ApiGuardLogStatus = "running" | "completed" | "partial" | "failed" | "cancelled";
export type ApiGuardLogEntry = {
  id: string;
  timestampMs: number;
  task: string;
  provider: ApiKeyProvider;
  model: string;
  attempts: number;
  status: ApiGuardLogStatus;
};
export type ApiGuardStatus = {
  dayKey: string;
  usedToday: number;
  dailyLimit: number | null;
  emergencyStopped: boolean;
  consentAccepted: boolean;
  recent: ApiGuardLogEntry[];
};

export const DAILY_LIMIT_PRESETS: readonly (number | null)[] = [50, 100, 200, 500, null];

let cachedKeyStatus: ApiKeyStatus | null = null;
let revision = 0;
let pending: Promise<ApiKeyStatus> | undefined;

// A refresh of the same key or a change to the other provider must not
// interrupt a job. A local key replacement can even keep the same suffix.
const keyRevisions = { openai: 0, gemini: 0 };
function cacheKeys(status: ApiKeyStatus | null, changed?: ApiKeyProvider) {
  for (const key of ["openai", "gemini"] as const) {
    if (
      changed === key ||
      !status ||
      !cachedKeyStatus ||
      cachedKeyStatus[`${key}Configured`] !== status[`${key}Configured`] ||
      cachedKeyStatus[`${key}Hint`] !== status[`${key}Hint`] ||
      cachedKeyStatus[`${key}Revision`] !== status[`${key}Revision`] ||
      !!cachedKeyStatus[`${key}Error`] !== !!status[`${key}Error`]
    )
      keyRevisions[key]++;
  }
  cachedKeyStatus = status;
}
export function setCachedApiKeyStatus(status: ApiKeyStatus | null, changed?: ApiKeyProvider): void {
  revision++;
  cacheKeys(status, changed);
  pending = undefined;
}

export function getCachedApiKeyStatus(): ApiKeyStatus | null {
  return cachedKeyStatus;
}

export function keyStatusRevision(provider: ApiKeyProvider) {
  return keyRevisions[provider];
}

export function loadApiKeyStatus(): Promise<ApiKeyStatus> {
  if (pending) return pending;
  const started = revision;
  const reading: Promise<ApiKeyStatus> = call<ApiKeyStatus>("api_key_status")
    .then((status) => {
      if (revision !== started) return cachedKeyStatus ?? loadApiKeyStatus();
      if (cachedKeyStatus) cacheKeys(status);
      else cachedKeyStatus = status;
      return status;
    })
    .finally(() => {
      if (reading === pending) pending = undefined;
    });
  pending = reading;
  return reading;
}

export async function saveApiKey(provider: ApiKeyProvider, apiKey: string): Promise<ApiKeyStatus> {
  const key = apiKey.trim();
  if (!key) throw new AiError("invalid_api_key", translate("저장할 API 키를 입력하세요."));
  let status: ApiKeyStatus;
  try {
    status = await call<ApiKeyStatus>("api_key_set", { provider, apiKey: key });
  } catch (err) {
    // The vault error code is actionable. An upstream diagnostic may quote the supplied key.
    throw new AiError(
      err instanceof AiError ? err.code : "key_store_failed",
      translate("API 키를 저장하지 못했습니다. 키와 앱 저장소를 확인하세요."),
    );
  }
  setCachedApiKeyStatus(status, provider);
  return status;
}

export async function deleteApiKey(provider: ApiKeyProvider): Promise<ApiKeyStatus> {
  const status = await call<ApiKeyStatus>("api_key_delete", { provider });
  setCachedApiKeyStatus(status, provider);
  return status;
}

export function testApiKey(provider: ApiKeyProvider): Promise<ApiKeyTestResult> {
  return call<ApiKeyTestResult>("api_key_test", { provider });
}

export function loadApiGuardStatus(): Promise<ApiGuardStatus> {
  return call<ApiGuardStatus>("api_guard_status");
}

export function setApiDailyLimit(dailyLimit: number | null): Promise<ApiGuardStatus> {
  return call<ApiGuardStatus>("api_guard_set_daily_limit", { dailyLimit });
}

export function acceptApiConsent(dailyLimit: number | null): Promise<ApiGuardStatus> {
  return call<ApiGuardStatus>("api_guard_accept_consent", { dailyLimit });
}

export function setApiEmergencyStop(stopped: boolean): Promise<ApiGuardStatus> {
  return call<ApiGuardStatus>("api_guard_set_emergency_stop", { stopped });
}

export function onApiGuardEvents(cb: (status: ApiGuardStatus) => void): Promise<() => void> {
  return listen<ApiGuardStatus>("api-guard://updated", (event) => cb(event.payload));
}

export function apiGuardRemaining(guard: ApiGuardStatus | null | undefined): number | null {
  if (!guard || guard.dailyLimit === null) return null;
  return Math.max(0, guard.dailyLimit - guard.usedToday);
}

export function apiGuardTone(guard: ApiGuardStatus | null | undefined): "" | "warn" | "bad" {
  if (!guard) return "";
  if (guard.emergencyStopped) return "bad";
  if (guard.dailyLimit === null || guard.dailyLimit <= 0) return "";
  const pct = (guard.usedToday / guard.dailyLimit) * 100;
  return pct >= 100 ? "bad" : pct >= 80 ? "warn" : "";
}

export function openOfficialUrl(target: OfficialUrlTarget): Promise<void> {
  return call<void>("open_official_url", { target });
}

export function pickCliExecutable(kind: "codex" | "agy"): Promise<string | null> {
  return call<string | null>("pick_cli_executable", { kind });
}

export type RateWindow = {
  usedPercent: number;
  resetsAt?: number | null; // epoch seconds
  windowDurationMins?: number | null;
};

export type CodexStatus = {
  installed: boolean;
  path: string | null;
  account: { type?: string; email?: string; planType?: string } | null;
  imageGeneration: boolean;
  imageGenerationState?: "supported" | "unsupported" | "unknown";
  statusError?: string | null;
  rateLimits: {
    rateLimits?: { primary?: RateWindow | null; secondary?: RateWindow | null } | null;
  } | null;
};

export function loadCodexStatus(customPath = getSettings().customCodexPath): Promise<CodexStatus> {
  return customPath?.trim()
    ? call<CodexStatus>("codex_status", { customPath: customPath.trim() })
    : call<CodexStatus>("codex_status");
}

export type AgyStatus = {
  installed: boolean;
  path: string | null;
  loggedIn: boolean;
  authState?: "authenticated" | "auth_required" | "check_failed";
  models: { id: string; label: string }[];
  error: string | null;
};

export function loadAgyStatus(customPath = getSettings().customAgyPath): Promise<AgyStatus> {
  return customPath?.trim()
    ? call<AgyStatus>("agy_status", { customPath: customPath.trim() })
    : call<AgyStatus>("agy_status");
}

// Starts the ChatGPT browser login; completion arrives as a codex event.
export function startCodexLogin(customPath = getSettings().customCodexPath): Promise<void> {
  return customPath?.trim()
    ? call<void>("codex_login", { customPath: customPath.trim() })
    : call<void>("codex_login");
}

export type CodexModel = {
  id: string;
  displayName: string;
  hidden: boolean;
  inputModalities?: string[];
  supportedReasoningEfforts?: { reasoningEffort: string }[];
  isDefault?: boolean;
};

export function loadCodexModels(customPath = getSettings().customCodexPath): Promise<CodexModel[]> {
  return customPath?.trim()
    ? call<CodexModel[]>("codex_models", { customPath: customPath.trim() })
    : call<CodexModel[]>("codex_models");
}

// agy can only log in interactively: opens its console window.
export function openAgyLogin(customPath = getSettings().customAgyPath): Promise<void> {
  return customPath?.trim()
    ? call<void>("agy_open_login", { customPath: customPath.trim() })
    : call<void>("agy_open_login");
}

// Codex pushes login, account and rate-limit changes from the app-server.
const CODEX_EVENTS = [
  "codex://login-completed",
  "codex://account-updated",
  "codex://rate-limits",
] as const;

/** Subscribes to every Codex status event; resolves to the unsubscribe. */
export async function onCodexStatusEvents(cb: () => void): Promise<() => void> {
  const settled = await Promise.allSettled(CODEX_EVENTS.map((name) => listen(name, cb)));
  const offs = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
  const failed = settled.find((s) => s.status === "rejected");
  if (failed) {
    // All or nothing, so a partial subscription is not left behind.
    for (const off of offs) off();
    throw failed.reason;
  }
  return () => {
    for (const off of offs) off();
  };
}

export function codexReady(s: CodexStatus | null): boolean {
  return (
    codexTextReady(s) &&
    (s?.imageGenerationState ? s.imageGenerationState === "supported" : Boolean(s?.imageGeneration))
  );
}

export function codexTextReady(s: CodexStatus | null): boolean {
  return Boolean(s?.installed && s.account?.type === "chatgpt");
}

export function agyReady(s: AgyStatus | null): boolean {
  return Boolean(s?.installed && (s.authState ? s.authState === "authenticated" : s.loggedIn));
}

function windowLabel(mins: number | null | undefined): string {
  if (!mins) return translate("사용량");
  if (mins % (60 * 24 * 7) === 0) return translate("{0}주 한도", mins / (60 * 24 * 7));
  if (mins % (60 * 24) === 0) return translate("{0}일 한도", mins / (60 * 24));
  if (mins % 60 === 0) return translate("{0}시간 한도", mins / 60);
  return translate("{0}분 한도", mins);
}

// `now` (epoch ms) comes from the caller: screens pass a clock held in state
// (useMinuteClock), because a bare `new Date()` during render would be
// memoized by the React Compiler and stop advancing.
export function formatReset(epochSec: number | null | undefined, now: number): string {
  if (!epochSec || !Number.isFinite(epochSec)) return "";
  const d = new Date(epochSec * 1000);
  if (!Number.isFinite(d.getTime())) return "";
  const sameDay = d.toDateString() === new Date(now).toDateString();
  return sameDay
    ? d.toLocaleTimeString(localeTag(), { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString(localeTag(), {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
}

export function formatWindow(w: RateWindow | null | undefined, now: number): string | null {
  if (!w) return null;
  const reset = formatReset(w.resetsAt, now);
  return translate(
    "{0} {1}% 사용{2}",
    windowLabel(w.windowDurationMins),
    w.usedPercent,
    reset ? ` ${translate("· {0} 리셋", reset)}` : "",
  );
}

// Meter severity for a subscription window: accent → warning → danger.
export function usageTone(pct: number): "" | "warn" | "bad" {
  return pct >= 90 ? "bad" : pct >= 75 ? "warn" : "";
}

// "2장 중 1장은 실패했습니다 — 사유": some of N parallel image requests failed.
export function describePartialFailure(f: PartialFailure, now: number): string {
  const reset = formatReset(f.resetsAt, now);
  return (
    translate("{0}장 중 {1}장은 실패했습니다 — {2}", f.requested, f.failed, f.reasons.join(" / ")) +
    (reset ? ` ${translate("(사용 한도 리셋 {0})", reset)}` : "")
  );
}
