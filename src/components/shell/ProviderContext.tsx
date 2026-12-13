"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslate } from "@/components/shell/language";
import {
  type AiSettings,
  DEFAULT_SETTINGS,
  getSettings,
  getSettingsStatus,
  onSettingsChange,
  resolveConnectionMode,
  saveSettings,
} from "@/lib/ai/settings";
import {
  type AgyStatus,
  type ApiGuardStatus,
  type ApiKeyStatus,
  agyReady,
  type CodexStatus,
  codexReady,
  codexTextReady,
  loadAgyStatus,
  loadApiGuardStatus,
  loadApiKeyStatus,
  loadCodexStatus,
  onApiGuardEvents,
  onCodexStatusEvents,
  setCachedApiKeyStatus,
} from "@/lib/ai/status";
import { inDesktopApp } from "@/lib/ai/tauri";
import { translate } from "@/lib/i18n";
import type { ProviderId } from "@/lib/schemas";

const STORAGE_KEY = "archimaker:provider";
type CliState =
  | "loading"
  | "check_failed"
  | "cli_missing"
  | "auth_required"
  | "unsupported_image"
  | "cli_ready";
export type ProviderView = {
  id: ProviderId;
  label: string;
  ready: boolean;
  imageReady: boolean;
  visionReady: boolean;
  textReady: boolean;
  loading: boolean;
  cliState: CliState;
  state: CliState | "api_key_ready" | "key_missing" | "preview";
  activeMode: "api_key" | "cli" | "none";
  model: string;
  imageModel: string;
  textModel: string;
  hint: string;
};

type State = {
  desktop: boolean;
  loaded: boolean;
  provider: ProviderId;
  setProvider: (id: ProviderId) => void;
  providers: ProviderView[];
  current: ProviderView;
  settings: AiSettings;
  settingsWarning: boolean;
  codex: CodexStatus | null;
  codexError: string | null;
  codexLoading: boolean;
  agy: AgyStatus | null;
  agyError: string | null;
  agyLoading: boolean;
  apiKeys: ApiKeyStatus | null;
  apiKeysError: string | null;
  apiKeysLoading: boolean;
  applyApiKeys: (value: ApiKeyStatus) => void;
  refreshApiKeys: () => Promise<void>;
  apiGuard: ApiGuardStatus | null;
  apiGuardError: string | null;
  apiGuardLoading: boolean;
  applyApiGuard: (value: ApiGuardStatus) => void;
  refreshApiGuard: () => Promise<void>;
  refreshCodex: () => Promise<void>;
  refreshAgy: () => Promise<void>;
  refresh: () => Promise<void>;
};

const Ctx = createContext<State | null>(null);

function useStatus<T>(load: () => Promise<T>, onValue?: (value: T | null) => void) {
  const [value, setValue] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  const apply = useCallback(
    (next: T) => {
      sequence.current++;
      onValue?.(next);
      setValue(next);
      setError(null);
      setLoading(false);
    },
    [onValue],
  );
  const refresh = useCallback(async () => {
    const mine = ++sequence.current;
    setLoading(true);
    try {
      const next = await load();
      if (mine === sequence.current) apply(next);
    } catch (err) {
      if (mine !== sequence.current) return;
      onValue?.(null);
      setValue(null);
      setError(err instanceof Error ? err.message : translate("연결 상태를 확인하지 못했습니다."));
      setLoading(false);
    }
  }, [apply, load, onValue]);
  return { value, loading, error, refresh, apply };
}

const HINT: Record<ProviderView["state"], string> = {
  loading: "연결 확인 중…",
  check_failed: "상태를 확인하지 못했습니다. 설정에서 다시 확인하세요.",
  cli_missing: "API 키를 저장하거나 구독 CLI를 설치하세요.",
  auth_required: "설정에서 구독 계정에 로그인하세요.",
  unsupported_image: "구독 CLI로 분석은 가능하지만 이미지 생성은 지원되지 않습니다.",
  cli_ready: "구독 CLI 연결됨",
  api_key_ready: "API 키 저장됨 · API 사용량에 따라 과금됩니다.",
  key_missing: "설정에서 API 키를 저장하세요.",
  preview: "데스크톱 앱에서만 연결할 수 있습니다.",
};

