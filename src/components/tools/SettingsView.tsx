"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import { type IconName, Icons } from "@/components/Icon";
import { setLanguage, useLanguage, useTranslate } from "@/components/shell/language";
import { NAV_ITEMS, shortcutFor } from "@/components/shell/nav";
import { type ProviderView, useProvider } from "@/components/shell/ProviderContext";
import { useToast } from "@/components/shell/Toast";
import { THEME_LABEL, type ThemePref, useTheme } from "@/components/shell/theme";
import { ApiGuardSection } from "@/components/tools/ApiGuardSection";
import {
  ApiSettings,
  CliSetup,
  LicenseNotices,
  OfficialLink,
  Row,
  useStoredSettings,
} from "@/components/tools/ProviderSettings";
import { Keys, PageHeader, Segmented } from "@/components/ui/controls";
import { HistoryBackupControls } from "@/components/ui/HistoryBackupControls";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { type CodexEffort, DEFAULT_SETTINGS } from "@/lib/ai/settings";
import {
  type CodexModel,
  formatReset,
  loadCodexModels,
  openAgyLogin,
  type RateWindow,
  startCodexLogin,
  usageTone,
} from "@/lib/ai/status";
import { requestPersistentStorage, type StorageProtection } from "@/lib/client/history";
import { LANGUAGES, preference, translate } from "@/lib/i18n";
import pkg from "../../../package.json";

const EFFORTS: { id: CodexEffort; label: string }[] = [
  { id: "low", label: "빠르게" },
  { id: "medium", label: "보통" },
  { id: "high", label: "신중하게" },
];

const THEMES: { id: ThemePref; icon: IconName }[] = [
  { id: "light", icon: "Sun" },
  { id: "dark", icon: "Moon" },
  { id: "system", icon: "Monitor" },
];

const STATUS: Record<ProviderView["state"], [string, string]> = {
  loading: ["badge-mute", "확인 중"],
  check_failed: ["badge-err", "확인 실패"],
  cli_missing: ["badge-mute", "CLI 미설치"],
  auth_required: ["badge-warn", "로그인 필요"],
  unsupported_image: ["badge-warn", "이미지 기능 미지원"],
  cli_ready: ["badge-ok", "구독 CLI 연결됨"],
  api_key_ready: ["badge-ok", "API 키 연결"],
  key_missing: ["badge-mute", "API 키 필요"],
  preview: ["badge-mute", "앱 전용"],
};
function StatusBadge({ state }: { state: ProviderView["state"] }) {
  const tr = useTranslate();
  const [color, label] = STATUS[state];
  return <span className={`badge ${color}`}>{tr(label)}</span>;
}

