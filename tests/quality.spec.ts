import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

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

for (const route of routes) {
  test(`production route and navigation: ${route}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
    });
    await page.goto(route);
    await expect(page.locator("main h1")).toBeVisible();
    await page.locator('nav a[href="/gallery"]').click();
    await expect(page).toHaveURL(/\/gallery$/);
    await expect(page.getByRole("heading", { name: "갤러리", exact: true })).toBeVisible();
    await page.locator('nav a[href="/generate"]').click();
    await expect(page.getByRole("textbox").first()).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("camera and command palette work with keyboard and preserve zoom", async ({ page }) => {
  await page.goto("/generate");
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("combobox")).toBeFocused();
  await page.keyboard.press("Control+1");
  await expect(page).toHaveURL(/\/generate$/);
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: /카메라.*구도/ })
    .first()
    .click();
  const compass = page.locator(".plan-compass-svg");
  await compass.focus();
  const original = await compass.getAttribute("aria-label");
  await page.keyboard.press("ArrowRight");
  await expect(compass).not.toHaveAttribute("aria-label", original!);
  const orbit = page.locator(".camera-orbit-wrap");
  const wheel = await orbit.evaluate((element) => {
    const regular = new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true });
    element.dispatchEvent(regular);
    const zoom = new WheelEvent("wheel", {
      deltaY: 100,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    element.dispatchEvent(zoom);
    return { handled: regular.defaultPrevented, browserZoom: zoom.defaultPrevented };
  });
  expect(wheel).toEqual({ handled: true, browserZoom: false });
});

// Simulate only the IPC boundary: UI, prompts, image decoding, IndexedDB and
// navigation remain real. No CLI, account, network AI request or quota is used.
declare global {
  interface Window {
    releaseFixtureResult?: () => void;
  }
}

async function desktopFixture(
  page: Page,
  mode: "success" | "failure" | "slow" | "unconfigured" | "direct" = "success",
) {
  const image = readFileSync("docs/eval/assets/guide-1.png").toString("base64");
  await page.addInitScript(
    ({ image, mode }) => {
      let callback = 0;
      if (mode === "direct" && !sessionStorage.getItem("fixture:api-guard"))
        sessionStorage.setItem("fixture:openai", "AB42");
      const keyStatus = () => ({
        openaiConfigured: !!sessionStorage.getItem("fixture:openai"),
        openaiHint: sessionStorage.getItem("fixture:openai"),
        geminiConfigured: !!sessionStorage.getItem("fixture:gemini"),
        geminiHint: sessionStorage.getItem("fixture:gemini"),
      });
      Object.assign(window, {
        isTauri: true,
        __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label: "main" } },
          transformCallback: () => ++callback,
          unregisterCallback: () => {},
          invoke: async (
            command: string,
            args: {
              provider?: "openai" | "gemini";
              apiKey?: string;
              dailyLimit?: number | null;
              stopped?: boolean;
            } = {},
          ) => {
            if (command.startsWith("api_guard_")) {
              const guardSlot = "fixture:api-guard";
              const storedGuard = sessionStorage.getItem(guardSlot);
              const guard = storedGuard
                ? JSON.parse(storedGuard)
                : {
                    dayKey: new Date().toLocaleDateString("sv-SE"),
                    usedToday: mode === "direct" ? 14 : 0,
                    dailyLimit: 200,
                    emergencyStopped: false,
                    consentAccepted: mode === "direct",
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
            if (command === "api_key_status") return keyStatus();
            if (command === "api_key_set" || command === "api_key_delete") {
              if (!args.provider) throw new Error("Missing fixture provider");
              const slot = `fixture:${args.provider}`;
              if (command === "api_key_delete") sessionStorage.removeItem(slot);
              else {
                if (!args.apiKey) throw new Error("Missing fixture input");
                sessionStorage.setItem(slot, args.apiKey.slice(-4));
              }
              return keyStatus();
            }
            if (command === "api_key_test")
              return {
                ok: !!sessionStorage.getItem(`fixture:${args.provider}`),
                provider: args.provider,
                message: "fixture",
                modelCount: 2,
              };
            if (command === "open_official_url" || command === "pick_cli_executable") return null;
            if (command === "codex_models") return [];
            if (command === "codex_status")
              return {
                installed: mode !== "unconfigured",
                path: null,
                account: mode === "unconfigured" ? null : { type: "chatgpt" },
                imageGeneration: mode !== "unconfigured",
                rateLimits: null,
              };
            if (command === "agy_status")
              return { installed: false, loggedIn: false, models: [], error: null };
            if (["codex_run", "agy_run", "openai_api_run", "gemini_api_run"].includes(command)) {
              if (mode === "failure")
                throw { code: "test_failure", message: "테스트 렌더링 실패: 다시 시도하세요." };
              if (mode === "slow")
                await new Promise<void>((resolve) => {
                  window.releaseFixtureResult = resolve;
                });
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
    { image, mode },
  );
}

test("generation, persistent gallery, image handoff and confirmed deletion", async ({ page }) => {
  await desktopFixture(page);
  await page.goto("/generate");
  await page.getByRole("textbox").first().fill("회귀 검증용 콘크리트 주택");
  await page.locator(".run-btn").click();
  await expect(page.getByRole("img", { name: "결과 1", exact: true })).toBeVisible();
  await page.locator('nav a[href="/gallery"]').click();
  await expect(page.locator(".gallery-item")).toHaveCount(1);
  await page.reload();
  await expect(page.locator(".gallery-item")).toHaveCount(1);
  await page.getByRole("searchbox", { name: "프롬프트 검색" }).fill("없는 단어");
  await expect(page.locator(".gallery-item")).toHaveCount(0);
  await page.getByRole("searchbox", { name: "프롬프트 검색" }).fill("");
  await page.locator(".gallery-item").first().click();
  await page.getByRole("button", { name: "보내기", exact: true }).click();
  await page.getByRole("menuitem", { name: /변환/ }).click();
  await expect(page).toHaveURL(/\/transform\?from=/);
  await expect(page.getByRole("img", { name: "원본", exact: true })).toBeVisible();
  await page.locator('nav a[href="/gallery"]').click();
  await page.locator(".gallery-item").first().click();
  await page.getByRole("button", { name: "삭제", exact: true }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "취소", exact: true }).click();
  await expect(page.locator(".gallery-item")).toHaveCount(1);
  await page.getByRole("button", { name: "삭제", exact: true }).click();
  await confirm.getByRole("button", { name: "삭제", exact: true }).click();
  await expect(page.locator(".gallery-item")).toHaveCount(0);
});

test("failed generation reports a recoverable error and keeps the prompt", async ({ page }) => {
  await desktopFixture(page, "failure");
  await page.goto("/generate");
  const prompt = page.getByRole("textbox").first();
  await prompt.fill("실패 후 유지할 주택 설계");
  await page.locator(".run-btn").click();
  await expect(
    page.getByText("테스트 렌더링 실패: 다시 시도하세요.", { exact: true }),
  ).toBeVisible();
  await expect(prompt).toHaveValue("실패 후 유지할 주택 설계");
  await expect(page.locator(".run-btn")).toBeEnabled();
});

test("cancelled generation cannot save a late result", async ({ page }) => {
  await desktopFixture(page, "slow");
  await page.goto("/generate");
  await page.getByRole("textbox").first().fill("취소할 주택 설계");
  await page.locator(".run-btn").click();
  await page.waitForFunction(() => typeof window.releaseFixtureResult === "function");
  await page.getByRole("button", { name: "취소", exact: true }).click();
  await expect(page.locator(".run-btn")).toBeEnabled();
  await page.evaluate(async () => {
    window.releaseFixtureResult?.();
    await new Promise(requestAnimationFrame);
  });
  await expect(page.getByRole("img", { name: "결과 1", exact: true })).toHaveCount(0);
  await page.locator('nav a[href="/gallery"]').click();
  await expect(page.locator(".gallery-item")).toHaveCount(0);
});

test("3D scene supports mass editing, duplication and deletion", async ({ page }) => {
  await page.goto("/scene3d");
  const objects = page.getByRole("listbox", { name: "장면 객체" }).getByRole("option");
  await expect(page.getByRole("application", { name: "3D 장면 뷰포트" })).toBeVisible();
  await expect(objects.first()).toBeVisible();
  const initial = await objects.count();
  await page.getByRole("button", { name: "박스 매스", exact: true }).click();
  await expect(objects).toHaveCount(initial + 1);
  await page.getByRole("spinbutton", { name: "실제 높이" }).fill("12");
  await page.getByRole("spinbutton", { name: "실제 높이" }).press("Enter");
  await expect(objects.filter({ hasText: "12 m" })).toHaveCount(1);
  await page.getByRole("button", { name: "복제", exact: true }).click();
  await expect(objects).toHaveCount(initial + 2);
  await page.getByRole("button", { name: "삭제", exact: true }).click();
  const confirm = page.getByRole("alertdialog", { name: "선택한 객체를 삭제할까요?" });
  await expect(confirm).toBeVisible();
  await expect(objects).toHaveCount(initial + 2);
  await confirm.getByRole("button", { name: "삭제", exact: true }).click();
  await expect(objects).toHaveCount(initial + 1);
  await page.locator('input[type="file"][accept*=".obj"]').setInputFiles({
    name: "quality-pyramid.obj",
    mimeType: "text/plain",
    buffer: Buffer.from(
      "o pyramid\nv 0 0 0\nv 2 0 0\nv 0 0 2\nv 0 3 0\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 3 1 4\n",
    ),
  });
  await expect(objects.filter({ hasText: "quality-pyramid" })).toHaveCount(1);
});

test("mask brush supports drawing, undo and clear", async ({ page }) => {
  await page.goto("/inpaint");
  await page
    .locator('.canvas input[type="file"]')
    .first()
    .setInputFiles("docs/eval/assets/guide-1.png");
  const canvas = page.locator(".mask-canvas");
  await expect(canvas).toBeVisible();
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2 + 50, bounds.y + bounds.height / 2 + 20, {
    steps: 5,
  });
  await page.mouse.up();
  await expect(page.locator(".mask-coverage")).toContainText("편집 영역");
  await page.getByRole("button", { name: "실행 취소 (Ctrl+Z)", exact: true }).click();
  await expect(page.locator(".mask-coverage")).toContainText("바꿀 영역을 칠하세요");
  await page.getByRole("button", { name: "마스크 반전", exact: true }).click();
  await expect(page.locator(".mask-coverage")).toContainText("100%");
  await page.getByRole("button", { name: "마스크 모두 지우기", exact: true }).click();
  await expect(page.locator(".mask-coverage")).toContainText("바꿀 영역을 칠하세요");
});

test("mask polygon closes into a filled region and cancels with Escape", async ({ page }) => {
  await page.goto("/inpaint");
  await page
    .locator('.canvas input[type="file"]')
    .first()
    .setInputFiles("docs/eval/assets/guide-1.png");
  const canvas = page.locator(".mask-canvas");
  await expect(canvas).toBeVisible();
  await page.getByRole("button", { name: /다각형/ }).click();
  const b = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) => [b.x + b.width * fx, b.y + b.height * fy] as const;
  await page.mouse.click(...at(0.2, 0.2));
  await page.mouse.click(...at(0.6, 0.2));
  await page.keyboard.press("Escape");
  await expect(page.locator(".mask-poly")).toHaveCount(0);
  for (const [fx, fy] of [
    [0.2, 0.2],
    [0.6, 0.2],
    [0.6, 0.6],
    [0.2, 0.6],
  ] as const) {
    await page.mouse.click(...at(fx, fy));
  }
  await expect(page.locator(".mask-poly circle")).toHaveCount(4);
  await expect(page.locator(".mask-coverage")).toContainText("바꿀 영역을 칠하세요");
  // Clicking the first vertex again closes the shape.
  await page.mouse.click(...at(0.2, 0.2));
  await expect(page.locator(".mask-poly")).toHaveCount(0);
  await expect(page.locator(".mask-coverage")).toContainText("16%");
  await page.getByRole("button", { name: "실행 취소 (Ctrl+Z)", exact: true }).click();
  await expect(page.locator(".mask-coverage")).toContainText("바꿀 영역을 칠하세요");
});

test("uploaded image produces a local control map", async ({ page }) => {
  await page.goto("/control");
  await page
    .locator('.canvas input[type="file"]')
    .first()
    .setInputFiles("docs/eval/assets/guide-1.png");
  await expect(page.getByRole("img", { name: "원본", exact: true })).toBeVisible();
  const map = page.getByRole("img", { name: /Canny.*맵/i });
  await expect(map).toBeVisible();
  await expect
    .poll(() => map.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
});

test("straighten works offline, keeps one result and restores the AI requirement for other edits", async ({
  page,
}) => {
  await page.goto("/transform");
  await page
    .locator('.canvas input[type="file"]')
    .first()
    .setInputFiles("docs/eval/assets/guide-1.png");
  // The section toggle, not the ⓘ beside it that shares the label.
  await page.getByRole("button", { name: "카메라 이동 (실험적) 선택", exact: true }).click();
  await page.getByRole("button", { name: "수직 보정", exact: true }).click();
  await expect(page.locator(".run-btn")).toBeEnabled();
  await expect(
    page
      .getByRole("group", { name: "개수", exact: true })
      .getByRole("button", { name: "4장", exact: true }),
  ).toBeDisabled();
  await page.locator(".run-btn").click();
  await expect(page.getByText("앱 수직 보정 (AI 호출 없음)", { exact: true })).toBeVisible();
  await page.locator('nav a[href="/gallery"]').click();
  await expect(page.locator(".gallery-item")).toHaveCount(1);
  await page.locator('nav a[href="/transform"]').click();
  // Returning preserves the session and offline result; adding an AI edit
  // option restores the AI connection requirement.
  await expect(page.getByText("앱 수직 보정 (AI 호출 없음)", { exact: true })).toBeVisible();
  await expect(page.locator(".run-btn")).toBeEnabled();
  await page.getByRole("button", { name: "가을", exact: true }).click();
  await expect(page.locator(".run-btn")).toBeDisabled();
});

test("storage unavailable still permits in-memory provider selection", async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.getItem = () => {
      throw new Error("Storage unavailable");
    };
    Storage.prototype.setItem = () => {
      throw new Error("Storage unavailable");
    };
  });
  await page.goto("/");
  await expect(page.locator("main h1")).toBeVisible();
  const gemini = page
    .getByRole("group", { name: "AI 공급자 선택" })
    .getByRole("button", { name: /Gemini/ });
  await gemini.click();
  await expect(gemini).toHaveAttribute("aria-pressed", "true");
  await page.locator('nav a[href="/generate"]').click();
  await expect(page.locator("main h1")).toBeVisible();
});

test("first run leads to API key setup, verification and confirmed deletion", async ({ page }) => {
  await desktopFixture(page, "unconfigured");
  await page.goto("/");
  await page.getByRole("link", { name: /AI 연결 시작하기/ }).click();
  await expect(page).toHaveURL(/\/settings#codex$/);
  const section = page.locator("#codex");
  const key = section.getByLabel("OpenAI API 키", { exact: true });
  await key.fill("fixture-only-test-AB42");
  await section.getByRole("button", { name: "저장", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "OpenAI API 사용 요금 및 한도 안내" });
  const accept = dialog.getByRole("button", { name: "동의하고 저장" });
  await expect(accept).toBeDisabled();
  await dialog.getByLabel("일일 직접 API 요청 한도").selectOption({ label: "100회" });
  await dialog
    .getByRole("checkbox", {
      name: "API 과금 방식과 공급자 지출 한도 제한 설정 권장을 확인했습니다.",
    })
    .check();
  await accept.click();
  await expect(section.getByText(/저장됨.*AB42/)).toBeVisible();
  await expect(key).toHaveValue("");
  await page.reload();
  await expect(
    page.locator("#api-guard").getByRole("combobox", { name: "일일 요청 한도" }),
  ).toHaveValue("100");
  await section.getByRole("button", { name: "연결 테스트", exact: true }).click();
  await expect(section.getByText(/연결 테스트 성공/)).toBeVisible();
  await section.getByRole("button", { name: "삭제", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "삭제", exact: true }).click();
  await expect(section.getByText("저장된 키 없음", { exact: true })).toBeVisible();
  await expect(section.getByRole("button", { name: "연결 테스트", exact: true })).toBeDisabled();
});

test("API guard persists daily limit changes and emergency stop until resumed", async ({
  page,
}) => {
  await desktopFixture(page, "direct");
  await page.goto("/settings#api-guard");
  const section = page.locator("#api-guard");
  const limit = section.getByRole("combobox", { name: "일일 요청 한도" });
  const stop = section.getByRole("button", { name: "모든 직접 API 요청 중지" });
  const badge = section.getByText("긴급 중지됨", { exact: true });
  const chip = page.locator("header a[href$='#api-guard']");
  await expect(chip).toHaveText("API 14/200");
  await expect(limit.getByRole("option")).toHaveText([
    "50회",
    "100회",
    "200회",
    "500회",
    "제한 없음",
  ]);
  await limit.selectOption({ label: "제한 없음" });
  await expect(chip).toHaveCount(0);
  await stop.click();
  await expect(badge).toBeVisible();
  await expect(chip).toHaveText("API 중지됨");
  await page.reload();
  await expect(badge).toBeVisible();
  await expect(limit.locator("option:checked")).toHaveText("제한 없음");
  await section.getByRole("button", { name: "직접 API 요청 다시 허용" }).click();
  await expect(badge).toHaveCount(0);
  await expect(chip).toHaveCount(0);
  await expect(stop).toBeEnabled();
});

for (const theme of ["light", "dark"] as const) {
  test(`prompt placeholder meets 4.5:1 contrast in ${theme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto("/generate");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const field = page.locator("textarea[placeholder]").first();
    await expect(field).toBeVisible();
    const ratio = await field.evaluate((el) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d")!;
      const layers: Element[] = [];
      for (let node: Element | null = el; node; node = node.parentElement) layers.unshift(node);
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 1, 1);
      for (const node of layers) {
        ctx.fillStyle = getComputedStyle(node).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
      }
      const luminance = () => {
        const rgb = Array.from(ctx.getImageData(0, 0, 1, 1).data)
          .slice(0, 3)
          .map((v) => {
            const c = v / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
        return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
      };
      const background = luminance();
      const placeholder = getComputedStyle(el, "::placeholder");
      ctx.globalAlpha = Number(placeholder.opacity);
      ctx.fillStyle = placeholder.color;
      ctx.fillRect(0, 0, 1, 1);
      const foreground = luminance();
      return (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
    });
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });
}

test("gallery lightbox keeps the image wider than 200px at a 390px viewport", async ({ page }) => {
  await desktopFixture(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/generate");
  await page.getByRole("textbox").first().fill("갤러리 폭 확인");
  await page.locator(".run-btn").click();
  await expect(page.getByRole("img", { name: "결과 1", exact: true })).toBeVisible();
  await page.goto("/gallery");
  await page.locator(".gallery-item").first().click();
  const image = page.getByRole("dialog").locator(".lightbox-img img");
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((img) => img.getBoundingClientRect().width))
    .toBeGreaterThan(200);
});

test("failed gallery writes leave a downloadable warning across tool navigation", async ({
  page,
}) => {
  await desktopFixture(page);
  await page.addInitScript(() => {
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (stores, mode, options) {
      const names = typeof stores === "string" ? [stores] : Array.from(stores);
      if (this.name === "archimaker" && mode === "readwrite" && names.includes("history"))
        throw new DOMException("Test quota exceeded", "QuotaExceededError");
      return transaction.call(this, names, mode, options);
    };
  });
  await page.goto("/generate");
  await page.getByRole("textbox").first().fill("저장 공간 오류 확인");
  await page.locator(".run-btn").click();
  const warning = page.getByRole("region", { name: "미저장 결과" });
  await expect(warning.getByRole("button", { name: "파일로 저장" })).toBeVisible();
  await page.locator('nav a[href="/gallery"]').click();
  await expect(warning).toContainText("갤러리에 저장하지 못한 결과 1장");
  await expect(warning.getByRole("button", { name: "파일로 저장" })).toBeEnabled();
  await expect(page.locator(".gallery-item")).toHaveCount(0);
});

test("rare user text still loads the full Korean font fallback", async ({ page }) => {
  const fonts: string[] = [];
  page.on("response", (response) => {
    if (response.url().includes("/fonts/") && response.ok()) fonts.push(response.url());
  });
  await page.goto("/generate");
  const prompt = page.getByRole("textbox").first();
  await prompt.fill("뷁힣");
  await expect(prompt).toHaveValue("뷁힣");
  await page.evaluate(() => document.fonts.ready);
  expect(fonts.some((url) => /a002[1357]\.woff2$/.test(url))).toBe(true);
});