export function ProviderProvider({ children }: { children: ReactNode }) {
  const tr = useTranslate();
  const [desktop, setDesktop] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [choice, setChoice] = useState<ProviderId | null>(null);
  const [{ settings, corrupted, unsupportedMode }, setSettings] = useState({
    settings: DEFAULT_SETTINGS,
    corrupted: false,
    unsupportedMode: false,
  });
  const loadCodex = useCallback(() => loadCodexStatus(getSettings().customCodexPath), []);
  const loadAgy = useCallback(() => loadAgyStatus(getSettings().customAgyPath), []);
  const loadKeys = useCallback(() => loadApiKeyStatus(), []);
  const cacheKeys = useCallback((next: ApiKeyStatus | null) => setCachedApiKeyStatus(next), []);
  const loadGuard = useCallback(() => loadApiGuardStatus(), []);
  const codex = useStatus(loadCodex);
  const agy = useStatus(loadAgy);
  const keys = useStatus(loadKeys, cacheKeys);
  const guard = useStatus(loadGuard);
  const refreshCodex = codex.refresh;
  const refreshAgy = agy.refresh;
  const refreshApiKeys = keys.refresh;
  const refreshApiGuard = guard.refresh;
  const applyApiGuard = guard.apply;

  // If Google removes a previously saved Antigravity model (e.g. gemini-4-argon-high),
  // automatically fall back to the account default instead of leaving generation broken.
  useEffect(() => {
    const models = agy.value?.models;
    if (!agy.value?.loggedIn || !models?.length || !settings.agyModel) return;
    if (!models.some((m) => m.id === settings.agyModel)) {
      saveSettings({ agyModel: "" });
    }
  }, [agy.value, settings.agyModel]);

  useEffect(() => {
    try {
      const id = localStorage.getItem(STORAGE_KEY);
      if (id === "codex" || id === "gemini") setChoice(id);
    } catch {
      console.warn("공급자 선택을 읽을 수 없어 현재 세션에서 선택합니다.");
    }
    const isDesktop = inDesktopApp();
    setDesktop(isDesktop);
    setLoaded(true);
    setSettings(getSettingsStatus());
    const offSettings = onSettingsChange(() => setSettings(getSettingsStatus()));
    if (!isDesktop) return offSettings;
    void refreshCodex();
    void refreshAgy();
    void refreshApiKeys();
    void refreshApiGuard();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onCodexStatusEvents(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void refreshCodex(), 250);
    }).catch((err: unknown) => {
      console.error("Codex 상태 이벤트 구독 실패", err);
      return () => {};
    });
    const offGuard = onApiGuardEvents((status) => {
      applyApiGuard(status);
    }).catch((err: unknown) => {
      console.error("API 사용 보호 이벤트 구독 실패", err);
      return () => {};
    });
    return () => {
      offSettings();
      clearTimeout(timer);
      void off.then((unlisten) => unlisten());
      void offGuard.then((unlisten) => unlisten());
    };
  }, [applyApiGuard, refreshAgy, refreshApiGuard, refreshApiKeys, refreshCodex]);

  useEffect(() => {
    if (!desktop) return;
    let day = new Date().toDateString();
    const refresh = () => {
      day = new Date().toDateString();
      void refreshApiKeys();
      void refreshApiGuard();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const timer = window.setInterval(() => {
      if (day !== new Date().toDateString()) refresh();
    }, 30000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [desktop, refreshApiGuard, refreshApiKeys]);

  const codexCli: CliState = codex.loading
    ? "loading"
    : codex.error
      ? "check_failed"
      : !codex.value?.installed
        ? "cli_missing"
        : !codexTextReady(codex.value)
          ? "auth_required"
          : codex.value.imageGenerationState === "unknown" ||
              (!codex.value.imageGenerationState && codex.value.statusError)
            ? "check_failed"
            : !codexReady(codex.value)
              ? "unsupported_image"
              : "cli_ready";
  const agyCli: CliState = agy.loading
    ? "loading"
    : agy.value?.installed === false
      ? "cli_missing"
      : agy.error || !agy.value || agy.value.authState === "check_failed"
        ? "check_failed"
        : agyReady(agy.value)
          ? "cli_ready"
          : "auth_required";
  const providers = (["codex", "gemini"] as const).map((id): ProviderView => {
    const openai = id === "codex";
    const mode = openai ? settings.openaiMode : settings.geminiMode;
    const configured = !!(openai ? keys.value?.openaiConfigured : keys.value?.geminiConfigured);
    const cliState = openai ? codexCli : agyCli;
    const cliTextReady = openai ? codexTextReady(codex.value) : agyReady(agy.value);
    const cliImageReady = openai ? codexReady(codex.value) : agyReady(agy.value);
    const keyPending = mode !== "cli" && keys.loading && !keys.value;
    const keyFailed =
      mode !== "cli" &&
      Boolean(keys.error || (openai ? keys.value?.openaiError : keys.value?.geminiError));
    const activeMode =
      desktop && !keyPending && !keyFailed
        ? resolveConnectionMode(mode, configured, cliTextReady)
        : "none";
    const textReady = activeMode === "api_key" || (activeMode === "cli" && cliTextReady);
    const imageReady = activeMode === "api_key" || (activeMode === "cli" && cliImageReady);
    let state: ProviderView["state"] = cliState;
    if (!loaded) state = "loading";
    else if (!desktop) state = "preview";
    else if (keyPending) state = "loading";
    else if (activeMode === "api_key") state = "api_key_ready";
    else if (keyFailed) state = "check_failed";
    else if (mode === "api_key") state = "key_missing";
    const cliModel = (openai ? settings.codexModel : settings.agyModel) || tr("계정 기본 모델");
    const textModel =
      activeMode === "api_key"
        ? openai
          ? settings.openaiApiModel
          : settings.geminiApiModel
        : cliModel;
    const imageModel =
      activeMode === "api_key"
        ? openai
          ? settings.openaiImageModel
          : settings.geminiImageModel
        : cliModel;
    const label =
      activeMode === "api_key" || mode === "api_key"
        ? openai
          ? "OpenAI API"
          : "Gemini API"
        : openai
          ? tr("ChatGPT 구독")
          : tr("Gemini 구독");
    return {
      id,
      label,
      ready: imageReady,
      imageReady,
      visionReady: textReady,
      textReady,
      model: imageModel,
      textModel,
      imageModel,
      activeMode,
      state,
      cliState,
      loading: state === "loading",
      hint: keyFailed
        ? tr(
            "키 저장소를 확인하지 못했습니다. 설정에서 다시 확인하거나 연결 방식을 구독 CLI로 선택하세요.",
          )
        : tr(HINT[state]),
    };
  });
  const [first, second] = providers;
  const preferred = first.imageReady
    ? first
    : second.imageReady
      ? second
      : first.textReady
        ? first
        : second.textReady
          ? second
          : first;
  const provider = choice ?? preferred.id;
  const current = provider === "codex" ? first : second;
  // Establish the first usable choice once so a slow second CLI cannot switch a running user's account.
  useEffect(() => {
    if (
      choice === null &&
      (current.imageReady || (current.textReady && !providers.some((p) => p.loading)))
    )
      setChoice(current.id);
  }, [choice, current, providers]);

  const setProvider = (id: ProviderId) => {
    setChoice(id);
    try {
      localStorage.setItem(STORAGE_KEY, id);
    } catch {
      console.warn("공급자 선택을 현재 세션에서만 유지합니다.");
    }
  };
  const refresh = async () => {
    if (desktop) {
      await Promise.all([refreshCodex(), refreshAgy(), refreshApiKeys(), refreshApiGuard()]);
    }
  };

  return (
    <Ctx.Provider
      value={{
        desktop,
        loaded,
        provider,
        setProvider,
        providers,
        current,
        settings,
        settingsWarning: corrupted || unsupportedMode,
        codex: codex.value,
        codexError: codex.error ?? codex.value?.statusError ?? null,
        codexLoading: desktop && codex.loading,
        agy: agy.value,
        agyError: agy.error ?? (agy.value?.authState === "check_failed" ? agy.value.error : null),
        agyLoading: desktop && agy.loading,
        apiKeys: keys.value,
        apiKeysLoading: desktop && keys.loading,
        apiKeysError: keys.error,
        applyApiKeys: keys.apply,
        apiGuard: guard.value,
        apiGuardLoading: desktop && guard.loading,
        apiGuardError: guard.error,
        applyApiGuard: guard.apply,
        refresh,
        refreshCodex,
        refreshAgy,
        refreshApiKeys,
        refreshApiGuard,
      }}
    >
      {children}
    </Ctx.Provider>
  );
}

export function useProvider(): State {
  const value = useContext(Ctx);
  if (!value) throw new Error("useProvider must be used inside ProviderProvider");
  return value;
}