function UsageBar({
  title,
  w,
  now,
}: {
  title: string;
  w: RateWindow | null | undefined;
  now: number;
}) {
  const tr = useTranslate();
  if (!w) return null;
  const pct = Math.min(100, Math.max(0, w.usedPercent));
  const tone = usageTone(pct);
  const reset = formatReset(w.resetsAt, now);
  return (
    <div className="usage">
      <div className="usage-top">
        <span>
          <b>{title}</b>
          {reset ? ` ${tr("· {0} 리셋", reset)}` : ""}
        </span>
        <span className="usage-top">
          {tone && (
            <span className={`usage-state ${tone}`}>
              <Icons.Warning size={12} /> {tone === "bad" ? tr("거의 소진") : tr("한도 임박")}
            </span>
          )}
          <span className="mono">
            {pct}
            {tr("% 사용")}
          </span>
        </span>
      </div>
      <div className={`meter ${tone}`} aria-hidden="true">
        <div className="meter-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function windowTitle(w: RateWindow | null | undefined, fallback: string) {
  const m = w?.windowDurationMins;
  if (!m) return fallback;
  if (m >= 60 * 24 * 7 && m % (60 * 24 * 7) === 0)
    return translate("{0}주 한도", m / (60 * 24 * 7));
  if (m % 60 === 0) return translate("{0}시간 한도", m / 60);
  return translate("{0}분 한도", m);
}

function CodexSection() {
  const tr = useTranslate();
  const toast = useToast();
  const { codex, codexError, refreshCodex, desktop, providers } = useProvider();
  const view = providers.find((p) => p.id === "codex")!;
  const [settings, update] = useStoredSettings();
  const [models, setModels] = useState<CodexModel[] | null>(null);
  const [busy, setBusy] = useState<"" | "login" | "refresh" | "models">("");
  const now = useMinuteClock();

  const login = async () => {
    setBusy("login");
    try {
      await startCodexLogin();
      toast.info(tr("브라우저에서 ChatGPT 로그인을 완료하세요. 완료되면 자동으로 갱신됩니다."));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : tr("로그인을 시작하지 못했습니다."));
    } finally {
      setBusy("");
    }
  };

  const reload = async () => {
    setBusy("refresh");
    await refreshCodex();
    setBusy("");
  };

  const loadModels = async () => {
    setBusy("models");
    try {
      const list = await loadCodexModels();
      setModels(list.filter((m) => !m.hidden));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : tr("모델 목록을 불러오지 못했습니다."));
    } finally {
      setBusy("");
    }
  };

  const limits = codex?.rateLimits?.rateLimits;
  const signedIn = codex?.account?.type === "chatgpt";

  return (
    <section className="settings-card" id="codex">
      <div className="settings-card-head">
        <span className="provider-logo codex">
          <Icons.Sparkles size={16} />
        </span>
        <div className="settings-card-title">
          <h2>
            OpenAI
            {desktop && <StatusBadge state={view.state} />}
          </h2>
        </div>
      </div>

      <ApiSettings id="codex" />
      <details className="settings-rows">
        <summary>
          {tr("구독 CLI (고급/선택) · Codex")} {desktop && <StatusBadge state={view.cliState} />}
        </summary>
        <button
          type="button"
          className="btn-secondary btn-sm"
          onClick={() => void reload()}
          disabled={!desktop || busy !== ""}
        >
          {busy === "refresh" ? <span className="spinner sm" /> : <Icons.Refresh size={14} />}
          {tr("새로고침")}
        </button>
        {codexError && <div className="form-error">{codexError}</div>}

        <div>
          <CliSetup id="codex" />
          <Row label={tr("계정")}>
            {signedIn ? (
              <span className="settings-inline">
                <span className="badge badge-ok">ChatGPT {codex?.account?.planType ?? ""}</span>
                <span>{codex?.account?.email}</span>
              </span>
            ) : (
              <span className="settings-inline">
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={view.cliState !== "auth_required" || busy !== ""}
                  onClick={() => void login()}
                >
                  {busy === "login" ? (
                    <span className="spinner sm" />
                  ) : (
                    <Icons.External size={14} />
                  )}
                  {tr("ChatGPT로 로그인")}
                </button>
                <span className="hint">{tr("브라우저에서 로그인하면 자동으로 연결됩니다.")}</span>
              </span>
            )}
          </Row>
          <Row label={tr("이미지 생성 도구")}>
            {codex?.imageGeneration ? (
              <span className="badge badge-ok">
                <Icons.Check size={12} /> {tr("사용 가능")}
              </span>
            ) : (
              <span className="badge badge-mute">
                {view.cliState === "unsupported_image"
                  ? tr("현재 계정 또는 CLI에서 지원하지 않습니다.")
                  : tr("이미지 기능 미확인")}
              </span>
            )}
          </Row>
          {limits && (
            <Row label={tr("구독 사용량")}>
              <div style={{ display: "flex", flexDirection: "column", gap: 12, width: "100%" }}>
                <UsageBar
                  title={windowTitle(limits.primary, tr("단기 한도"))}
                  w={limits.primary}
                  now={now}
                />
                <UsageBar
                  title={windowTitle(limits.secondary, tr("주간 한도"))}
                  w={limits.secondary}
                  now={now}
                />
              </div>
            </Row>
          )}
          <Row
            label={tr("진행 모델")}
            info={tr(
              "구독 CLI에서는 Codex 내장 이미지 도구가 이미지를 그립니다. 이 모델은 요청을 전달하고 분석·프롬프트 강화를 담당합니다. 모델과 추론 강도에 따라 분석 정확도와 대기 시간이 달라질 수 있습니다.",
            )}
          >
            <div className="settings-inline">
              {models ? (
                <select
                  className="input"
                  aria-label={tr("ChatGPT 진행 모델")}
                  style={{ maxWidth: "100%" }}
                  value={settings.codexModel}
                  onChange={(e) => update({ codexModel: e.target.value })}
                >
                  <option value="">{tr("계정 기본 모델")}</option>
                  {settings.codexModel && !models.some((m) => m.id === settings.codexModel) && (
                    <option value={settings.codexModel}>{settings.codexModel}</option>
                  )}
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName} ({m.id})
                    </option>
                  ))}
                </select>
              ) : (
                <>
                  <span className="settings-path">
                    {settings.codexModel || tr("계정 기본 모델")}
                  </span>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={!signedIn || busy !== ""}
                    onClick={() => void loadModels()}
                  >
                    {busy === "models" ? <span className="spinner sm" /> : <Icons.List size={14} />}
                    {tr("목록에서 선택")}
                  </button>
                </>
              )}
              {settings.codexModel !== DEFAULT_SETTINGS.codexModel && (
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  onClick={() => update({ codexModel: DEFAULT_SETTINGS.codexModel })}
                >
                  <Icons.Undo size={14} /> {tr("기본값")}
                </button>
              )}
            </div>
          </Row>
          <Row label={tr("추론 강도")}>
            <Segmented
              options={EFFORTS}
              value={settings.codexEffort}
              onChange={(v) => update({ codexEffort: v })}
              label={tr("추론 강도")}
            />
          </Row>
        </div>
      </details>
    </section>
  );
}

