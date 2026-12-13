import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { unpackBits } from "../src/lib/client/psd";

if (process.env.LAYERS_BASE_URL) test.use({ baseURL: process.env.LAYERS_BASE_URL });

// Desktop IPC fixture: deterministic analysis and aligned color planes for
// the CLI and NB3, with save_image captured instead of opening a dialog.
// No CLI, account or quota is used.
type Request = {
  images?: unknown[];
  quality?: string;
  wantImage?: boolean;
  prompt?: string;
  task?: string;
  background?: string;
  outputSchema?: { properties?: { layers?: unknown } };
};
declare global {
  interface Window {
    __layerRuns?: Request[];
    __pauseLayers?: boolean;
    __failResplit?: boolean;
    __saved?: { fileName: string; data: string }[];
  }
}

const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
const region = (label: string, group: string, poly: { x: number; y: number }[]) => ({
  label,
  group,
  box: {
    xmin: Math.min(...poly.map((p) => p.x)),
    ymin: Math.min(...poly.map((p) => p.y)),
    xmax: Math.max(...poly.map((p) => p.x)),
    ymax: Math.max(...poly.map((p) => p.y)),
  },
  polygon: poly,
  confidence: 0.9,
});
const SPLIT = {
  regions: [
    region("하늘", "sky", rect(0, 0, 1000, 450)),
    region("건물", "building", rect(200, 200, 800, 800)),
    region("광장", "ground", rect(0, 700, 1000, 1000)),
    region("보행자", "people", rect(450, 650, 520, 900)),
  ],
};

async function layersFixture(
  page: Page,
  strategy: "cli" | "native" | "single" | "partial" = "cli",
) {
  const image = readFileSync("docs/eval/assets/guide-1.png").toString("base64");
  await page.addInitScript(
    ({ image, split, strategy }) => {
      const gemini = strategy !== "cli";
      localStorage.setItem("archimaker:provider", gemini ? "gemini" : "codex");
      const plan = {
        layers: [
          { id: "bg", name: "빈 광장", description: "plaza", role: "background" },
          { id: "building", name: "콘크리트 건물", description: "concrete house", role: "prop" },
          { id: "tree", name: "오른쪽 소나무", description: "pine tree", role: "prop" },
        ],
      };
      const plane = (index: number, key = false) => {
        const canvas = document.createElement("canvas");
        canvas.width = 160;
        canvas.height = 100;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("No canvas");
        if (key) {
          ctx.fillStyle = "#ff00ff";
          ctx.fillRect(0, 0, 160, 100);
        }
        ctx.fillStyle = ["#144678", "#ea7624", "#00c858"][index];
        ctx.fillRect(
          [0, 20, 90][index],
          [0, 15, 20][index],
          [160, 92, 36][index],
          [100, 65, 65][index],
        );
        return { data: canvas.toDataURL().split(",")[1], mimeType: "image/png" };
      };
      let callback = 0;
      window.__layerRuns = [];
      window.__saved = [];
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => ++callback,
          unregisterCallback: () => {},
          invoke: async (
            command: string,
            args: {
              req?: Request;
              fileName?: string;
              data?: string;
            } = {},
          ) => {
            if (command === "api_key_status")
              return {
                openaiConfigured: false,
                openaiHint: null,
                geminiConfigured: gemini,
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
            if (
              command === "gemini_api_run" ||
              (command === "codex_run" &&
                (args.req?.outputSchema?.properties?.layers ||
                  args.req?.prompt?.includes("full-canvas") ||
                  args.req?.prompt?.includes("background plate")))
            ) {
              const req = args.req ?? {};
              window.__layerRuns?.push(req);
              while (window.__pauseLayers) await new Promise((resolve) => setTimeout(resolve, 30));
              if (!req.wantImage)
                return { images: [], text: JSON.stringify(plan), model: "fixture" };
              const tree = req.prompt?.includes("pine tree");
              if (window.__failResplit) {
                if (req.task === "decompose")
                  return { images: [plane(0)], text: "", model: "fixture" };
                if (req.background === "opaque")
                  return { images: [plane(1)], text: "", model: "fixture" };
                if (tree) throw { code: "daily_limit_reached", message: "한도 초과" };
              }
              if (strategy === "partial" && req.background === "transparent" && tree)
                throw { code: "failed", message: "프랍 생성 실패" };
              const images =
                req.task === "decompose"
                  ? strategy === "native"
                    ? [plane(0), plane(1), plane(2)]
                    : [plane(0)]
                  : req.background === "opaque" || req.prompt?.includes("background plate")
                    ? [plane(0)]
                    : [plane(tree ? 2 : 1, !gemini)];
              return { images, text: "", model: "fixture" };
            }
            if (command === "codex_run") {
              window.__layerRuns?.push(args.req ?? {});
              return args.req?.wantImage
                ? {
                    images: [{ data: image, mimeType: "image/png" }],
                    text: "",
                    revisedPrompts: [],
                    model: "fixture",
                  }
                : { images: [], text: JSON.stringify(split), revisedPrompts: [], model: "fixture" };
            }
            if (command === "save_image") {
              window.__saved?.push({ fileName: args.fileName ?? "", data: args.data ?? "" });
              return `C:\\fixture\\${args.fileName}`;
            }
            // The frameless window's own buttons ask whether it is maximized.
            if (command.startsWith("plugin:window|")) return false;
            if (command.endsWith("_cancel") || command.startsWith("plugin:event|")) return 1;
            throw new Error(`Unexpected IPC command: ${command}`);
          },
        },
      });
    },
    { image, split: SPLIT, strategy },
  );
}

const utf16be = (s: string) => Buffer.from(s, "utf16le").swap16();

