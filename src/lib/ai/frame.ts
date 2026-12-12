import type { OutputFraming } from "@/lib/ai/types";
import type { AspectRatio, Quality } from "@/lib/presets";

// Both subscription providers drive an agent that calls a built-in image
// tool, so output size/quality can only be requested in words. Shared so
// Codex and Antigravity phrase it identically.

const ORIENTATION: Record<AspectRatio, string> = {
  "1:1": "square",
  "4:3": "landscape",
  "3:4": "portrait",
  "3:2": "landscape",
  "2:3": "portrait",
  "16:9": "wide landscape",
  "9:16": "tall portrait",
  "21:9": "ultra-wide panorama",
};

const QUALITY_HINT: Record<Quality, string> = {
  draft: "Use low quality for a fast draft.",
  standard: "Use medium quality.",
  high: "Use high quality at the highest available resolution.",
};

export function framePrompt(
  prompt: string,
  aspect: AspectRatio | null,
  quality: Quality,
  framing: OutputFraming = "preserve",
): string {
  const output = aspect
    ? `Output: one image, aspect ratio ${aspect} (${ORIENTATION[aspect]}).`
    : framing === "follow-request"
      ? "Output: one edited image with the same aspect ratio as the first attached image. Preserve unrequested framing. Follow the requested viewpoint and framing changes."
      : "Output: one image with the same aspect ratio and framing as the first attached image.";
  return `${prompt}\n\n${output} ${QUALITY_HINT[quality]}`;
}
