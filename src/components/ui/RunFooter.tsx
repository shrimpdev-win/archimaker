"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { type IconName, Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { useProvider } from "@/components/shell/ProviderContext";
import { Keys } from "@/components/ui/controls";

import { apiGuardRemaining } from "@/lib/ai/status";

export function RunFooter({
  label,
  busy,
  disabled,
  onRun,
  hint,
  icon = "Sparkles",
  localOnly = false,
  capability = "image",
  requestCount = 1,
  maxRequestCount,
}: {
  label: string;
  busy: boolean;
  disabled?: boolean;
  onRun: () => void;
  hint?: string;
  icon?: IconName;
  localOnly?: boolean;
  capability?: "image" | "text" | "vision" | "local";
  requestCount?: number;
  maxRequestCount?: number;
}) {
  const tr = useTranslate();
  const { current, loaded, desktop, provider, apiGuard } = useProvider();
  const pathname = usePathname();
  const local = localOnly || capability === "local";
  const ready =
    local ||
    (capability === "vision"
      ? current.visionReady
      : capability === "text"
        ? current.textReady
        : current.imageReady);
  const directApi = !local && desktop && current.activeMode === "api_key";
  const needed = Math.max(1, Math.floor(requestCount));
  const emergencyStopped = directApi && Boolean(apiGuard?.emergencyStopped);
  const remaining = directApi ? apiGuardRemaining(apiGuard) : null;
  const limitBlocked = remaining !== null && remaining < needed;
  const needsConsent = directApi && apiGuard !== null && !apiGuard.consentAccepted;
  const range = maxRequestCount !== undefined && maxRequestCount > needed;
  const blocked = needsConsent || busy || !!disabled || !ready || emergencyStopped || limitBlocked;
  const [runningLabel, setRunningLabel] = useState("");
  const baseTransfer = local
    ? tr("로컬 처리 (전송 없음)")
    : current.activeMode !== "none"
      ? tr(
          "{0}로 전송 · {1}",
          tr(current.label),
          capability === "image" ? current.imageModel : current.textModel,
        )
      : current.hint;
  const transfer = directApi
    ? range
      ? tr("{0} · {1}~{2}회 요청", baseTransfer, needed, maxRequestCount)
      : tr("{0} · {1}회 요청", baseTransfer, needed)
    : baseTransfer;
  const run = () => {
    if (blocked) return;
    setRunningLabel(transfer);
    onRun();
  };
  const I = Icons[icon];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        !(e.code === "Enter" || e.code === "NumpadEnter") ||
        !(e.ctrlKey || e.metaKey) ||
        e.shiftKey ||
        e.altKey ||
        e.repeat ||
        e.isComposing
      )
        return;
      if (
        e.defaultPrevented ||
        blocked ||
        document.querySelector('[aria-modal="true"], dialog:modal')
      )
        return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  return (
    <footer className="runbar">
      {!local && loaded && !desktop && (
        <div className="notice">
          <Icons.Warning size={16} />
          <span>
            {tr("브라우저 미리보기입니다. AI 기능은 ArchiMaker 데스크톱 앱에서 동작합니다.")}
          </span>
        </div>
      )}
      {!busy && !local && desktop && !ready && !current.loading && (
        <div className="notice">
          <Icons.Warning size={16} />
          <span>
            {tr(current.label)} · {current.hint}{" "}
            <Link
              prefetch={false}
              href={`/settings?returnTo=${encodeURIComponent(pathname)}#${provider}`}
            >
              {tr("연결 설정 열기")}
            </Link>
          </span>
        </div>
      )}
      {!busy && ready && emergencyStopped && (
        <div className="notice bad">
          <Icons.Warning size={16} />
          <span>
            {tr("직접 API 요청이 긴급 중지되어 있습니다.")}{" "}
            <Link
              prefetch={false}
              href={`/settings?returnTo=${encodeURIComponent(pathname)}#api-guard`}
            >
              {tr("API 사용 보호에서 해제")}
            </Link>
          </span>
        </div>
      )}
      {!busy && ready && !emergencyStopped && limitBlocked && apiGuard?.dailyLimit !== null && (
        <div className="notice">
          <Icons.Warning size={16} />
          <span>
            {remaining === 0
              ? tr("오늘 일일 API 요청 한도({0}회)에 도달했습니다.", apiGuard?.dailyLimit ?? 0)
              : tr(
                  "오늘 잔여 API 한도({0}회)가 이번 요청({1}회)보다 부족합니다.",
                  remaining,
                  needed,
                )}{" "}
            <Link
              prefetch={false}
              href={`/settings?returnTo=${encodeURIComponent(pathname)}#api-guard`}
            >
              {tr("한도 변경")}
            </Link>
          </span>
        </div>
      )}
      {!busy && needsConsent && (
        <div className="notice">
          <Icons.Warning size={16} />
          <span>
            {tr("직접 API 사용 전 최초 과금 동의가 필요합니다.")}{" "}
            <Link
              prefetch={false}
              href={`/settings?returnTo=${encodeURIComponent(pathname)}#${provider}`}
            >
              {tr("동의 설정 열기")}
            </Link>
          </span>
        </div>
      )}
      {!busy &&
        ready &&
        !emergencyStopped &&
        !limitBlocked &&
        range &&
        remaining !== null &&
        remaining < maxRequestCount && (
          <div className="notice">
            <Icons.Warning size={16} />
            <span>
              {tr(
                "최대 {0}회까지 요청될 수 있어 오늘 잔여 한도({1}회)를 넘길 수 있습니다.",
                maxRequestCount,
                remaining,
              )}
            </span>
          </div>
        )}
      {hint && !busy && (
        <div className="runbar-hint">
          <Icons.Info size={14} /> {hint}
        </div>
      )}
      <button type="button" className="btn-primary run-btn" disabled={blocked} onClick={run}>
        {busy ? (
          <>
            <span className="spinner sm" /> {tr("처리 중…")}
          </>
        ) : (
          <>
            <I size={18} /> {label}
            <Keys keys={["Ctrl", "↵"]} />
          </>
        )}
      </button>
      <div className="runbar-meta" aria-live="polite">
        <span
          className={`dot ${
            busy || (current.loading && !local)
              ? "busy"
              : emergencyStopped
                ? "bad"
                : ready && !limitBlocked
                  ? "ok"
                  : "warn"
          }`}
        />
        <span className="runbar-model" data-tip={busy ? runningLabel : transfer} data-tip-pos="top">
          {busy && runningLabel ? runningLabel : transfer}
        </span>
      </div>
    </footer>
  );
}