test("layers: split, hide a layer, and save a PSD", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await layersFixture(page);
  await page.goto("/layers");
  await page
    .locator('.canvas input[type="file"]')
    .first()
    .setInputFiles("docs/eval/assets/guide-1.png");
  await expect(page.getByRole("img", { name: "원본", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "빠른 윤곽", exact: true }).click();
  await page.locator(".run-btn").click();
  const list = page.getByRole("list", { name: "레이어 목록" });
  await expect(list).toBeVisible();
  // Front layer first; "기타" holds what no outline covered.
  await expect(list.locator(".lyr-label")).toHaveText(["사람", "건물", "지면", "하늘", "기타"]);
  await expectSaved(page);
  await expect(page.getByLabel("프로젝트 이름")).toHaveValue("레이어 분해 (5개)");
  await expect(page.getByRole("img", { name: "보이는 레이어 합성" })).toBeVisible();
  // Only the analysis model ran (no image generation without the restore switch).
  expect(await page.evaluate(() => window.__layerRuns?.map((r) => !!r.wantImage))).toEqual([false]);

  // The eye toggle keeps one name; aria-pressed is the shown state.
  const showPeople = page.getByRole("button", { name: "사람 레이어 보기", exact: true });
  await expect(showPeople).toHaveAttribute("aria-pressed", "true");
  await showPeople.click();
  await expect(showPeople).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "모두 보기" }).click();
  await expect(showPeople).toHaveAttribute("aria-pressed", "true");
  await showPeople.click();
  await expect(showPeople).toHaveAttribute("aria-pressed", "false");

  await page.getByRole("button", { name: "PSD로 저장", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__saved?.length)).toBe(1);
  const saved = (await page.evaluate(() => window.__saved?.[0])) as {
    fileName: string;
    data: string;
  };
  expect(saved.fileName).toMatch(/\.psd$/);
  // "8BPS" + version 1.
  expect(saved.data.startsWith("OEJQUwAB")).toBe(true);
  const psd = Buffer.from(saved.data, "base64");
  // Header: 8-bit RGB, the source size.
  expect(psd.readUInt16BE(22)).toBe(8);
  expect(psd.readUInt16BE(24)).toBe(3);
  // Layer count (abs) after header (26) + two empty sections (8) + two lengths (8).
  expect(Math.abs(psd.readInt16BE(42))).toBe(5);
  for (const name of ["하늘", "지면", "건물", "사람", "기타"])
    expect(psd.includes(utf16be(name))).toBe(true);

  // Selected layer as PNG.
  await list.locator(".lyr-name", { hasText: "건물" }).click();
  await expect(list.locator(".lyr-name", { hasText: "건물" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: /선택 레이어 PNG/ }).click();
  await expect.poll(() => page.evaluate(() => window.__saved?.length)).toBe(2);
  const png = (await page.evaluate(() => window.__saved?.[1])) as {
    fileName: string;
    data: string;
  };
  expect(png.fileName).toBe("archimaker-레이어-건물.png");
  expect(png.data.startsWith("iVBORw0KGgo")).toBe(true);
  expect(errors).toEqual([]);
});

