import { describe, expect, it } from "vitest";
import { encodePsd, packBits, unpackBits } from "@/lib/client/psd";

function concat(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

type ParsedLayer = {
  top: number;
  left: number;
  bottom: number;
  right: number;
  hidden: boolean;
  opacity: number;
  pascal: string;
  unicode: string | null;
  channels: Map<number, Uint8Array>; // id → unpacked plane of the layer box
};

// A reader for just what the encoder writes, following the format spec.
function parsePsd(file: Uint8Array) {
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let p = 0;
  const u8 = () => file[p++];
  // Returns the current offset and moves past `n` bytes.
  const take = (n: number) => {
    const at = p;
    p += n;
    return at;
  };
  const u16 = () => v.getUint16(take(2));
  const i16 = () => v.getInt16(take(2));
  const u32 = () => v.getUint32(take(4));
  const i32 = () => v.getInt32(take(4));
  const skip = (n: number) => {
    take(n);
  };
  const str = (n: number) => {
    const at = take(n);
    return String.fromCharCode(...file.subarray(at, at + n));
  };

  const signature = str(4);
  const version = u16();
  p += 6;
  const channelCount = u16();
  const height = u32();
  const width = u32();
  const depth = u16();
  const mode = u16();
  skip(u32()); // color mode data
  skip(u32()); // image resources
  const lmLength = u32();
  const lmEnd = p + lmLength;
  const liLength = u32();
  expect(liLength % 2).toBe(0);
  const liEnd = p + liLength;
  const rawCount = i16();
  const records: (Omit<ParsedLayer, "channels"> & { chans: [number, number][] })[] = [];
  for (let i = 0; i < Math.abs(rawCount); i++) {
    const [top, left, bottom, right] = [i32(), i32(), i32(), i32()];
    const nch = u16();
    const chans: [number, number][] = [];
    for (let c = 0; c < nch; c++) chans.push([i16(), u32()]);
    expect(str(4)).toBe("8BIM");
    expect(str(4)).toBe("norm");
    const opacity = u8();
    u8();
    const flags = u8();
    u8();
    const extraLen = u32();
    const extraEnd = p + extraLen;
    skip(u32()); // mask
    skip(u32()); // blending ranges
    const nameLen = u8();
    const pascal = str(nameLen);
    p += (4 - ((nameLen + 1) % 4)) % 4;
    let unicode: string | null = null;
    while (p < extraEnd) {
      expect(str(4)).toBe("8BIM");
      const key = str(4);
      const len = u32();
      const end = p + len;
      if (key === "luni") {
        const n = u32();
        unicode = String.fromCharCode(...Array.from({ length: n }, () => u16()));
      }
      p = end;
    }
    expect(p).toBe(extraEnd);
    records.push({
      top,
      left,
      bottom,
      right,
      hidden: (flags & 2) !== 0,
      opacity,
      pascal,
      unicode,
      chans,
    });
  }
  const layers: ParsedLayer[] = records.map((r) => {
    const w = r.right - r.left;
    const h = r.bottom - r.top;
    const channels = new Map<number, Uint8Array>();
    for (const [id, len] of r.chans) {
      const start = p;
      expect(u16()).toBe(1);
      const counts = Array.from({ length: h }, () => u16());
      const plane = new Uint8Array(w * h);
      counts.forEach((n, row) => {
        plane.set(unpackBits(file.subarray(p, p + n), w), row * w);
        p += n;
      });
      expect(p - start).toBe(len);
      channels.set(id, plane);
    }
    const { chans: _c, ...rest } = r;
    return { ...rest, channels };
  });
  expect(liEnd - p).toBeGreaterThanOrEqual(0);
  expect(liEnd - p).toBeLessThanOrEqual(1); // even padding
  p = liEnd;
  expect(u32()).toBe(0); // global layer mask
  expect(p).toBe(lmEnd);
  expect(u16()).toBe(1);
  const counts = Array.from({ length: channelCount * height }, () => u16());
  const merged = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let c = 0; c < channelCount; c++)
    for (let row = 0; row < height; row++) {
      const n = counts[c * height + row];
      const line = unpackBits(file.subarray(p, p + n), width);
      p += n;
      for (let x = 0; x < width; x++) merged[(row * width + x) * 4 + c] = line[x];
    }
  expect(p).toBe(file.length);
  return {
    signature,
    version,
    channelCount,
    width,
    height,
    depth,
    mode,
    rawCount,
    layers,
    merged,
  };
}

function solid(w: number, h: number, fn: (x: number, y: number) => number[] | null) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = fn(x, y);
      if (c) out.set(c, (y * w + x) * 4);
    }
  return out;
}

