import { expect, test } from "@playwright/test";

test("language changes without reload, survives restart and follows the system again", async ({
  page,
}) => {
  await page.goto("/settings#appearance");
  const language = page.locator("#app-language");
  await expect(language.locator("option")).toHaveCount(5);
  await expect(language).toHaveValue("system");
  await page.evaluate(() => {
    document.body.dataset.session = "original";
  });
  for (const [value, tag, title, gallery] of [
    ["en", "en", "Settings", "Gallery"],
    ["zh", "zh-CN", "设置", "图库"],
    ["ja", "ja", "設定", "ギャラリー"],
    ["ko", "ko", "설정", "갤러리"],
  ]) {
    await language.selectOption(value);
    await expect(page.locator("html")).toHaveAttribute("lang", tag);
    await expect(page.locator("h1")).toHaveText(title);
    await expect(page.locator('.rail a[href="/gallery"]')).toHaveText(gallery);
    await expect(page.locator("body")).toHaveAttribute("data-session", "original");
    await expect(page).toHaveTitle(`${title} — ArchiMaker`);
  }
  await language.selectOption("ja");
  await page.reload();
  await expect(language).toHaveValue("ja");
  await expect(page.locator("h1")).toHaveText("設定");
  await language.selectOption("system");
  await expect(page.locator("h1")).toHaveText("설정");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "languages", { value: ["zh-Hans"] });
    window.dispatchEvent(new Event("languagechange"));
  });
  await expect(page.locator("h1")).toHaveText("设置");
});
test.describe("English system", () => {
  test.use({ locale: "en-US" });
  test("localizes search and preserves user text on a language change", async ({ page }) => {
    await page.goto("/generate");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.locator("textarea").first().fill("하늘");
    await page.keyboard.press("Control+k");
    const search = page.locator('.cmdk input, [role="dialog"] input').first();
    await search.fill("Settings");
    await search.press("Enter");
    await page.locator("#app-language").selectOption("zh");
    await page.locator('.rail a[href="/generate"]').click();
    await expect(page.locator("textarea").first()).toHaveValue("하늘");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  });
});