test("layers: quick outline creates localized names and keeps them after a language change", async ({
  page,
}) => {
  await layersFixture(page);
  await page.goto("/settings#appearance");
  await page.locator("#app-language").selectOption("en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.locator('.rail a[href="/layers"]').click();
  await page
    .locator('.canvas input[type="file"]')
    .first()
    .setInputFiles("docs/eval/assets/guide-1.png");
  await page.getByRole("button", { name: "Quick outline", exact: true }).click();
  await page.getByRole("switch", { name: /Restore background when splitting/ }).check();
  await expect(page.locator(".run-btn")).toBeEnabled();
  await page.locator(".run-btn").click();
  const expected = ["People", "Building", "Ground", "Sky", "Other", "Restored background"];
  await expect(page.getByRole("list", { name: "Layer list" }).locator(".lyr-label")).toHaveText(
    expected,
  );
  // The split and the restored backdrop are two separate project writes.
  await expectSaved(page);
  const projectUrl = page.url();
  await page.goto("/settings#appearance");
  await page.locator("#app-language").selectOption("ko");
  await page.goto(projectUrl);
  await expect(page.getByRole("list", { name: "레이어 목록" }).locator(".lyr-label")).toHaveText(
    expected,
  );
});

test("layers: restore the background behind people", async ({ page }) => {
  await layersFixture(page);
  await page.goto("/layers");
  await page
    .locator('.canvas input[type="file"]')
    .first()
    .setInputFiles("docs/eval/assets/guide-1.png");
  await expect(page.getByRole("img", { name: "원본", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "빠른 윤곽", exact: true }).click();
  await page.getByRole("switch", { name: /나눌 때 배경도 복원/ }).check();
  await page.locator(".run-btn").click();
  const list = page.getByRole("list", { name: "레이어 목록" });
  await expect(list.locator(".lyr-label")).toHaveText([
    "사람",
    "건물",
    "지면",
    "하늘",
    "기타",
    "배경(복원)",
  ]);
  // One analysis run, then one masked image edit.
  expect(await page.evaluate(() => window.__layerRuns?.map((r) => !!r.wantImage))).toEqual([
    false,
    true,
  ]);
  await page.getByRole("button", { name: "PSD로 저장", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__saved?.length)).toBe(1);
  const data = await page.evaluate(() => window.__saved?.[0]?.data ?? "");
  const psd = Buffer.from(data, "base64");
  expect(Math.abs(psd.readInt16BE(42))).toBe(6);
  expect(psd.includes(utf16be("배경(복원)"))).toBe(true);

  // Restoring again reuses the split: one more image edit, no new analysis.
  await page.getByRole("switch", { name: /조경도 지우기/ }).check();
  await page.getByRole("button", { name: /배경 다시 복원/ }).click();
  await expect
    .poll(() => page.evaluate(() => window.__layerRuns?.map((r) => !!r.wantImage)))
    .toEqual([false, true, true]);
  await expect(list.locator(".lyr-label")).toHaveCount(6);
  await expectSaved(page);
  await page.reload();
  await expect(list.locator(".lyr-label")).toHaveCount(6);
  await expect(page.getByRole("button", { name: "배경 다시 복원" })).toBeEnabled();
});

async function openStudio(page: Page, strategy: Parameters<typeof layersFixture>[1]) {
  await layersFixture(page, strategy);
  await page.goto("/layers");
  const buffer = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 100;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#144678";
      ctx.fillRect(0, 0, 160, 100);
    }
    return canvas.toDataURL().split(",")[1];
  });
  await page
    .locator('.canvas input[type="file"]')
    .first()
    .setInputFiles({
      name: "source.png",
      mimeType: "image/png",
      buffer: Buffer.from(buffer, "base64"),
    });
  await expect(page.getByRole("button", { name: "AI 정밀 분해", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator(".run-btn")).toBeEnabled();
}
async function confirmIndividualRequests(page: Page) {
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("개별 분리에 3회 추가 요청이 필요합니다.");
  await dialog.getByRole("button", { name: "확인", exact: true }).click();
}

function pixel(page: Page, x: number, y: number) {
  return page
    .locator(".lyr-view")
    .evaluate(
      (c: HTMLCanvasElement, [x, y]) =>
        Array.from(c.getContext("2d")?.getImageData(x, y, 1, 1).data ?? []),
      [x, y],
    );
}
test("layers: native NB3 registration, solo, blend, drag, history and export", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await openStudio(page, "native");
  await page.locator(".run-btn").click();
  const list = page.getByRole("list", { name: "레이어 목록" });
  await expect(list.locator(".lyr-label")).toHaveText([
    "오른쪽 소나무",
    "콘크리트 건물",
    "빈 광장",
  ]);
  await expect(list.locator(".lyr-thumb")).toHaveCount(3);
  expect(await page.evaluate(() => window.__layerRuns?.map((r) => r.task ?? "plan"))).toEqual([
    "plan",
    "decompose",
  ]);
  const eye = page.getByRole("button", { name: "오른쪽 소나무 레이어 보기" });
  const solo = page.getByRole("button", { name: "오른쪽 소나무 단독 보기" });
  await expect.poll(() => pixel(page, 100, 40)).toEqual([0, 200, 88, 255]);
  await eye.click();
  await expect.poll(() => pixel(page, 100, 40)).toEqual([234, 118, 36, 255]);
  await solo.click();
  await expect.poll(() => pixel(page, 1, 1)).toEqual([0, 0, 0, 0]);
  await expect.poll(() => pixel(page, 100, 40)).toEqual([0, 200, 88, 255]);
  await solo.click();
  await expect(eye).toHaveAttribute("aria-pressed", "false");
  await eye.click();
  const opacity = page.getByRole("slider", { name: "불투명도" });
  await opacity.fill("50");
  await expect.poll(() => pixel(page, 100, 40)).toEqual([117, 159, 62, 255]);
  const box = await page.locator(".lyr-view").boundingBox();
  if (!box) throw new Error("Missing canvas");
  await page.mouse.move(box.x + box.width * 0.625, box.y + box.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.4, { steps: 3 });
  await page.mouse.up();
  await expect.poll(() => pixel(page, 100, 40)).toEqual([234, 118, 36, 255]);
  await page.getByRole("button", { name: "위치 초기화" }).click();
  await expect.poll(() => pixel(page, 100, 40)).toEqual([117, 159, 62, 255]);
  await page.getByRole("button", { name: "레이어 아래로" }).click();
  await expect.poll(() => pixel(page, 100, 40)).toEqual([234, 118, 36, 255]);
  await page.getByRole("button", { name: "레이어 위로" }).click();
  await page.getByLabel("선택 레이어 이름").fill("전면 수목");
  await page.getByRole("button", { name: "빈 광장 레이어 보기" }).click();
  await page.getByRole("button", { name: "PSD로 저장", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__saved?.length)).toBe(1);
  const psd = Buffer.from(await page.evaluate(() => window.__saved?.[0]?.data ?? ""), "base64");
  expect(psd.readInt16BE(42)).toBe(-3);
  expect(psd.includes(utf16be("전면 수목"))).toBe(true);
  expect(psd[psd.indexOf("8BIMnorm") + 10] & 2).toBe(2);
  expect(psd[psd.lastIndexOf("8BIMnorm") + 8]).toBe(128);
  await page.getByRole("button", { name: "선택 레이어 PNG" }).click();
  await expect.poll(() => page.evaluate(() => window.__saved?.length)).toBe(2);
  expect(
    await page.evaluate(async () => {
      const img = new Image();
      img.src = `data:image/png;base64,${window.__saved?.[1]?.data}`;
      await img.decode();
      const ctx = document.createElement("canvas").getContext("2d");
      ctx?.drawImage(img, 0, 0);
      return [ctx?.getImageData(1, 1, 1, 1).data[3], ctx?.getImageData(100, 40, 1, 1).data[3]];
    }),
  ).toEqual([0, 128]);
  await page.getByRole("button", { name: "갤러리에 보관" }).click();
  await expect(page.getByText("선택 레이어를 갤러리에 보관했습니다.").first()).toBeVisible();
  await page.locator('a[href="/gallery"]').first().click();
  await expect(page).toHaveURL(/gallery/);
  await page.locator('a[href="/layers"]').first().click();
  await expect(list.locator(".lyr-label").first()).toHaveText("전면 수목");
  await expect(opacity).toHaveValue("50");
  await page.getByLabel("추가 분리할 프랍").fill("벤치");
  await page.getByRole("button", { name: "추가 분리", exact: true }).click();
  await expect(list.locator(".lyr-label").first()).toHaveText("벤치");
  await expectSaved(page);
  await page.getByRole("button", { name: "레이어 삭제" }).click();
  await page.getByRole("button", { name: "삭제", exact: true }).click();
  await expect(list.locator(".lyr-label")).toHaveCount(3);
  await button(page, "프로젝트 저장").click();
  await expectSaved(page);
  await page
    .locator('.inspector input[type="file"]')
    .first()
    .setInputFiles("docs/eval/assets/guide-1.png");
  await expect(list).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("layers: edit the plan, then single NB3 response falls back to individual requests", async ({
  page,
}) => {
  await openStudio(page, "single");
  await page.getByRole("button", { name: "프랍 자동 탐색" }).click();
  await page.getByLabel("프랍 1 이름").fill("왼쪽 건물");
  await page.getByRole("button", { name: "오른쪽 소나무 목록에서 삭제" }).click();
  await page.getByLabel("새 프랍 이름").fill("벤치");
  await page.getByRole("button", { name: "추가", exact: true }).click();
  await page.locator(".run-btn").click();
  await confirmIndividualRequests(page);
  await expect(page.locator(".lyr-label")).toHaveText(["벤치", "왼쪽 건물", "빈 광장"]);
  expect(
    await page.evaluate(() => window.__layerRuns?.map((r) => r.task ?? r.background ?? "plan")),
  ).toEqual(["plan", "decompose", "opaque", "transparent", "transparent"]);
});

test("layers: partial prop error keeps remaining layers", async ({ page }) => {
  await openStudio(page, "partial");
  await page.locator(".run-btn").click();
  await confirmIndividualRequests(page);
  await expect(page.locator(".lyr-label")).toHaveText(["콘크리트 건물", "빈 광장"]);
  const warning = page.getByRole("button", { name: /레이어 경고/ });
  await expect(page.locator(".lyr-warnings")).toBeHidden();
  await warning.click();
  const details = page.getByRole("dialog", { name: /레이어 경고/ });
  await expect(details).toContainText("오른쪽 소나무 분리 실패");
  await page.keyboard.press("Escape");
  await expect(details).toBeHidden();
  await warning.click();
  await details.getByRole("button", { name: "확인" }).click();
  await expect(warning).toHaveCount(0);
  await button(page, "빈 광장 레이어 보기").click();
  await expect(warning).toHaveCount(0);
});

test("layers: CLI chroma matte turns only connected solid background transparent", async ({
  page,
}) => {
  await openStudio(page, "cli");
  await page.locator(".run-btn").click();
  await expect(page.locator(".lyr-label")).toHaveCount(3);
  await expect(page.locator(".lyr-note", { hasText: "매팅" })).toHaveCount(2);
  await page.getByRole("button", { name: "오른쪽 소나무 단독 보기" }).click();
  await expect.poll(() => pixel(page, 1, 1)).toEqual([0, 0, 0, 0]);
  await expect.poll(() => pixel(page, 100, 40)).toEqual([0, 200, 88, 255]);
});

test("layers: finish analysis off screen, then cancel a new extraction without losing edits", async ({
  page,
}) => {
  await openStudio(page, "native");
  await page.evaluate(() => {
    window.__pauseLayers = true;
  });
  await page.locator(".run-btn").click();
  await expect.poll(() => page.evaluate(() => window.__layerRuns?.length)).toBe(1);
  await page.locator('a[href="/gallery"]').first().click();
  await expect(page).toHaveURL(/gallery/);
  await page.evaluate(() => {
    window.__pauseLayers = false;
  });
  await expect.poll(() => page.evaluate(() => window.__layerRuns?.length)).toBe(2);
  await expect(page.locator(".layer-project-card")).toHaveCount(1);
  await page.locator('a[href="/layers"]').first().click();
  await expect(page.locator(".lyr-label")).toHaveCount(3);
  await page.getByLabel("선택 레이어 이름").fill("이름 유지");
  await page.evaluate(() => {
    window.__pauseLayers = true;
  });
  await page.getByLabel("추가 분리할 프랍").fill("앞쪽 의자");
  await page.getByRole("button", { name: "추가 분리", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__layerRuns?.length)).toBe(3);
  await page.locator(".frame-actions").getByRole("button", { name: "취소" }).click();
  await page.evaluate(() => {
    window.__pauseLayers = false;
  });
  await expect(page.locator(".run-btn")).toBeEnabled();
  await expect(page.locator(".lyr-label")).toHaveText(["이름 유지", "콘크리트 건물", "빈 광장"]);
});

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const slider = (page: Page, name: string) => page.getByRole("slider", { name, exact: true });
async function openEnvironment(page: Page) {
  await openStudio(page, "native");
  await page.locator(".run-btn").click();
  await expect(page.locator(".lyr-label").filter({ hasText: "소나무" })).toHaveCount(1);
  await button(page, "환경·조명").click();
}
async function placeLight(page: Page) {
  await button(page, "광원").click();
  await button(page, "캔버스에 광원 찍기").click();
  const canvas = page.locator(".lyr-view");
  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error("Missing canvas");
  await canvas.click({ position: { x: bounds.width * 0.25, y: bounds.height * 0.5 } });
  await page
    .locator(".lyr-marker")
    .dragTo(canvas, { targetPosition: { x: bounds.width * 0.5, y: bounds.height * 0.5 } });
  await expect
    .poll(() =>
      page.locator(".lyr-marker").evaluate((node: HTMLElement) => parseFloat(node.style.left)),
    )
    .toBeCloseTo(50, 0);
  await button(page, "네온 시안").click();
}
test("layers: reload during a batch recovers the last title, visibility and time", async ({
  page,
}) => {
  await openStudio(page, "native");
  await page.locator(".run-btn").click();
  await expectSaved(page);
  await page.getByLabel("프로젝트 이름").fill("바로 다시 열기");
  await button(page, "빈 광장 레이어 보기").click();
  await slider(page, "타임라인 시각").fill("512");
  await page.reload();
  await expect(page.getByLabel("프로젝트 이름")).toHaveValue("바로 다시 열기");
  await expect(slider(page, "타임라인 시각")).toHaveValue("512");
  await expect(button(page, "빈 광장 레이어 보기")).toHaveAttribute("aria-pressed", "false");
  await expectSaved(page);
  await page.reload();
  await expect(slider(page, "타임라인 시각")).toHaveValue("512");
});

test("layers: a rejected project write can be retried without splitting again", async ({
  page,
}) => {
  await openStudio(page, "native");
  await page.evaluate(() => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name, version) {
      if (name === "archimaker-projects") {
        IDBFactory.prototype.open = open;
        throw new DOMException("저장 공간 부족", "QuotaExceededError");
      }
      return open.call(this, name, version);
    };
  });
  await page.locator(".run-btn").click();
  await page.locator(".frame-head").getByRole("button", { name: "저장 실패 · 다시 저장" }).click();
  await expectSaved(page);
  await page.reload();
  await expect(page.locator(".lyr-label")).toHaveCount(3);
});

