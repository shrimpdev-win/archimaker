// Identify uploaded images by their bytes instead of the client-declared
// Content-Type, and read pixel dimensions from the header without decoding.

export type ImageMeta = {
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  width: number;
  height: number;
};

function u16be(b: Uint8Array, o: number) {
  return (b[o] << 8) | b[o + 1];
}
function u32be(b: Uint8Array, o: number) {
  return ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
}
function u16le(b: Uint8Array, o: number) {
  return b[o] | (b[o + 1] << 8);
}
function u24le(b: Uint8Array, o: number) {
  return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
}

const ascii = (b: Uint8Array, at: number, n: number) =>
  String.fromCharCode(...b.subarray(at, at + n));

function png(b: Uint8Array): ImageMeta | null {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (b.length < 33 || !sig.every((v, i) => b[i] === v)) return null;
  if (u32be(b, 8) !== 13 || ascii(b, 12, 4) !== "IHDR") return null;
  let hasPixels = false;
  for (let at = 33; at + 12 <= b.length; ) {
    const length = u32be(b, at);
    if (length > b.length - at - 12) return null;
    const type = ascii(b, at + 4, 4);
    if (type === "IDAT" && length > 0) hasPixels = true;
    if (type === "IEND") {
      return hasPixels && length === 0
        ? { mimeType: "image/png", width: u32be(b, 16), height: u32be(b, 20) }
        : null;
    }
    at += length + 12;
  }
  return null;
}

function jpeg(b: Uint8Array): ImageMeta | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let meta: ImageMeta | null = null;
  for (let at = 2; at + 3 < b.length; ) {
    if (b[at++] !== 0xff) return null;
    while (b[at] === 0xff) at++;
    const marker = b[at++];
    if (marker === 0xd9) return null;
    if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = u16be(b, at);
    if (length < 2 || length > b.length - at) return null;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 8 || !b[at + 7] || length !== 8 + 3 * b[at + 7]) return null;
      meta = { mimeType: "image/jpeg", height: u16be(b, at + 3), width: u16be(b, at + 5) };
    }
    if (marker === 0xda) {
      if (!meta || !b[at + 2] || length !== 6 + 2 * b[at + 2]) return null;
      for (let end = b.length - 1; end > at + length; end--) {
        if (b[end] === 0xd9 && b[end - 1] === 0xff) return meta;
      }
      return null;
    }
    at += length;
  }
  return null;
}

function webp(b: Uint8Array): ImageMeta | null {
  if (b.length < 20 || ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WEBP") return null;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const end = view.getUint32(4, true) + 8;
  if (end > b.length) return null;
  let canvas: ImageMeta | undefined;
  for (let at = 12; at + 8 <= end; ) {
    const chunk = ascii(b, at, 4);
    const n = view.getUint32(at + 4, true);
    const p = at + 8;
    if (p + n + (n % 2) > end) return null;
    let width = 0;
    let height = 0;
    if (chunk === "VP8X") {
      if (n !== 10 || at !== 12) return null;
      canvas = { mimeType: "image/webp", width: u24le(b, p + 4) + 1, height: u24le(b, p + 7) + 1 };
    } else if (chunk === "VP8 ") {
      if (n < 10 || b[p + 3] !== 0x9d || b[p + 4] !== 1 || b[p + 5] !== 0x2a) return null;
      width = u16le(b, p + 6) & 0x3fff;
      height = u16le(b, p + 8) & 0x3fff;
    } else if (chunk === "VP8L") {
      if (n < 5 || b[p] !== 0x2f || b[p + 4] >> 5) return null;
      const bits = view.getUint32(p + 1, true);
      width = (bits & 0x3fff) + 1;
      height = ((bits >>> 14) & 0x3fff) + 1;
    } else if (chunk === "ANMF" && canvas && n >= 24) {
      const x = 2 * u24le(b, p),
        y = 2 * u24le(b, p + 3);
      if (x + u24le(b, p + 6) + 1 > canvas.width || y + u24le(b, p + 9) + 1 > canvas.height)
        return null;
      return canvas;
    }
    if (width && height) {
      if (canvas && (width !== canvas.width || height !== canvas.height)) return null;
      return { mimeType: "image/webp", width, height };
    }
    at = p + n + (n % 2);
  }
  return null;
}

export function sniffImage(bytes: Uint8Array): ImageMeta | null {
  const meta = png(bytes) ?? jpeg(bytes) ?? webp(bytes);
  if (!meta || meta.width <= 0 || meta.height <= 0) return null;
  return meta;
}
