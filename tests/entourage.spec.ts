import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

// Desktop IPC fixture (same pattern as quality.spec.ts): a ready Codex
// connection whose image runs return a fixed PNG and whose analysis runs
// return a fixed scene. Every run's arguments are kept for assertions.
async function entourageFixture(page: Page) {
  const image = readFileSync("docs/eval/assets/guide-1.png").toString("base64");
  const scene = {
    horizonY: 400,
    cameraHeightM: 1.6,
    ground: [
      {
        label: "앞 광장",
        polygon: [
          { x: 0, y: 600 },
          { x: 1000, y: 600 },
          { x: 1000, y: 1000 },
          { x: 0, y: 1000 },
        ],
      },
    ],
    scaleReferences: [],
    confidence: 0.8,
    notes: "보행자 눈높이 2점 투시",
  };
  await page.addInitScript(
    ({ image, scene }) => {
      let callback = 0;
      const runs: unknown[] = [];
      Object.assign(window, {
        isTauri: true,
        __entourageRuns: runs,
        __TAURI_INTERNALS__: {
          transformCallback: () => ++callback,
          unregisterCallback: () => {},
          invoke: async (
            command: string,
            args: { req?: { wantImage?: boolean; prompt?: string } } = {},
          ) => {
            if (command === "api_key_status")
              return {
                openaiConfigured: false,
                openaiHint: null,
                geminiConfigured: false,
                geminiHint: null,
              };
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
              runs.push(args.req);
              return args.req?.wantImage
                ? {
                    images: [{ data: image, mimeType: "image/png" }],
                    text: "",
                    revisedPrompts: [],
                    model: "fixture",
                  }
                : { images: [], text: JSON.stringify(scene), revisedPrompts: [], model: "fixture" };
            }
            // The frameless window's own buttons ask whether it is maximized.
            if (command.startsWith("plugin:window|")) return false;
            if (command.endsWith("_cancel") || command.startsWith("plugin:event|")) return 1;
            throw new Error(`Unexpected IPC command: ${command}`);
          },
        },
      });
    },
    { image, scene },
  );
}

const illustrations = [
  ["person-walk", 42],
  ["person-stand", 32],
  ["child", 40],
  ["group", 105],
  ["bike", 100],
  ["car", 280],
  ["tree-broad", 80],
  ["tree-conifer", 42],
  ["shrub", 150],
] as const;

for (const theme of ["light", "dark"] as const) {
  test(`entourage: nine palette illustrations render in ${theme} mode`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("requestfailed", (request) => errors.push(request.url()));
    page.on("response", (response) => {
      if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
    });
    await page.emulateMedia({ colorScheme: theme });
    await page.goto("/entourage");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

    const palette = page.getByRole("group", { name: "배치할 종류" });
    await palette.scrollIntoViewIfNeeded();
    const icons = palette.locator('img[alt=""][aria-hidden="true"][draggable="false"]');
    await expect(icons).toHaveCount(9);
    await expect
      .poll(() =>
        icons.evaluateAll((images: HTMLImageElement[]) =>
          images.map((img) =>
            img.complete && img.naturalWidth > 0 ? img.getAttribute("src") : null,
          ),
        ),
      )
      .toEqual(illustrations.map(([id]) => `/entourage/${id}.png`));
    for (const icon of await icons.all()) {
      await expect(icon).toBeVisible();
      await expect(icon).toHaveCSS("height", "56px");
      await expect(icon).toHaveCSS("object-fit", "contain");
    }
    const tree = palette.getByRole("button", { name: "활엽수 6.0 m", exact: true });
    await tree.click();
    await expect(tree).toHaveAttribute("aria-pressed", "true");
    expect(errors).toEqual([]);
  });
}