test("layers: retrying a partial split keeps the original and saves a usable prop in a copy", async ({
  page,
}) => {
  await openStudio(page, "native");
  await page.locator(".run-btn").click();
  await expectSaved(page);
  const original = page.url();
  await page.evaluate(() => {
    window.__failResplit = true;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "projects") {
        IDBObjectStore.prototype.put = put;
        throw new DOMException("저장 공간 부족", "QuotaExceededError");
      }
      return put.apply(this, args);
    };
  });
  await page.locator(".run-btn").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "다시 나누기" }).click();
  await confirmIndividualRequests(page);
  const labels = page.locator(".lyr-label");
  await expect(labels).toHaveText(["콘크리트 건물", "원본 이미지"]);
  await page.locator(".frame-head").getByRole("button", { name: "저장 실패 · 다시 저장" }).click();
  await expectSaved(page);
  await expect(page).not.toHaveURL(original);
  await page.reload();
  await expect(labels).toHaveText(["콘크리트 건물", "원본 이미지"]);
  await page.goto(original);
  await expect(labels).toHaveText(["오른쪽 소나무", "콘크리트 건물", "빈 광장"]);
});

test("layers: navigating to gallery flushes the pending layer stack before download", async ({
  page,
}) => {
  await openStudio(page, "native");
  await page.locator(".run-btn").click();
  await expectSaved(page);
  await page.getByLabel("선택 레이어 이름").fill("새 수목");
  await button(page, "레이어 아래로").click();
  await slider(page, "불투명도").fill("35");
  await page.locator('a[href="/gallery"]').first().click();
  const saving = page.waitForEvent("download");
  await page
    .locator(".layer-project-card")
    .getByRole("button", { name: /작업 파일 저장/ })
    .click();
  const raw = JSON.parse(readFileSync(await (await saving).path(), "utf8"));
  expect(raw.layers[1]).toMatchObject({ name: "새 수목", opacity: 0.35 });
});

