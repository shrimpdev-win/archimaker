import { mkdir, writeFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "@playwright/test";
import { verifyPreview } from "./build-freshness.mjs";

const baseURL = process.env.QUALITY_BASE_URL ?? "http://127.0.0.1:43123";
await verifyPreview(baseURL);
const output = process.env.QUALITY_UI_OUTPUT ?? "quality-results/ui";
const routes = [
  "/",
  "/generate",
  "/describe",
  "/inpaint",
  "/control",
  "/transform",
  "/entourage",
  "/layers",
  "/scene3d",
  "/gallery",
  "/settings",
];
const viewports = [
  { width: 1440, height: 900 },
  { width: 1024, height: 680 },
  { width: 390, height: 844 },
];
const cases = [
  ...routes.map((route) => ({ route, state: "default" })),
  { route: "/generate", state: "camera" },
  { route: "/generate", state: "palette" },
];
const browser = await chromium.launch({
  channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome",
  headless: true,
});
const results = [];
await mkdir(output, { recursive: true });
try {
  for (const theme of ["light", "dark"]) {
    for (const viewport of viewports) {
      const context = await browser.newContext({ viewport, colorScheme: theme });
      await context.addInitScript((pref) => {
        localStorage.setItem("archimaker:theme", pref);
      }, theme);
      const page = await context.newPage();
      for (const { route, state } of cases) {
        const errors = [];
        const onConsole = (message) => {
          if (message.type() === "error") errors.push(message.text());
        };
        const onPageError = (error) => errors.push(error.message);
        page.on("console", onConsole);
        page.on("pageerror", onPageError);
        const response = await page.goto(`${baseURL}${route}`, { waitUntil: "networkidle" });
        await page.locator("h1").waitFor();
        await page.evaluate(() => document.fonts.ready);
        if (route === "/scene3d") {
          await page.locator(".scene3d-mount canvas").waitFor();
        }
        if (state === "camera") {
          await page
            .getByRole("button", { name: /카메라.*구도/ })
            .first()
            .click();
          await page.locator(".plan-compass-svg").focus();
        } else if (state === "palette") {
          await page.keyboard.press("Control+k");
          await page.getByRole("combobox", { name: "도구 및 명령 검색" }).waitFor();
        }
        await page.evaluate(async () => {
          await Promise.allSettled(
            document
              .getAnimations()
              .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
              .map((animation) => animation.finished),
          );
        });
        // This app has no frames. Direct axe.run avoids partial-result JSON
        // transport errors in axe-playwright's cross-frame collector.
        const audit = await new AxeBuilder({ page }).setLegacyMode().analyze();
        const overflow = await page.evaluate(() => {
          const main = document.querySelector("main");
          return {
            document: document.documentElement.scrollWidth > window.innerWidth + 1,
            main: main ? main.scrollWidth > main.clientWidth + 1 : false,
          };
        });
        const name = `${route.slice(1) || "home"}${state === "default" ? "" : `-${state}`}-${theme}-${viewport.width}`;
        await page.screenshot({ path: `${output}/${name}.png` });
        page.off("console", onConsole);
        page.off("pageerror", onPageError);
        const result = {
          route,
          state,
          theme,
          viewport,
          status: response?.status(),
          passes: audit.passes.length,
          violations: audit.violations.map(({ id, impact, description, nodes }) => ({
            id,
            impact,
            description,
            nodes: nodes.map(({ target, html, failureSummary }) => ({
              target,
              html,
              failureSummary,
            })),
          })),
          overflow,
          errors: [...new Set(errors)],
        };
        results.push(result);
        await writeFile(`${output}/${name}.json`, JSON.stringify(result, null, 2));
        console.log(
          JSON.stringify({
            route,
            state,
            theme,
            width: viewport.width,
            violations: result.violations.map((v) => v.id),
            overflow,
            errors: result.errors,
          }),
        );
      }
      await context.close();
    }
  }
} finally {
  const summary = { browser: browser.version(), baseURL, results };
  await writeFile(`${output}/summary.json`, JSON.stringify(summary, null, 2));
  await browser.close();
}
if (
  results.length !== cases.length * viewports.length * 2 ||
  results.some(
    (r) =>
      r.status !== 200 ||
      r.violations.length ||
      r.errors.length ||
      r.overflow.document ||
      r.overflow.main,
  )
) {
  process.exitCode = 1;
}
