"use client";

import type { InlineImage } from "@/lib/ai/types";
import { bytesToBase64 } from "@/lib/client/bytes";
import { base64ToBlob, canvasToBlob, ctx2d, makeCanvas, withImageBitmap } from "@/lib/client/image";
import { translate } from "@/lib/i18n";
import { pixelCount } from "@/lib/image/budget";
import { alphaToBinary, dilateBinary, outlineBinary, paintBinary } from "@/lib/image/mask-ops";

function checkMask(source: HTMLCanvasElement, mask: HTMLCanvasElement) {
  pixelCount(source.width, source.height);
  if (source.width !== mask.width || source.height !== mask.height)
    throw new Error(translate("마스크와 원본 이미지의 크기가 다릅니다."));
}

// The mask editor paints opaque pixels (any color) onto a transparent canvas
// the size of the source; its alpha is the region. Every request carries a
// red-tinted, outlined guide image (the CLI agents only see images). API
// models that take a pixel mask (Nano Banana 3, GPT Image) also get a binary
// mask. Either way the output is composited back through the same mask so
// pixels outside it stay original.

function binaryOf(mask: HTMLCanvasElement): Uint8Array {
  return alphaToBinary(ctx2d(mask).getImageData(0, 0, mask.width, mask.height).data);
}

function canvasFromBinary(
  bin: Uint8Array,
  width: number,
  height: number,
  on: readonly [number, number, number, number],
  off: readonly [number, number, number, number],
): HTMLCanvasElement {
  const out = makeCanvas(width, height);
  const ctx = ctx2d(out);
  const img = ctx.createImageData(width, height);
  paintBinary(bin, img.data, on, off);
  ctx.putImageData(img, 0, 0);
  return out;
}

const RED = [255, 0, 0, 255] as const;
const WHITE = [255, 255, 255, 255] as const;
const BLACK = [0, 0, 0, 255] as const;
const CLEAR = [0, 0, 0, 0] as const;

// A snapshot of the mask grown by `radius` pixels, so the model may also
// redraw shadows and reflections just outside what was painted. Radius 0
// keeps the painted (antialiased) edge as is.
export function expandMask(mask: HTMLCanvasElement, radius: number): HTMLCanvasElement {
  if (radius <= 0) {
    const copy = makeCanvas(mask.width, mask.height);
    ctx2d(copy).drawImage(mask, 0, 0);
    return copy;
  }
  const grown = dilateBinary(binaryOf(mask), mask.width, mask.height, radius);
  return canvasFromBinary(grown, mask.width, mask.height, RED, CLEAR);
}

// Nano Banana 3's mask format (white = edit, black = keep) at the source size.
// Also the app's canonical mask; providers convert it if they need another.
export function buildBinaryMask(mask: HTMLCanvasElement): Promise<Blob> {
  const bin = binaryOf(mask);
  return canvasToBlob(canvasFromBinary(bin, mask.width, mask.height, WHITE, BLACK), "image/png");
}

function decodeInline(image: InlineImage): Promise<HTMLCanvasElement> {
  return withImageBitmap(base64ToBlob(image.data, image.mimeType), (bmp) => {
    const c = makeCanvas(bmp.width, bmp.height);
    ctx2d(c).drawImage(bmp, 0, 0);
    return c;
  });
}

async function inlinePng(canvas: HTMLCanvasElement): Promise<InlineImage> {
  const blob = await canvasToBlob(canvas, "image/png");
  return { mimeType: "image/png", data: bytesToBase64(new Uint8Array(await blob.arrayBuffer())) };
}

// OpenAI requires the edited image and its mask in the same format; the
// inpaint source travels as JPEG everywhere else to keep requests small.
export async function pngImage(image: InlineImage): Promise<InlineImage> {
  return image.mimeType === "image/png" ? image : inlinePng(await decodeInline(image));
}

// OpenAI's mask format: fully transparent where the image may change.
export async function alphaHoleMask(binary: InlineImage): Promise<InlineImage> {
  const canvas = await decodeInline(binary);
  const { data } = ctx2d(canvas).getImageData(0, 0, canvas.width, canvas.height);
  const edit = new Uint8Array(data.length >> 2);
  for (let i = 0; i < edit.length; i++) edit[i] = data[i * 4] > 127 ? 1 : 0;
  return inlinePng(canvasFromBinary(edit, canvas.width, canvas.height, CLEAR, BLACK));
}