for (const method of ["background", "manual"]) {
  test(`layers: failed ${method} write keeps the latest visibility and time`, async ({ page }) => {
    await page.clock.install();
    await openStudio(page, "native");
    await page.locator(".run-btn").click();
    await expectSaved(page);
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === "projects")
          throw new DOMException("저장 공간 부족", "QuotaExceededError");
        return put.apply(this, args);
      };
    });
    await button(page, "빈 광장 레이어 보기").click();
    await slider(page, "타임라인 시각").fill("765");
    const savedUrl = page.url();
    if (method === "manual") await button(page, "프로젝트 저장").click();
    else await page.clock.fastForward(61000);
    await expect(page.locator(".frame-head .lyr-save-error")).toBeVisible();
    if (method === "manual") {
      // Replacing the source does not fire pagehide on the edited project.
      const picker = page.locator('.inspector input[type="file"]').first();
      await picker.setInputFiles("docs/eval/assets/guide-1.png");
      const dialog = page.getByRole("alertdialog");
      await dialog.getByRole("button", { name: "취소" }).click();
      await expect(page.locator(".frame-head .lyr-save-error")).toBeVisible();
      await expect(slider(page, "타임라인 시각")).toHaveValue("765");
      await picker.setInputFiles("docs/eval/assets/guide-1.png");
      await dialog.getByRole("button", { name: "열기" }).click();
      await expect(page.locator(".lyr-label")).toHaveCount(0);
      await page.goto(savedUrl);
    } else await page.reload();
    await expectSaved(page);
    await expect(button(page, "빈 광장 레이어 보기")).toHaveAttribute("aria-pressed", "false");
    await expect(slider(page, "타임라인 시각")).toHaveValue("765");
  });
}

async function expectSaved(page: Page) {
  await expect(page.locator(".frame-head [data-save-state]")).toHaveAttribute(
    "data-save-state",
    "saved",
  );
  await expect(page).toHaveURL(/layers\?project=.+/);
}

test("layers: automatic split survives reload and opens from recent projects and gallery", async ({
  page,
}) => {
  await openStudio(page, "native");
  await page.locator(".run-btn").click();
  await expectSaved(page);
  const url = page.url();
  await page.reload();
  await expect(page.getByLabel("프로젝트 이름")).toHaveValue(
    "콘크리트 건물 · 오른쪽 소나무 분해 (3레이어)",
  );
  await expect(page.locator(".lyr-label")).toHaveCount(3);
  await page.goto("/layers");
  await page.locator(".lyr-recent-card").click();
  await expect(page).toHaveURL(url);
  await expect.poll(() => pixel(page, 100, 40)).toEqual([0, 200, 88, 255]);
  await page.goto("/gallery");
  await button(page, "작업 이어하기").click();
  await expect(page).toHaveURL(url);
  await expect(page.locator(".lyr-label")).toHaveCount(3);
  expect(await page.evaluate(() => window.__layerRuns)).toEqual([]);
});

async function countProjectWrites(page: Page) {
  const writes = await page.evaluateHandle(() => {
    const count = { value: 0 };
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "projects") count.value++;
      return put.apply(this, args);
    };
    return count;
  });
  return () => writes.evaluate((v) => v.value);
}

test("layers: eye and time changes stay quiet and share one background write", async ({ page }) => {
  await page.clock.install();
  await openStudio(page, "native");
  await page.locator(".run-btn").click();
  await expect(page).toHaveURL(/layers\?project=.+/);
  const writes = await countProjectWrites(page);
  const eye = button(page, "빈 광장 레이어 보기");
  await eye.click();
  await page.clock.fastForward(4000);
  await expect(eye).toHaveAttribute("aria-pressed", "false");
  await eye.click();
  await page.clock.fastForward(61000);
  await expect(eye).toHaveAttribute("aria-pressed", "true");
  expect(await writes()).toBe(0);
  await eye.click();
  await page.clock.fastForward(8000);
  await slider(page, "타임라인 시각").fill("864");
  await page.clock.fastForward(10000);
  await slider(page, "타임라인 시각").fill("891");
  await page.clock.fastForward(5000);
  await expect(page.getByText(/^(자동 저장됨|저장 중…)$/)).toHaveCount(0);
  expect(await writes()).toBe(0);
  await page.clock.fastForward(40000);
  await expect.poll(writes).toBe(1);
  await expectSaved(page);
  await page.clock.fastForward(70000);
  expect(await writes()).toBe(1);
  await page.reload();
  await expect(slider(page, "타임라인 시각")).toHaveValue("891");
  await expect(eye).toHaveAttribute("aria-pressed", "false");
});