function GeminiSection() {
  const tr = useTranslate();
  const toast = useToast();
  const { agy, agyError, refreshAgy, desktop, providers } = useProvider();
  const view = providers.find((p) => p.id === "gemini")!;
  const [settings, update] = useStoredSettings();
  const [busy, setBusy] = useState<"" | "login" | "refresh">("");

  const openLogin = async () => {
    setBusy("login");
    try {
      await openAgyLogin();
      toast.info(tr("열린 Antigravity 창에서 Google 계정으로 로그인한 뒤, 여기서 새로고침하세요."));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : tr("Antigravity 창을 열지 못했습니다."));
    } finally {
      setBusy("");
    }
  };

  const reload = async () => {
    setBusy("refresh");
    await refreshAgy();
    setBusy("");
  };

  return (
    <section className="settings-card" id="gemini">
      <div className="settings-card-head">
        <span className="provider-logo gemini">
          <Icons.Globe size={16} />
        </span>
        <div className="settings-card-title">
          <h2>
            Google Gemini
            {desktop && <StatusBadge state={view.state} />}
          </h2>
        </div>
      </div>

      <ApiSettings id="gemini" />
      <details className="settings-rows">
        <summary>
          {tr("구독 CLI (고급/선택) · Antigravity")}{" "}
          {desktop && <StatusBadge state={view.cliState} />}
        </summary>
        <button
          type="button"
          className="btn-secondary btn-sm"
          onClick={() => void reload()}
          disabled={!desktop || busy !== ""}
        >
          {busy === "refresh" ? <span className="spinner sm" /> : <Icons.Refresh size={14} />}
          {tr("새로고침")}
        </button>
        {agyError && <div className="form-error">{agyError}</div>}

        <div>
          <CliSetup id="gemini" />
          <Row label={tr("로그인")}>
            {agy?.loggedIn ? (
              <span className="badge badge-ok">
                <Icons.Check size={12} /> {tr("로그인됨 · 모델")} {agy.models.length}
                {tr("개 사용 가능")}
              </span>
            ) : (
              <span className="settings-inline">
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={view.cliState !== "auth_required" || busy !== ""}
                  onClick={() => void openLogin()}
                >
                  {busy === "login" ? (
                    <span className="spinner sm" />
                  ) : (
                    <Icons.External size={14} />
                  )}
                  {tr("Antigravity 로그인 창 열기")}
                </button>
                {agy?.error && <span className="hint">{agy.error}</span>}
              </span>
            )}
          </Row>
          <Row
            label={tr("진행 모델")}
            info={tr(
              "이 모델은 요청을 이미지 생성기에 전달하고 분석과 프롬프트 강화를 담당합니다. 계정 기본 모델이면 영역 찾기·장면 분석·레이어 분해·카메라 추출에는 더 빠른 Gemini 4 Hydrogen (Medium)을 씁니다.",
            )}
          >
            <select
              className="input"
              aria-label={tr("Gemini 진행 모델")}
              style={{ maxWidth: "100%" }}
              value={settings.agyModel}
              onChange={(e) => update({ agyModel: e.target.value })}
              disabled={!agy?.loggedIn}
            >
              <option value="">{tr("계정 기본 모델")}</option>
              {settings.agyModel && !agy?.models.some((m) => m.id === settings.agyModel) && (
                <option value={settings.agyModel}>
                  {settings.agyModel} {tr("(사용 불가)")}
                </option>
              )}
              {(agy?.models ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {tr(m.label)} ({m.id})
                </option>
              ))}
            </select>
          </Row>
        </div>
      </details>
    </section>
  );
}

