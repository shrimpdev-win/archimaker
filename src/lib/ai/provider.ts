"use client";

import { framePrompt } from "@/lib/ai/frame";
import { fanOut, parseJsonReply } from "@/lib/ai/output";
import { type AiSettings, getSettings, resolveConnectionMode } from "@/lib/ai/settings";
import { getCachedApiKeyStatus, keyStatusRevision, loadApiKeyStatus } from "@/lib/ai/status";
import { AiError, abortError, call, inDesktopApp, invokeCancellable } from "@/lib/ai/tauri";
import type {
  AiProvider,
  ConnectionSnapshot,
  EditImageInput,
  GenerateImageInput,
  InlineImage,
  OutputFraming,
  SizedImage,
} from "@/lib/ai/types";
import { translate } from "@/lib/i18n";
import type { AspectRatio, Quality } from "@/lib/presets";
import type { ProviderId } from "@/lib/schemas";

export function captureConnection(id: ProviderId): ConnectionSnapshot {
  const settings = { ...getSettings() };
  const revision = keyStatusRevision(id === "codex" ? "openai" : "gemini");
  if ((id === "codex" ? settings.openaiMode : settings.geminiMode) === "cli")
    return { provider: id, settings, revision };
  const cached = getCachedApiKeyStatus();
  const keys = cached ? Promise.resolve({ ...cached }) : loadApiKeyStatus();
  // Image conversion may fail before connect awaits the status read.
  void keys.catch(() => {});
  return { provider: id, settings, keys, revision };
}

export type ProviderRequest = {
  inputHandle?: string;
  prompt: string;
  system?: string;
  images: InlineImage[];
  wantImage: boolean;
  aspectRatio?: AspectRatio;
  quality?: Quality;
  outputSchema?: Record<string, unknown>;
  minEffort?: "medium" | "high";
  // Inpaint: the edit's parts, so an API model that takes a pixel mask can
  // be sent one in place of the red guide image.
  maskEdit?: MaskEdit;
  background?: "transparent" | "opaque" | "auto";
  task?: "upscale" | "decompose";
  allowMultiple?: boolean;
  jobId?: string;
  batchSize?: number;
  taskLabel?: string;
};
export type MaskEdit = {
  instruction: string;
  image: InlineImage;
  mask: SizedImage;
  references: InlineImage[];
  quality: Quality;
  outputFraming?: OutputFraming;
};
// Provider-specific: the request to send with a native mask, or null when the
// selected model (or this image) can't take one.
export type NativeMask = (
  model: string,
  request: ProviderRequest,
  edit: MaskEdit,
) => Promise<{ prompt: string; images: InlineImage[]; mask: InlineImage } | null>;
export type ApiFeatures = {
  nativeMask?: NativeMask;
  upscales?: (model: string) => boolean;
  decomposes?: (model: string) => boolean;
};
export type ProviderResult = {
  images: InlineImage[];
  text: string;
  revisedPrompts?: string[];
  structured?: unknown;
  model: string;
};
type CliRun = (
  req: ProviderRequest,
  settings: AiSettings,
  signal?: AbortSignal,
) => Promise<ProviderResult>;

// The subscription tools don't expose a background parameter. Keep the key
// color out of native API requests so the model can produce real alpha.
export function cliImagePrompt({ prompt, background }: ProviderRequest): string {
  if (background === "transparent") {
    return [
      prompt,
      "Return a transparent PNG with real alpha. If alpha is unavailable, use a perfectly flat, solid magenta (#FF00FF) background extending to every edge.",
      "Do not draw a transparency checkerboard, gradient or colored spill on the subject.",
    ].join("\n");
  }
  if (background === "opaque")
    return `${prompt}\nReturn a fully opaque image without transparency.`;
  return prompt;
}

function imageModel(model: string, suffix: string) {
  return (model || (suffix ? translate("계정 기본 모델") : "")) + suffix;
}

