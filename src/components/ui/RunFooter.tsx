"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { type IconName, Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { useProvider } from "@/components/shell/ProviderContext";
import { Keys } from "@/components/ui/controls";

export function RunFooter({
  label,
  busy,
  disabled,
  onRun,
  hint,
  icon = "Sparkles",
  localOnly = false,
  capability = "image",
}: {
  label: string;
  busy: boolean;
  disabled?: boolean;
  onRun: () => void;
  hint?: string;
  icon?: IconName;
  localOnly?: boolean;
  capability?: "image" | "text" | "vision" | "local";
}) {
  const tr = useTranslate();
  const { current, loaded, desktop, provider } = useProvider();
  const pathname = usePathname();
  const local = localOnly || capability === "local";
  const ready =
    local ||
    (capability === "vision"
      ? current.visionReady
      : capability === "text"
        ? current.textReady
        : current.imageReady);
  const blocked = busy || !!disabled || !ready;
  const [runningLabel, setRunningLabel] = useState("");
  const transfer = local
    ? tr("로컬 처리 (전송 없음)")
    : current.activeMode !== "none"
      ? tr(
          "{0}로 전송 · {1}",
          tr(current.label),
          capability === "image" ? current.imageModel : current.textModel,
        )
      : current.hint;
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
        e.repeat ||
        e.isComposing
      )
        return;
      if (e.defaultPrevented || blocked || document.querySelector('[aria-modal="true"]')) return;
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
          className={`dot ${busy || (current.loading && !local) ? "busy" : ready ? "ok" : "warn"}`}
        />
        <span className="runbar-model" data-tip={busy ? runningLabel : transfer} data-tip-pos="top">
          {busy && runningLabel ? runningLabel : transfer}
        </span>
      </div>
    </footer>
  );
}
