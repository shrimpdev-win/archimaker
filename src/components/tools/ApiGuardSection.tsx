"use client";

import { useState } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { useProvider } from "@/components/shell/ProviderContext";
import { useToast } from "@/components/shell/Toast";
import { OfficialLink, Row } from "@/components/tools/ProviderSettings";
import {
  type ApiGuardLogEntry,
  apiGuardTone,
  DAILY_LIMIT_PRESETS,
  setApiDailyLimit,
  setApiEmergencyStop,
} from "@/lib/ai/status";
import { localeTag } from "@/lib/i18n";

const TASK_LABELS: Record<string, string> = {
  generate: "이미지 생성",
  inpaint: "마스킹 편집",
  control: "구조 유지 렌더",
  transform: "이미지 변환",
  entourage: "엔투라지 추가",
  describe: "장면 분석",
  layers: "레이어 분해",
  scene3d: "3D 렌더",
  upscale: "4K 업스케일",
  enhance: "프롬프트 강화",
  image: "이미지 편집",
  text: "텍스트 요청",
  api: "직접 API 요청",
};

const STATUS_BADGE: Record<ApiGuardLogEntry["status"], [string, string]> = {
  running: ["badge-mute", "진행 중"],
  completed: ["badge-ok", "완료"],
  partial: ["badge-warn", "일부 실패"],
  cancelled: ["badge-warn", "취소됨"],
  failed: ["badge-err", "오류로 중단"],
};

function formatTime(timestampMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return "—";
  const d = new Date(timestampMs);
  if (!Number.isFinite(d.getTime())) return "—";
  return d.toLocaleTimeString(localeTag(), { hour: "2-digit", minute: "2-digit" });
}

function limitOptionValue(limit: number | null): string {
  return limit === null ? "unlimited" : String(limit);
}

