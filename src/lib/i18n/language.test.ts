// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { setLanguage, useTranslate } from "@/components/shell/language";
import * as i18n from "./index";

it("renders the saved locale after loading and ignores stale language selections", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const original = i18n.loadLocale;
  const complete = new Map<i18n.Locale, () => void>();
  const load = vi
    .spyOn(i18n, "loadLocale")
    .mockImplementation((locale) => new Promise<void>((resolve) => complete.set(locale, resolve)));
  function Sample() {
    const tr = useTranslate();
    return tr("확인");
  }
  try {
    await Promise.all([original("en"), original("zh"), original("ja")]);
    localStorage.setItem(i18n.LANGUAGE_KEY, "en");
    await act(async () => root.render(createElement(Sample)));
    expect(container.textContent).toBe("확인");
    await act(async () => complete.get("en")?.());
    expect(container.textContent).toBe("Confirm");
    act(() => {
      setLanguage("zh");
      setLanguage("ja");
    });
    await act(async () => complete.get("ja")?.());
    await act(async () => complete.get("zh")?.());
    expect(document.documentElement.lang).toBe("ja");
    expect(container.textContent).toBe("確認");
    expect(i18n.translate("확인")).toBe("確認");
    act(() => {
      setLanguage("ko");
    });
    expect(container.textContent).toBe("확인");
    expect(load.mock.calls).toEqual([["en"], ["zh"], ["ja"]]);
  } finally {
    act(() => root.unmount());
    localStorage.removeItem(i18n.LANGUAGE_KEY);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