describe("PackBits", () => {
  it("round-trips runs, literals, and the 128-byte packet limits", () => {
    const cases: number[][] = [
      [],
      [7],
      [1, 2],
      [5, 5, 5],
      [1, 2, 3, 3, 3, 3, 4, 5],
      Array(300).fill(9),
      Array.from({ length: 300 }, (_, i) => i & 255),
      Array.from({ length: 1000 }, (_, i) => ((i * 7919) % 13 < 4 ? 0 : i % 251)),
    ];
    for (const c of cases) {
      const packed = packBits(c);
      expect(Array.from(unpackBits(packed, c.length))).toEqual(c);
      expect(packed.length).toBeLessThanOrEqual(c.length + Math.ceil(c.length / 128));
    }
    // A long run compresses to 2 bytes per 128.
    expect(packBits(Array(256).fill(0)).length).toBe(4);
  });

  it("matches the specification's sample", () => {
    // Apple TN1023: FE AA 02 80 00 2A FD AA 03 80 00 2A 22 F7 AA
    const sample = [
      0xfe, 0xaa, 0x02, 0x80, 0x00, 0x2a, 0xfd, 0xaa, 0x03, 0x80, 0x00, 0x2a, 0x22, 0xf7, 0xaa,
    ];
    const plain = unpackBits(Uint8Array.from(sample), 24);
    expect(Array.from(unpackBits(packBits(plain), 24))).toEqual(Array.from(plain));
  });
});

