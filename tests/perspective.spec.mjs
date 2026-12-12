import { expect, test } from "@playwright/test";
import { bundleApplication } from "../scripts/run-ai-evaluation.mjs";

let code;
test.beforeAll(async () => {
  code = await bundleApplication(`
    import { edit, generate } from "@/lib/ai";
    import { applyThreePoint, straighten } from "@/lib/client/reframe";
    import { measureVerticalLean } from "@/lib/client/perspective";
    import { renderCameraGuideCanvas, renderCameraGuideBlob } from "@/lib/camera/guide";
    globalThis.testCamera = { edit, generate, applyThreePoint, straighten, measureVerticalLean,
      renderCameraGuideCanvas, renderCameraGuideBlob };
  `);
});

test("real PNG correction preserves an upright source, converges and straightens", async ({
  page,
}) => {
  await page.goto("/transform");
  await page.addScriptTag({ content: code });
  const result = await page.evaluate(async () => {
    const api = window.testCamera;
    const canvas = document.createElement("canvas");
    canvas.width = 800;
    canvas.height = 450;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, 800, 450);
    ctx.fillStyle = "#111";
    for (let x = 50; x < 800; x += 50) ctx.fillRect(x, 0, 5, 450);
    const image = { mimeType: "image/png", data: canvas.toDataURL().split(",")[1] };
    const read = async (img) => {
      const blob = new Blob([Uint8Array.from(atob(img.data), (c) => c.charCodeAt(0))], {
        type: img.mimeType,
      });
      const bmp = await createImageBitmap(blob);
      ctx.clearRect(0, 0, 800, 450);
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
      return api.measureVerticalLean(ctx.getImageData(0, 0, 800, 450))?.slope;
    };
    const same = await api.straighten([image]);
    const tilted = await api.applyThreePoint([image], {
      projection: "three-point",
      height: "worm",
    });
    const slope = await read(tilted[0]);
    const again = await api.applyThreePoint(tilted, { projection: "three-point", height: "worm" });
    const fixed = await api.straighten(tilted);
    const corrected = await read(fixed[0]);
    const source = new Blob([Uint8Array.from(atob(image.data), (c) => c.charCodeAt(0))], {
      type: "image/png",
    });
    const local = await api.edit(
      { mode: "transform", provider: "codex", count: 4, selections: { camera: "straighten" } },
      { image: source },
    );
    return {
      unchanged: same[0].data === image.data,
      slope,
      corrected,
      duplicate: again[0].data === tilted[0].data,
      local: local.local,
      count: local.images.length,
    };
  });
  expect(result.unchanged).toBe(true);
  expect(result.slope).toBeGreaterThan(Math.tan((3 * Math.PI) / 180));
  expect(Math.abs(result.corrected)).toBeLessThan(Math.abs(result.slope) / 3);
  expect(result.duplicate).toBe(true);
  expect(result.local).toBe(true);
  expect(result.count).toBe(1);
});

test("correction yields to cancellation and exported guides omit grid artifacts", async ({
  page,
}) => {
  await page.goto("/generate");
  await page.addScriptTag({ content: code });
  const result = await page.evaluate(async () => {
    const api = window.testCamera;
    const opts = {
      camera: { projection: "isometric", azimuth: "front-right" },
      aspectRatio: "16:9",
      longEdge: 1024,
    };
    const preview = api.renderCameraGuideCanvas(opts);
    const blob = await api.renderCameraGuideBlob(opts);
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const input = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const visible = preview.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    let simplified = 0;
    for (let i = 0; i < input.length; i += 4)
      if (input[i] === 255 && input[i + 1] === 255 && input[i + 2] === 255 && visible[i] < 250)
        simplified++;
    const img = { mimeType: "image/png", data: canvas.toDataURL().split(",")[1] };
    const ctrl = new AbortController();
    const pending = api.applyThreePoint(
      [img],
      { projection: "three-point", height: "worm" },
      ctrl.signal,
    );
    setTimeout(() => ctrl.abort(), 0);
    let cancelled = false;
    try {
      await pending;
    } catch (error) {
      cancelled = error.name === "AbortError";
    }
    return { simplified, cancelled };
  });
  expect(result.simplified).toBeGreaterThan(1000);
  expect(result.cancelled).toBe(true);
});