async function waitForStatus<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  let stop = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    stop = () => reject(abortError());
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
  });
  try {
    return await Promise.race([pending, cancelled]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

function editRequest(input: EditImageInput): ProviderRequest {
  const images = [input.image];
  let prompt = input.prompt;
  if (input.guide) {
    images.push(input.guide);
    prompt = [
      "Image 1 is the original. Image 2 is the same image with the region to edit tinted translucent red and outlined in solid red.",
      "Edit Image 1 ONLY inside the marked region and keep everything else unchanged.",
      "Return the complete edited Image 1 with the same framing and no red marks.",
      prompt,
    ].join("\n");
  }
  images.push(...input.references);
  return {
    prompt: framePrompt(prompt, null, input.quality, input.outputFraming),
    images,
    quality: input.quality,
    wantImage: true,
    ...(input.guide &&
      input.mask && {
        maskEdit: {
          instruction: input.prompt,
          image: input.image,
          mask: input.mask,
          references: input.references,
          quality: input.quality,
          outputFraming: input.outputFraming,
        },
      }),
  };
}

function upscaleUnavailable() {
  return new AiError(
    "model_unsupported",
    translate("4K 업스케일은 Gemini API 연결에서 Nano Banana 3를 선택했을 때만 쓸 수 있습니다."),
  );
}

export function createProvider(
  id: ProviderId,
  runCli: CliRun,
  imageTool: string,
  prepareGenerate: (input: GenerateImageInput) => string = (input) => input.prompt,
  checkCli?: (request: ProviderRequest, settings: AiSettings) => Promise<void>,
  api: ApiFeatures = {},
): AiProvider {
  const isOpenAI = id === "codex";
  function checkKey(revision: number, provider: ProviderId) {
    if (provider !== id || revision !== keyStatusRevision(isOpenAI ? "openai" : "gemini"))
      throw new AiError(
        "connection_changed",
        translate(
          "연결 설정이 바뀌어 다음 이미지 요청을 중단했습니다. 설정을 확인하고 다시 실행하세요.",
        ),
      );
  }

  async function routeFor(
    { provider, settings, keys: reading, revision }: ConnectionSnapshot,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const mode = isOpenAI ? settings.openaiMode : settings.geminiMode;
    if (mode === "cli" && provider === id) return { route: mode, expectedKeyRevision: undefined };
    checkKey(revision, provider);
    const keys = await waitForStatus(reading ?? loadApiKeyStatus(), signal);
    checkKey(revision, provider);
    if (isOpenAI ? keys.openaiError : keys.geminiError)
      throw new AiError(
        "key_vault",
        translate(
          "키 저장소를 확인하지 못했습니다. 설정에서 다시 확인하거나 연결 방식을 구독 CLI로 선택하세요.",
        ),
      );
    return {
      route: resolveConnectionMode(
        mode,
        isOpenAI ? keys.openaiConfigured : keys.geminiConfigured,
        true,
      ),
      expectedKeyRevision: isOpenAI ? keys.openaiRevision : keys.geminiRevision,
    };
  }

  async function connect(
    req: ProviderRequest,
    signal?: AbortSignal,
    snapshot = captureConnection(id),
  ) {
    const { settings } = snapshot;
    const { route, expectedKeyRevision } = await routeFor(snapshot, signal);
    signal?.throwIfAborted();
    if (route === "none")
      throw new AiError("api_key_missing", translate("설정에서 이 공급자의 API 키를 등록하세요."));
    const direct = route === "api_key";
    if (req.task === "upscale" && !direct) throw upscaleUnavailable();
    if (!direct) {
      if (checkCli) await waitForStatus(checkCli(req, settings), signal);
      signal?.throwIfAborted();
      // Installation and authentication errors come from the selected CLI. No paid fallback.
      return {
        direct,
        suffix: req.wantImage ? ` → ${imageTool}` : "",
        images: req.images,
        run: (inputHandle?: string) =>
          runCli(inputHandle ? { ...req, inputHandle } : req, settings, signal),
      };
    }
    const command = isOpenAI ? "openai_api" : "gemini_api";
    const model = req.wantImage
      ? isOpenAI
        ? settings.openaiImageModel
        : settings.geminiImageModel
      : isOpenAI
        ? settings.openaiApiModel
        : settings.geminiApiModel;
    if (req.task === "upscale" && !api.upscales?.(model)) throw upscaleUnavailable();
    const native =
      req.maskEdit && api.nativeMask
        ? await waitForStatus(api.nativeMask(model, req, req.maskEdit), signal)
        : null;
    signal?.throwIfAborted();
    const payload = {
      ...(expectedKeyRevision && { expectedKeyRevision }),
      prompt: native?.prompt ?? req.prompt,
      images: native?.images ?? req.images,
      model,
      wantImage: req.wantImage,
      ...(native && { mask: native.mask }),
      ...(req.background && { background: req.background }),
      ...(req.task && (req.task !== "decompose" || api.decomposes?.(model)) && { task: req.task }),
      ...(req.system && { system: req.system }),
      ...(req.aspectRatio && { aspectRatio: req.aspectRatio }),
      // Draft stays draft: the API maps it to its fastest setting, as the CLI
      // prompt already asks for a fast low-quality draft.
      ...(req.quality && { quality: req.quality }),
      ...(req.outputSchema && { outputSchema: req.outputSchema }),
      ...(req.jobId && { jobId: req.jobId }),
      ...(req.batchSize && req.batchSize > 1 && { batchSize: req.batchSize }),
      ...(req.taskLabel && { taskLabel: req.taskLabel }),
    };
    return {
      direct,
      suffix: native ? ` ${translate("· 정밀 마스크")}` : "",
      images: payload.images,
      run: (inputHandle?: string) => {
        checkKey(snapshot.revision, snapshot.provider);
        return invokeCancellable<ProviderResult>(
          `${command}_run`,
          `${command}_cancel`,
          inputHandle ? { ...payload, images: [], inputHandle } : payload,
          signal,
        );
      },
    };
  }

  function single(r: ProviderResult): ProviderResult {
    if (!Array.isArray(r.images) || r.images.length !== 1 || !r.images[0]?.data) {
      throw new AiError(
        "image_count_mismatch",
        translate("공급자가 한 요청에 이미지 한 장을 반환하지 않았습니다."),
      );
    }
    return r;
  }

  async function imageBatch(
    req: ProviderRequest,
    count: number,
    signal?: AbortSignal,
    snapshot?: ConnectionSnapshot,
  ) {
    if (!Number.isInteger(count) || count < 1 || count > 4) {
      throw new AiError("bad_params", translate("이미지 수는 1~4장 사이여야 합니다."));
    }
    const batchReq: ProviderRequest =
      count > 1 ? { ...req, jobId: req.jobId ?? crypto.randomUUID(), batchSize: count } : req;
    const connection = await connect(batchReq, signal, snapshot);
    signal?.throwIfAborted();
    let handle: string | undefined;
    if (count > 1 && connection.images.length && inDesktopApp()) {
      const value = await call<string>("register_input_images", {
        images: connection.images,
      }).catch(() => null);
      if (typeof value === "string" && value.length) handle = value;
    }
    try {
      signal?.throwIfAborted();
      const { results, partialFailure } = await fanOut(
        count,
        async () => single(await connection.run(handle)),
        signal,
      );
      // A subscription CLI on its account default reports no model name; label it
      // instead of leaving " → image-generator" with nothing before the arrow.
      const models = [...new Set(results.map((r) => r.model).filter(Boolean))].join(", ");
      return {
        images: results.map((r) => r.images[0]),
        model: imageModel(models, connection.suffix),
        text: results.flatMap((r) => r.revisedPrompts ?? []).join("\n\n") || undefined,
        ...(partialFailure && { partialFailure }),
      };
    } finally {
      if (handle) await call("release_input_images", { handle }).catch(() => {});
    }
  }

  return {
    id,
    generateImage(input) {
      return imageBatch(
        {
          prompt: framePrompt(prepareGenerate(input), input.aspectRatio, input.quality),
          images: [...(input.guide ? [input.guide] : []), ...input.references],
          aspectRatio: input.aspectRatio,
          quality: input.quality,
          wantImage: true,
          taskLabel: "generate",
        },
        input.count,
        input.signal,
        input.snapshot,
      );
    },
    editImage(input) {
      return imageBatch(
        { ...editRequest(input), taskLabel: input.mask ? "inpaint" : "image" },
        input.count,
        input.signal,
        input.snapshot,
      );
    },
    async canDecompose(signal, snapshot = captureConnection(id)) {
      signal?.throwIfAborted();
      const { settings } = snapshot;
      if (!api.decomposes?.(settings.geminiImageModel)) return false;
      return (await routeFor(snapshot, signal)).route === "api_key";
    },
    async decomposeImage({ image, prompt, quality = "high", signal, snapshot }) {
      // framePrompt explicitly asks for one output, which would collapse the stack.
      const connection = await connect(
        {
          prompt,
          images: [image],
          wantImage: true,
          quality,
          task: "decompose",
          allowMultiple: true,
          taskLabel: "layers",
        },
        signal,
        snapshot,
      );
      const { images, model, text } = await connection.run();
      if (!Array.isArray(images) || !images.length || images.some((item) => !item?.data)) {
        throw new AiError(
          "image_count_mismatch",
          translate("공급자가 올바른 레이어 이미지를 반환하지 않았습니다."),
        );
      }
      return {
        images,
        text: text || undefined,
        model: imageModel(model, connection.suffix),
        nativeMultiLayer: images.length >= 2,
      };
    },
    async extractLayerImage({ image, prompt, background, quality = "high", signal, snapshot }) {
      const connection = await connect(
        {
          prompt: framePrompt(prompt, null, quality),
          images: [image],
          wantImage: true,
          quality,
          background,
          taskLabel: "layers",
        },
        signal,
        snapshot,
      );
      const r = single(await connection.run());
      return {
        image: r.images[0],
        model: imageModel(r.model, connection.suffix),
        nativeAlpha: connection.direct && background === "transparent",
      };
    },
    async upscaleImage({ image, signal, snapshot }) {
      const connection = await connect(
        { prompt: "", images: [image], wantImage: true, task: "upscale", taskLabel: "upscale" },
        signal,
        snapshot,
      );
      const r = single(await connection.run());
      return { images: r.images, model: translate("{0} · 4K 업스케일", r.model) };
    },
    async analyzeImage(input) {
      const connection = await connect(
        {
          prompt: input.prompt,
          system: input.system,
          images: [input.image],
          outputSchema: input.jsonSchema,
          minEffort: input.minEffort,
          wantImage: false,
          taskLabel: "describe",
        },
        input.signal,
        input.snapshot,
      );
      const result = await connection.run();
      return { json: result.structured ?? parseJsonReply(result.text), model: result.model };
    },
    async generateText(input) {
      const connection = await connect(
        {
          prompt: input.prompt,
          system: input.system,
          images: [],
          wantImage: false,
          taskLabel: "text",
        },
        input.signal,
        input.snapshot,
      );
      const result = await connection.run();
      const text = result.text.trim();
      if (!text) throw new AiError("empty_response", translate("모델이 빈 응답을 반환했습니다."));
      return { text, model: result.model };
    },
  };
}
