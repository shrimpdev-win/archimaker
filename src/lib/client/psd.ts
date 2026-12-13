import { translate } from "@/lib/i18n";
// Minimal Photoshop (PSD v1) writer: RGB, 8 bits per channel, one RGBA pixel
// layer per entry, PackBits (RLE) compression everywhere, plus the merged
// image that previews and apps without layer support read. Pure functions
// over typed arrays (no DOM, no dependencies) so tests can parse it back.
//
// Layout follows Adobe's "Photoshop File Formats Specification": file header,
// color mode data, image resources, layer and mask information, image data.

export type PsdLayer = {
  name: string;
  // Full canvas size, straight (non-premultiplied) alpha. A function is
  // called once when the layer is encoded, so callers can build layers one at
  // a time instead of holding every full-size plane at once.
  rgba: Uint8ClampedArray | (() => Uint8ClampedArray);
  hidden?: boolean;
  opacity?: number; // 0..255, independent of the pixel alpha channel
  offsetX?: number;
  offsetY?: number;
};

export type PsdInput = {
  width: number;
  height: number;
  layers: PsdLayer[]; // bottom to top; fully transparent ones are left out
  merged: Uint8ClampedArray; // full canvas RGBA: what the visible layers show
};

// PSD v1 caps each side at 30,000 px.
const MAX_SIDE = 30000;

// --- PackBits ---

// Encodes `length` bytes read from `src` at `start` every `stride` bytes into
// `out` at `pos`; returns the new end. Runs of 3+ equal bytes become repeat
// packets, the rest literal packets of up to 128 bytes. Worst case grows the
// data by one byte per 128.
export function packBitsInto(
  src: ArrayLike<number>,
  start: number,
  length: number,
  stride: number,
  out: Uint8Array,
  pos: number,
): number {
  let i = 0;
  let o = pos;
  while (i < length) {
    const v = src[start + i * stride];
    let run = 1;
    while (i + run < length && run < 128 && src[start + (i + run) * stride] === v) run++;
    if (run >= 3) {
      out[o++] = 257 - run; // -(run - 1) as a signed byte
      out[o++] = v;
      i += run;
      continue;
    }
    const lit = i;
    const head = o++;
    while (i < length && i - lit < 128) {
      const a = src[start + i * stride];
      // Leave a run of 3 for the next repeat packet.
      if (
        i + 2 < length &&
        a === src[start + (i + 1) * stride] &&
        a === src[start + (i + 2) * stride]
      )
        break;
      out[o++] = a;
      i++;
    }
    out[head] = i - lit - 1;
  }
  return o;
}

export function packBits(bytes: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(bytes.length + Math.ceil(bytes.length / 128) + 1);
  return out.slice(0, packBitsInto(bytes, 0, bytes.length, 1, out, 0));
}

export function unpackBits(data: Uint8Array, expected: number): Uint8Array {
  const out = new Uint8Array(expected);
  let o = 0;
  let i = 0;
  while (o < expected && i < data.length) {
    const n = data[i++];
    if (n < 128) {
      for (let k = 0; k <= n; k++) out[o++] = data[i++];
    } else if (n > 128) {
      const v = data[i++];
      for (let k = 0; k < 257 - n; k++) out[o++] = v;
    }
  }
  if (o !== expected) throw new Error("PackBits data ended early");
  return out;
}

// --- Big-endian writer for the small structural parts ---

class Writer {
  private bytes: number[] = [];
  get size() {
    return this.bytes.length;
  }
  u8(v: number) {
    this.bytes.push(v & 255);
  }
  u16(v: number) {
    this.bytes.push((v >>> 8) & 255, v & 255);
  }
  u32(v: number) {
    this.bytes.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
  }
  i16(v: number) {
    this.u16(v < 0 ? v + 0x10000 : v);
  }
  i32(v: number) {
    this.u32(v >>> 0);
  }
  ascii(s: string) {
    for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i));
  }
  raw(b: readonly number[]) {
    for (const v of b) this.u8(v);
  }
  done(): Uint8Array<ArrayBuffer> {
    return Uint8Array.from(this.bytes);
  }
}

// --- Channel data ---

type Bounds = { top: number; left: number; bottom: number; right: number };

