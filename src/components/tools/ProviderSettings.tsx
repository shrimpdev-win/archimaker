"use client";

import { type ReactNode, useEffect, useState } from "react";
import { useConfirm } from "@/components/shell/Confirm";
import { useTranslate } from "@/components/shell/language";
import { useProvider } from "@/components/shell/ProviderContext";
import { useToast } from "@/components/shell/Toast";
import { ApiConsentDialog } from "@/components/tools/ApiConsentDialog";
import { InfoTip } from "@/components/ui/controls";
import {
  type AiSettings,
  type ConnectionMode,
  GEMINI_API_IMAGE_MODELS,
  GEMINI_API_TEXT_MODELS,
  OPENAI_API_IMAGE_MODELS,
  OPENAI_API_TEXT_MODELS,
  saveSettings,
} from "@/lib/ai/settings";
import {
  acceptApiConsent,
  deleteApiKey,
  type OfficialUrlTarget,
  openOfficialUrl,
  pickCliExecutable,
  saveApiKey,
  testApiKey,
} from "@/lib/ai/status";
import type { ProviderId } from "@/lib/schemas";

export function Row({
  label,
  info,
  children,
}: {
  label: string;
  // Explanation behind an ⓘ next to the label (the row shows name and value only).
  info?: string;
  children: ReactNode;
}) {
  return (
    <div className="settings-row">
      <div className="settings-row-label">
        {label}
        {info && <InfoTip label={label} text={info} />}
      </div>
      <div className="settings-row-value">{children}</div>
    </div>
  );
}

export function useStoredSettings() {
  const tr = useTranslate();
  const { settings } = useProvider();
  const toast = useToast();
  const update = (patch: Partial<AiSettings>) => {
    if (!saveSettings(patch).persisted)
      toast.info(tr("설정을 저장하지 못했습니다. 앱을 닫을 때까지만 적용됩니다."));
  };
  return [settings, update] as const;
}

export function OfficialLink({
  target,
  children,
}: {
  target: OfficialUrlTarget;
  children: ReactNode;
}) {
  const tr = useTranslate();
  const { desktop } = useProvider();
  const toast = useToast();
  return (
    <button
      type="button"
      className="btn-secondary btn-sm"
      disabled={!desktop}
      onClick={async () => {
        try {
          await openOfficialUrl(target);
        } catch {
          toast.error(tr("브라우저를 열지 못했습니다. Windows의 기본 브라우저 설정을 확인하세요."));
        }
      }}
    >
      {children}
    </button>
  );
}

function ModelSelect({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { id: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
}) {
  const tr = useTranslate();
  const preset = options.some((option) => option.id === value);
  const [custom, setCustom] = useState(!preset);
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft(value);
    setCustom(!options.some((o) => o.id === value));
  }, [options, value]);
  return (
    <Row label={label}>
      <div className="settings-inline">
        <select
          className="input"
          aria-label={label}
          value={custom || !preset ? "__custom__" : value}
          onChange={(e) => {
            if (e.target.value === "__custom__") {
              setCustom(true);
              setDraft(preset ? "" : value);
            } else {
              setCustom(false);
              onChange(e.target.value);
            }
          }}
        >
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {tr(o.label)}
            </option>
          ))}
          <option value="__custom__">{tr("모델 이름 직접 입력")}</option>
        </select>
        {custom && (
          <form
            className="settings-inline"
            onSubmit={(e) => {
              e.preventDefault();
              if (draft.trim()) onChange(draft.trim());
            }}
          >
            <input
              className="input"
              aria-label={tr("{0} 이름", label)}
              spellCheck={false}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={tr("공급자가 제공한 모델 이름")}
            />
            <button
              type="submit"
              className="btn-secondary btn-sm"
              disabled={!draft.trim() || draft.trim() === value}
            >
              {tr("모델 적용")}
            </button>
          </form>
        )}
      </div>
    </Row>
  );
}

const MODES: readonly { id: ConnectionMode; label: string }[] = [
  { id: "auto", label: "자동 (API 키 우선)" },
  { id: "api_key", label: "API 키" },
  { id: "cli", label: "구독 CLI" },
];

