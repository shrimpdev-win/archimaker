import { describe, expect, it } from "vitest";
import { framePrompt } from "@/lib/ai/frame";

describe("framePrompt (Codex image requests)", () => {
  it("states the requested aspect ratio and orientation", () => {
    const p = framePrompt("경사지 주택", "16:9", "standard");
    expect(p.startsWith("경사지 주택")).toBe(true);
    expect(p).toContain("aspect ratio 16:9 (wide landscape)");
    expect(p).toContain("medium quality");
  });

  it("keeps the source framing for edits", () => {
    const p = framePrompt("야경으로", null, "high");
    expect(p).toContain("same aspect ratio and framing as the first attached image");
    expect(p).toContain("high quality");
  });

  it("allows camera changes without changing the source aspect ratio", () => {
    const p = framePrompt("move closer", null, "standard", "follow-request");
    expect(p).toContain("same aspect ratio as the first attached image");
    expect(p).toContain("Follow the requested viewpoint and framing changes");
    expect(p).not.toContain("same aspect ratio and framing");
  });
});