test("layers: weather, light and slider edits update one project", async ({ page }) => {
  await page.clock.install();
  await openEnvironment(page);
  await button(page, "네온 야경 · 비").click();
  await placeLight(page);
  for (const value of ["15", "360", "838"]) await slider(page, "타임라인 시각").fill(value);
  await expect(page.locator(".lyr-status")).toHaveCount(0);
  await page.clock.fastForward(61000);
  await expectSaved(page);
  const sample = await pixel(page, 80, 50);
  await page.reload();
  await expect(slider(page, "타임라인 시각")).toHaveValue("838");
  await button(page, "환경·조명").click();
  await expect(page.locator(".lyr-marker")).toHaveCount(1);
  await button(page, "날씨").click();
  await expect(page.locator(".lyr-settings")).toHaveCount(2);
  await expect.poll(() => pixel(page, 80, 50)).toEqual(sample);
  await page.goto("/gallery");
  await expect(button(page, "작업 이어하기")).toHaveCount(1);
  await expect(page.getByRole("link", { name: "레이어 이어하기" })).toHaveCount(1);
});

test("layers: solo preview preserves both visible and hidden flags when saving", async ({
  page,
}) => {
  await openStudio(page, "native");
  await page.locator(".run-btn").click();
  await button(page, "콘크리트 건물 레이어 보기").click();
  await button(page, "오른쪽 소나무 단독 보기").click();
  await expect.poll(() => pixel(page, 1, 1)).toEqual([0, 0, 0, 0]);
  await button(page, "프로젝트 저장").click();
  await expectSaved(page);
  await page.reload();
  await expect(button(page, "콘크리트 건물 레이어 보기")).toHaveAttribute("aria-pressed", "false");
  await expect(button(page, "오른쪽 소나무 레이어 보기")).toHaveAttribute("aria-pressed", "true");
  await expect(button(page, "빈 광장 레이어 보기")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => pixel(page, 1, 1)).toEqual([20, 70, 120, 255]);
});

test("layers: archilayer restores original, all planes, plan and environment via gallery and drop", async ({
  page,
}) => {
  await openEnvironment(page);
  await button(page, "네온 야경 · 비").click();
  await placeLight(page);
  await button(page, "레이어").click();
  await button(page, "콘크리트 건물 레이어 보기").click();
  await slider(page, "불투명도").fill("61");
  await page.getByLabel("프로젝트 이름").fill("야경:분해");
  const sample = await pixel(page, 100, 40);
  const originalUrl = page.url();
  const downloading = page.waitForEvent("download");
  await page
    .locator(".frame-head")
    .getByRole("button", { name: /작업 파일 저장/ })
    .click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("야경_분해.archilayer");
  const buffer = readFileSync(await download.path());
  const raw = JSON.parse(buffer.toString());
  expect(raw.source.data).toMatch(/^iVBOR/);
  expect(raw.layers).toHaveLength(3);
  expect(raw.env.weather).toHaveLength(2);
  expect(raw.plan).toHaveLength(3);
  await button(page, "프로젝트 저장").click();
  await expectSaved(page);
  await page.goto("/gallery");
  const choosing = page.waitForEvent("filechooser");
  await button(page, "작업 파일 불러오기").click();
  await (await choosing).setFiles({
    name: "copy.archilayer",
    mimeType: "application/json",
    buffer,
  });
  await expectSaved(page);
  await expect(page).not.toHaveURL(originalUrl);
  await expect(slider(page, "불투명도")).toHaveValue("61");
  await expect(button(page, "콘크리트 건물 레이어 보기")).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => pixel(page, 100, 40)).toEqual(sample);
  await page.goto("/gallery");
  await expect(page.locator(".layer-project-card")).toHaveCount(2);
  const saving = page.waitForEvent("download");
  await page
    .locator(".layer-project-card")
    .first()
    .getByRole("button", { name: /작업 파일 저장/ })
    .click();
  const roundtrip = JSON.parse(readFileSync(await (await saving).path(), "utf8"));
  expect(roundtrip).toEqual({
    ...raw,
    createdAt: roundtrip.createdAt,
    updatedAt: roundtrip.updatedAt,
  });
  await page.goto("/layers");
  const transfer = await page.evaluateHandle((text) => {
    const data = new DataTransfer();
    data.items.add(new File([text], "drop.archilayer"));
    return data;
  }, buffer.toString());
  await page.locator(".dropzone.hero").dispatchEvent("drop", { dataTransfer: transfer });
  await expectSaved(page);
  await expect.poll(() => pixel(page, 100, 40)).toEqual(sample);
  await page.getByLabel("분해 작업 파일", { exact: true }).setInputFiles({
    name: "bad.archilayer",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  });
  await expect(page.getByText(/지원하지 않는 분해 작업 파일/).first()).toBeVisible();
  await expect.poll(() => pixel(page, 100, 40)).toEqual(sample);
});

test("layers: reopen and update a gallery project after a cold start", async ({ page }) => {
  await openEnvironment(page);
  await button(page, "네온 야경 · 비").click();
  await placeLight(page);
  await button(page, "레이어").click();
  await page.getByLabel("프로젝트 이름").fill("저녁 광장");
  await page.getByLabel("선택 레이어 이름").fill("전면 수목");
  await slider(page, "불투명도").fill("73");
  await button(page, "빈 광장 레이어 보기").click();
  const save = page.locator(".frame-head").getByRole("button", { name: "프로젝트 저장" });
  await save.click();
  await expect(page).toHaveURL(/layers\?project=.+/);
  await expect(save).toBeEnabled();
  const url = page.url();
  const expected = await pixel(page, 80, 50);
  // A page navigation discards the module-level editor cache.
  await page.goto("/gallery");
  await button(page, "작업 이어하기").click();
  await expect(page).toHaveURL(url);
  await expect(page.locator(".lyr-list .lyr-label")).toHaveText([
    "전면 수목",
    "콘크리트 건물",
    "빈 광장",
  ]);
  await expect(page.locator(".lyr-thumb")).toHaveCount(3);
  await expect(page.getByLabel("프로젝트 이름")).toHaveValue("저녁 광장");
  await expect(slider(page, "불투명도")).toHaveValue("73");
  await expect(button(page, "빈 광장 레이어 보기")).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => pixel(page, 80, 50)).toEqual(expected);
  await expect(slider(page, "타임라인 시각")).toHaveValue("1252");
  await button(page, "환경·조명").click();
  await expect(page.locator(".lyr-marker")).toHaveCount(1);
  await button(page, "광원").click();
  await expect(button(page, "네온 시안")).toHaveAttribute("aria-pressed", "true");
  await button(page, "날씨").click();
  await expect(page.locator(".lyr-settings")).toHaveCount(2);
  await slider(page, "타임라인 시각").fill("840");
  await save.click();
  await expect(save).toBeEnabled();
  await expect(page).toHaveURL(url);
  await page.goto("/gallery");
  await expect(button(page, "작업 이어하기")).toHaveCount(1);
  await expect(page.getByRole("link", { name: "레이어 이어하기" })).toHaveCount(1);
  await button(page, "작업 이어하기").click();
  await expect(slider(page, "타임라인 시각")).toHaveValue("840");
  await page.locator(".frame-head").getByRole("button", { name: "다른 이름으로 저장" }).click();
  await page.getByLabel("새 프로젝트 이름").fill("광장 사본");
  await button(page, "사본 저장").click();
  await expect(page).not.toHaveURL(url);
  await expect(save).toBeEnabled();
  await page.goto("/gallery");
  await expect(button(page, "작업 이어하기")).toHaveCount(2);
});

