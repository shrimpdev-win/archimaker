"use client";

import {
  cliImagePrompt,
  createProvider,
  type ProviderRequest,
  type ProviderResult,
} from "@/lib/ai/provider";
import type { AiSettings, CodexEffort } from "@/lib/ai/settings";
import { loadCodexModels } from "@/lib/ai/status";
import { AiError, invokeCancellable } from "@/lib/ai/tauri";
import { alphaHoleMask, pngImage } from "@/lib/client/mask";
import { translate } from "@/lib/i18n";

const IMAGE_INSTRUCTIONS = [
  "You are the rendering engine of an architecture design desktop app.",
  "For every request, call the built-in image generation tool exactly once.",
  "Pass the user's request to the tool faithfully: keep every constraint, do not add new design requirements.",
  "Attached images are inputs whose roles are described in the request.",
  "Never run shell commands and never read or write files.",
  "After the tool returns, reply with one short sentence.",
].join(" ");

const TEXT_INSTRUCTIONS =
  "You are a text-only assistant inside an architecture design desktop app. " +
  "Never run shell commands or read files and never generate images. Answer directly.";

function effortFor(req: ProviderRequest, settings: AiSettings): CodexEffort {
  if (!req.outputSchema) return settings.codexEffort;
  return settings.codexEffort === "high" || req.minEffort === "high" ? "high" : "medium";
}

async function checkModel(req: ProviderRequest, settings: AiSettings) {
  if (!settings.codexModel) return;
  const models = await loadCodexModels(settings.customCodexPath);
  const model = models.find((m) => m.id === settings.codexModel && !m.hidden);
  if (!model)
    throw new AiError(
      "model_unavailable",
      translate(
        "선택한 Codex 모델을 쓸 수 없습니다. 설정에서 자동 선택 또는 다른 모델을 선택하세요.",
      ),
    );
  if (req.images.length && model.inputModalities && !model.inputModalities.includes("image")) {
    throw new AiError(
      "model_unsupported",
      translate("선택한 Codex 모델에서 이미지 입력을 지원하지 않습니다."),
    );
  }
  const efforts = model.supportedReasoningEfforts;
  if (efforts?.length && !efforts.some((e) => e.reasoningEffort === effortFor(req, settings))) {
    throw new AiError(
      "unsupported_effort",
      translate(
        "이 작업에 필요한 추론 강도를 선택한 Codex 모델에서 지원하지 않습니다. 설정을 확인하세요.",
      ),
    );
  }
}

export const codexProvider = createProvider(
  "codex",
  (req, settings, signal) => {
    const instructions = req.wantImage
      ? IMAGE_INSTRUCTIONS
      : [req.system, TEXT_INSTRUCTIONS].filter(Boolean).join("\n\n");
    return invokeCancellable<ProviderResult>(
      "codex_run",
      "codex_cancel",
      {
        prompt: req.outputSchema ? `${req.system}\n\n${req.prompt}` : cliImagePrompt(req),
        images: req.inputHandle ? [] : req.images,
        ...(req.inputHandle && { inputHandle: req.inputHandle }),
        ...(settings.codexModel && { model: settings.codexModel }),
        ...(settings.customCodexPath && { customPath: settings.customCodexPath }),
        effort: effortFor(req, settings),
        developerInstructions: instructions,
        ...(req.outputSchema && { outputSchema: req.outputSchema }),
        wantImage: req.wantImage,
      },
      signal,
    );
  },
  "image_gen",
  undefined,
  checkModel,
  {
    // GPT Image edits take a mask for the first image (transparent = edit),
    // in the same format as that image. The red guide stays as Image 2 so the
    // prompt and numbering don't change.
    nativeMask: async (model, request, edit) => {
      if (!model.startsWith("gpt-image-")) return null;
      const [first, ...rest] = request.images;
      const [image, mask] = await Promise.all([pngImage(first), alphaHoleMask(edit.mask)]);
      return { prompt: request.prompt, images: [image, ...rest], mask };
    },
  },
);
