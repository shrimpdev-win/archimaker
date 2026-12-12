import { describe, expect, it } from "vitest";
import { sniffImage } from "@/lib/image/image-meta";

function png(w: number, h: number) {
  const b = new Uint8Array(58);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(b.buffer);
  view.setUint32(16, w);
  view.setUint32(20, h);
  b.set([0, 0, 0, 1, 73, 68, 65, 84, 0, 0, 0, 0, 0, 0, 0, 0, 0, 73, 69, 78, 68, 0, 0, 0, 0], 33);
  return b;
}

function jpeg(w: number, h: number) {
  // SOI, APP0 (len 16), SOF0 (len 17) carrying height/width.
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...new Array(14).fill(0)];
  const sof0 = [
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    h >> 8,
    h & 255,
    w >> 8,
    w & 255,
    3,
    ...new Array(9).fill(0),
  ];
  return new Uint8Array([
    0xff,
    0xd8,
    ...app0,
    ...sof0,
    0xff,
    0xda,
    0,
    8,
    1,
    1,
    0,
    0,
    63,
    0,
    0,
    0xff,
    0xd9,
  ]);
}

function webpVp8x(w: number, h: number) {
  const b = new Uint8Array(48);
  b.set(new TextEncoder().encode("RIFF"), 0);
  b.set(new TextEncoder().encode("WEBPVP8X"), 8);
  b[4] = 40;
  b[16] = 10;
  b.set(
    [86, 80, 56, 32, 10, 0, 0, 0, 0, 0, 0, 0x9d, 1, 0x2a, w & 255, w >> 8, h & 255, h >> 8],
    30,
  );
  const W = w - 1;
  const H = h - 1;
  b.set([W & 255, (W >> 8) & 255, (W >> 16) & 255], 24);
  b.set([H & 255, (H >> 8) & 255, (H >> 16) & 255], 27);
  return b;
}

describe("sniffImage", () => {
  it("reads PNG dimensions", () => {
    expect(sniffImage(png(1536, 1024))).toEqual({
      mimeType: "image/png",
      width: 1536,
      height: 1024,
    });
  });

  it("reads JPEG dimensions past APP segments", () => {
    expect(sniffImage(jpeg(2048, 1365))).toEqual({
      mimeType: "image/jpeg",
      width: 2048,
      height: 1365,
    });
  });

  it("reads WebP (VP8X) dimensions", () => {
    expect(sniffImage(webpVp8x(1920, 1080))).toEqual({
      mimeType: "image/webp",
      width: 1920,
      height: 1080,
    });
  });

  it.each([png(5, 4), jpeg(5, 4), webpVp8x(5, 4)])("rejects a truncated final segment", (bytes) => {
    expect(sniffImage(bytes.subarray(0, bytes.length - 1))).toBeNull();
  });

  it("rejects non-images regardless of declared type", () => {
    expect(sniffImage(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
    expect(sniffImage(new Uint8Array([0x25, 0x50, 0x44, 0x46]))).toBeNull();
  });
});