test("layers: timeline, markers, grading, preset JSON and composite change real pixels", async ({
  page,
}) => {
  await openEnvironment(page);
  const sample = () => pixel(page, 80, 50);
  const timeline = slider(page, "타임라인 시각");
  await expect.poll(sample).toEqual([234, 118, 36, 255]);
  const raw = await sample();
  await timeline.fill("45");
  await expect.poll(sample).not.toEqual(raw);
  await button(page, "네온 야경 · 비").click();
  await expect(timeline).toHaveValue("1252");
  await expect(page.locator(".lyr-timeline time")).toHaveText("20:52");
  await button(page, "원본 비교").click();
  await expect.poll(sample).toEqual(raw);
  await button(page, "원본 비교").click();
  await expect.poll(sample).not.toEqual(raw);
  const neon = await sample();
  await timeline.fill("735");
  await expect.poll(sample).not.toEqual(neon);
  const noon = await sample();
  await placeLight(page);
  await expect.poll(sample).not.toEqual(noon);
  await button(page, "색감").click();
  const lit = await sample();
  await slider(page, "밝기").fill("-37");
  await expect.poll(sample).not.toEqual(lit);
  const adjusted = await sample();
  await button(page, "프리셋").click();
  await page.getByLabel("프리셋 이름").fill("나의 조명");
  await button(page, "현재 환경 저장").click();
  await button(page, "원본 그대로").click();
  await expect.poll(sample).toEqual(raw);
  await button(page, "나의 조명").click();
  await expect.poll(sample).toEqual(adjusted);
  const download = page.waitForEvent("download");
  await button(page, "JSON 내보내기").click();
  const path = await (await download).path();
  await button(page, "원본 그대로").click();
  await page.getByLabel("환경 JSON 파일").setInputFiles({
    name: "light.json",
    mimeType: "application/json",
    buffer: readFileSync(path),
  });
  await expect(button(page, "나의 조명")).toHaveCount(2);
  await expect.poll(sample).toEqual(adjusted);
  await page.getByLabel("환경 JSON 파일").setInputFiles({
    name: "invalid.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  });
  await expect(page.getByText(/환경 프리셋 형식이/).first()).toBeVisible();
  await expect(button(page, "나의 조명")).toHaveCount(2);
  await expect.poll(sample).toEqual(adjusted);
  await button(page, "내보내기").click();
  await button(page, "합성 이미지 PNG 저장").click();
  await expect.poll(() => page.evaluate(() => window.__saved?.length)).toBe(1);
  expect(
    await page.evaluate(async () => {
      const img = new Image();
      img.src = `data:image/png;base64,${window.__saved?.[0]?.data}`;
      await img.decode();
      const ctx = document.createElement("canvas").getContext("2d");
      ctx?.drawImage(img, 0, 0);
      return Array.from(ctx?.getImageData(80, 50, 1, 1).data ?? []);
    }),
  ).toEqual(adjusted);
  await button(page, "PSD로 저장").click();
  await expect.poll(() => page.evaluate(() => window.__saved?.length)).toBe(2);
  const psd = Buffer.from(await page.evaluate(() => window.__saved?.[1]?.data ?? ""), "base64");
  // Skip both empty metadata sections and the editable layer records.
  const merged = 38 + psd.readUInt32BE(34);
  expect(psd.readUInt16BE(merged)).toBe(1);
  const rows = psd.readUInt16BE(12) * psd.readUInt32BE(14);
  let offset = merged + 2 + rows * 2;
  const rgb: number[] = [];
  for (let i = 0; i < rows; i++) {
    const size = psd.readUInt16BE(merged + 2 + i * 2);
    if (i % 100 === 50) rgb.push(unpackBits(psd.subarray(offset, offset + size), 160)[80]);
    offset += size;
  }
  expect(rgb).toEqual(adjusted.slice(0, 3));
});

test("layers: replace and undo a prop, compare and reuse a relit image via mock IPC", async ({
  page,
}) => {
  await openStudio(page, "native");
  await page.locator(".run-btn").click();
  const sample = () => pixel(page, 120, 40);
  await expect.poll(sample).toEqual([0, 200, 88, 255]);
  await button(page, "적벽돌").click();
  await expect(page.getByLabel("레이어 변환 지시")).toHaveValue(/적벽돌/);
  await button(page, "선택 레이어 AI 변환").click();
  await expect.poll(sample).toEqual([20, 70, 120, 255]);
  await expectSaved(page);
  await button(page, "변환 되돌리기").click();
  await expect.poll(sample).toEqual([0, 200, 88, 255]);
  await button(page, "프로젝트 저장").click();
  await expectSaved(page);
  await button(page, "환경·조명").click();
  await button(page, "골든아워 노을").click();
  await button(page, "AI 실사").click();
  await page.getByLabel("추가 환경 지시").fill("카페 조명 강조");
  await button(page, "균형").click();
  await button(page, "고품질").click();
  await button(page, "AI 실사 환경 적용").click();
  await slider(page, "원본/결과 비교 위치").fill("35");
  const calls = await page.evaluate(() => window.__layerRuns?.map((r) => r.prompt) ?? []);
  expect(calls[2]).toContain("적벽돌");
  expect(calls[3]).toContain("Balanced");
  expect(calls[3]).toContain("카페 조명 강조");
  expect(calls[3]).toContain("Image 2");
  expect(await page.evaluate(() => window.__layerRuns?.[3]?.images?.length)).toBe(2);
  expect(await page.evaluate(() => window.__layerRuns?.[3]?.quality)).toBe("high");
  await button(page, "갤러리에 보관").click();
  await expect(button(page, "갤러리 보관됨")).toBeDisabled();
  await button(page, "파일 저장").click();
  await expect
    .poll(() => page.evaluate(() => window.__saved?.[0]?.fileName))
    .toMatch(/리라이팅\.png$/);
  await button(page, "새 레이어 원본으로 열기").click();
  await button(page, "열기").click();
  await expect(page.locator(".lyr-list")).toHaveCount(0);
  await expect(page.getByRole("img", { name: "원본", exact: true })).toBeVisible();
});

test("layers: preview ticks never write projects and pause joins the edit batch", async ({
  page,
}) => {
  await page.clock.install();
  await openEnvironment(page);
  await button(page, "조명·시간").click();
  await button(page, "실시간").click();
  const time = slider(page, "타임라인 시각");
  await time.fill("630");
  await button(page, "프로젝트 저장").click();
  await expectSaved(page);
  const writes = await countProjectWrites(page);
  await button(page, "재생").click();
  await page.clock.runFor(5300);
  await expect
    .poll(async () => Number(await time.inputValue()), { timeout: 10000 })
    .toBeGreaterThanOrEqual(635);
  expect(await writes()).toBe(0);
  await button(page, "일시정지").click();
  const paused = await time.inputValue();
  await page.clock.fastForward(5000);
  expect(await writes()).toBe(0);
  await page.clock.fastForward(56000);
  await expectSaved(page);
  expect(await writes()).toBe(1);
  await page.reload();
  await expect(time).toHaveValue(paused);
});

test("layers: play, pause, and respect reduced motion", async ({ page }) => {
  await openEnvironment(page);
  await button(page, "네온 야경 · 비").click();
  await button(page, "조명·시간").click();
  await button(page, "실시간").click();
  const time = slider(page, "타임라인 시각");
  const frame = () => page.locator(".lyr-view").evaluate((c: HTMLCanvasElement) => c.toDataURL());
  const start = await frame();
  await button(page, "재생").click();
  await expect.poll(async () => (await frame()) !== start).toBe(true);
  await expect(time).not.toHaveValue("1252");
  await button(page, "일시정지").click();
  await expect(button(page, "재생")).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await button(page, "재생").click();
  await expect(page.getByText(/동작 줄이기 설정이/).first()).toBeVisible();
  await expect(button(page, "재생")).toBeVisible();
});

for (const theme of ["light", "dark"]) {
  test(`layers: layout and progress in ${theme} mode`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    page.on("response", (r) => {
      if (r.status() >= 400) errors.push(r.url());
    });
    await layersFixture(page, "partial");
    await page.addInitScript((theme) => {
      localStorage.setItem("archimaker:theme", theme);
      localStorage.setItem("archimaker:inspector", JSON.stringify({ w: 280, c: false }));
      window.__pauseLayers = true;
    }, theme);
    const audit = async (stage: string) => {
      for (const [width, height] of [
        [960, 640],
        [1280, 800],
        [1600, 920],
      ]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => document.fonts.ready);
        if (stage === "edit") await page.locator(".lyr-list").scrollIntoViewIfNeeded();
        const issues = await page.evaluate(() => {
          const issues: string[] = [];
          if (document.documentElement.scrollWidth > innerWidth) issues.push("overflow");
          for (const node of document.querySelectorAll<HTMLElement>(
            "main,section,.lyr-list,.lyr-view,.lyr-input,.lyr-row,.inspector-body,.canvas",
          )) {
            if (
              node.hidden ||
              node.matches(".toasts:empty") ||
              getComputedStyle(node).display === "none"
            )
              continue;
            const r = node.getBoundingClientRect();
            if (!r.width || !r.height || node.scrollWidth > node.clientWidth + 1)
              issues.push(node.className);
          }
          for (const img of document.querySelectorAll<HTMLImageElement>(".lyr-thumb")) {
            if (!img.complete || !img.naturalWidth) issues.push("thumbnail");
          }
          return issues;
        });
        expect(issues).toEqual([]);
        if (process.env.LAYERS_CAPTURE)
          await page.screenshot({
            path: testInfo.outputPath(`after-${theme}-${width}-${stage}.png`),
          });
      }
    };
    await page.goto("/layers");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(page.locator(".canvas input[type=file]").first()).toBeAttached();
    await audit("empty");
    await page
      .locator(".canvas input[type=file]")
      .first()
      .setInputFiles("docs/eval/assets/guide-1.png");
    await page.locator(".run-btn").click();
    await expect(page.locator(".lyr-phase")).toContainText("프랍 분석 중");
    await audit("busy");
    await page.evaluate(() => {
      window.__pauseLayers = false;
    });
    await confirmIndividualRequests(page);
    await expect(page.getByRole("button", { name: /레이어 경고/ })).toBeVisible();
    await expect(page.locator(".lyr-warnings")).toBeHidden();
    await page
      .getByLabel("선택 레이어 이름")
      .fill("긴 레이어 이름을 표시하는 전면 콘크리트 주택과 큰 유리 발코니");
    await audit("edit");
    await button(page, "환경·조명").click();
    await button(page, "네온 야경 · 비").click();
    await audit("presets");
    await button(page, "날씨").click();
    await button(page, "햇살 추가").click();
    await audit("weather");
    await button(page, "광원").click();
    await button(page, "캔버스에 광원 찍기").click();
    await page.locator(".lyr-view").click();
    await expect(page.locator(".lyr-marker")).toBeVisible();
    await audit("light");
    await button(page, "색감").click();
    await audit("grading");
    await button(page, "내보내기").click();
    await audit("export");
    expect(errors).toEqual([]);
  });
}
