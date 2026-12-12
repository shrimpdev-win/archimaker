import { z } from "zod";
import { CameraBucketExtractSchema, type CameraExtractResult } from "@/lib/camera/extract";
import type { CameraSpec } from "@/lib/camera/spec";
import { ASPECT_RATIOS, PRESET_IDS, QUALITY_IDS, TRANSFORM_GROUPS } from "@/lib/presets";

// Parameter contracts for the AI entry points in lib/ai/index.ts. Screens
// pass plain objects; they're validated here before any model call.

// codex = ChatGPT subscription through the local Codex app-server;
// The stable history IDs also cover direct API connections.
export const PROVIDER_IDS = ["codex", "gemini"] as const;
export const ProviderIdSchema = z.enum(PROVIDER_IDS);
export type ProviderId = z.infer<typeof ProviderIdSchema>;

const QualitySchema = z.enum(QUALITY_IDS).default("standard");
const CountSchema = z.number().int().min(1).max(4).default(1);
const PromptSchema = z.string().trim().min(1, "프롬프트를 입력하세요").max(4000);

// Older 3D builds sent and saved "perspective" for the exterior view.
// Normalize that legacy ID at both request and recipe boundaries.
export const ViewSchema = z.preprocess(
  (value) => (value === "perspective" ? "exterior" : value),
  z.enum(PRESET_IDS.view),
);

export const OrbitValuesSchema = z.object({
  azimuthDeg: z.number().min(-180).max(180),
  heightM: z.number().min(0.3).max(300),
  focalMm: z.number().min(14).max(135),
  fill: z.number().min(0.15).max(1.5),
});

export const CameraSpecSchema = z.object({
  projection: z.enum(PRESET_IDS.cameraProjection).optional(),
  height: z.enum(PRESET_IDS.cameraHeight).optional(),
  azimuth: z.enum(PRESET_IDS.cameraAzimuth).optional(),
  lens: z.enum(PRESET_IDS.cameraLens).optional(),
  distance: z.enum(PRESET_IDS.cameraDistance).optional(),
  composition: z.enum(PRESET_IDS.cameraComposition).optional(),
  verticals: z.enum(PRESET_IDS.cameraVerticals).optional(),
  orbit: OrbitValuesSchema.optional(),
});

export const GuideModeSchema = z.enum(["off", "balanced", "strict"]).default("off");
export const GuideSourceSchema = z.enum(["generated", "photo-edges", "photo"]).default("generated");

export const GenerateParamsSchema = z.object({
  provider: ProviderIdSchema,
  prompt: PromptSchema,
  buildingType: z.enum(PRESET_IDS.buildingType).optional(),
  view: ViewSchema.optional(),
  style: z.enum(PRESET_IDS.style).optional(),
  lighting: z.enum(PRESET_IDS.lighting).optional(),
  camera: CameraSpecSchema.optional(),
  guide: GuideModeSchema,
  guideSource: GuideSourceSchema.optional(),
  aspectRatio: z.enum(ASPECT_RATIOS).default("16:9"),
  quality: QualitySchema,
  count: CountSchema,
  // "raw" sends the prompt verbatim — used when it already came out of the
  // enhancer or the image analyzer and wrapping it again would only dilute it.
  promptMode: z.enum(["compose", "raw"]).default("compose"),
});
export type GenerateParams = z.infer<typeof GenerateParamsSchema>;

const transformGroupIds = TRANSFORM_GROUPS.map((g) => g.id) as [string, ...string[]];

const TransformSelectionsSchema = z
  .partialRecord(z.enum(transformGroupIds), z.string())
  .refine(
    (sel) =>
      Object.entries(sel).every(([groupId, presetId]) =>
        TRANSFORM_GROUPS.find((g) => g.id === groupId)?.presets.some((p) => p.id === presetId),
      ),
    "알 수 없는 변환 프리셋입니다",
  );

