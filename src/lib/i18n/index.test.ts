import { describe, expect, it } from "vitest";
import { loadLocale, preference, resolveLocale, translators } from "./index";
import messages from "./messages.json";

describe("display language", () => {
  it("follows supported system locales in order and respects explicit overrides", () => {
    expect(preference("unknown")).toBe("system");
    expect(preference(null)).toBe("system");
    expect(resolveLocale("system", ["fr", "zh-Hant-TW", "ko"])).toBe("zh");
    expect(resolveLocale("system", ["ja_JP"])).toBe("ja");
    expect(resolveLocale("system", ["de-DE"])).toBe("en");
    expect(resolveLocale("ko", ["en-US"])).toBe("ko");
  });

  it("keeps Korean content and braces inside interpolated values intact", async () => {
    await loadLocale("en");
    expect(translators.en("{0} 작업 파일 저장", "A")).toBe("Save A project file");
    expect(translators.en("{0} 작업 파일 저장", "하늘 {1}")).toContain("하늘 {1}");
    expect(translators.ko("{0}장", 3)).toBe("3장");
  });

  it.each(["en", "zh", "ja"] as const)("keeps the %s chunk synchronized", async (locale) => {
    const column = { en: 0, zh: 1, ja: 2 }[locale];
    const { default: dictionary } = await import(`./locales/${locale}.json`);
    const entries = Object.entries(messages).map(([key, row]) => [key, row[column]]);
    expect(dictionary).toEqual(Object.fromEntries(entries));
    await loadLocale(locale);
    for (const [key, expected] of entries) expect(translators[locale](key)).toBe(expected);
    expect(translators[locale]("constructor")).toBe("constructor");
  });

  it("has a complete translation and matching placeholders for every message", () => {
    const slots = (text: string) => (text.match(/\{\d+\}/g) ?? []).sort().join(",");
    const broken = Object.entries(messages).filter(
      ([key, row]) =>
        row.length !== 3 || row.some((value) => !value.trim() || slots(value) !== slots(key)),
    );
    expect(broken).toEqual([]);
  });
});
