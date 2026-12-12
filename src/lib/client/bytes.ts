// The native codecs (WebView2/Chromium 140+) skip the intermediate binary
// string — the slow, memory-hungry part for multi-MB images.
type Base64Bytes = Uint8Array & { toBase64?: () => string };
type Base64Codec = { fromBase64?: (text: string) => Uint8Array<ArrayBuffer> };

export function base64ToBytes(data: string): Uint8Array<ArrayBuffer> {
  const native = (Uint8Array as unknown as Base64Codec).fromBase64;
  if (typeof native === "function") return native.call(Uint8Array, data);
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// btoa needs a binary string; build it in chunks so multi-MB images don't
// overflow the argument limit of String.fromCharCode.
export function bytesToBase64(bytes: Uint8Array): string {
  const native = (bytes as Base64Bytes).toBase64;
  if (typeof native === "function") return native.call(bytes);
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}
