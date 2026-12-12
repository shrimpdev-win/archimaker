import { translate } from "@/lib/i18n";
// Picks the model out of a multi-file selection. glTF and OBJ often reference
// sidecar files (.bin, textures, .mtl) by relative path, so the user selects
// them together and the loader resolves references by file name.

export type ModelFormat = "glb" | "gltf" | "obj";

const PRIORITY: readonly ModelFormat[] = ["glb", "gltf", "obj"];

export function extensionOf(name: string): string {
  const base = resourceKey(name);
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot + 1) : "";
}

/** Case-insensitive file name of a path or URL, without query/fragment. */
export function resourceKey(pathOrUrl: string): string {
  const clean = pathOrUrl.split(/[?#]/)[0] ?? "";
  const base = clean.split(/[\\/]/).pop() ?? "";
  let decoded = base;
  try {
    decoded = decodeURIComponent(base);
  } catch {
    // Not percent-encoded (e.g. a literal "%" in the name) — use it as is.
  }
  return decoded.toLowerCase();
}

export function pickModelFile<T extends { name: string }>(
  files: readonly T[],
): { file: T; format: ModelFormat } | null {
  for (const format of PRIORITY) {
    const file = files.find((f) => extensionOf(f.name) === format);
    if (file) return { file, format };
  }
  return null;
}

export function modelLabel(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  return base.replace(/\.(glb|gltf|obj)$/i, "") || translate("3D 모델");
}

// Sidecars the model cannot be read without: glTF geometry buffers. Every
// other missing sidecar (textures in any format — tga, tif, dds, ktx2… — or
// an MTL) gets a blank stand-in and only turns surfaces white, which the
// viewer reports as a notice instead of refusing the model. Listing the
// required kinds rather than the optional ones keeps an unusual texture
// format from rejecting an otherwise readable model.
const REQUIRED_EXTENSIONS = new Set(["bin"]);

export function isRequiredSidecar(name: string): boolean {
  return REQUIRED_EXTENSIONS.has(extensionOf(name));
}

/** The error to show when files the model cannot be read without are missing. */
export function missingRequiredMessage(missing: Iterable<string>): string | null {
  const required = [...missing].filter(isRequiredSidecar);
  if (required.length === 0) return null;
  const shown = required.slice(0, 3).join(", ");
  return translate(
    "모델에 필요한 파일 {0}개({1}{2})를 찾지 못했습니다. 모델과 같은 폴더의 파일을 함께 선택하세요.",
    required.length,
    shown,
    required.length > 3 ? ` ${translate("등")}` : "",
  );
}

export const MAX_MODEL_FILES = 128;
export const MAX_MODEL_BYTES = 64 * 1024 * 1024;
export const MAX_SELECTION_BYTES = 128 * 1024 * 1024;
export const MAX_MODEL_VERTICES = 1_000_000;
export const MAX_TEXTURE_PIXELS = 32 * 1024 * 1024;

export function validateSelection(files: readonly Pick<File, "name" | "size">[]) {
  if (files.length > MAX_MODEL_FILES)
    throw new Error(translate("3D 파일은 최대 128개까지 선택할 수 있습니다."));
  let total = 0;
  for (const file of files) {
    if (file.size > MAX_MODEL_BYTES)
      throw new Error(translate("파일이 64MB를 넘습니다: {0}", file.name));
    total += file.size;
  }
  if (total > MAX_SELECTION_BYTES)
    throw new Error(translate("선택한 3D 파일의 합계는 128MB 이하여야 합니다."));
}

function normalizedPath(raw: string): string {
  const parts: string[] = [];
  for (const part of raw.replaceAll("\\", "/").split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part.toLowerCase());
  }
  return parts.join("/");
}

export function selectionPath(file: File): string {
  return normalizedPath(file.webkitRelativePath || file.name);
}

export function directoryOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/") + 1);
}

/** A flat file picker has no directory information. Use a basename only if unique. */
export class SelectedFiles {
  private readonly byPath = new Map<string, File[]>();
  private readonly byName = new Map<string, File[]>();
  constructor(files: readonly File[]) {
    for (const file of files) {
      const path = selectionPath(file);
      const name = path.slice(path.lastIndexOf("/") + 1);
      for (const [map, key] of [
        [this.byPath, path],
        [this.byName, name],
      ] as const) {
        const group = map.get(key) ?? [];
        group.push(file);
        map.set(key, group);
      }
    }
  }

  resolve(uri: string, base = ""): File | undefined {
    let decoded = uri.split(/[?#]/)[0] ?? "";
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // Some exporters store literal percent signs in paths.
    }
    const path = normalizedPath(base + decoded);
    const match = this.byPath.get(path) ?? this.byName.get(path.slice(path.lastIndexOf("/") + 1));
    if (match && match.length > 1) throw new Error(`경로를 구분할 수 없는 파일입니다: ${uri}`);
    const file = match?.[0];
    return file && (!file.webkitRelativePath || selectionPath(file) === path) ? file : undefined;
  }
}
