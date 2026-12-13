"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { OfficialLink } from "@/components/tools/ProviderSettings";
import { DAILY_LIMIT_PRESETS } from "@/lib/ai/status";

function limitValue(limit: number | null): string {
  return limit === null ? "unlimited" : String(limit);
}

function parseLimit(value: string): number | null {
  if (value === "unlimited") return null;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 200;
}

export function ApiConsentDialog({
  open,
  providerName,
  initialLimit = 200,
  confirmLabel,
  busy = false,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  providerName: string;
  initialLimit?: number | null;
  confirmLabel: string;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (dailyLimit: number | null) => void;
}) {
  const tr = useTranslate();
  const titleId = useId();
  const descId = useId();
  const limitId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [selectedLimit, setSelectedLimit] = useState<number | null>(initialLimit);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelectedLimit(initialLimit);
    setChecked(false);
  }, [open, initialLimit]);

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (busy) return;
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      } else if (e.key === "Tab" && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not(:disabled), select:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (!focusable.length) return;
        const idx = focusable.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey
          ? (idx - 1 + focusable.length) % focusable.length
          : (idx + 1) % focusable.length;
        e.preventDefault();
        focusable[next]?.focus();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      prev?.focus?.();
    };
  }, [open, busy, onCancel]);

  if (!open) return null;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: backdrop click cancels; Escape does the same from the keyboard
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        className="dialog api-consent-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
      >
        <div className="dialog-body">
          <span className="dialog-icon" aria-hidden="true">
            <Icons.Shield size={20} />
          </span>
          <div className="api-consent-content">
            <h2 id={titleId} className="dialog-title">
              {tr("{0} API 사용 요금 및 한도 안내", providerName)}
            </h2>
            <div id={descId} className="api-consent-list">
              <p>
                {tr(
                  "ArchiMaker는 무료 프로그램이지만, API 키를 연결하면 외부 AI 공급자의 요금 정책에 따라 실제 비용이 청구될 수 있습니다.",
                )}
              </p>
              <p>
                {tr(
                  "여러 장 동시 생성이나 레이어 분해 같은 일부 기능은 한 번의 실행으로 여러 건의 API 요청을 전송합니다.",
                )}
              </p>
            </div>

            <div className="api-consent-warn">
              <p>
                {tr(
                  "앱 내부의 일일 요청 제한은 오류·환경 변화·외부 키 유출 등으로 완벽히 적용되지 않을 수 있습니다. OpenAI·Gemini 공급자 계정에서도 직접 지출 한도 제한을 설정하는 것을 강력히 권장합니다.",
                )}
              </p>
              <div className="settings-inline">
                <OfficialLink target="openai_billing_limits">
                  {tr("OpenAI 지출 한도 설정")}
                </OfficialLink>
                <OfficialLink target="gemini_billing_limits">
                  {tr("Gemini 지출 한도 안내")}
                </OfficialLink>
              </div>
              <p className="api-consent-sub">
                {tr(
                  "공급자 알림 설정만으로는 요청이 중단되지 않을 수 있으며, 집계 지연으로 설정 금액을 소폭 초과할 수 있습니다.",
                )}
              </p>
            </div>

            <div className="api-consent-limit">
              <label htmlFor={limitId} className="api-consent-limit-label">
                {tr("일일 직접 API 요청 한도")}
              </label>
              <select
                id={limitId}
                className="input"
                value={limitValue(selectedLimit)}
                disabled={busy}
                onChange={(e) => setSelectedLimit(parseLimit(e.target.value))}
              >
                {initialLimit !== null && !DAILY_LIMIT_PRESETS.includes(initialLimit) && (
                  <option value={limitValue(initialLimit)}>{tr("{0}회", initialLimit)}</option>
                )}
                {DAILY_LIMIT_PRESETS.map((preset) => (
                  <option key={limitValue(preset)} value={limitValue(preset)}>
                    {preset === null ? tr("제한 없음") : tr("{0}회", preset)}
                  </option>
                ))}
              </select>
            </div>

            <label className="api-consent-check">
              <input
                type="checkbox"
                checked={checked}
                disabled={busy}
                onChange={(e) => setChecked(e.target.checked)}
              />
              <span>{tr("API 과금 방식과 공급자 지출 한도 제한 설정 권장을 확인했습니다.")}</span>
            </label>
          </div>
        </div>
        <div className="dialog-actions">
          <button
            ref={cancelRef}
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={onCancel}
          >
            {tr("취소")}
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={!checked || busy}
            onClick={() => onConfirm(selectedLimit)}
          >
            {busy ? tr("적용 중…") : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