const languageNames = { en: "English", ko: "한국어", zh: "简体中文", ja: "日本語" };

function AppearanceSection() {
  const tr = useTranslate();
  const theme = useTheme();
  const language = useLanguage();
  const toast = useToast();
  return (
    <section className="settings-card" id="appearance">
      <div className="settings-card-head">
        <span className="provider-logo neutral">
          <Icons.Swatch size={16} />
        </span>
        <div className="settings-card-title">
          <h2>{tr("화면 및 언어")}</h2>
        </div>
      </div>
      <div className="settings-rows">
        <Row label={tr("언어")}>
          <select
            id="app-language"
            className="input"
            aria-label={tr("언어")}
            value={language.pref}
            onChange={(event) => {
              if (!setLanguage(preference(event.target.value))) {
                toast.info(translate("언어 설정을 저장할 수 없어 이번 세션에만 적용됩니다."));
              }
            }}
          >
            {LANGUAGES.map((id) => (
              <option key={id} value={id} lang={id === "system" ? undefined : id}>
                {id === "system" ? tr("시스템 언어") : languageNames[id]}
              </option>
            ))}
          </select>
        </Row>
        <Row
          label={tr("테마")}
          info={tr("‘시스템 설정’은 Windows의 앱 모드(라이트/다크)를 따라갑니다.")}
        >
          <fieldset className="theme-options">
            <legend className="sr-only">{tr("테마")}</legend>
            {THEMES.map((t) => {
              const I = Icons[t.icon];
              return (
                <button
                  key={t.id}
                  type="button"
                  className="theme-option"
                  aria-pressed={theme.pref === t.id}
                  onClick={() => theme.setPref(t.id)}
                >
                  <span className={`theme-preview ${t.id}`} aria-hidden="true">
                    <i className="tp-bar" />
                    <i className="tp-rail" />
                    <i />
                    <i className="tp-card" />
                    <i className="tp-accent" />
                  </span>
                  <span className="theme-option-label">
                    <I size={14} /> {tr(THEME_LABEL[t.id])}
                    {theme.pref === t.id && (
                      <Icons.Check
                        size={14}
                        style={{ marginLeft: "auto", color: "var(--accent-ink)" }}
                      />
                    )}
                  </span>
                </button>
              );
            })}
          </fieldset>
        </Row>
      </div>
    </section>
  );
}

const EXTRA_SHORTCUTS: { label: string; keys: string[] }[] = [
  { label: "명령 팔레트", keys: ["Ctrl", "K"] },
  { label: "현재 도구 실행", keys: ["Ctrl", "Enter"] },
  { label: "마스크: 브러시 · 지우개 · 사각형", keys: ["B", "E", "R"] },
  { label: "마스크: 브러시 크기", keys: ["[", "]"] },
  { label: "마스크: 실행 취소", keys: ["Ctrl", "Z"] },
  { label: "3D: 이동 · 회전 · 크기", keys: ["W", "E", "R"] },
  { label: "3D: 선택 맞춤 · 삭제", keys: ["F", "Del"] },
  { label: "뷰어: 이전 · 다음 · 닫기", keys: ["←", "→", "Esc"] },
];

