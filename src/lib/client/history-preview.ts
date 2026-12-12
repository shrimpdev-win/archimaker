import type { HistoryItem } from "@/lib/client/history";
import { canvasToBlob, ctx2d, makeCanvas, withImageBitmap } from "@/lib/client/image";
import { readImageData } from "@/lib/image/budget";

export type HistoryPreview = Omit<HistoryItem, "blob"> & { thumbnail: Blob | null };
export type HistoryPageCursor = Pick<HistoryItem, "createdAt" | "id">;

const MAX_EDGE = 256;
const MAX_BYTES = 96 * 1024;

type ImageRecord = Pick<HistoryItem, "blob" | "width" | "height">;

async function thumbnailFromBitmap(
  item: ImageRecord,
  bitmap: ImageBitmap | null,
): Promise<Blob | null> {
  const edge = Math.max(item.width, item.height);
  if (edge <= MAX_EDGE && item.blob.size <= MAX_BYTES) return item.blob;
  if (!bitmap || typeof document === "undefined") return null;
  const scale = Math.min(1, MAX_EDGE / edge);
  const w = Math.max(1, Math.round(item.width * scale));
  const h = Math.max(1, Math.round(item.height * scale));
  try {
    const canvas = makeCanvas(w, h);
    ctx2d(canvas).drawImage(bitmap, 0, 0, w, h);
    const preview = await canvasToBlob(canvas, "image/webp", 0.75);
    return preview.size <= MAX_BYTES ? preview : null;
  } catch {
    // Thumbnail encoding is optional even when the original decodes correctly.
    console.warn("gallery thumbnail encoding failed");
    return null;
  }
}

export async function checkedHistoryImage(item: ImageRecord, includeThumbnail = false) {
  const { meta, bytes } = await readImageData(item.blob);
  if (meta.mimeType !== item.blob.type) return null;
  const matches = (w: number, h: number) => w === item.width && h === item.height;
  const direct = matches(meta.width, meta.height);
  if (!direct && !matches(meta.height, meta.width)) return null;
  if (typeof createImageBitmap !== "function") {
    if (!direct) return null;
    return { bytes, thumbnail: includeThumbnail ? await thumbnailFromBitmap(item, null) : null };
  }
  // Pixel decoding catches damaged payloads that still have a readable header and valid digest.
  return withImageBitmap(
    item.blob,
    async (bitmap) => {
      if (!matches(bitmap.width, bitmap.height)) return null;
      return {
        bytes,
        thumbnail: includeThumbnail ? await thumbnailFromBitmap(item, bitmap) : null,
      };
    },
    meta,
  );
}

export async function makeHistoryThumbnail(item: HistoryItem): Promise<Blob | null> {
  try {
    return (await checkedHistoryImage(item, true))?.thumbnail ?? null;
  } catch {
    console.warn("gallery thumbnail unavailable");
    return null;
  }
}
