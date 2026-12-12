import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";

// Exercise the production image modules with the browser's real Canvas,
// PNG encoder and blur filter, which a DOM mock cannot reproduce.
declare global {
  interface Window {
    testCompositeOverSource: typeof import("../src/lib/client/mask").compositeOverSource;
    testMask: typeof import("../src/lib/client/mask") & {
      bytesToBase64: typeof import("../src/lib/client/bytes").bytesToBase64;
    };
  }
}

let maskBundle: string;
test.beforeAll(async () => {
  // Playwright loads this spec as CommonJS; let Node load the ESM bundler.
  const bundlerUrl = pathToFileURL(require.resolve("../scripts/run-ai-evaluation.mjs"));
  const { bundleApplication }: typeof import("../scripts/run-ai-evaluation.mjs") = await import(
    bundlerUrl.href
  );
  maskBundle = await bundleApplication(`
    import * as mask from "@/lib/client/mask";
    import { bytesToBase64 } from "@/lib/client/bytes";
    globalThis.testCompositeOverSource = mask.compositeOverSource;
    globalThis.testMask = { ...mask, bytesToBase64 };
  `);
});

for (const variant of ["painted", "empty", "scaled"] as const) {
  test(`mask compositing preserves protected pixels (${variant})`, async ({ page }) => {
    await page.addScriptTag({ content: maskBundle });
    const pixels = await page.evaluate(async (variant) => {
      const canvas = (width: number, height: number, color?: string) => {
        const element = document.createElement("canvas");
        element.width = width;
        element.height = height;
        if (color) {
          const ctx = element.getContext("2d")!;
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, width, height);
        }
        return element;
      };
      const source = canvas(64, 64, "rgb(20, 40, 60)");
      const mask = canvas(64, 64);
      if (variant !== "empty") {
        const ctx = mask.getContext("2d")!;
        ctx.fillStyle = "white";
        ctx.fillRect(24, 24, 16, 16);
      }
      const model = canvas(variant === "scaled" ? 16 : 64, 32, "rgb(240, 200, 160)");
      const modelBlob = await new Promise<Blob>((resolve, reject) =>
        model.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG encoding failed")))),
      );
      const output = await window.testCompositeOverSource(source, mask, modelBlob);
      const bitmap = await createImageBitmap(output);
      const decoded = canvas(bitmap.width, bitmap.height);
      decoded.getContext("2d")!.drawImage(bitmap, 0, 0);
      bitmap.close();
      const data = decoded.getContext("2d")!.getImageData(0, 0, 64, 64).data;
      let protectedChanges = 0;
      let editedPixels = 0;
      let blendedPixels = 0;
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          const offset = (y * 64 + x) * 4;
          const changed =
            data[offset] !== 20 ||
            data[offset + 1] !== 40 ||
            data[offset + 2] !== 60 ||
            data[offset + 3] !== 255;
          const inside = variant !== "empty" && x >= 24 && x < 40 && y >= 24 && y < 40;
          if (!inside && changed) protectedChanges++;
          if (inside && changed) editedPixels++;
          if (inside && data[offset] > 20 && data[offset] < 240) blendedPixels++;
        }
      }
      return {
        width: decoded.width,
        height: decoded.height,
        protectedChanges,
        editedPixels,
        blendedPixels,
      };
    }, variant);
    expect(pixels.width).toBe(64);
    expect(pixels.height).toBe(64);
    expect(pixels.protectedChanges).toBe(0);
    if (variant === "empty") {
      expect(pixels.editedPixels).toBe(0);
    } else {
      expect(pixels.editedPixels).toBe(256);
      expect(pixels.blendedPixels).toBeGreaterThan(0);
    }
  });
}

test("mask inputs: margin, binary mask, outlined guide and OpenAI alpha mask", async ({ page }) => {
  await page.addScriptTag({ content: maskBundle });
  const r = await page.evaluate(async () => {
    const m = window.testMask;
    const canvas = (width: number, height: number, color?: string) => {
      const element = document.createElement("canvas");
      element.width = width;
      element.height = height;
      if (color) {
        const ctx = element.getContext("2d")!;
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, width, height);
      }
      return element;
    };
    const pixels = async (blob: Blob) => {
      const bitmap = await createImageBitmap(blob);
      const c = canvas(bitmap.width, bitmap.height);
      c.getContext("2d")!.drawImage(bitmap, 0, 0);
      bitmap.close();
      const data = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      return (x: number, y: number) =>
        Array.from(data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4));
    };
    const alphaCount = (c: HTMLCanvasElement) => {
      const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
      return n;
    };
    const source = canvas(64, 64, "rgb(20, 40, 60)");
    const mask = canvas(64, 64);
    const ctx = mask.getContext("2d")!;
    ctx.fillStyle = "rgb(1, 2, 3)";
    ctx.fillRect(24, 24, 16, 16);

    const binary = await m.buildBinaryMask(mask);
    const bin = await pixels(binary);
    const guide = await m.buildGuide(source, mask);
    const g = await pixels(guide);
    const data = m.bytesToBase64(new Uint8Array(await binary.arrayBuffer()));
    const hole = await m.alphaHoleMask({ mimeType: "image/png", data });
    const h = await pixels(new Blob([Uint8Array.from(atob(hole.data), (c) => c.charCodeAt(0))]));
    const jpeg = m.bytesToBase64(new Uint8Array(await guide.arrayBuffer()));
    const png = await m.pngImage({ mimeType: "image/jpeg", data: jpeg });
    const pngBitmap = await createImageBitmap(
      new Blob([Uint8Array.from(atob(png.data), (c) => c.charCodeAt(0))]),
    );
    const pngSize = [png.mimeType, pngBitmap.width, pngBitmap.height];
    pngBitmap.close();
    return {
      pngSize,
      kept: alphaCount(m.expandMask(mask, 0)),
      grown: alphaCount(m.expandMask(mask, 4)),
      binaryType: binary.type,
      binaryInside: bin(30, 30),
      binaryOutside: bin(5, 5),
      guideType: guide.type,
      outline: g(22, 30),
      tint: g(30, 30),
      far: g(5, 5),
      holeInside: h(30, 30),
      holeOutside: h(5, 5),
    };
  });
  expect(r.pngSize).toEqual(["image/png", 64, 64]);
  expect(r.kept).toBe(256);
  expect(r.grown).toBe(24 * 24);
  expect(r.binaryType).toBe("image/png");
  expect(r.binaryInside).toEqual([255, 255, 255, 255]);
  expect(r.binaryOutside).toEqual([0, 0, 0, 255]);
  expect(r.guideType).toBe("image/jpeg");
  // Solid outline just outside the region; translucent tint inside; source elsewhere (JPEG noise).
  expect(r.outline[0]).toBeGreaterThan(200);
  expect(r.outline[1]).toBeLessThan(60);
  expect(r.tint[0]).toBeGreaterThan(110);
  expect(r.tint[0]).toBeLessThan(170);
  expect(Math.abs(r.far[0] - 20)).toBeLessThan(12);
  expect(r.holeInside[3]).toBe(0);
  expect(r.holeOutside[3]).toBe(255);
});
