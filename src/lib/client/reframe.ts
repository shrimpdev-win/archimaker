"use client";
import { translate } from "@/lib/i18n";

// DOM side of the perspective post-processing (see perspective.ts for the
// math and the reasons). Works on the provider's base64 images in place.

import { type CameraSpec, normalizeCamera } from "@/lib/camera/spec";
import { bytesToBase64 } from "@/lib/client/bytes";
import { base64ToBlob, canvasToBlob, ctx2d, makeCanvas, withImageBitmap } from "@/lib/client/image";
import {
  type Mat3,
  measureVerticalLean,
  type Rgba,
  straightenMap,
  threePointLean,
  threePointMap,
  warp,
} from "@/lib/client/perspective";
import type { ApiImage, PostProcessStatus } from "@/lib/schemas";

function bitmapPixels(bitmap: ImageBitmap, width: number, height: number): Rgba {
  const canvas = makeCanvas(width, height);
  const ctx = ctx2d(canvas);
  ctx.drawImage(bitmap, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height);
  return { data: pixels.data, width, height };
}

async function encode(rgba: Rgba): Promise<ApiImage> {
  const c = makeCanvas(rgba.width, rgba.height);
  const pixels = ctx2d(c).createImageData(rgba.width, rgba.height);
  pixels.data.set(rgba.data);
  ctx2d(c).putImageData(pixels, 0, 0);
  const blob = await canvasToBlob(c, "image/png");
  return { mimeType: "image/png", data: bytesToBase64(new Uint8Array(await blob.arrayBuffer())) };
}

type Correction = { image: ApiImage; status: Exclude<PostProcessStatus, "fallback_original"> };
type Decision = Mat3 | "unmeasurable" | "unchanged";

async function remap(
  img: ApiImage,
  pick: (src: Pick<Rgba, "width" | "height">, measured: Rgba) => Decision,
  signal?: AbortSignal,
): Promise<Correction> {
  signal?.throwIfAborted();
  const plan = await withImageBitmap(base64ToBlob(img.data, img.mimeType), (bitmap) => {
    signal?.throwIfAborted();
    // Measure first: unchanged and unmeasurable images never need a full RGBA copy.
    const scale = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height));
    const measured = bitmapPixels(
      bitmap,
      Math.max(1, Math.round(bitmap.width * scale)),
      Math.max(1, Math.round(bitmap.height * scale)),
    );
    const map = pick(bitmap, measured);
    if (typeof map === "string") return map;
    if (bitmap.width * bitmap.height > 4096 * 4096)
      throw new Error(translate("고해상도 이미지의 보정 메모리 한도를 초과했습니다."));
    return { map, src: scale === 1 ? measured : bitmapPixels(bitmap, bitmap.width, bitmap.height) };
  });
  signal?.throwIfAborted();
  if (typeof plan === "string") return { image: img, status: plan };
  const { map, src } = plan;
  // Yield between bounded strips so cancelling a large correction is useful.
  const out: Rgba = { ...src, data: new Uint8ClampedArray(src.data.length) };
  for (let y = 0; y < src.height; y += 32) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    signal?.throwIfAborted();
    const shifted: Mat3 = [...map];
    shifted[2] += map[1] * y;
    shifted[5] += map[4] * y;
    shifted[8] += map[7] * y;
    const strip = warp(src, shifted, src.width, Math.min(32, src.height - y));
    out.data.set(strip.data, y * src.width * 4);
  }
  const result = await encode(out);
  signal?.throwIfAborted();
  return { image: result, status: "applied" };
}

/** True when the spec asks for a three-point view (after conflict rules). */
export function wantsThreePoint(camera: CameraSpec | undefined): boolean {
  return normalizeCamera(camera).projection === "three-point";
}

export function correctPerspective(
  img: ApiImage,
  operation: "straighten" | CameraSpec,
  signal?: AbortSignal,
): Promise<Correction> {
  return remap(
    img,
    (src, measured) => {
      const lean = measureVerticalLean(measured);
      if (!lean) return "unmeasurable";
      if (operation === "straighten") {
        const threshold = Math.tan((0.6 * Math.PI) / 180);
        if (Math.max(Math.abs(lean.tilt), Math.abs(lean.slope)) < threshold) return "unchanged";
        return straightenMap(src.width, src.height, lean.slope, lean.tilt)?.map ?? "unmeasurable";
      }
      const s = normalizeCamera(operation);
      const direction =
        s.height === "elevated" || s.height === "drone" || s.height === "aerial" ? "down" : "up";
      return (
        threePointMap(src.width, src.height, lean.slope, threePointLean(s.lens), direction) ??
        "unchanged"
      );
    },
    signal,
  );
}

async function correctAll(
  images: ApiImage[],
  operation: "straighten" | CameraSpec,
  signal?: AbortSignal,
) {
  const results: ApiImage[] = [];
  for (const img of images) results.push((await correctPerspective(img, operation, signal)).image);
  return results;
}

export function applyThreePoint(
  images: ApiImage[],
  camera: CameraSpec | undefined,
  signal?: AbortSignal,
) {
  return correctAll(images, camera ?? {}, signal);
}

export function straighten(images: ApiImage[], signal?: AbortSignal) {
  return correctAll(images, "straighten", signal);
}
