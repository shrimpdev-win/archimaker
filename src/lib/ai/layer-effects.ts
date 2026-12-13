"use client";

import { z } from "zod";
import { codexProvider } from "@/lib/ai/codex";
import { geminiProvider } from "@/lib/ai/gemini";
import { captureConnection } from "@/lib/ai/provider";
import { AiError } from "@/lib/ai/tauri";
import type { ConnectionSnapshot, InlineImage } from "@/lib/ai/types";
import { bytesToBase64 } from "@/lib/client/bytes";
import { withImageBitmap } from "@/lib/client/image";
import { translate } from "@/lib/i18n";
import { ImageInputError, readImageData } from "@/lib/image/budget";
import type { LayerRole } from "@/lib/layers";
import { QUALITY_IDS, type Quality } from "@/lib/presets";
import {
  describeSceneEnvironment,
  type SceneEnvironment,
  SceneEnvironmentSchema,
} from "@/lib/scene-env";
import { type ImageResponse, type ProviderId, ProviderIdSchema } from "@/lib/schemas";

export type LayerTransformPreset = {
  id: string;
  label: string;
  role: "all" | "background" | "prop";
  instruction: string;
};

export const LAYER_TRANSFORM_PRESETS: readonly LayerTransformPreset[] = [
  {
    id: "concrete",
    label: "노출콘크리트",
    role: "prop",
    instruction:
      "표면을 거푸집 이음선과 미세한 기공이 자연스럽게 보이는 노출콘크리트로 바꿔 주세요.",
  },
  {
    id: "timber",
    label: "목재 루버",
    role: "prop",
    instruction:
      "외장에 따뜻한 천연 목재 수직 루버를 일정한 간격으로 적용하고 나뭇결과 음영을 살려 주세요.",
  },
  {
    id: "brick",
    label: "적벽돌",
    role: "prop",
    instruction:
      "마감을 은은한 색 차이와 얇은 줄눈이 있는 클래식한 붉은 적벽돌 조적으로 바꿔 주세요.",
  },
  {
    id: "glass",
    label: "유리 커튼월",
    role: "prop",
    instruction:
      "파사드를 주변 풍경이 자연스럽게 비치는 반사 유리 커튼월로 바꾸고 기존 구조에 맞춰 멀리언을 배치해 주세요.",
  },
  {
    id: "interior-lights",
    label: "실내 조명 점등",
    role: "prop",
    instruction: "기존 창문 안쪽에서 따뜻한 실내 조명이 은은하게 새어 나오도록 해 주세요.",
  },
  {
    id: "autumn-foliage",
    label: "가을 단풍",
    role: "prop",
    instruction:
      "수목과 조경의 수형을 유지하며 잎을 붉은색과 주황색이 풍성하게 어우러진 가을 단풍으로 바꿔 주세요.",
  },
  {
    id: "snow-covered",
    label: "눈 쌓임",
    role: "all",
    instruction:
      "지붕과 나뭇가지 등 위를 향한 표면에 겨울 눈이 자연스럽게 소복이 쌓이게 해 주세요.",
  },
  {
    id: "sunset-sky",
    label: "노을 하늘",
    role: "background",
    instruction:
      "배경 하늘을 석양이 구름 가장자리를 금빛으로 물들이는 극적인 골든아워 풍경으로 바꿔 주세요.",
  },
  {
    id: "night-sky",
    label: "맑은 밤하늘",
    role: "background",
    instruction: "배경을 깊고 맑은 밤하늘과 도시의 불빛이 은은하게 보이는 원경으로 바꿔 주세요.",
  },
  {
    id: "wet-rain-ground",
    label: "비 젖은 지면",
    role: "background",
    instruction:
      "도로와 광장이 비에 젖어 포장재 질감에 따라 주변 불빛을 자연스럽게 반사하도록 해 주세요.",
  },
];

const PROVIDERS = { codex: codexProvider, gemini: geminiProvider };
const QualitySchema = z.enum(QUALITY_IDS).default("standard");
const TransformSchema = z.object({
  provider: ProviderIdSchema,
  layerName: z.string().trim().min(1).max(80),
  role: z.enum(["background", "prop", "polygon"]),
  instruction: z.string().trim().min(1).max(800),
  quality: QualitySchema,
});
const RelightSchema = z.object({
  provider: ProviderIdSchema,
  env: SceneEnvironmentSchema,
  extraPrompt: z.string().trim().max(800).optional(),
  adherence: z.enum(["strict", "balanced"]).default("strict"),
  quality: QualitySchema,
  count: z.literal([1, 2]).default(1),
});

function parse<T extends z.ZodType>(schema: T, params: unknown): z.infer<T> {
  const result = schema.safeParse(params);
  if (!result.success) {
    const messages = result.error.issues.map(
      (i) => `${i.path.join(".") || "params"}: ${i.message}`,
    );
    throw new AiError("bad_params", messages.join(", "));
  }
  return result.data;
}

