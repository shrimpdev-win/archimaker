"use client";

export type CodexEffort = "low" | "medium" | "high";
export type ConnectionMode = "auto" | "api_key" | "cli";

export type AiSettings = {
  openaiMode: ConnectionMode;
  geminiMode: ConnectionMode;
  openaiApiModel: string;
  openaiImageModel: string;
  geminiApiModel: string;
  geminiImageModel: string;
  codexModel: string;
  codexEffort: CodexEffort;
  agyModel: string;
  customCodexPath: string;
  customAgyPath: string;
};

export const DEFAULT_SETTINGS: AiSettings = {
  openaiMode: "auto",
  geminiMode: "auto",
  openaiApiModel: "gpt-6.1-terra",
  openaiImageModel: "gpt-image-2.6-sunburst",
  geminiApiModel: "gemini-4-hydrogen",
  geminiImageModel: "gemini-nano-banana-3",
  codexModel: "",
  codexEffort: "low",
  agyModel: "",
  customCodexPath: "",
  customAgyPath: "",
};

type Catalog = readonly { id: string; label: string }[];
export const OPENAI_API_TEXT_MODELS: Catalog = [
  { id: DEFAULT_SETTINGS.openaiApiModel, label: "GPT-6.1 Terra (권장 · 시각 분석·고속)" },
  { id: "gpt-6.2-sol", label: "GPT-6.2 Sol (균형 플래그십)" },
  { id: "gpt-6.2-astra", label: "GPT-6.2 Astra (최고 추론 플래그십)" },
  { id: "gpt-6-luna", label: "GPT-6 Luna (경량·저비용)" },
  { id: "gpt-5.4-mini", label: "GPT-5.4 mini (이전 경량)" },
];
export const OPENAI_API_IMAGE_MODELS: Catalog = [
  { id: DEFAULT_SETTINGS.openaiImageModel, label: "GPT Image 2.6 Sunburst (최신·고정밀)" },
  { id: "gpt-image-2.6-flare", label: "GPT Image 2.6 Flare (최신·고속)" },
  { id: "gpt-image-2", label: "GPT Image 2 (이전 세대)" },
];
export const GEMINI_API_TEXT_MODELS: Catalog = [
  { id: DEFAULT_SETTINGS.geminiApiModel, label: "Gemini 4 Hydrogen (최신·권장)" },
  { id: "gemini-4-neon", label: "Gemini 4 Neon (고지능·빠른 완결)" },
  { id: "gemini-4-carbon", label: "Gemini 4 Carbon (최상위 플래그십)" },
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (효율형)" },
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (초경량)" },
];
export const GEMINI_API_IMAGE_MODELS: Catalog = [
  {
    id: DEFAULT_SETTINGS.geminiImageModel,
    label: "Nano Banana 3 (최신·권장 · 정밀 마스크·4K · 유료 등급 키)",
  },
  { id: "gemini-nano-banana-2.1", label: "Nano Banana 2.1 (이전 기본)" },
  { id: "gemini-3-pro-image", label: "Nano Banana Pro (고정밀 추론)" },
  { id: "gemini-3.1-flash-image", label: "Nano Banana 2 (Flash)" },
  { id: "gemini-3.1-flash-lite-image", label: "Nano Banana 2 Lite (초고속·저비용)" },
  { id: "gemini-2.5-flash-image", label: "Gemini 2.5 Flash Image (구세대)" },
];

export function resolveConnectionMode(
  mode: ConnectionMode,
  apiKeyConfigured: boolean,
  cliReady: boolean,
): "api_key" | "cli" | "none" {
  if (mode !== "cli" && apiKeyConfigured) return "api_key";
  if (mode !== "api_key" && cliReady) return "cli";
  return "none";
}

const KEY = "archimaker:ai-settings";
const EVENT = "archimaker:ai-settings";