export const EditParamsSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("inpaint"),
    provider: ProviderIdSchema,
    prompt: PromptSchema,
    camera: CameraSpecSchema.optional(),
    guide: GuideModeSchema.optional(),
    guideSource: GuideSourceSchema.optional(),
    quality: QualitySchema,
    count: CountSchema,
  }),
  z.object({
    mode: z.literal("control"),
    provider: ProviderIdSchema,
    prompt: PromptSchema,
    control: z.enum(PRESET_IDS.control),
    adherence: z.enum(PRESET_IDS.adherence).default("balanced"),
    buildingType: z.enum(PRESET_IDS.buildingType).optional(),
    view: ViewSchema.optional(),
    style: z.enum(PRESET_IDS.style).optional(),
    lighting: z.enum(PRESET_IDS.lighting).optional(),
    camera: CameraSpecSchema.optional(),
    guide: GuideModeSchema.optional(),
    guideSource: GuideSourceSchema.optional(),
    quality: QualitySchema,
    count: CountSchema,
  }),
  z.object({
    mode: z.literal("transform"),
    provider: ProviderIdSchema,
    prompt: z.string().trim().max(4000).default(""),
    selections: TransformSelectionsSchema.default({}),
    camera: CameraSpecSchema.optional(),
    guide: GuideModeSchema.optional(),
    guideSource: GuideSourceSchema.optional(),
    quality: QualitySchema,
    count: CountSchema,
  }),
  z.object({
    mode: z.literal("depth"),
    provider: ProviderIdSchema,
  }),
]);
export type EditParams = z.infer<typeof EditParamsSchema>;

export const DescribeParamsSchema = z.object({
  provider: ProviderIdSchema,
  language: z.enum(["ko", "en"]).default("ko"),
});

export const ExtractCameraParamsSchema = z.object({
  provider: ProviderIdSchema,
});

export const EnhanceParamsSchema = z.object({
  provider: ProviderIdSchema,
  prompt: PromptSchema,
  buildingType: z.enum(PRESET_IDS.buildingType).optional(),
  view: ViewSchema.optional(),
  style: z.enum(PRESET_IDS.style).optional(),
  lighting: z.enum(PRESET_IDS.lighting).optional(),
  camera: CameraSpecSchema.optional(),
});
export type EnhanceParams = z.infer<typeof EnhanceParamsSchema>;

// Structured output of the image analyzer. Every field is required (empty
// string/array when not applicable) because OpenAI strict JSON schema mode
// rejects optional properties.
export const DescribeResultSchema = z.object({
  summary: z.string().describe("2-3 sentence overview of the image"),
  imageKind: z.string().describe("photo, render, sketch, floor plan, section, model photo, etc."),
  buildingType: z.string().describe("Likely program / use of the building"),
  style: z.string().describe("Architectural style or movement"),
  massing: z.string().describe("Massing, form and composition"),
  facade: z.string().describe("Facade articulation, openings, rhythm"),
  materials: z.array(z.string()).describe("Visible materials"),
  colorPalette: z.array(z.string()).describe("Dominant colors"),
  lighting: z.string().describe("Lighting, time of day, mood"),
  camera: z.string().describe("Viewpoint, perspective, lens feel"),
  cameraSpec: CameraBucketExtractSchema.describe(
    "Structured camera and composition buckets estimated from the image",
  ),
  context: z.string().describe("Site, landscape, surroundings"),
  notableFeatures: z.array(z.string()).describe("Distinctive design elements"),
  promptEn: z
    .string()
    .trim()
    .describe("A detailed English image-generation prompt that would recreate this image"),
  promptKo: z.string().trim().describe("The same prompt written in Korean"),
});
export type DescribeResult = z.infer<typeof DescribeResultSchema>;

// --- Results ---

export type ApiImage = { mimeType: string; data: string };
// Some of N parallel image requests failed while others succeeded.
export type PartialFailure = {
  requested: number;
  failed: number;
  reasons: string[]; // distinct error messages
  resetsAt?: number; // epoch seconds, when a failure was the usage limit
};
export type PostProcessStatus = "applied" | "unchanged" | "unmeasurable" | "fallback_original";
export type ImageResponse = {
  warnings?: string[];
  postProcessStatus?: PostProcessStatus;
  images: ApiImage[];
  text?: string;
  provider: ProviderId;
  model: string;
  prompt: string;
  // Produced by the app itself without a model call (e.g. straighten).
  local?: boolean;
  partialFailure?: PartialFailure;
};
export type DescribeResponse = { result: DescribeResult; provider: ProviderId; model: string };
export type ExtractCameraResponse = {
  result: CameraExtractResult;
  spec: CameraSpec;
  provider: ProviderId;
  model: string;
};
export type EnhanceResponse = { prompt: string; provider: ProviderId; model: string };
