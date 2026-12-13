"use client";

import { framePrompt } from "@/lib/ai/frame";
import {
  cliImagePrompt,
  createProvider,
  type NativeMask,
  type ProviderResult,
} from "@/lib/ai/provider";
import { loadAgyStatus } from "@/lib/ai/status";
import { AiError, invokeCancellable } from "@/lib/ai/tauri";

// Nano Banana 3 (API only): pixel-mask edits and 4K upscaling. The
// Antigravity CLI picks its own image model and can't attach a mask.
export function isNanoBanana3(model: string): boolean {
  return model === "gemini-nano-banana-3" || model.startsWith("gemini-nano-banana-3-");
}

export const MASK_LEAD =
  "Image 1 is the original. Image 2 is its edit mask: change Image 1 only where the mask is white and keep every pixel where it is black unchanged. Return the complete edited Image 1 with no mask marks.";

// Documented hard-mask limits: 512×512 up to the 2K budget, at most 8:1. The
// lower bound is applied per side: a server rejection has no fallback, while
// the guide path still works for a narrow strip.
const MASK_MIN_SIDE = 512;
const MASK_MAX_PIXELS = 2048 * 2048;

const nanoBanana3Mask: NativeMask = async (model, _request, edit) => {
  if (!isNanoBanana3(model)) return null;
  const { width: w, height: h } = edit.mask;
  if (Math.min(w, h) < MASK_MIN_SIDE || w * h > MASK_MAX_PIXELS || Math.max(w / h, h / w) > 8) {
    return null;
  }
  return {
    // The mask follows Image 1 on the wire, so references keep numbers 3+.
    prompt: framePrompt(
      `${MASK_LEAD}\n${edit.instruction}`,
      null,
      edit.quality,
      edit.outputFraming,
    ),
    images: [edit.image, ...edit.references],
    mask: { mimeType: edit.mask.mimeType, data: edit.mask.data },
  };
};

export function imageTask(request: string, hasInputs: boolean, allowMultiple = false): string {
  const paths = allowMultiple
    ? "the absolute paths of all generated images in layer order, one per line"
    : "the absolute path of the generated image";
  return [
    allowMultiple
      ? "Use the image-generator subagent to create the requested separate layer images with generate_image."
      : "Use the image-generator subagent to create exactly one image with generate_image.",
    "Give the subagent BOTH the tool-use rules and the delimited render request below:",
    hasInputs
      ? "Also give the subagent the input image file paths listed at the end, in their listed order."
      : "",
    "Tool-use rules for the image-generator subagent (not image content):",
    "Call generate_image once. Copy only the render request between the --- delimiters into the tool's image prompt verbatim. Do not translate, summarize, rewrite, or add architectural requirements.",
    "Keep these tool-use rules and delimiters out of the tool's image prompt.",
    hasInputs
      ? "Pass the input image files listed at the end to generate_image as input images, keeping their order (Image 1 first)."
      : "",
    "Do not run shell commands and do not write any other files.",
    `Return only ${paths}.`,
    "Render request:",
    "---",
    request,
    "---",
    "Do not run shell commands and do not write any other files.",
    `When the subagent finishes, reply only with ${paths}.`,
  ]
    .filter(Boolean)
    .join("\n");
}

const TEXT_RULES =
  "Do not run shell commands, do not write files, and do not generate images. Answer directly.";

// Gemini tends to carry the guide's diagram marks into the render.
export const GUIDE_DIAGRAM_WARNING =
  "Image 1 is only a camera diagram: the output must show no grid floor, outline rectangles, flat frame blocks or blank panels from it.";

// Structured analysis (region finding, scene geometry, layer split, camera
// extraction) on the account default ran on the slowest reasoning tier: Neon
// XHigh took 3.5–7 min per call and a 7-layer split ran past 10 min, while
// Hydrogen Medium answered the same requests in 49–71 s with the same people
// outlines and a horizon within 2 % of the visible sea line (live, 2026-12-11).
// So when the user has not picked a model, analysis uses it if the account
// offers it; images and free-text answers keep the account default.
export const AGY_ANALYSIS_MODEL = "gemini-4-hydrogen-medium";

export function pickAnalysisModel(models: readonly { id: string }[]): string | undefined {
  return models.some((m) => m.id === AGY_ANALYSIS_MODEL) ? AGY_ANALYSIS_MODEL : undefined;
}

// One `agy models` lookup per CLI path and session. A failed or signed-out
// lookup is forgotten so the next request asks again; that request runs on the account
// default (a login or install problem then surfaces from the run itself).
const analysisModels = new Map<string, Promise<string | undefined>>();

function agyAnalysisModel(customPath: string): Promise<string | undefined> {
  let pending = analysisModels.get(customPath);
  if (!pending) {
    pending = loadAgyStatus(customPath).then((status) => {
      // Signed out: no model list yet, so ask again after the login.
      if (!status.loggedIn) analysisModels.delete(customPath);
      return pickAnalysisModel(status.models);
    });
    analysisModels.set(customPath, pending);
    pending.catch(() => analysisModels.delete(customPath));
  }
  return pending.catch(() => undefined);
}

export const geminiProvider = createProvider(
  "gemini",
  async (req, settings, signal) => {
    const model =
      settings.agyModel ||
      (req.outputSchema && !req.wantImage
        ? await agyAnalysisModel(settings.customAgyPath)
        : undefined);
    signal?.throwIfAborted();
    const prompt = req.wantImage
      ? imageTask(cliImagePrompt(req), req.images.length > 0, req.allowMultiple)
      : [
          req.system,
          req.prompt,
          req.outputSchema &&
            "Look at Image 1 (path listed at the end) with view_file before answering.",
          TEXT_RULES,
        ]
          .filter(Boolean)
          .join("\n\n");
    return invokeCancellable<ProviderResult>(
      "agy_run",
      "agy_cancel",
      {
        prompt,
        images: req.inputHandle ? [] : req.images,
        ...(req.inputHandle && { inputHandle: req.inputHandle }),
        wantImage: req.wantImage,
        ...(req.allowMultiple && { allowMultiple: true }),
        ...(model && { model }),
        ...(settings.customAgyPath && { customPath: settings.customAgyPath }),
        ...(req.outputSchema && { jsonSchema: req.outputSchema }),
      },
      signal,
    );
  },
  "image-generator",
  (input) =>
    input.guide && input.guideSource === "generated"
      ? `${input.prompt}\n${GUIDE_DIAGRAM_WARNING}`
      : input.prompt,
  async (_req, settings) => {
    if (!settings.agyModel) return;
    const status = await loadAgyStatus(settings.customAgyPath);
    if (!status.installed)
      throw new AiError(
        "agy_not_installed",
        "Antigravity CLI를 설치하거나 설정에서 경로를 확인하세요.",
      );
    if (status.authState === "check_failed")
      throw new AiError(
        "status_check_failed",
        "Antigravity의 모델 목록을 확인할 수 없습니다. 연결을 확인하세요.",
      );
    if (!status.loggedIn) throw new AiError("agy_auth", "Antigravity 로그인이 필요합니다.");
    if (!status.models.some((model) => model.id === settings.agyModel)) {
      throw new AiError(
        "model_unavailable",
        "선택한 Gemini 모델을 쓸 수 없습니다. 설정에서 자동 선택 또는 다른 모델을 선택하세요.",
      );
    }
  },
  { nativeMask: nanoBanana3Mask, upscales: isNanoBanana3, decomposes: isNanoBanana3 },
);
