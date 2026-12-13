import { z } from "zod";
import { base64ToBytes, bytesToBase64 } from "@/lib/client/bytes";
import {
  canvasToBlob,
  ctx2d,
  MAX_SOURCE_EDGE,
  makeCanvas,
  withImageBitmap,
} from "@/lib/client/image";
import type { LayerProject, SaveLayerProjectInput } from "@/lib/client/layerProjects";
import { translate } from "@/lib/i18n";
import { MAX_IMAGE_BYTES } from "@/lib/image/budget";
import { sniffImage } from "@/lib/image/image-meta";
import type { RgbaLayer } from "@/lib/layers";
import { normalizeSceneEnvironment, SceneEnvironmentSchema } from "@/lib/scene-env";
import { renderSceneEnvironment } from "@/lib/scene-env-render";
import { ProviderIdSchema } from "@/lib/schemas";

type ArchiveDraft = Omit<SaveLayerProjectInput, "previewBlob">;

// The editor allows twelve layers plus a restored backdrop on a quick split.
const MAX_ARCHIVE_BYTES = 384 * 1024 * 1024;
const encoded = z
  .string()
  .min(1)
  .max(4 * Math.ceil(MAX_IMAGE_BYTES / 3));
const timestamp = z.int().min(0).max(8.64e15);
const edge = z.int().positive().max(MAX_SOURCE_EDGE);
const unit = z.number().min(0).max(1);
const item = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
  role: z.enum(["background", "prop"]),
  description: z.string(),
});
const layer = item.omit({ description: true }).extend({
  role: z.enum(["background", "prop", "polygon"]),
  visible: z.boolean(),
  opacity: unit,
  offsetX: z.int(),
  offsetY: z.int(),
  coverage: unit,
  usedMatting: z.boolean().optional(),
  provider: ProviderIdSchema,
  model: z.string(),
  png: encoded,
});
function uniqueIds(items: { id: string }[]) {
  return new Set(items.map(({ id }) => id)).size === items.length;
}
const archiveSchema = z.strictObject({
  format: z.literal("archimaker-layer-project"),
  version: z.literal(1),
  title: z.string().trim().min(1),
  width: edge,
  height: edge,
  createdAt: timestamp,
  updatedAt: timestamp,
  source: z.strictObject({
    mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
    data: encoded,
  }),
  plan: z.array(item).max(12).refine(uniqueIds),
  env: SceneEnvironmentSchema.transform(normalizeSceneEnvironment),
  layers: z.array(layer).min(1).max(13).refine(uniqueIds),
});

export function suggestedArchiveName(title: string): string {
  const safe = title
    .replace(/[<>:"/\\|?*\p{Cc}\p{Bidi_Control}]/gu, "_")
    .trim()
    .replace(/\.archilayer$/i, "");
  const stem =
    Array.from(safe)
      .slice(0, 60)
      .join("")
      .replace(/[. ]+$/, "") || translate("레이어 분해");
  const reserved = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(\.|$)/i.test(stem);
  return `${reserved ? "_" : ""}${stem}.archilayer`;
}

async function encode(blob: Blob) {
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

export async function serializeLayerProjectArchive(project: LayerProject): Promise<Blob> {
  const { title, width, height, createdAt, updatedAt, sourceBlob, plan, env } = project;
  const encodedSize = (blob: Blob) => 4 * Math.ceil(blob.size / 3);
  if (
    encodedSize(sourceBlob) +
      project.layers.reduce((sum, layer) => sum + encodedSize(layer.blob), 0) >
    MAX_ARCHIVE_BYTES
  )
    throw new Error(translate("작업 파일은 384 MiB 이하만 지원합니다."));
  const layers = [];
  for (const { blob, ...metadata } of project.layers) {
    layers.push({ ...metadata, png: await encode(blob) });
  }
  const data = archiveSchema.safeParse({
    format: "archimaker-layer-project",
    version: 1,
    title,
    width,
    height,
    createdAt,
    updatedAt,
    source: { mimeType: sourceBlob.type, data: await encode(sourceBlob) },
    plan,
    env,
    layers,
  });
  if (!data.success)
    throw new Error(translate("작업 파일로 저장할 프로젝트 정보를 확인해 주세요."));
  const result = new Blob([JSON.stringify(data.data)], { type: "application/json" });
  if (result.size > MAX_ARCHIVE_BYTES)
    throw new Error(translate("작업 파일은 384 MiB 이하만 지원합니다."));
  return result;
}

function decodeImage(data: string, type: string, width: number, height: number) {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = base64ToBytes(data);
  } catch {
    throw new Error(translate("작업 파일의 이미지 인코딩이 손상되었습니다."));
  }
  // Native decoders accept whitespace, omitted padding and nonzero unused bits.
  const meta = sniffImage(bytes);
  if (bytes.length > MAX_IMAGE_BYTES || meta?.mimeType !== type || bytesToBase64(bytes) !== data)
    throw new Error(translate("작업 파일의 이미지 데이터가 올바르지 않습니다."));
  if (
    !(meta.width === width && meta.height === height) &&
    !(meta.width === height && meta.height === width)
  )
    throw new Error(translate("작업 파일의 이미지 크기가 맞지 않습니다."));
  return new Blob([bytes], { type });
}

export async function parseLayerProjectArchive(
  input: string | Blob,
  makePreview: (project: ArchiveDraft) => Promise<Blob>,
): Promise<SaveLayerProjectInput> {
  if ((typeof input === "string" ? input.length : input.size) > MAX_ARCHIVE_BYTES)
    throw new Error(translate("작업 파일은 384 MiB 이하만 지원합니다."));
  let raw: unknown;
  try {
    raw = JSON.parse(typeof input === "string" ? input : await input.text());
  } catch {
    throw new Error(translate("작업 파일을 읽을 수 없습니다. JSON 형식을 확인해 주세요."));
  }
  const result = archiveSchema.safeParse(raw);
  if (!result.success) throw new Error(translate("지원하지 않는 분해 작업 파일 형식입니다."));
  const { title, width, height, source, plan, env, layers } = result.data;
  // Imports get a fresh local identity, even when reopening our own backup.
  const draft: ArchiveDraft = {
    title,
    width,
    height,
    sourceBlob: decodeImage(source.data, source.mimeType, width, height),
    plan,
    env,
    layers: layers.map(({ png, ...metadata }) => ({
      ...metadata,
      blob: decodeImage(png, "image/png", width, height),
    })),
  };
  return { ...draft, previewBlob: await makePreview(draft) };
}

export async function makeArchivePreview(project: ArchiveDraft): Promise<Blob> {
  const { width, height, env } = project;
  function checkSize(bitmap: ImageBitmap) {
    if (bitmap.width !== width || bitmap.height !== height)
      throw new Error(translate("작업 파일의 이미지 크기가 맞지 않습니다."));
  }
  await withImageBitmap(project.sourceBlob, checkSize);
  const canvas = makeCanvas(width, height);
  const ctx = ctx2d(canvas);
  const layers: RgbaLayer[] = [];
  // Decode hidden layers too, so a corrupt plane cannot enter the gallery.
  for (const { blob, ...metadata } of project.layers) {
    const rgba = await withImageBitmap(blob, (bitmap) => {
      checkSize(bitmap);
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(bitmap, 0, 0);
      return ctx.getImageData(0, 0, width, height).data;
    });
    layers.push({ ...metadata, width, height, rgba });
  }
  renderSceneEnvironment(canvas, { layers, env, width, height });
  return canvasToBlob(canvas);
}