export function ApiSettings({ id }: { id: ProviderId }) {
  const tr = useTranslate();
  const openai = id === "codex";
  const apiProvider = openai ? "openai" : "gemini";
  const name = openai ? "OpenAI" : "Gemini";
  const {
    desktop,
    providers,
    apiKeys,
    apiKeysError,
    settingsWarning,
    apiKeysLoading,
    refreshApiKeys,
    applyApiKeys,
    apiGuard,
    apiGuardLoading,
    applyApiGuard,
  } = useProvider();
  const [settings, update] = useStoredSettings();
  const toast = useToast();
  const confirm = useConfirm();
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<"save" | "delete" | "test" | "consent" | null>(null);
  const [feedback, setFeedback] = useState("");
  const [consentIntent, setConsentIntent] = useState<
    { kind: "save"; apiKey: string } | { kind: "mode"; mode: ConnectionMode } | null
  >(null);
  const unreadable = openai ? apiKeys?.openaiError : apiKeys?.geminiError;
  const configured = openai ? apiKeys?.openaiConfigured : apiKeys?.geminiConfigured;
  const view = providers.find((p) => p.id === id);
  const cliAlsoReady = view?.cliState === "cli_ready" || view?.cliState === "unsupported_image";
  const guardPending = desktop && apiGuardLoading && !apiGuard;
  const needsConsent = desktop && !apiGuard?.consentAccepted;
  const suffix = (openai ? apiKeys?.openaiHint : apiKeys?.geminiHint)?.match(
    /[a-zA-Z0-9_-]{4}$/,
  )?.[0];
  const masked = suffix ? ` · ${openai ? "sk-…" : "…"}${suffix}` : "";
  const modeField = openai ? "openaiMode" : "geminiMode";
  const saveKeyNow = async (rawKey: string) => {
    const status = await saveApiKey(apiProvider, rawKey);
    setInput("");
    applyApiKeys(status);
    await refreshApiKeys();
    setFeedback(tr("키를 저장했습니다. 연결 테스트로 확인하세요."));
  };
  const perform = async (action: "save" | "delete" | "test") => {
    if (!desktop || pending) return;
    if (action === "save") {
      if (guardPending) return;
      const trimmed = input.trim();
      if (!trimmed) return;
      if (needsConsent) {
        setConsentIntent({ kind: "save", apiKey: trimmed });
        return;
      }
    }
    setPending(action);
    setFeedback("");
    try {
      if (action === "test") {
        const res = await testApiKey(apiProvider);
        setFeedback(
          res.ok
            ? tr(
                "연결 테스트 성공{0}",
                res.modelCount === undefined ? "" : ` ${tr("· 모델 {0}개 확인", res.modelCount)}`,
              )
            : tr("연결 테스트 실패. 키의 권한과 사용 가능 상태를 확인하세요."),
        );
        return;
      }
      if (
        action === "delete" &&
        !(await confirm({
          title: tr("{0} API 키를 삭제할까요?", name),
          message: tr(
            "이 PC에 저장한 키를 삭제합니다. 공급자 계정에서 발급한 키는 계속 유지됩니다.",
          ),
          confirmLabel: tr("삭제"),
          tone: "danger",
        }))
      )
        return;
      if (action === "delete") {
        const status = await deleteApiKey(apiProvider);
        setInput("");
        applyApiKeys(status);
        await refreshApiKeys();
        setFeedback(tr("이 PC에서 API 키를 삭제했습니다."));
      } else {
        await saveKeyNow(input.trim());
      }
    } catch {
      if (action === "save") setInput("");
      toast.error(
        action === "test"
          ? tr("연결 테스트에 실패했습니다. 네트워크와 키의 권한을 확인하세요.")
          : action === "save"
            ? tr("API 키를 저장하지 못했습니다. 키를 다시 입력해 주세요.")
            : tr("API 키를 삭제하지 못했습니다."),
      );
    } finally {
      setPending(null);
    }
  };
  const onModeChange = (next: ConnectionMode) => {
    if (next !== "cli" && configured && (guardPending || needsConsent)) {
      if (!guardPending) setConsentIntent({ kind: "mode", mode: next });
      return;
    }
    update({ [modeField]: next });
  };
  const onConfirmConsent = async (dailyLimit: number | null) => {
    if (!consentIntent || pending) return;
    const intent = consentIntent;
    setPending("consent");
    setFeedback("");
    try {
      const nextGuard = await acceptApiConsent(dailyLimit);
      applyApiGuard(nextGuard);
      setConsentIntent(null);
      if (intent.kind === "save") {
        await saveKeyNow(intent.apiKey);
      } else {
        update({ [modeField]: intent.mode });
      }
    } catch {
      setConsentIntent(null);
      if (intent.kind === "save") setInput("");
      toast.error(
        intent.kind === "save"
          ? tr("API 키를 저장하지 못했습니다. 키를 다시 입력해 주세요.")
          : tr("API 사용 보호 설정을 저장하지 못했습니다."),
      );
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="settings-rows">
      <Row label={tr("연결 방식")}>
        <div className="api-guard-stack">
          <select
            className="input"
            aria-label={tr("{0} 연결 방식", name)}
            value={settings[modeField]}
            onChange={(e) => onModeChange(e.target.value as ConnectionMode)}
          >
            {MODES.map((m) => (
              <option key={m.id} value={m.id}>
                {tr(m.label)}
              </option>
            ))}
          </select>
          {settingsWarning && (
            <p className="hint" role="status">
              {tr(
                "설정을 읽지 못해 유료 API 자동 연결을 보류했습니다. 설정에서 연결 방식을 다시 확인하세요.",
              )}
            </p>
          )}
          {configured && settings[modeField] !== "cli" && needsConsent && (
            <button
              className="btn-secondary btn-sm"
              type="button"
              disabled={guardPending || !!pending}
              onClick={() => onModeChange(settings[modeField])}
            >
              {tr("동의 설정 열기")}
            </button>
          )}
          {settings[modeField] === "auto" && configured && cliAlsoReady && (
            <p className="hint">
              {tr(
                "자동 모드에서는 저장된 API 키가 구독 CLI보다 우선 사용됩니다. 구독으로만 사용하려면 ‘구독 CLI’를 선택하세요.",
              )}
            </p>
          )}
        </div>
      </Row>
      <Row
        label={tr("API 키 설정")}
        info={tr(
          "처음 사용한다면 공식 페이지에서 키를 발급받아 여기에 저장하세요. API 사용량에는 공급자의 요금과 한도가 적용됩니다.",
        )}
      >
        <div className="settings-inline">
          <span className={`badge ${configured ? "badge-ok" : "badge-mute"}`}>
            {!desktop
              ? tr("데스크톱 앱에서 설정")
              : apiKeysLoading
                ? tr("키 확인 중")
                : apiKeysError || unreadable
                  ? tr("키 확인 실패")
                  : configured
                    ? tr("저장됨{0}", masked)
                    : tr("저장된 키 없음")}
          </span>
          <OfficialLink target={openai ? "openai_api_keys" : "gemini_api_keys"}>
            {tr("공식 API 키 발급 페이지")}
          </OfficialLink>
          {(apiKeysError || unreadable) && (
            <button
              className="btn-secondary btn-sm"
              type="button"
              disabled={apiKeysLoading}
              onClick={() => void refreshApiKeys()}
            >
              {tr("키 상태 다시 확인")}
            </button>
          )}
        </div>
        <form
          className="settings-inline"
          onSubmit={(e) => {
            e.preventDefault();
            if (input.trim()) void perform("save");
          }}
        >
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            className="input"
            aria-label={tr("{0} API 키", name)}
            placeholder={configured ? tr("교체할 새 키 입력") : tr("발급받은 API 키 입력")}
            value={input}
            disabled={!desktop || !!pending}
            onChange={(e) => {
              setInput(e.target.value);
              setFeedback("");
            }}
          />
          <button
            type="submit"
            className="btn-primary btn-sm"
            disabled={!desktop || !!pending || guardPending || !input.trim()}
          >
            {pending === "save" ? tr("저장 중…") : tr("저장")}
          </button>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={!desktop || !configured || !!pending || !!input.trim()}
            onClick={() => void perform("test")}
          >
            {pending === "test" ? tr("테스트 중…") : tr("연결 테스트")}
          </button>
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={!desktop || (!configured && !unreadable) || !!pending}
            onClick={() => void perform("delete")}
          >
            {tr("삭제")}
          </button>
        </form>
        <div role="status" className="hint">
          {feedback}
        </div>
      </Row>
      <ModelSelect
        label={tr("{0} 이미지 모델", name)}
        options={openai ? OPENAI_API_IMAGE_MODELS : GEMINI_API_IMAGE_MODELS}
        value={openai ? settings.openaiImageModel : settings.geminiImageModel}
        onChange={(v) => update(openai ? { openaiImageModel: v } : { geminiImageModel: v })}
      />
      <ModelSelect
        label={tr("{0} 분석·텍스트 모델", name)}
        options={openai ? OPENAI_API_TEXT_MODELS : GEMINI_API_TEXT_MODELS}
        value={openai ? settings.openaiApiModel : settings.geminiApiModel}
        onChange={(v) => update(openai ? { openaiApiModel: v } : { geminiApiModel: v })}
      />
      <ApiConsentDialog
        open={consentIntent !== null}
        providerName={name}
        initialLimit={apiGuard?.dailyLimit}
        confirmLabel={consentIntent?.kind === "mode" ? tr("동의하고 활성화") : tr("동의하고 저장")}
        busy={pending === "consent"}
        onCancel={() => setConsentIntent(null)}
        onConfirm={(dailyLimit) => void onConfirmConsent(dailyLimit)}
      />
    </div>
  );
}

export function CliSetup({ id }: { id: ProviderId }) {
  const tr = useTranslate();
  const { desktop, refreshCodex, refreshAgy, codex, agy, providers } = useProvider();
  const toast = useToast();
  const [settings, update] = useStoredSettings();
  const [picking, setPicking] = useState(false);
  const openai = id === "codex";
  const status = providers.find((p) => p.id === id)?.cliState;
  const pathField = openai ? "customCodexPath" : "customAgyPath";
  const refresh = openai ? refreshCodex : refreshAgy;
  const autoPath = openai ? codex?.path : agy?.path;
  const command = openai
    ? "npm install -g @openai/codex"
    : "irm https://antigravity.google/cli/install.ps1 | iex";
  const updatePath = async (path: string) => {
    update({ [pathField]: path });
    await refresh();
  };
  return (
    <>
      <Row label={tr("설치 안내")}>
        {status === "cli_missing" && desktop && (
          <p className="hint">
            {openai ? "Codex CLI" : "Antigravity CLI"}
            {tr("가 설치되어 있지 않습니다.")}
          </p>
        )}
        <p className="hint">
          {openai
            ? tr(
                "Codex 앱을 설치하거나 Node.js와 npm을 설치한 뒤 PowerShell에서 아래 명령을 실행하세요.",
              )
            : tr("공식 설치 안내를 확인하고 Windows PowerShell에서 아래 명령을 실행하세요.")}{" "}
          {tr("설치가 끝나면 새로고침하세요.")}
        </p>
        <div className="settings-inline">
          <OfficialLink target={openai ? "codex_docs" : "agy_docs"}>
            {tr("공식 설치 안내 열기")}
          </OfficialLink>
          <code className="settings-path">{command}</code>
          <button
            className="btn-secondary btn-sm"
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(command);
                toast.success(tr("설치 명령을 복사했습니다."));
              } catch {
                toast.error(tr("복사할 수 없습니다. 표시된 명령을 선택해 복사하세요."));
              }
            }}
          >
            {tr("설치 명령 복사")}
          </button>
        </div>
      </Row>
      <Row label={tr("CLI 실행 파일")}>
        <div className="settings-inline">
          <span className="settings-path">
            {(settings[pathField] || autoPath || tr("자동 검색")).replace(/^\\\\\?\\/, "")}
          </span>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={!desktop || picking}
            onClick={async () => {
              setPicking(true);
              try {
                const path = await pickCliExecutable(openai ? "codex" : "agy");
                if (path) await updatePath(path);
              } catch {
                toast.error(tr("실행 파일을 선택하지 못했습니다."));
              } finally {
                setPicking(false);
              }
            }}
          >
            {tr("실행 파일 선택 (.exe)")}
          </button>
          {settings[pathField] && (
            <button
              type="button"
              className="btn-ghost btn-sm"
              disabled={picking}
              onClick={() => void updatePath("")}
            >
              {tr("자동 검색으로 복원")}
            </button>
          )}
        </div>
      </Row>
    </>
  );
}

