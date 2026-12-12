import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

// "말로 영역 찾기" on /inpaint. Only the IPC boundary is simulated (same
// pattern as quality.spec.ts): a Codex subscription connection whose analysis
// call (`codex_run` with an outputSchema) answers with fixed regions in the
// 0–1000 wire format. No CLI, account or quota is used.

const REGIONS = {
  regions: [
    {
      label: "창문 1",
      group: "",
      box: { ymin: 200, xmin: 100, ymax: 500, xmax: 400 },
      polygon: [
        { x: 100, y: 200 },
        { x: 400, y: 200 },
        { x: 400, y: 500 },
        { x: 100, y: 500 },
      ],
      confidence: 0.9,
    },
    {
      label: "창문 2",
      group: "",
      box: { ymin: 200, xmin: 600, ymax: 500, xmax: 900 },
      // No usable outline: the box becomes the region.
      polygon: [],
      confidence: 0.62,
    },
  ],
};

async function regionFixture(page: Page) {
  const image = readFileSync("docs/eval/assets/guide-1.png").toString("base64");
  await page.addInitScript(
    ({ image, regions }) => {
      let callback = 0;
      const keyStatus = {
        openaiConfigured: false,
        openaiHint: null,
        geminiConfigured: false,
        geminiHint: null,
      };
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => ++callback,
          unregisterCallback: () => {},
          invoke: async (
            command: string,
            args: { req?: { prompt?: string; outputSchema?: unknown } } = {},
          ) => {
            if (command === "api_key_status") return keyStatus;
            if (command === "open_official_url" || command === "pick_cli_executable") return null;
            if (command === "codex_models") return [];
            if (command === "codex_status")
              return {
                installed: true,
                path: null,
                account: { type: "chatgpt" },
                imageGeneration: true,
                rateLimits: null,
              };
            if (command === "agy_status")
              return { installed: false, loggedIn: false, models: [], error: null };
            if (command === "codex_run") {
              const req = args.req ?? {};
              if (req.outputSchema) {
                const found = (req.prompt ?? "").includes("없는 물체") ? { regions: [] } : regions;
                return {
                  images: [],
                  text: JSON.stringify(found),
                  revisedPrompts: [],
                  model: "fixture",
                };
              }
              return {
                images: [{ data: image, mimeType: "image/png" }],
                text: "",
                revisedPrompts: [],
                model: "fixture",
              };
            }
            // The frameless window's own buttons ask whether it is maximized.
            if (command.startsWith("plugin:window|")) return false;
            if (command.endsWith("_cancel") || command.startsWith("plugin:event|")) return 1;
            throw new Error(`Unexpected IPC command: ${command}`);
          },
        },
      });
    },
    { image, regions: REGIONS },
  );
}

test("find regions in words, paint them into the mask and run the edit", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await regionFixture(page);
  await page.goto("/inpaint");
  await page
    .locator('.canvas input[type="file"]')
    .first()
    .setInputFiles("docs/eval/assets/guide-1.png");
  await expect(page.locator(".mask-canvas")).toBeVisible();

  await page.getByRole("textbox", { name: "편집 지시" }).fill("창문을 아치형 목재 창호로 바꿔줘");
  const run = page.locator(".run-btn");
  await expect(run).toBeDisabled();

  const query = page.getByRole("textbox", { name: "찾을 영역" });
  await query.fill("창문 전부");
  await query.press("Enter");

  const first = page.getByRole("button", { name: "창문 1, 확신도 90%" });
  const second = page.getByRole("button", { name: "창문 2, 확신도 62%" });
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(second).toHaveAttribute("aria-pressed", "true");
  // Focus continues at the first result, and the result is announced.
  await expect(first).toBeFocused();
  await expect(page.locator('.rf-root [aria-live="polite"]')).toHaveText(
    "'창문 전부' 영역 2개를 찾았습니다.",
  );
  // Halo + line per region, drawn over the mask; the mask itself is untouched.
  await expect(page.locator(".rf-overlay g")).toHaveCount(2);
  await expect(page.locator(".rf-overlay g.on")).toHaveCount(2);
  await expect(page.locator(".mask-coverage")).toContainText("바꿀 영역을 칠하세요");

  // Hover highlights the outline on the canvas; toggling deselects it.
  await first.hover();
  await expect(page.locator(".rf-overlay g.hot")).toHaveCount(1);
  await second.click();
  await expect(second).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".rf-overlay g.off")).toHaveCount(1);
  await second.click();

  // Keyboard reaches the add action like any button.
  await page.getByRole("button", { name: "마스크에 추가" }).focus();
  await page.keyboard.press("Enter");
  // Two 30%×30% windows → 18% of the image (anti-aliased edges may round to 19%).
  await expect(page.locator(".mask-coverage")).toContainText(/1[89]%/);
  await expect(run).toBeEnabled();

  // One undo step reverts the whole add.
  await page.getByRole("button", { name: "실행 취소 (Ctrl+Z)", exact: true }).click();
  await expect(page.locator(".mask-coverage")).toContainText("바꿀 영역을 칠하세요");
  await expect(run).toBeDisabled();
  await page.getByRole("button", { name: "마스크에 추가" }).click();
  await expect(run).toBeEnabled();
  // Subtracting the same outlines leaves no stray edge pixels behind.
  await page.getByRole("button", { name: "마스크에서 빼기" }).click();
  await expect(page.locator(".mask-coverage")).toContainText("바꿀 영역을 칠하세요");
  await page.getByRole("button", { name: "마스크에 추가" }).click();
  await expect(run).toBeEnabled();

  await run.click();
  await expect(page.getByRole("img", { name: "결과", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "목록 지우기" }).click();
  await expect(page.locator(".rf-overlay")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("region search reports when nothing is found", async ({ page }) => {
  await regionFixture(page);
  await page.goto("/inpaint");
  await page
    .locator('.canvas input[type="file"]')
    .first()
    .setInputFiles("docs/eval/assets/guide-1.png");
  await expect(page.locator(".mask-canvas")).toBeVisible();
  const query = page.getByRole("textbox", { name: "찾을 영역" });
  await query.fill("없는 물체");
  await page.getByRole("button", { name: "찾기", exact: true }).click();
  await expect(page.getByText(/찾지 못했습니다\. 다른 말로 다시 찾아 보세요/)).toBeVisible();
  await expect(page.locator(".rf-list")).toHaveCount(0);
  // Nothing found: focus goes back to the query box to try other words.
  await expect(query).toBeFocused();
});

test("region search waits for an analysis connection", async ({ page }) => {
  // No fixture: the static preview has no desktop connection.
  await page.goto("/inpaint");
  await page
    .locator('.canvas input[type="file"]')
    .first()
    .setInputFiles("docs/eval/assets/guide-1.png");
  await expect(page.locator(".mask-canvas")).toBeVisible();
  await page.getByRole("textbox", { name: "찾을 영역" }).fill("하늘");
  await expect(page.getByRole("button", { name: "찾기", exact: true })).toBeDisabled();
  await expect(page.getByText(/분석 연결이 준비되어야/)).toBeVisible();
});