// Tight box around non-transparent pixels; null for a fully transparent layer.
function opaqueBounds(rgba: Uint8ClampedArray, width: number, height: number): Bounds | null {
  let top = height;
  let left = width;
  let bottom = 0;
  let right = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (rgba[row + x * 4 + 3] === 0) continue;
      if (y < top) top = y;
      bottom = y + 1;
      if (x < left) left = x;
      if (x >= right) right = x + 1;
    }
  }
  return top < bottom ? { top, left, bottom, right } : null;
}

// RLE rows of one channel inside `b`: per-row byte counts and the packed data.
// `scratch` is reused across channels to keep peak memory at one channel.
function packChannel(
  rgba: Uint8ClampedArray,
  width: number,
  b: Bounds,
  offset: number,
  scratch: { buf: Uint8Array },
): { counts: Uint16Array; data: Uint8Array<ArrayBuffer> } {
  const w = b.right - b.left;
  const rows = b.bottom - b.top;
  const worst = rows * (w + Math.ceil(w / 128));
  if (scratch.buf.length < worst) scratch.buf = new Uint8Array(worst);
  const counts = new Uint16Array(rows);
  let pos = 0;
  for (let r = 0; r < rows; r++) {
    const end = packBitsInto(
      rgba,
      ((b.top + r) * width + b.left) * 4 + offset,
      w,
      4,
      scratch.buf,
      pos,
    );
    counts[r] = end - pos;
    pos = end;
  }
  return { counts, data: scratch.buf.slice(0, pos) };
}

function countsBytes(counts: Uint16Array): number[] {
  const out: number[] = [];
  for (const c of counts) out.push(c >>> 8, c & 255);
  return out;
}

// Pascal string in ASCII (Photoshop takes the real name from `luni`), padded
// so the length byte plus text is a multiple of 4.
function pascalName(name: string): number[] {
  const ascii = Array.from(name, (ch) => {
    const c = ch.charCodeAt(0);
    return c >= 0x20 && c < 0x7f ? c : 0x5f; // "_"
  }).slice(0, 255);
  const out = [ascii.length, ...ascii];
  while (out.length % 4) out.push(0);
  return out;
}