function sanitize(saved: unknown): Partial<AiSettings> {
  if (!saved || typeof saved !== "object") return {};
  const o = saved as Record<string, unknown>;
  const out: Partial<AiSettings> = {};
  for (const key of ["openaiMode", "geminiMode"] as const) {
    const mode = o[key];
    if (mode === "cli" || mode === "auto" || mode === "api_key") out[key] = mode;
  }
  if (o.codexEffort === "low" || o.codexEffort === "medium" || o.codexEffort === "high") {
    out.codexEffort = o.codexEffort;
  }
  for (const key of [
    "openaiApiModel",
    "openaiImageModel",
    "geminiApiModel",
    "geminiImageModel",
    "codexModel",
    "agyModel",
    "customCodexPath",
    "customAgyPath",
  ] as const) {
    if (typeof o[key] === "string") out[key] = o[key].trim() || DEFAULT_SETTINGS[key];
  }
  return out;
}

const CATALOG_VERSION = 2;
const RETIRED_OPENAI_IMAGE_MODELS = new Set(["gpt-image-1", "gpt-image-1.5", "gpt-image-1-mini"]);

function readSaved(raw: string) {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("Invalid settings");
  const saved = parsed as Record<string, unknown>;
  const version = saved._v;
  const out = sanitize(parsed);
  let unsupportedMode = false;
  for (const key of ["openaiMode", "geminiMode"] as const) {
    if (key in saved && !out[key]) {
      unsupportedMode = true;
      out[key] = "cli";
    }
  }
  if (typeof version === "number" && version > CATALOG_VERSION)
    return { stored: out, unsupportedMode, version };
  // Earlier builds saved their entire settings object, including untouched defaults.
  if (!out.openaiMode && out.codexModel === "gpt-6-luna") out.codexModel = "";
  if (!out.geminiMode && out.agyModel === "gemini-3.8-flash-low") out.agyModel = "";
  if (out.openaiImageModel && RETIRED_OPENAI_IMAGE_MODELS.has(out.openaiImageModel)) {
    out.openaiImageModel = DEFAULT_SETTINGS.openaiImageModel;
  }
  if (typeof version !== "number" || version < CATALOG_VERSION) {
    if (out.openaiApiModel === "gpt-4.1-mini" || out.openaiApiModel === "gpt-4.1") {
      out.openaiApiModel = DEFAULT_SETTINGS.openaiApiModel;
    }
    if (out.geminiApiModel === "gemini-2.5-flash" || out.geminiApiModel === "gemini-2.5-pro") {
      out.geminiApiModel = DEFAULT_SETTINGS.geminiApiModel;
    }
    if (out.geminiImageModel === "gemini-2.5-flash-image") {
      out.geminiImageModel = DEFAULT_SETTINGS.geminiImageModel;
    }
  }
  return { stored: out, unsupportedMode, version: CATALOG_VERSION };
}

let unsaved: Partial<AiSettings> = {};

export function getSettingsStatus() {
  let stored: Partial<AiSettings> = {};
  let version = CATALOG_VERSION;
  let corrupted = false;
  let unsupportedMode = false;
  if (typeof window !== "undefined") {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw !== null) ({ stored, unsupportedMode, version } = readSaved(raw));
    } catch {
      corrupted = true;
      stored = { openaiMode: "cli", geminiMode: "cli" };
    }
  }
  return {
    settings: { ...DEFAULT_SETTINGS, ...stored, ...unsaved },
    corrupted,
    unsupportedMode,
    version,
  };
}

export function getSettings(): AiSettings {
  return getSettingsStatus().settings;
}

export function saveSettings(patch: Partial<AiSettings>): {
  settings: AiSettings;
  persisted: boolean;
} {
  const { settings, version } = getSettingsStatus();
  const changes = sanitize(patch);
  const next = { ...settings, ...changes };
  let persisted = true;
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...next, _v: version }));
    unsaved = {};
  } catch {
    console.warn("AI 설정을 이 세션에만 저장했습니다.");
    // Inherited defaults must not override a later fail-closed storage read.
    unsaved = { ...unsaved, ...changes };
    persisted = false;
  }
  window.dispatchEvent(new Event(EVENT));
  return { settings: next, persisted };
}

export function onSettingsChange(cb: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY || event.key === null) cb();
  };
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", onStorage);
  };
}