export function maskCoverage(mask: HTMLCanvasElement): number {
  const total = pixelCount(mask.width, mask.height);
  const { data } = ctx2d(mask).getImageData(0, 0, mask.width, mask.height);
  if (data.length !== total * 4) throw new Error(translate("마스크 픽셀 수가 올바르지 않습니다."));
  let painted = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 0) painted++;
  return painted / total;
}

// Outline width as a fraction of the long edge.
const OUTLINE_RATIO = 0.0015;

// The source with the edit region tinted and outlined in solid red. A tint
// alone left soft region edges ambiguous to the models; Nano Banana 3's docs
// also describe drawn marks as the way to point at a region without a mask.
export function buildGuide(source: HTMLCanvasElement, mask: HTMLCanvasElement): Promise<Blob> {
  checkMask(source, mask);
  const tint = makeCanvas(mask.width, mask.height);
  const t = ctx2d(tint);
  t.drawImage(mask, 0, 0);
  t.globalCompositeOperation = "source-in";
  t.fillStyle = "rgb(255, 0, 0)";
  t.fillRect(0, 0, tint.width, tint.height);

  const { width: w, height: h } = mask;
  const thickness = Math.max(2, Math.round(Math.max(w, h) * OUTLINE_RATIO));
  const outline = canvasFromBinary(
    outlineBinary(binaryOf(mask), w, h, thickness),
    w,
    h,
    RED,
    CLEAR,
  );

  const out = makeCanvas(source.width, source.height);
  const ctx = ctx2d(out);
  ctx.drawImage(source, 0, 0);
  ctx.globalAlpha = 0.5;
  ctx.drawImage(tint, 0, 0);
  ctx.globalAlpha = 1;
  ctx.drawImage(outline, 0, 0);
  return canvasToBlob(out, "image/jpeg", 0.9);
}

// Relative difference between two width/height ratios.
export function aspectDrift(w1: number, h1: number, w2: number, h2: number): number {
  pixelCount(w1, h1);
  pixelCount(w2, h2);
  const a = w1 / h1;
  const b = w2 / h2;
  return Math.abs(a - b) / Math.min(a, b);
}

// Beyond this the model clearly re-framed the image (e.g. a 4:3 photo coming
// back at a fixed 3:2 size). Small drifts are just rounding of output sizes.
export const ASPECT_TOLERANCE = 0.02;

// Feather radius as a fraction of the long edge — keeps the blend seam soft
// regardless of resolution.
const FEATHER_RATIO = 0.004;

export async function compositeOverSource(
  source: HTMLCanvasElement,
  mask: HTMLCanvasElement,
  result: Blob,
  onReframed?: () => void,
): Promise<Blob> {
  const { width: w, height: h } = source;
  checkMask(source, mask);
  const edited = makeCanvas(w, h);
  const e = ctx2d(edited);
  await withImageBitmap(result, (bmp) => {
    e.imageSmoothingQuality = "high";
    if (aspectDrift(w, h, bmp.width, bmp.height) > ASPECT_TOLERANCE) {
      onReframed?.();
      // A centered cover crop preserves the proportions of architectural details.
      const scale = Math.max(w / bmp.width, h / bmp.height);
      const sw = w / scale,
        sh = h / scale;
      e.drawImage(bmp, (bmp.width - sw) / 2, (bmp.height - sh) / 2, sw, sh, 0, 0, w, h);
    } else {
      e.drawImage(bmp, 0, 0, w, h);
    }
  });

  const feather = Math.max(1, Math.round(Math.max(w, h) * FEATHER_RATIO));
  const soft = makeCanvas(w, h);
  const s = ctx2d(soft);
  // ctx.filter is unsupported on some older Safari versions; the composite
  // still works there, just with a hard edge.
  s.filter = `blur(${feather}px)`;
  s.drawImage(mask, 0, 0);
  s.filter = "none";
  // Blur spreads alpha beyond the painted region. Clip it back to the
  // original mask so feathering cannot alter pixels the user protected.
  s.globalCompositeOperation = "destination-in";
  s.drawImage(mask, 0, 0);

  e.globalCompositeOperation = "destination-in";
  e.drawImage(soft, 0, 0);

  const out = makeCanvas(w, h);
  const o = ctx2d(out);
  o.drawImage(source, 0, 0);
  o.drawImage(edited, 0, 0);
  return canvasToBlob(out, "image/png");
}
