import { beforeEach, describe, expect, it, vi } from "vitest";
import { edit, generate } from "@/lib/ai";
import { codexProvider } from "@/lib/ai/codex";

// The pixel work needs a DOM; here only the routing is under test.
const { correctPerspective } = vi.hoisted(() => ({
  correctPerspective: vi.fn(async (_img: { mimeType: string; data: string }, op: unknown) => ({
    image: { mimeType: "image/png", data: op === "straighten" ? "straight" : "3pt" },
    status: "applied" as const,
  })),
}));
vi.mock("@/lib/client/reframe", async (original) => ({
  ...(await original<typeof import("@/lib/client/reframe")>()),
  correctPerspective,
}));

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=";
const image = new Blob([Buffer.from(png, "base64")], { type: "image/png" });
const output = { images: [{ mimeType: "image/png", data: png }], model: "test" };

beforeEach(() => {
  vi.restoreAllMocks();
  correctPerspective.mockClear();
});

describe("perspective post-processing routing", () => {
  it("does not spend quota on a cancelled request or publish a cancelled result", async () => {
    const ctrl = new AbortController();
    const generateImage = vi.spyOn(codexProvider, "generateImage").mockImplementation(async () => {
      ctrl.abort();
      return output;
    });
    await expect(
      generate({ provider: "codex", prompt: "주택" }, [], ctrl.signal),
    ).rejects.toMatchObject({
      name: "AbortError",
    });
    generateImage.mockClear();
    await expect(
      generate({ provider: "codex", prompt: "주택" }, [], ctrl.signal),
    ).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(generateImage).not.toHaveBeenCalled();
  });

  it("keeps straighten final even with a conflicting three-point camera", async () => {
    const editImage = vi.spyOn(codexProvider, "editImage").mockResolvedValue(output);
    const res = await edit(
      {
        mode: "transform",
        provider: "codex",
        selections: { camera: "straighten" },
        camera: { projection: "three-point", azimuth: "front-left" },
      },
      { image },
    );
    expect(editImage.mock.calls[0][0].prompt).not.toContain("three-point perspective");
    expect(correctPerspective.mock.calls[0][1]).toBe("straighten");
    expect(res.images[0].data).toBe("straight");
  });
  it("preserves each original when encoding fails without losing siblings", async () => {
    const originals = ["first", "second", "third"].map((data) => ({ mimeType: "image/png", data }));
    vi.spyOn(codexProvider, "generateImage").mockResolvedValue({
      images: originals,
      model: "test",
    });
    correctPerspective
      .mockResolvedValueOnce({ image: originals[0], status: "applied" })
      .mockRejectedValueOnce(new Error("encode"))
      .mockResolvedValueOnce({ image: originals[2], status: "applied" });
    const res = await generate(
      { provider: "codex", prompt: "주택", count: 3, camera: { projection: "three-point" } },
      [],
    );
    expect(res.images).toEqual(originals);
    expect(res.warnings).toEqual([expect.stringContaining("2번째")]);
    expect(res.postProcessStatus).toBe("fallback_original");
  });

  it("straightens locally without calling the model", async () => {
    const editImage = vi.spyOn(codexProvider, "editImage");
    const res = await edit(
      { mode: "transform", provider: "codex", selections: { camera: "straighten" } },
      { image },
    );
    expect(editImage).not.toHaveBeenCalled();
    expect(res.local).toBe(true);
    expect(res.images).toEqual([{ mimeType: "image/png", data: "straight" }]);
  });

  it("sends the other changes to the model and straightens the result", async () => {
    const editImage = vi.spyOn(codexProvider, "editImage").mockResolvedValue(output);
    const res = await edit(
      {
        mode: "transform",
        provider: "codex",
        selections: { camera: "straighten", season: "winter" },
      },
      { image },
    );
    const prompt = editImage.mock.calls[0][0].prompt;
    expect(prompt).not.toContain("perfectly vertical");
    expect(correctPerspective).toHaveBeenCalledOnce();
    expect(res.local).toBeUndefined();
  });

  it("adds three-point convergence only when it is requested", async () => {
    vi.spyOn(codexProvider, "generateImage").mockResolvedValue(output);
    const base = { provider: "codex", prompt: "주택", guide: "off" } as const;
    await generate({ ...base, camera: { projection: "three-point", height: "worm" } }, []);
    expect(correctPerspective).toHaveBeenCalledOnce();
    correctPerspective.mockClear();
    await generate({ ...base, camera: { projection: "two-point" } }, []);
    expect(correctPerspective).not.toHaveBeenCalled();
  });
});
