"use client";

import { base64ToBytes } from "@/lib/client/bytes";
import { translate } from "@/lib/i18n";
import { ImageInputError, MAX_IMAGE_BYTES, pixelCount, readImageData } from "@/lib/image/budget";
import type { ImageMeta } from "@/lib/image/image-meta";

// Browser-side image plumbing. Every image a tool works on is normalized into
// a SourceImage: decoded once (EXIF orientation applied), downscaled so the
// long edge fits the model limits, and kept as a canvas for further drawing.

export const MAX_SOURCE_EDGE = 2048;

export type SourceImage = {
  canvas: HTMLCanvasElement;
  url: string; // object URL for <img> display — revoke via releaseSource()
  width: number;
  height: number;
};

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  pixelCount(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

export function ctx2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas 2D context unavailable");
  return ctx;
}

export function canvasToBlob(
  c: HTMLCanvasElement,
  type: "image/png" | "image/jpeg" | "image/webp" = "image/png",
  quality?: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    c.toBlob(
      (b) => (b ? resolve(b) : reject(new Error(translate("이미지 인코딩에 실패했습니다.")))),
      type,
      quality,
    );
  });
}

// A multi-file selection can enqueue several full-resolution decodes in one tick.
let decodeSlot: Promise<void> = Promise.resolve();

export function withImageBitmap<T>(
  blob: Blob,
  use: (bitmap: ImageBitmap) => T | Promise<T>,
  knownMeta?: ImageMeta,
): Promise<T> {
  const run = decodeSlot.then(async () => {
    const meta = knownMeta ?? (await readImageData(blob)).meta;
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
    } catch {
      throw new ImageInputError(
        "bad_type",
        translate("이미지를 읽을 수 없습니다. 파일이 손상되었는지 확인하세요."),
      );
    }
    try {
      pixelCount(bitmap.width, bitmap.height);
      // EXIF orientation may swap the two axes.
      if (
        !(meta.width === bitmap.width && meta.height === bitmap.height) &&
        !(meta.height === bitmap.width && meta.width === bitmap.height)
      ) {
        throw new ImageInputError("bad_type", translate("이미지 헤더와 실제 크기가 다릅니다."));
      }
      return await use(bitmap);
    } finally {
      bitmap.close();
    }
  });
  decodeSlot = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function loadSource(blob: Blob, maxEdge = MAX_SOURCE_EDGE): Promise<SourceImage> {
  if (!Number.isSafeInteger(maxEdge) || maxEdge < 1)
    throw new Error(translate("축소 크기가 올바르지 않습니다."));
  return withImageBitmap(blob, async (bmp) => {
    const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = makeCanvas(w, h);
    const ctx = ctx2d(canvas);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bmp, 0, 0, w, h);
    return fromCanvas(canvas);
  });
}

export async function fromCanvas(canvas: HTMLCanvasElement): Promise<SourceImage> {
  const blob = await canvasToBlob(canvas, "image/png");
  return { canvas, url: URL.createObjectURL(blob), width: canvas.width, height: canvas.height };
}

export function releaseSource(src: SourceImage | null | undefined) {
  if (src) URL.revokeObjectURL(src.url);
}

// Photos upload as JPEG (much smaller); PNG only where the API demands an
// exact format match (inpaint image + mask).
export function encodeSource(src: SourceImage, type: "image/png" | "image/jpeg" = "image/jpeg") {
  return canvasToBlob(src.canvas, type, type === "image/jpeg" ? 0.92 : undefined);
}

export function base64ToBlob(data: string, mimeType: string): Blob {
  if (data.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3))
    throw new ImageInputError("too_large", translate("이미지는 32 MiB 이하만 지원합니다."));
  return new Blob([base64ToBytes(data)], { type: mimeType });
}

export async function blobSize(blob: Blob): Promise<{ width: number; height: number }> {
  return withImageBitmap(blob, ({ width, height }) => ({ width, height }));
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Give the browser a tick to start the download before revoking.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function extensionFor(mime: string): string {
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/webp") return "webp";
  return "png";
}

// First image from a paste event, if any.
export function imageFromClipboard(e: ClipboardEvent): File | null {
  for (const item of e.clipboardData?.items ?? []) {
    if (item.kind === "file" && item.type.startsWith("image/")) return item.getAsFile();
  }
  return null;
}