// `luni` payload: UTF-16 code unit count, then the units big-endian.
function unicodeName(name: string): number[] {
  let n = Math.min(name.length, 255);
  if (n && name.charCodeAt(n - 1) >= 0xd800 && name.charCodeAt(n - 1) <= 0xdbff) n--;
  const out = [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  for (let i = 0; i < n; i++) {
    const c = name.charCodeAt(i);
    out.push(c >> 8, c & 255);
  }
  while (out.length % 4) out.push(0);
  return out;
}

// Layer channels: transparency (-1) then R, G, B; `offset` within RGBA.
const CHANNELS = [
  { id: -1, offset: 3 },
  { id: 0, offset: 0 },
  { id: 1, offset: 1 },
  { id: 2, offset: 2 },
] as const;

// Composite gray + 4 channels, each source and destination range "0 0 255 255".
const BLEND_RANGES = Array.from({ length: 10 }, () => [0, 0, 255, 255]).flat();

// Returns the file as chunks (wrap them in a Blob) so a large document never
// needs one contiguous buffer.
export function encodePsd(input: PsdInput): Uint8Array<ArrayBuffer>[] {
  const { width, height, layers, merged } = input;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > MAX_SIDE ||
    height > MAX_SIDE
  )
    throw new Error(translate("PSD 크기가 올바르지 않습니다."));
  const size = width * height * 4;
  const sizeError = () => new Error(translate("레이어 크기가 문서 크기와 다릅니다."));
  if (merged.length !== size) throw sizeError();
  if (layers.length > 0x7fff) throw new Error(translate("레이어가 너무 많습니다."));

  let transparent = false;
  for (let i = 3; i < merged.length; i += 4)
    if (merged[i] !== 255) {
      transparent = true;
      break;
    }

  const scratch = { buf: new Uint8Array(0) };
  const records = new Writer();
  const channelChunks: Uint8Array<ArrayBuffer>[] = [];
  let channelBytes = 0;
  let written = 0;
  for (const layer of layers) {
    const rgba = typeof layer.rgba === "function" ? layer.rgba() : layer.rgba;
    if (rgba.length !== size) throw sizeError();
    const b = opaqueBounds(rgba, width, height);
    // A fully transparent layer has nothing to show; a 0×0 layer with
    // zero-row RLE channels is an edge case readers handle unevenly.
    if (!b) continue;
    const dx = Math.round(layer.offsetX ?? 0);
    const dy = Math.round(layer.offsetY ?? 0);
    const left = b.left + dx,
      right = b.right + dx;
    const top = b.top + dy,
      bottom = b.bottom + dy;
    if (
      left > right ||
      top > bottom ||
      ![left, top, right, bottom].every(
        (v) => Number.isInteger(v) && v >= -0x80000000 && v <= 0x7fffffff,
      )
    )
      throw new Error(translate("PSD 레이어 좌표가 허용 범위를 벗어났습니다."));
    written++;
    const lengths: number[] = [];
    for (const c of CHANNELS) {
      const { counts, data } = packChannel(rgba, width, b, c.offset, scratch);
      const head = Uint8Array.from([0, 1, ...countsBytes(counts)]); // compression 1 = RLE
      channelChunks.push(head, data);
      lengths.push(head.length + data.length);
      channelBytes += head.length + data.length;
    }
    // PSD bounds may extend beyond the canvas. Keep all of the original
    // channels so an editor can move an off-canvas object back into view.
    records.i32(top);
    records.i32(left);
    records.i32(bottom);
    records.i32(right);
    records.u16(CHANNELS.length);
    CHANNELS.forEach((c, i) => {
      records.i16(c.id);
      records.u32(lengths[i]);
    });
    records.ascii("8BIM");
    records.ascii("norm");
    records.u8(Math.round(Math.min(255, Math.max(0, layer.opacity ?? 255))));
    records.u8(0); // clipping: base
    records.u8(layer.hidden ? 0x02 : 0); // bit 1 set = hidden
    records.u8(0); // filler
    const name = pascalName(layer.name);
    const luni = unicodeName(layer.name);
    records.u32(4 + 4 + BLEND_RANGES.length + name.length + 12 + luni.length);
    records.u32(0); // no layer mask
    records.u32(BLEND_RANGES.length);
    records.raw(BLEND_RANGES);
    records.raw(name);
    records.ascii("8BIM");
    records.ascii("luni");
    records.u32(luni.length);
    records.raw(luni);
  }

  // Layer info = count, records, channel data, padded to an even length. A
  // negative count tells readers the merged image's first alpha channel is
  // its transparency.
  const layerInfo = 2 + records.size + channelBytes;
  const layerInfoPadded = layerInfo + (layerInfo % 2);

  const head = new Writer();
  head.ascii("8BPS");
  head.u16(1); // version 1 = PSD (2 would be PSB)
  head.raw([0, 0, 0, 0, 0, 0]);
  head.u16(transparent ? 4 : 3);
  head.u32(height);
  head.u32(width);
  head.u16(8); // bits per channel
  head.u16(3); // color mode RGB
  head.u32(0); // color mode data
  head.u32(0); // image resources
  head.u32(4 + layerInfoPadded + 4); // layer and mask information
  head.u32(layerInfoPadded);
  head.i16(transparent ? -written : written);

  // Merged image data: compression, the row counts of every channel, then the
  // channels in order (R, G, B[, A]).
  const full: Bounds = { top: 0, left: 0, bottom: height, right: width };
  const mergedCounts = new Writer();
  mergedCounts.u16(1);
  const mergedData: Uint8Array<ArrayBuffer>[] = [];
  for (const offset of transparent ? [0, 1, 2, 3] : [0, 1, 2]) {
    const { counts, data } = packChannel(merged, width, full, offset, scratch);
    mergedCounts.raw(countsBytes(counts));
    mergedData.push(data);
  }

  const tail = new Writer();
  if (layerInfo % 2) tail.u8(0);
  tail.u32(0); // global layer mask info
  return [
    head.done(),
    records.done(),
    ...channelChunks,
    tail.done(),
    mergedCounts.done(),
    ...mergedData,
  ];
}
