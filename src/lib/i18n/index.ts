import catalog from "./messages.json";

export const LANGUAGES = ["system", "en", "ko", "zh", "ja"] as const;
export type LanguagePreference = (typeof LANGUAGES)[number];
export type Locale = Exclude<LanguagePreference, "system">;
export const LANGUAGE_KEY = "archimaker:language";
export const LOCALE_TAG = { en: "en", ko: "ko", zh: "zh-CN", ja: "ja" } as const;

export function preference(value: string | null): LanguagePreference {
  return LANGUAGES.find((item) => item === value) ?? "system";
}

export function resolveLocale(pref: LanguagePreference, languages: readonly string[]): Locale {
  if (pref !== "system") return pref;
  for (const tag of languages) {
    const language = preference(tag.toLowerCase().split(/[-_]/)[0]);
    if (language !== "system") return language;
  }
  return "en";
}

const columns = { en: 0, zh: 1, ja: 2 };
const messages = new Map<string, string[]>(Object.entries(catalog));

export function translator(locale: Locale) {
  return (key: string, ...values: unknown[]) => {
    const text = locale === "ko" ? key : (messages.get(key)?.[columns[locale]] ?? key);
    if (!values.length) return text;
    return text.replace(/\{(\d+)\}/g, (_, i) => String(values[Number(i)]));
  };
}

export const translators = {
  ko: translator("ko"),
  en: translator("en"),
  zh: translator("zh"),
  ja: translator("ja"),
};

// Non-React helpers (errors and asynchronous jobs) use the same locale as the UI.
// Static exports and tests start in Korean until the client subscribes.
let current: Locale = "ko";
export function setActiveLocale(locale: Locale) {
  current = locale;
}
export function localeTag() {
  return LOCALE_TAG[current];
}
export function translate(key: string, ...values: unknown[]) {
  return translators[current](key, ...values);
}
