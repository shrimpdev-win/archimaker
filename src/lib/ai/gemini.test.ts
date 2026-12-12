import { describe, expect, it } from "vitest";
import { imageTask } from "@/lib/ai/gemini";

describe("imageTask (Antigravity image requests)", () => {
  it("delegates tool-use rules separately from the verbatim image prompt", () => {
    const request =
      "경사지 주택\nCamera: back-left 45°; front faces away.\n" +
      "Framing: max(silhouette width/frame width, height/frame height) ≈ 33%.\n" +
      "Output: one image, aspect ratio 16:9.";
    const t = imageTask(request, false);
    const [rules, renderRequest, completion] = t.split("\n---\n");
    expect(t).toContain("image-generator subagent");
    expect(rules).toContain("Give the subagent BOTH the tool-use rules");
    expect(rules).toContain("tool's image prompt verbatim");
    expect(rules).toContain("Do not translate, summarize, rewrite");
    expect(rules).toContain("add architectural requirements");
    expect(rules).toContain("Keep these tool-use rules and delimiters out");
    expect(renderRequest).toBe(request);
    expect(completion).toContain("reply only with the absolute path");
    expect(t).not.toContain("input image files");
    expect(t).toContain("Do not run shell commands");
    expect(t).toContain("do not write any other files");
    expect(t).toContain("exactly one image");
  });

  it("tells the subagent to use the listed input files in order", () => {
    const [rules, renderRequest] = imageTask("야경으로", true).split("\n---\n");
    expect(rules).toContain(
      "Also give the subagent the input image file paths listed at the end, in their listed order.",
    );
    expect(rules).toContain(
      "Pass the input image files listed at the end to generate_image as input images",
    );
    expect(rules).toContain("keeping their order (Image 1 first)");
    expect(renderRequest).toBe("야경으로");
  });
});
