"use client";

import { useSyncExternalStore } from "react";
import {
  LANGUAGE_KEY,
  type LanguagePreference,
  LOCALE_TAG,
  type Locale,
  loadLocale,
  preference,
  resolveLocale,
  setActiveLocale,
  translators,
} from "@/lib/i18n";

type Snapshot = { pref: LanguagePreference; locale: Locale };
const initial: Snapshot = { pref: "system", locale: "ko" };
let state = initial;
let generation = 0;
const listeners = new Set<() => void>();

function apply(pref: LanguagePreference) {
  const locale = resolveLocale(
    pref,
    navigator.languages?.length ? navigator.languages : [navigator.language],
  );
  const mine = ++generation;
  function publish(active: Locale) {
    if (mine !== generation) return;
    setActiveLocale(active);
    document.documentElement.lang = LOCALE_TAG[active];
    state = { pref, locale: active };
    for (const notify of listeners) notify();
  }
  if (locale === "ko" || locale === state.locale) {
    publish(locale);
    return;
  }
  // Keep the previous translator until the new dictionary is ready.
  if (state.pref !== pref) publish(state.locale);
  void loadLocale(locale).then(
    () => publish(locale),
    (error) => {
      if (mine !== generation) return;
      console.warn("Locale load failed", error);
      publish("ko");
    },
  );
}

function syncSystem() {
  if (state.pref === "system") apply("system");
}

function syncStorage(event: StorageEvent) {
  if (event.key === LANGUAGE_KEY || event.key === null) apply(preference(event.newValue));
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  if (listeners.size === 1) {
    window.addEventListener("languagechange", syncSystem);
    window.addEventListener("storage", syncStorage);
    try {
      apply(preference(localStorage.getItem(LANGUAGE_KEY)));
    } catch {
      // The language can still be changed for this session if storage is blocked.
      apply(state.pref);
    }
  }
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      window.removeEventListener("languagechange", syncSystem);
      window.removeEventListener("storage", syncStorage);
    }
  };
}

export function setLanguage(pref: LanguagePreference) {
  apply(pref);
  try {
    localStorage.setItem(LANGUAGE_KEY, pref);
    return true;
  } catch {
    return false;
  }
}

export function useLanguage() {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => initial,
  );
}

export function useTranslate() {
  return translators[useLanguage().locale];
}