describe("encodePsd", () => {
  const w = 33;
  const h = 21;
  const sky = solid(w, h, (_x, y) => (y < 8 ? [120, 170, 230, 255] : null));
  const house = solid(w, h, (x, y) =>
    y >= 8 && x >= 4 && x < 20 ? [(x * 13) & 255, (y * 29) & 255, 77, 255] : null,
  );
  const empty = new Uint8ClampedArray(w * h * 4);

  it("writes a parseable RGB 8-bit document with named RLE layers", () => {
    const merged = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < merged.length; i++) merged[i] = sky[i] + house[i];
    const file = concat(
      encodePsd({
        width: w,
        height: h,
        layers: [
          { name: "하늘", rgba: sky },
          { name: "건물 A", rgba: house, hidden: true },
          { name: "빈 레이어", rgba: () => empty },
        ],
        merged,
      }),
    );
    const psd = parsePsd(file);
    expect(psd.signature).toBe("8BPS");
    expect(psd.version).toBe(1);
    expect([psd.width, psd.height, psd.depth, psd.mode]).toEqual([w, h, 8, 3]);
    // Transparent merged image → alpha channel and a negative layer count.
    expect(psd.channelCount).toBe(4);
    // The fully transparent layer is left out.
    expect(psd.rawCount).toBe(-2);
    expect(psd.layers.map((l) => l.unicode)).toEqual(["하늘", "건물 A"]);
    expect(psd.layers.map((l) => l.pascal)).toEqual(["__", "__ A"]);
    expect(psd.layers.map((l) => l.hidden)).toEqual([false, true]);
    expect(psd.layers.map((l) => l.opacity)).toEqual([255, 255]);
    const [skyL, houseL] = psd.layers;
    expect([skyL.top, skyL.left, skyL.bottom, skyL.right]).toEqual([0, 0, 8, w]);
    expect([houseL.top, houseL.left, houseL.bottom, houseL.right]).toEqual([8, 4, h, 20]);
    expect([...houseL.channels.keys()]).toEqual([-1, 0, 1, 2]);
    // Layer pixels survive the round trip.
    const red = houseL.channels.get(0) as Uint8Array;
    expect(red[0]).toBe(house[(8 * w + 4) * 4]);
    expect(red[red.length - 1]).toBe(house[((h - 1) * w + 19) * 4]);
    expect(Buffer.from(psd.merged)).toEqual(Buffer.from(merged));
  });

  it("stores rounded, clamped layer opacity separately from straight alpha and merged pixels", () => {
    const rgba = new Uint8ClampedArray([100, 75, 50, 128]);
    const merged = new Uint8ClampedArray([100, 75, 50, 64]);
    const psd = parsePsd(
      concat(
        encodePsd({
          width: 1,
          height: 1,
          layers: [
            { name: "유리", rgba, opacity: 127.5 },
            { name: "창틀", rgba, opacity: -5 },
            { name: "블라인드", rgba, opacity: 300, hidden: true },
          ],
          merged,
        }),
      ),
    );
    expect(psd.layers.map((l) => l.opacity)).toEqual([128, 0, 255]);
    expect(psd.layers[0].channels.get(-1)).toEqual(Uint8Array.of(128));
    expect(psd.layers[0].channels.get(0)).toEqual(Uint8Array.of(100));
    expect(psd.merged).toEqual(merged);
  });

  it("moves layer bounds beyond the canvas without cropping the stored pixels", () => {
    const rgba = new Uint8ClampedArray([0, 0, 0, 0, 100, 75, 50, 128, 155, 125, 70, 255]);
    const psd = parsePsd(
      concat(
        encodePsd({
          width: 3,
          height: 1,
          layers: [{ name: "유리", rgba, offsetX: -3, offsetY: 2 }],
          merged: new Uint8ClampedArray(12),
        }),
      ),
    );
    const [layer] = psd.layers;
    expect([layer.left, layer.top, layer.right, layer.bottom]).toEqual([-2, 2, 0, 3]);
    expect(layer.channels.get(-1)).toEqual(Uint8Array.of(128, 255));
    expect(layer.channels.get(0)).toEqual(Uint8Array.of(100, 155));
    expect(psd.merged).toEqual(new Uint8ClampedArray(12));
  });

  it("checks signed PSD bounds after applying offsets and preserves whole UTF-16 pairs", () => {
    const rgba = new Uint8ClampedArray([0, 0, 0, 255]);
    const encode = (name: string, offsetX = 0, offsetY = 0) =>
      encodePsd({
        width: 1,
        height: 1,
        merged: rgba,
        layers: [{ rgba, name, offsetX, offsetY }],
      });
    expect(() => encode("a", 2147483647)).toThrow("PSD 레이어 좌표");
    expect(() => encode("a", 0, -2147483649)).toThrow("PSD 레이어 좌표");
    expect(() => encode("a", 0, Number.NaN)).toThrow("PSD 레이어 좌표");
    for (const n of [253, 254]) {
      const prefix = "한".repeat(n);
      const name = `${prefix}😀`;
      const psd = parsePsd(concat(encode(name, -2147483648, 2147483646)));
      expect(psd.layers[0].unicode).toBe(n === 253 ? name : prefix);
    }
  });

  it("omits the merged alpha channel when the image is opaque", () => {
    const merged = solid(w, h, (x, y) => [x, y, 3, 255]);
    const psd = parsePsd(
      concat(encodePsd({ width: w, height: h, layers: [{ name: "a", rgba: merged }], merged })),
    );
    expect(psd.channelCount).toBe(3);
    expect(psd.rawCount).toBe(1);
    expect(Buffer.from(psd.merged)).toEqual(Buffer.from(merged));
  });

  it("omits fully transparent layers and still writes a valid file", () => {
    const merged = new Uint8ClampedArray(w * h * 4);
    const psd = parsePsd(
      concat(
        encodePsd({
          width: w,
          height: h,
          layers: [
            { name: "a", rgba: empty },
            { name: "b", rgba: () => empty, hidden: true },
          ],
          merged,
        }),
      ),
    );
    expect(psd.rawCount).toBe(0);
    expect(psd.layers).toEqual([]);
    expect(psd.channelCount).toBe(4);
    expect(Buffer.from(psd.merged)).toEqual(Buffer.from(merged));
  });

  it("rejects mismatched sizes", () => {
    expect(() =>
      encodePsd({ width: 2, height: 2, layers: [], merged: new Uint8ClampedArray(4) }),
    ).toThrow();
    expect(() =>
      encodePsd({ width: 0, height: 2, layers: [], merged: new Uint8ClampedArray(0) }),
    ).toThrow();
    const merged = new Uint8ClampedArray(16);
    expect(() =>
      encodePsd({
        width: 2,
        height: 2,
        layers: [{ name: "x", rgba: () => new Uint8ClampedArray(4) }],
        merged,
      }),
    ).toThrow();
  });

  // Size and speed of a realistic export (2048² × 9 layers). Opt-in:
  // PSD_BENCH=1 npx vitest run src/lib/client/psd.test.ts
  it.runIf(process.env.PSD_BENCH)("benchmarks 2048² × 9 layers", () => {
    const W = 2048;
    const H = 2048;
    const src = new Uint8ClampedArray(W * H * 4);
    let s = 1;
    for (let i = 0; i < src.length; i += 4) {
      // Photo-like: smooth gradient plus noise (worst-ish case for RLE).
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      const px = (i >> 2) % W;
      const py = Math.floor((i >> 2) / W);
      src[i] = (px >> 3) + ((s >> 16) & 15);
      src[i + 1] = (py >> 3) + ((s >> 20) & 15);
      src[i + 2] = 128 + ((s >> 24) & 31);
      src[i + 3] = 255;
    }
    const layers = Array.from({ length: 9 }, (_, k) => {
      const rgba = new Uint8ClampedArray(src.length);
      for (let i = 0; i < src.length; i += 4) {
        const py = Math.floor((i >> 2) / W);
        // Horizontal bands for 8 parts; the 9th (restored) is full-frame.
        if (k === 8 || Math.floor((py * 8) / H) === k) rgba.set(src.subarray(i, i + 4), i);
      }
      return rgba;
    });
    // Lazily built planes, as the screen passes them.
    const lazy = layers.map((rgba, k) => ({ name: `레이어 ${k}`, rgba: () => rgba }));
    const heapBefore = process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers;
    const t0 = performance.now();
    const chunks = encodePsd({ width: W, height: H, layers: lazy, merged: src });
    const ms = performance.now() - t0;
    const bytes = chunks.reduce((n, c) => n + c.length, 0);
    const heapAfter = process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers;
    console.log(
      `PSD bench: ${ms.toFixed(0)} ms, ${(bytes / 2 ** 20).toFixed(1)} MiB file, ` +
        `${chunks.length} chunks, +${((heapAfter - heapBefore) / 2 ** 20).toFixed(0)} MiB heap ` +
        `(inputs ${((src.length * 10) / 2 ** 20).toFixed(0)} MiB)`,
    );
    expect(bytes).toBeGreaterThan(0);
  });
});
