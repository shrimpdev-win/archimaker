"use client";

import { useProvider } from "@/components/shell/ProviderContext";
import { useToast } from "@/components/shell/Toast";
import { useAiTask } from "@/hooks/useAiTask";
import { extractCamera } from "@/lib/ai";
import { type CameraExtractResult, extractedToCameraSpec } from "@/lib/camera/extract";
import { type CameraSpec, summarizeCamera } from "@/lib/camera/spec";
import { encodeSource, loadSource, releaseSource } from "@/lib/client/image";
import { translate } from "@/lib/i18n";
import type { ProviderId } from "@/lib/schemas";

const EXTRACT_EDGE = 1536;

// "카메라·구도 가져오기" from a reference photo, shared by the camera panels.
// Confirmed axes are merged over the current camera; a low-confidence read
// leaves it untouched.
export function useCameraExtract(opts: {
  provider: ProviderId;
  camera: CameraSpec;
  bindSource?: (signal: AbortSignal) => AbortSignal;
  onCamera: (next: CameraSpec) => void;
  // Success message; by default the merged camera is summarized.
  announce?: (result: CameraExtractResult, merged: CameraSpec) => void;
}) {
  const toast = useToast();
  const task = useAiTask();
  const { current } = useProvider();

  const extract = (file: Blob) =>
    task.run(async (taskSignal) => {
      if (!current?.visionReady) return;
      const signal = opts.bindSource?.(taskSignal) ?? taskSignal;
      signal.throwIfAborted();
      const src = await loadSource(file, EXTRACT_EDGE);
      try {
        const encoded = await encodeSource(src, "image/jpeg");
        signal.throwIfAborted();
        const res = await extractCamera({ provider: opts.provider }, encoded, signal);
        signal.throwIfAborted();
        if (res.result.confidence === "low") {
          toast.info(translate("구도를 확정하기 어려워 기존 카메라 설정을 유지했습니다."));
          return;
        }
        const merged = extractedToCameraSpec(res.result, opts.camera);
        opts.onCamera(merged);
        if (opts.announce) {
          opts.announce(res.result, merged);
          return;
        }
        const summary = summarizeCamera(merged);
        toast.success(
          summary
            ? translate("카메라·구도를 가져왔습니다: {0}", summary)
            : translate("이미지에서 확정된 카메라 축을 찾지 못했습니다."),
        );
      } finally {
        releaseSource(src);
      }
    });

  return { busy: task.busy, cancel: task.cancel, extract };
}
