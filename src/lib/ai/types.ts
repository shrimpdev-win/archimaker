import type { AiSettings } from "@/lib/ai/settings";
import type { ApiKeyStatus } from "@/lib/ai/status";
import type { GuideSource } from "@/lib/camera/spec";
import type { AspectRatio, Quality } from "@/lib/presets";
import type { PartialFailure, ProviderId } from "@/lib/schemas";

export type ConnectionSnapshot = {
  provider: ProviderId;
  settings: AiSettings;
  keys?: Promise<ApiKeyStatus>;
  revision: number;
};

export type InlineImage = { mimeType: string; data: string /* base64 */ };
export type SizedImage = InlineImage & { width: number; height: number };

export type OutputFraming = "preserve" | "follow-request";

export type GenerateImageInput = {
  prompt: string;
  aspectRatio: AspectRatio;
  quality: Quality;
  count: number;
  guide?: InlineImage;
  guideSource?: GuideSource;
  references: InlineImage[];
  snapshot?: ConnectionSnapshot;
  signal?: AbortSignal;
};

export type EditImageInput = {
  prompt: string;
  outputFraming?: OutputFraming;
  image: InlineImage;
  // Inpaint only: the source with the editable region tinted and outlined in
  // red. The CLI agents only see images, so this is how they get the region;
  // the client composites the result back through the real mask.
  guide?: InlineImage;
  // Inpaint only: the region as a binary PNG (white = edit) at the source's
  // size, used instead of the guide by API models that take a pixel mask.
  mask?: SizedImage;
  references: InlineImage[];
  quality: Quality;
  count: number;
  snapshot?: ConnectionSnapshot;
  signal?: AbortSignal;
};

export type AnalyzeImageInput = {
  system: string;
  prompt: string;
  image: InlineImage;
  jsonSchema: Record<string, unknown>;
  // Lowest reasoning effort for this analysis (Codex only); the user's
  // "high" setting still wins.
  minEffort?: "medium" | "high";
  snapshot?: ConnectionSnapshot;
  signal?: AbortSignal;
};

export type TextInput = {
  system: string;
  prompt: string;
  snapshot?: ConnectionSnapshot;
  signal?: AbortSignal;
};

export type LayerImageInput = {
  image: InlineImage;
  prompt: string;
  quality?: Quality;
  snapshot?: ConnectionSnapshot;
  signal?: AbortSignal;
};

export type ImageOutput = {
  images: InlineImage[];
  text?: string;
  model: string;
  partialFailure?: PartialFailure;
};

export interface AiProvider {
  readonly id: ProviderId;
  generateImage(input: GenerateImageInput): Promise<ImageOutput>;
  editImage(input: EditImageInput): Promise<ImageOutput>;
  canDecompose(signal?: AbortSignal, snapshot?: ConnectionSnapshot): Promise<boolean>;
  decomposeImage(input: LayerImageInput): Promise<{
    images: InlineImage[];
    text?: string;
    model: string;
    nativeMultiLayer: boolean;
  }>;
  extractLayerImage(
    input: LayerImageInput & { background: "transparent" | "opaque" },
  ): Promise<{ image: InlineImage; model: string; nativeAlpha: boolean }>;
  // 4K upscale of one image (API models that offer it, e.g. Nano Banana 3).
  upscaleImage(input: {
    image: InlineImage;
    snapshot?: ConnectionSnapshot;
    signal?: AbortSignal;
  }): Promise<ImageOutput>;
  analyzeImage(input: AnalyzeImageInput): Promise<{ json: unknown; model: string }>;
  generateText(input: TextInput): Promise<{ text: string; model: string }>;
}
