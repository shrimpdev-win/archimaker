import { translate } from "@/lib/i18n";
import { sniffImage } from "@/lib/image/image-meta";

export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const MAX_SOURCE_PIXELS = 40_000_000;
const MAX_SOURCE_SIDE = 16_384;

export class ImageInputError extends Error {
  constructor(
    readonly code: "bad_type" | "too_large",
    message: string,
  ) {
    super(message);
  }
}

export function pixelCount(width: number, height: number): number {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new ImageInputError("bad_type", translate("이미지 크기가 올바르지 않습니다."));
  }
  if (Math.max(width, height) > MAX_SOURCE_SIDE || width * height > MAX_SOURCE_PIXELS) {
    throw new ImageInputError(
      "too_large",
      translate("이미지가 너무 큽니다. 해상도를 줄인 뒤 다시 시도하세요."),
    );
  }
  return width * height;
}

export async function readImageData(blob: Blob, maxSide = MAX_SOURCE_SIDE) {
  if (blob.size > MAX_IMAGE_BYTES)
    throw new ImageInputError("too_large", translate("이미지는 32 MiB 이하만 지원합니다."));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const meta = sniffImage(bytes);
  if (!meta)
    throw new ImageInputError(
      "bad_type",
      translate("PNG/JPEG/WebP 이미지가 손상되었거나 지원하지 않는 형식입니다."),
    );
  pixelCount(meta.width, meta.height);
  if (Math.max(meta.width, meta.height) > maxSide) {
    throw new ImageInputError(
      "too_large",
      translate("이미지 한 변은 {0}px 이하여야 합니다.", maxSide),
    );
  }
  return { bytes, meta };
}