export function LicenseNotices() {
  const tr = useTranslate();
  const [open, setOpen] = useState(false);
  const [notices, setNotices] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open || notices !== null) return;
    const ctrl = new AbortController();
    setError(false);
    fetch("/notices.txt", { signal: ctrl.signal, cache: attempt ? "reload" : "default" })
      .then(async (res) => {
        if (!res.ok || res.headers.get("content-type")?.includes("text/html"))
          throw new Error("notices unavailable");
        const body = await res.text();
        if (!body.trim()) throw new Error("empty notices");
        if (!ctrl.signal.aborted) setNotices(body);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setError(true);
      });
    return () => ctrl.abort();
  }, [open, notices, attempt]);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{tr("라이선스(GPL-3.0) 및 오픈소스 고지")}</summary>
      {notices ? (
        <pre
          style={{
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            maxHeight: "22rem",
            overflow: "auto",
          }}
        >
          {notices}
        </pre>
      ) : error ? (
        <div className="notice">
          {tr("번들 고지 파일을 열 수 없습니다.")}{" "}
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={() => setAttempt((n) => n + 1)}
          >
            {tr("다시 시도")}
          </button>
        </div>
      ) : (
        open && <span role="status">{tr("고지를 불러오는 중…")}</span>
      )}
    </details>
  );
}
