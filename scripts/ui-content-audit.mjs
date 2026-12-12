import { mkdir, readFile, writeFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { chromium, expect } from "@playwright/test";
import { verifyPreview } from "./build-freshness.mjs";

const output = process.env.QUALITY_CONTENT_OUTPUT ?? "quality-results/ui-content";
const baseURL = process.env.QUALITY_BASE_URL ?? "http://127.0.0.1:43123";
await verifyPreview(baseURL);
const fixturePath = "docs/eval/assets/guide-1.png";
const image = (await readFile(fixturePath)).toString("base64");
const results = [];
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome",
  headless: true,
});
try {
  for (const theme of ["light", "dark"]) {
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      const context = await browser.newContext({ viewport, colorScheme: theme });
      // Only the native IPC boundary is simulated; all rendering, image work,
      // history storage and UI interactions execute in the production export.
      await context.addInitScript(
        ({ image, theme }) => {
          localStorage.setItem("archimaker:theme", theme);
          let callback = 0;
          Object.assign(window, {
            isTauri: true,
            __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
            __TAURI_INTERNALS__: {
              metadata: { currentWindow: { label: "main" } },
              transformCallback: () => ++callback,
              unregisterCallback: () => {},
              invoke: async (command, args = {}) => {
                if (command.startsWith("api_guard_")) {
                  const guardSlot = "fixture:api-guard";
                  const storedGuard = sessionStorage.getItem(guardSlot);
                  const guard = storedGuard
                    ? JSON.parse(storedGuard)
                    : {
                        dayKey: new Date().toLocaleDateString("sv-SE"),
                        usedToday: 0,
                        dailyLimit: 200,
                        emergencyStopped: false,
                        consentAccepted: false,
                        recent: [],
                      };
                  switch (command) {
                    case "api_guard_status":
                      return guard;
                    case "api_guard_set_daily_limit":
                      guard.dailyLimit = args.dailyLimit;
                      break;
                    case "api_guard_accept_consent":
                      guard.consentAccepted = true;
                      guard.dailyLimit = args.dailyLimit;
                      break;
                    case "api_guard_set_emergency_stop":
                      guard.emergencyStopped = args.stopped;
                      break;
                    default:
                      throw new Error(`Unexpected guard command: ${command}`);
                  }
                  sessionStorage.setItem(guardSlot, JSON.stringify(guard));
                  return guard;
                }
                if (command === "api_key_status") {
                  return {
                    openaiConfigured: false,
                    openaiHint: null,
                    geminiConfigured: false,
                    geminiHint: null,
                  };
                }
                if (command === "codex_models") return [];
                if (command === "codex_status") {
                  return {
                    installed: true,
                    account: { type: "chatgpt" },
                    imageGeneration: true,
                    rateLimits: null,
                  };
                }
                if (command === "agy_status") {
                  return { installed: false, loggedIn: false, models: [], error: null };
                }
                if (command === "codex_run") {
                  return {
                    images: [{ data: image, mimeType: "image/png" }],
                    text: "",
                    revisedPrompts: [],
                    model: "fixture",
                  };
                }
                // The frameless window's own buttons ask whether it is maximized.
                if (command.startsWith("plugin:window|")) return false;
                if (command.startsWith("plugin:event|")) return 1;
                throw new Error(`Unexpected test IPC command: ${command}`);
              },
            },
          });
        },
        { image, theme },
      );
      const page = await context.newPage();
      let errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      const audit = async (state) => {
        await page.evaluate(() => document.fonts.ready);
        await page.evaluate(async () => {
          await Promise.allSettled(
            document
              .getAnimations()
              .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
              .map((animation) => animation.finished),
          );
        });
        // No iframe content exists; use axe.run without cross-frame transport.
        const axe = await new AxeBuilder({ page }).setLegacyMode().analyze();
        const overflow = await page.evaluate(() => ({
          document: document.documentElement.scrollWidth > innerWidth + 1,
          main: (() => {
            const main = document.querySelector("main");
            return main ? main.scrollWidth > main.clientWidth + 1 : false;
          })(),
        }));
        const result = {
          state,
          theme,
          viewport,
          violations: axe.violations.map(({ id, impact, nodes }) => ({
            id,
            impact,
            nodes: nodes.map(({ target, html, failureSummary }) => ({
              target,
              html,
              failureSummary,
            })),
          })),
          errors: [...new Set(errors)],
          overflow,
        };
        results.push(result);
        errors = [];
        const name = `${state}-${theme}-${viewport.width}`;
        await page.screenshot({ path: `${output}/${name}.png` });
        await writeFile(`${output}/${name}.json`, JSON.stringify(result, null, 2));
        console.log(
          JSON.stringify({
            state,
            theme,
            width: viewport.width,
            violations: result.violations.map((v) => v.id),
            errors: result.errors,
            overflow,
          }),
        );
      };

      await page.goto(`${baseURL}/generate`, { waitUntil: "networkidle" });
      await page.getByRole("textbox").first().fill("접근성 검증용 콘크리트 주택과 넓은 정원");
      await page.locator(".run-btn").click();
      await expect(page.getByRole("img", { name: "결과 1", exact: true })).toBeVisible();
      await audit("result");
      await page.locator('nav a[href="/gallery"]').click();
      await page.locator(".gallery-item").first().focus();
      await audit("gallery-focused");
      await page.locator(".gallery-item").first().click();
      await audit("lightbox");
      await page.getByRole("button", { name: "보내기", exact: true }).click();
      await audit("send-menu");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "삭제", exact: true }).click();
      await audit("confirm");
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "취소", exact: true })
        .click();

      for (const route of ["/inpaint", "/control", "/transform", "/describe"]) {
        await page.goto(`${baseURL}${route}`, { waitUntil: "networkidle" });
        await page.locator('.canvas input[type="file"]').first().setInputFiles(fixturePath);
        await expect(page.locator(".source-card")).toBeVisible();
        if (route === "/inpaint") {
          await page.getByRole("button", { name: "마스크 반전", exact: true }).click();
          await expect(page.locator(".mask-coverage")).toContainText("100%");
        }
        await audit(`${route.slice(1)}-input`);
      }
      await context.close();
    }
  }
} finally {
  await writeFile(
    `${output}/summary.json`,
    JSON.stringify({ browser: browser.version(), baseURL, results }, null, 2),
  );
  await browser.close();
}
if (
  results.length !== 36 ||
  results.some(
    (r) => r.violations.length || r.errors.length || r.overflow.document || r.overflow.main,
  )
) {
  process.exitCode = 1;
}