export function ApiGuardSection() {
  const tr = useTranslate();
  const toast = useToast();
  const { desktop, apiGuard, apiGuardLoading, apiGuardError, applyApiGuard, refreshApiGuard } =
    useProvider();
  const [busy, setBusy] = useState<"" | "limit" | "stop">("");

  const used = apiGuard?.usedToday ?? 0;
  const limit = apiGuard?.dailyLimit ?? null;
  const stopped = apiGuard?.emergencyStopped ?? false;
  const tone = apiGuardTone(apiGuard);
  const pct = limit && limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const customLimit = limit !== null && !DAILY_LIMIT_PRESETS.includes(limit);

  const onLimitChange = async (raw: string) => {
    if (!desktop || busy) return;
    const next = raw === "unlimited" ? null : Number(raw);
    if (next !== null && (!Number.isInteger(next) || next < 1)) return;
    setBusy("limit");
    try {
      const updated = await setApiDailyLimit(next);
      applyApiGuard(updated);
      toast.success(
        next === null
          ? tr("일일 API 요청 한도를 제한 없음으로 변경했습니다.")
          : tr("일일 API 요청 한도를 {0}회로 변경했습니다.", next),
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : tr("일일 한도를 변경하지 못했습니다."));
    } finally {
      setBusy("");
    }
  };

  const onToggleStop = async () => {
    if (!desktop || busy) return;
    setBusy("stop");
    try {
      const updated = await setApiEmergencyStop(!stopped);
      applyApiGuard(updated);
      toast.info(
        updated.emergencyStopped
          ? tr("모든 직접 API 요청을 긴급 중지했습니다.")
          : tr("직접 API 요청 긴급 중지를 해제했습니다."),
      );
    } catch (e) {
      void refreshApiGuard();
      toast.error(e instanceof Error ? e.message : tr("긴급 중지 상태를 변경하지 못했습니다."));
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="settings-card" id="api-guard">
      <div className="settings-card-head">
        <span className="provider-logo neutral">
          <Icons.Shield size={16} />
        </span>
        <div className="settings-card-title">
          <h2>
            {tr("API 사용 보호")}
            {desktop && stopped && <span className="badge badge-err">{tr("긴급 중지됨")}</span>}
          </h2>
          <p>
            {tr(
              "이 PC의 ArchiMaker가 보내는 직접 API 요청만 집계합니다. 구독 CLI와 연결 테스트는 제외됩니다.",
            )}
          </p>
        </div>
      </div>

      {apiGuardError && (
        <div className="form-error">
          {apiGuardError}{" "}
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={apiGuardLoading}
            onClick={() => void refreshApiGuard()}
          >
            {tr("다시 확인")}
          </button>
        </div>
      )}

      <div className="settings-rows">
        <Row label={tr("오늘 직접 API 요청")}>
          {!desktop ? (
            <span className="badge badge-mute">{tr("데스크톱 앱에서 확인")}</span>
          ) : apiGuardLoading && !apiGuard ? (
            <span className="badge badge-mute">
              <span className="spinner sm" /> {tr("확인 중")}
            </span>
          ) : !apiGuard ? (
            <span className="badge badge-err">{tr("확인 실패")}</span>
          ) : (
            <div className="usage">
              <div className="usage-top">
                <span className="mono">
                  <b>{limit === null ? tr("{0}회", used) : tr("{0} / {1}회", used, limit)}</b>
                </span>
                <span className="hint">{tr("매일 자정(로컬 시각) 초기화")}</span>
              </div>
              {limit !== null && (
                <div className={`meter ${tone}`} aria-hidden="true">
                  <div className="meter-fill" style={{ width: `${pct}%` }} />
                </div>
              )}
            </div>
          )}
        </Row>

        <Row
          label={tr("일일 요청 한도")}
          info={tr(
            "설정한 횟수에 도달하면 새 직접 API 요청을 보내기 전에 앱 백엔드에서 차단합니다.",
          )}
        >
          <div className="settings-inline">
            <select
              className="input"
              aria-label={tr("일일 요청 한도")}
              value={apiGuard ? limitOptionValue(limit) : ""}
              disabled={!desktop || busy !== "" || (apiGuardLoading && !apiGuard)}
              onChange={(e) => void onLimitChange(e.target.value)}
            >
              {!apiGuard && (
                <option disabled value="">
                  —
                </option>
              )}
              {customLimit && limit !== null && (
                <option value={String(limit)}>{tr("{0}회", limit)}</option>
              )}
              {DAILY_LIMIT_PRESETS.map((preset) => (
                <option key={limitOptionValue(preset)} value={limitOptionValue(preset)}>
                  {preset === null ? tr("제한 없음") : tr("{0}회", preset)}
                </option>
              ))}
            </select>
            <span className="hint">
              {tr("앱 내부 제한은 백엔드에서 적용되지만, 공급자 한도 설정을 함께 권장합니다.")}
            </span>
          </div>
        </Row>

        <Row label={tr("긴급 중지")}>
          <div className="api-guard-stack">
            <div className="settings-inline">
              <button
                type="button"
                className={
                  stopped ? "btn-primary btn-sm" : "btn-secondary btn-sm btn-danger-outline"
                }
                disabled={!desktop || busy !== "" || (apiGuardLoading && !apiGuard)}
                onClick={() => void onToggleStop()}
              >
                {busy === "stop" ? <span className="spinner sm" /> : <Icons.Warning size={14} />}
                {stopped ? tr("직접 API 요청 다시 허용") : tr("모든 직접 API 요청 중지")}
              </button>
            </div>
            <p className="hint">
              {tr(
                "진행 중인 직접 API 요청 취소를 시도하고 앱을 재시작해도 새 전송을 차단합니다. 이미 공급자에 수신된 요청은 청구될 수 있습니다.",
              )}
            </p>
          </div>
        </Row>

        <Row label={tr("공급자 지출 제한")}>
          <div className="api-guard-stack">
            <div className="settings-inline">
              <OfficialLink target="openai_billing_limits">
                {tr("OpenAI 지출 한도 설정")}
              </OfficialLink>
              <OfficialLink target="gemini_billing_limits">
                {tr("Gemini 지출 한도 안내")}
              </OfficialLink>
            </div>
            <p className="hint">
              {tr(
                "앱 내부 제한은 오류·환경 변화·외부 키 유출 등으로 완벽히 적용되지 않을 수 있으므로, 공급자 계정에서도 직접 지출 한도(강제 제한)를 설정하는 것을 강력히 권장합니다. 공급자 집계 지연으로 설정 금액을 소폭 초과할 수 있습니다.",
              )}
            </p>
          </div>
        </Row>

        <Row label={tr("최근 직접 API 작업")}>
          <div className="api-guard-stack">
            {!desktop || !apiGuard?.recent.length ? (
              <span className="hint">{tr("기록된 직접 API 작업이 없습니다.")}</span>
            ) : (
              <div className="api-guard-table-wrap">
                <table className="api-guard-table">
                  <thead>
                    <tr>
                      <th>{tr("시각")}</th>
                      <th>{tr("작업")}</th>
                      <th>{tr("공급자 · 모델")}</th>
                      <th>{tr("시도")}</th>
                      <th>{tr("결과")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {apiGuard.recent.map((entry) => {
                      const [badgeClass, badgeLabel] = STATUS_BADGE[entry.status] ?? [
                        "badge-mute",
                        "완료",
                      ];
                      const providerLabel = entry.provider === "openai" ? "OpenAI" : "Gemini";
                      return (
                        <tr key={entry.id}>
                          <td className="mono">{formatTime(entry.timestampMs)}</td>
                          <td>{tr(TASK_LABELS[entry.task] ?? "직접 API 요청")}</td>
                          <td className="api-guard-model">
                            {providerLabel} · <span className="mono">{entry.model}</span>
                          </td>
                          <td className="mono">{tr("{0}회", entry.attempts)}</td>
                          <td>
                            <span className={`badge ${badgeClass}`}>{tr(badgeLabel)}</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="hint">
              {tr(
                "최근 20건까지 이 PC에만 보관하며 API 키·이미지·프롬프트 원문과 추정 금액은 저장하지 않습니다.",
              )}
            </p>
          </div>
        </Row>
      </div>
    </section>
  );
}