test("entourage: changing a placement keeps its thumbnail and scale in sync", async ({ page }) => {
  await entourageFixture(page);
  await page.goto("/entourage");
  await page
    .locator('.canvas input[type="file"]')
    .first()
    .setInputFiles("docs/eval/assets/guide-1.png");
  const frame = page.locator(".ent-frame");
  await expect(frame).toBeVisible();
  const box = (await frame.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.68);
  await expect(frame.locator(".ent-ghost svg")).toHaveAttribute("viewBox", "0 0 42 100");
  await page.mouse.down();
  await page.mouse.up();

  const icon = page.locator(".ent-row img.ent-row-shape");
  const shape = frame.locator(".ent-item svg");
  await expect(icon).toHaveCSS("width", "32px");
  await expect(icon).toHaveCSS("height", "32px");
  await expect(icon).toHaveCSS("object-fit", "contain");
  for (const [id, width] of illustrations) {
    await page.getByRole("combobox", { name: "1번 종류" }).selectOption(id);
    await expect(icon).toHaveAttribute("src", `/entourage/${id}.png`);
    await expect
      .poll(() => icon.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
      .toBe(true);
    await expect(shape).toHaveAttribute("viewBox", `0 0 ${width} 100`);
    await expect(shape).toHaveAttribute("preserveAspectRatio", "none");
    await expect(shape.locator("path").first()).toHaveCSS("vector-effect", "non-scaling-stroke");
  }
});

test("entourage: place on the ground, adjust, and draw into the boxes", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await entourageFixture(page);
  await page.goto("/entourage");
  await page
    .locator('.canvas input[type="file"]')
    .first()
    .setInputFiles("docs/eval/assets/guide-1.png");

  const frame = page.locator(".ent-frame");
  await expect(frame).toBeVisible();
  const box = (await frame.boundingBox())!;
  const at = (fx: number, fy: number) =>
    page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);

  // Default horizon is the middle: a click above it is refused with a hint.
  await at(0.5, 0.2);
  await expect(page.getByText(/눈높이 선\(지평선\) 아래 바닥을 클릭하세요/)).toBeVisible();
  await expect(page.locator(".ent-item")).toHaveCount(0);

  // Two people at different depths: the nearer one is drawn larger.
  await at(0.3, 0.95);
  await at(0.75, 0.65);
  const items = page.locator(".ent-item");
  await expect(items).toHaveCount(2);
  const near = (await items.nth(0).boundingBox())!;
  const far = (await items.nth(1).boundingBox())!;
  expect(near.height).toBeGreaterThan(far.height * 2);

  // Another kind from the palette.
  await page.getByRole("button", { name: /^활엽수/ }).click();
  await at(0.5, 0.8);
  await expect(items).toHaveCount(3);

  // The last placement is selected; Delete removes it (keyboard path).
  await items.nth(2).focus();
  await page.keyboard.press("Delete");
  await expect(items).toHaveCount(2);
  await expect(page.getByText("배치 2 / 12")).toBeVisible();

  // Notes are per placement.
  await page.getByRole("button", { name: /^1번 선택/ }).click();
  await page.getByRole("textbox", { name: "1번 메모" }).fill("빨간 코트를 입은 여성");

  // The horizon slider moves the line and resizes boxes.
  const before = (await items.nth(0).boundingBox())!.height;
  await page.getByRole("slider", { name: "눈높이 선(지평선) 위치" }).focus();
  await page.keyboard.press("Shift+ArrowUp");
  await expect.poll(async () => (await items.nth(0).boundingBox())!.height).toBeGreaterThan(before);

  // AI scene analysis sets the horizon and shows the ground area.
  await page.getByRole("button", { name: /AI로 지평선·눈높이 찾기/ }).click();
  await expect(page.getByText("보행자 눈높이 2점 투시")).toBeVisible();
  await expect(page.locator(".ent-ground polygon")).toHaveCount(1);
  await expect(page.getByRole("slider", { name: "눈높이 선(지평선) 위치" })).toHaveAttribute(
    "aria-valuenow",
    "40",
  );

  await page.locator(".run-btn").click();
  await expect(page.getByRole("img", { name: "결과", exact: true })).toBeVisible();
  const prompt = await page.evaluate(() => {
    const runs = (
      window as unknown as { __entourageRuns: { prompt?: string; wantImage?: boolean }[] }
    ).__entourageRuns;
    return runs.filter((r) => r.wantImage).at(-1)?.prompt ?? "";
  });
  expect(prompt).toContain("these 2 objects");
  expect(prompt).toContain("빨간 코트를 입은 여성");
  expect(prompt).toContain("Leave no red marks");
  expect(errors).toEqual([]);
});
