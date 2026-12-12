"use client";

import { useSyncExternalStore } from "react";

export type ThemePref = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";
type Snapshot = { pref: ThemePref; resolved: ResolvedTheme };

// Key must match THEME_BOOT in app/layout.tsx, which applies the theme
// before first paint so there is no light flash for dark-mode users.
export const THEME_KEY = "archimaker:theme";

const MEDIA = "(prefers-color-scheme: dark)";
const SERVER_SNAPSHOT: Snapshot = { pref: "system", resolved: "light" };
const listeners = new Set<() => void>();
let snapshot: Snapshot | null = null;

function systemTheme(): ResolvedTheme {
  return window.matchMedia(MEDIA).matches ? "dark" : "light";
}

function readPref(): ThemePref {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark" || saved === "system") return saved;
  } catch {
    // Storage can be unavailable (privacy mode); fall through to the OS theme.
  }
  return "system";
}

function apply(pref: ThemePref) {
  const resolved = pref === "system" ? systemTheme() : pref;
  document.documentElement.dataset.theme = resolved;
  snapshot = { pref, resolved };
  for (const l of listeners) l();
}

function ensureInit(): Snapshot {
  if (!snapshot) {
    apply(readPref());
    window.matchMedia(MEDIA).addEventListener("change", () => {
      if (snapshot?.pref === "system") apply("system");
    });
  }
  return snapshot as Snapshot;
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  ensureInit();
  return () => listeners.delete(cb);
}

export function setThemePref(pref: ThemePref) {
  try {
    localStorage.setItem(THEME_KEY, pref);
  } catch (err) {
    // Not persisted, but still applied for this session.
    console.warn("테마 선택을 저장할 수 없어 이 세션에서만 유지합니다.", err);
  }
  apply(pref);
}

// Shared by the app bar toggle, command palette, status bar and settings, so
// all of them stay in sync. The server snapshot keeps the static prerender
// deterministic; the real value arrives right after hydration.
export function useTheme() {
  const snap = useSyncExternalStore(subscribe, ensureInit, () => SERVER_SNAPSHOT);
  return {
    ...snap,
    setPref: setThemePref,
    toggle: () => setThemePref(snap.resolved === "dark" ? "light" : "dark"),
  };
}

export const THEME_LABEL: Record<ThemePref, string> = {
  light: "라이트",
  dark: "다크",
  system: "시스템 설정",
};