// Match the AI entry point's image limits without importing the barrel back into this module.
async function blobToInline(blob: Blob, signal?: AbortSignal): Promise<InlineImage> {
  if (!blob) throw new AiError("bad_params", translate("입력 이미지가 필요합니다."));
  try {
    const { bytes, meta } = await readImageData(blob, 4096);
    signal?.throwIfAborted();
    if (typeof createImageBitmap === "function") {
      await withImageBitmap(blob, () => undefined, meta);
      signal?.throwIfAborted();
    }
    return { mimeType: meta.mimeType, data: bytesToBase64(bytes) };
  } catch (err) {
    if (err instanceof ImageInputError) throw new AiError(err.code, err.message);
    throw err;
  }
}

export async function transformSingleLayer(
  params: {
    provider: ProviderId;
    layerName: string;
    role: LayerRole;
    instruction: string;
    quality?: Quality;
  },
  files: { layerImage: Blob; sceneContext?: Blob },
  signal?: AbortSignal,
  connection?: ConnectionSnapshot,
): Promise<{ image: InlineImage; model: string; nativeAlpha: boolean }> {
  signal?.throwIfAborted();
  const p = parse(TransformSchema, params);
  const snapshot = connection ?? captureConnection(p.provider);
  // The alpha-aware provider method accepts only the isolated layer.
  const image = await blobToInline(files.layerImage, signal);
  const background = p.role === "background";
  const name = JSON.stringify(p.layerName);
  const prompt = [
    background
      ? `Image 1 is an opaque architectural background layer (${name}). Transform only the requested background elements naturally. Preserve the exact original composition, perspective, canvas dimensions, scale and boundaries. Do not add foreground people or vehicles.`
      : `Image 1 is an isolated single architectural layer (${name}) on a transparent canvas. Transform ONLY this subject according to the user request while keeping its EXACT original canvas dimensions, pixel coordinates, scale, perspective, silhouette alignment, and clean alpha transparency (zero alpha outside the subject, never draw a checkerboard).`,
    `User request: ${p.instruction}`,
    "Return only the edited layer, aligned for direct replacement in the original stack. Do not crop, recenter or add margins.",
  ].join("\n");
  signal?.throwIfAborted();
  const out = await PROVIDERS[p.provider].extractLayerImage({
    snapshot,
    image,
    prompt,
    background: background ? "opaque" : "transparent",
    quality: p.quality,
    signal,
  });
  signal?.throwIfAborted();
  return out;
}

export async function relightScene(
  params: {
    provider: ProviderId;
    env: SceneEnvironment;
    extraPrompt?: string;
    adherence?: "strict" | "balanced";
    quality?: Quality;
    count?: 1 | 2;
  },
  files: { originalComposite: Blob; gradedPreview?: Blob },
  signal?: AbortSignal,
  connection?: ConnectionSnapshot,
): Promise<ImageResponse> {
  signal?.throwIfAborted();
  const p = parse(RelightSchema, params);
  const snapshot = connection ?? captureConnection(p.provider);
  const image = await blobToInline(files.originalComposite, signal);
  signal?.throwIfAborted();
  // The provider reserves "guide" for a red inpainting mask. The first reference is Image 2.
  const references = files.gradedPreview ? [await blobToInline(files.gradedPreview, signal)] : [];
  const prompt = [
    "Photorealistically relight Image 1, the original architectural composite and source of geometry and materials.",
    p.adherence === "strict"
      ? "Strict: keep building geometry, windows, structural details, materials, prop positions and camera framing 100% identical. Change only lighting, time of day, sky, atmosphere, weather, shadows, reflections, interior window illumination and color grading."
      : "Balanced: preserve camera composition and major building masses. Enrich the sky, ground reflections and foliage to suit the target weather and time of day.",
    describeSceneEnvironment(p.env),
    references.length
      ? "Image 2 shows the exact target time-of-day mood, color grading, fog depth, weather feel, and glowing light source positions — match its lighting atmosphere and light placement photorealistically with physically accurate shadows, wet reflections, and ambient bounce light."
      : "",
    "Respect occlusion, light falloff, contact shadows and material-specific bounce light. Render interior glow through existing windows where indicated. Apply rain, wet pavement reflections, snow accumulation and depth fog only where the target conditions warrant them.",
    p.extraPrompt ? `Additional relighting request: ${p.extraPrompt}` : "",
    "Return only the relit Image 1 at the original framing.",
  ]
    .filter(Boolean)
    .join("\n");
  signal?.throwIfAborted();
  const out = await PROVIDERS[p.provider].editImage({
    snapshot,
    image,
    references,
    prompt,
    quality: p.quality,
    count: p.count,
    signal,
  });
  signal?.throwIfAborted();
  return { ...out, provider: p.provider, prompt };
}