function ShortcutsSection() {
  const tr = useTranslate();
  return (
    <section className="settings-card" id="shortcuts">
      <div className="settings-card-head">
        <span className="provider-logo neutral">
          <Icons.Command size={16} />
        </span>
        <div className="settings-card-title">
          <h2>{tr("단축키")}</h2>
        </div>
      </div>
      <div className="settings-rows" style={{ paddingBottom: 16, paddingTop: 10 }}>
        <div className="shortcut-grid">
          {NAV_ITEMS.map((it) => {
            const k = shortcutFor(it.href);
            return k ? (
              <div key={it.href} className="shortcut">
                {tr(it.label)}
                <Keys keys={["Ctrl", k]} />
              </div>
            ) : null;
          })}
          {EXTRA_SHORTCUTS.map((s) => (
            <div key={s.label} className="shortcut">
              {tr(s.label)}
              <Keys keys={s.keys} />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// The browser grants (or refuses) persistence without a prompt; show the
// actual outcome so an unprotected gallery is not mistaken for a safe one.
function StorageProtectionBadge() {
  const tr = useTranslate();
  const [state, setState] = useState<StorageProtection | null>(null);
  useEffect(() => {
    let alive = true;
    void requestPersistentStorage().then((s) => {
      if (alive) setState(s);
    });
    return () => {
      alive = false;
    };
  }, []);
  if (state === null) {
    return (
      <span className="badge badge-mute">
        <span className="spinner sm" /> {tr("확인 중")}
      </span>
    );
  }
  if (state === "on") {
    return (
      <span className="badge badge-ok">
        <Icons.CheckCircle size={12} /> {tr("켜짐")}
      </span>
    );
  }
  return (
    <span className="settings-inline">
      <span className={`badge ${state === "off" ? "badge-warn" : "badge-mute"}`}>
        <Icons.Warning size={12} /> {state === "off" ? tr("꺼짐") : tr("지원 안 됨")}
      </span>
      <span className="hint">
        {tr("디스크 공간이 부족해지면 앱 저장소가 정리되면서 갤러리가 지워질 수 있습니다.")}
      </span>
    </span>
  );
}

function AboutSection() {
  const tr = useTranslate();
  return (
    <section className="settings-card" id="about">
      <div className="settings-card-head">
        <span className="provider-logo neutral">
          <Icons.Info size={16} />
        </span>
        <div className="settings-card-title">
          <h2>{tr("정보")}</h2>
          <p>{tr("ArchiMaker — 건축 설계 AI 스튜디오")}</p>
        </div>
      </div>
      <div className="settings-rows">
        <Row label={tr("버전")}>
          <span className="mono">v{pkg.version}</span>
        </Row>
        <Row
          label={tr("AI 공급자에게 전송")}
          info={tr(
            "프롬프트와 선택한 도면·사진·스타일 참조가 선택한 공급자로 전송됩니다. 마스킹은 원본과 칠한 영역 가이드, 3D 작업은 모델에서 렌더한 화면을 보냅니다.",
          )}
        >
          {tr("프롬프트 · 입력 이미지")}
        </Row>
        <Row
          label={tr("이 PC에서 처리")}
          info={tr(
            "수직 보정만 선택한 작업은 이 PC에서 처리합니다. 갤러리는 앱 내부 저장소에, 내보낸 이미지와 백업 파일은 사용자가 선택한 위치에 보관됩니다. 구독 CLI는 자체 대화·산출물도 저장할 수 있습니다.",
          )}
        >
          {tr("갤러리 · 수직 보정")}
        </Row>
        <Row label={tr("공급자 정책")}>
          <div className="settings-inline">
            <OfficialLink target="openai_privacy">{tr("OpenAI 개인정보 처리방침")}</OfficialLink>
            <OfficialLink target="google_ai_terms">{tr("Google AI 이용약관")}</OfficialLink>
          </div>
        </Row>
        <Row label={tr("갤러리 백업 및 복원")}>
          <HistoryBackupControls />
        </Row>
        <Row label={tr("갤러리 저장소 보호")}>
          <StorageProtectionBadge />
        </Row>
        <Row
          label={tr("자격 증명")}
          info={tr(
            "API 키는 이 Windows 계정으로 암호화해 보관하며 화면에는 끝자리만 표시합니다. 구독 로그인은 공급자의 공식 CLI가 관리합니다.",
          )}
        >
          {tr("Windows 계정으로 암호화")}
        </Row>
        <Row label={tr("라이선스 및 약관")}>
          <div className="hint" style={{ marginBottom: 8 }}>
            {tr("GNU GPL v3.0 (GPL-3.0-only) · 무보증(AS IS) 제공 · OpenAI·Google 비공식 앱")}
          </div>
          <LicenseNotices />
        </Row>
      </div>
    </section>
  );
}

const SECTION_IDS = ["codex", "gemini", "api-guard", "appearance", "shortcuts", "about"] as const;
type SectionId = (typeof SECTION_IDS)[number];

// Highlights the section currently at the top of the scrolling <main>.
// A click pins its section: near the bottom of the page the target can't
// reach the top, and the reader should still see what they picked.
function useActiveSection(): [SectionId, (id: SectionId) => void] {
  const [active, setActive] = useState<SectionId>("codex");
  const pinnedUntil = useRef(0);
  const pin = (id: SectionId) => {
    pinnedUntil.current = Date.now() + 1200;
    setActive(id);
  };
  useEffect(() => {
    const main = document.getElementById("main");
    if (!main) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      if (Date.now() < pinnedUntil.current) return;
      const top = main.getBoundingClientRect().top + 96;
      let current: SectionId = SECTION_IDS[0];
      for (const id of SECTION_IDS) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= top) current = id;
      }
      // At the very bottom the last (short) sections can never reach the top.
      if (main.scrollTop + main.clientHeight >= main.scrollHeight - 4) {
        current = SECTION_IDS[SECTION_IDS.length - 1];
      }
      setActive(current);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    main.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      main.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);
  return [active, pin];
}

function NavLink({
  id,
  active,
  onPick,
  children,
}: {
  id: SectionId;
  active: boolean;
  onPick: (id: SectionId) => void;
  children: ReactNode;
}) {
  return (
    <a
      href={`#${id}`}
      className={active ? "active" : undefined}
      aria-current={active ? "true" : undefined}
      onClick={(e) => {
        const el = document.getElementById(id);
        if (!el) return;
        e.preventDefault();
        onPick(id);
        el.scrollIntoView({
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "auto"
            : "smooth",
          block: "start",
        });
      }}
    >
      {children}
    </a>
  );
}

function ReturnToTool() {
  const tr = useTranslate();
  const requested = useSearchParams().get("returnTo");
  const tool = NAV_ITEMS.find((it) => it.href === requested && it.href !== "/settings");
  return (
    <Link className="btn-secondary btn-sm" href={tool?.href ?? "/generate"}>
      {tool ? tr("{0} 작업으로 돌아가기", tr(tool.label)) : tr("생성 화면 열기")}
    </Link>
  );
}

export function SettingsView() {
  const tr = useTranslate();
  const { desktop, providers, loaded, apiGuard } = useProvider();
  const codex = providers.find((p) => p.id === "codex");
  const gemini = providers.find((p) => p.id === "gemini");
  const [activeSection, pickSection] = useActiveSection();
  const guardTone = apiGuard?.emergencyStopped
    ? "bad"
    : apiGuard && apiGuard.dailyLimit !== null && apiGuard.usedToday >= apiGuard.dailyLimit
      ? "warn"
      : "";

  return (
    <div className="page narrow">
      <PageHeader
        eyebrow=""
        title={tr("설정")}
        actions={
          <Suspense fallback={<span className="hint">{tr("이전 화면 확인 중…")}</span>}>
            <ReturnToTool />
          </Suspense>
        }
      />
      {loaded && !desktop && (
        <div className="notice" style={{ marginBottom: 16 }}>
          <Icons.Warning size={16} />
          <span>
            {tr("브라우저 미리보기에서는 연결 상태를 확인할 수 없습니다. 데스크톱 앱에서 여세요.")}
          </span>
        </div>
      )}
      <div className="settings-layout">
        <nav className="settings-nav" aria-label={tr("설정 섹션")}>
          <div className="settings-nav-label">{tr("AI 연결")}</div>
          <NavLink id="codex" active={activeSection === "codex"} onPick={pickSection}>
            <Icons.Sparkles size={15} /> OpenAI
            {desktop && <span className={`dot ${codex?.textReady ? "ok" : "warn"}`} />}
          </NavLink>
          <NavLink id="gemini" active={activeSection === "gemini"} onPick={pickSection}>
            <Icons.Globe size={15} /> Gemini
            {desktop && <span className={`dot ${gemini?.textReady ? "ok" : "warn"}`} />}
          </NavLink>
          <NavLink id="api-guard" active={activeSection === "api-guard"} onPick={pickSection}>
            <Icons.Shield size={15} /> {tr("API 사용 보호")}
            {desktop && guardTone && <span className={`dot ${guardTone}`} />}
          </NavLink>
          <div className="settings-nav-label">{tr("앱")}</div>
          <NavLink id="appearance" active={activeSection === "appearance"} onPick={pickSection}>
            <Icons.Swatch size={15} /> {tr("화면 및 언어")}
          </NavLink>
          <NavLink id="shortcuts" active={activeSection === "shortcuts"} onPick={pickSection}>
            <Icons.Command size={15} /> {tr("단축키")}
          </NavLink>
          <NavLink id="about" active={activeSection === "about"} onPick={pickSection}>
            <Icons.Info size={15} /> {tr("정보")}
          </NavLink>
        </nav>
        <div className="settings-stack">
          <CodexSection />
          <GeminiSection />
          <ApiGuardSection />
          <AppearanceSection />
          <ShortcutsSection />
          <AboutSection />
        </div>
      </div>
    </div>
  );
}
