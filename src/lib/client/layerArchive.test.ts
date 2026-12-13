import { describe, expect, it, vi } from "vitest";
import {
  parseLayerProjectArchive,
  serializeLayerProjectArchive,
  suggestedArchiveName,
} from "@/lib/client/layerArchive";
import type { LayerProject } from "@/lib/client/layerProjects";
import { DEFAULT_ARCH_LAYER_PLAN } from "@/lib/layers";
import { BUILTIN_ENV_PRESETS } from "@/lib/scene-env";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==";
const webp = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
const plane = new Blob([Buffer.from(png, "base64")], { type: "image/png" });
const project: LayerProject = {
  id: "local-project-id",
  title: "로비 · 눈 오는 저녁",
  width: 1,
  height: 1,
  createdAt: 123,
  updatedAt: 456,
  sourceBlob: new Blob([Buffer.from(webp, "base64")], { type: "image/webp" }),
  previewBlob: plane,
  thumbnail: null,
  plan: DEFAULT_ARCH_LAYER_PLAN,
  env: {
    ...BUILTIN_ENV_PRESETS.find((p) => p.id === "winter-snow")!.env,
    lights: BUILTIN_ENV_PRESETS.find((p) => p.id === "blue-hour")!.env.lights,
  },
  layers: DEFAULT_ARCH_LAYER_PLAN.slice(0, 2).map(({ id, name, role }, i) => ({
    id,
    name,
    role,
    visible: i === 0,
    opacity: i ? 0.45 : 1,
    offsetX: i ? -1 : 0,
    offsetY: i,
    coverage: 0.8,
    usedMatting: i === 1,
    provider: i ? "gemini" : "codex",
    model: "test",
    blob: plane,
  })),
};

describe("layer archives", () => {
  it("round-trips the complete project and regenerates the preview without local IDs", async () => {
    const file = await serializeLayerProjectArchive(project);
    expect(file.type).toBe("application/json");
    const raw = JSON.parse(await file.text());
    expect(raw).toEqual({
      format: "archimaker-layer-project",
      version: 1,
      title: project.title,
      width: 1,
      height: 1,
      createdAt: 123,
      updatedAt: 456,
      source: { mimeType: "image/webp", data: webp },
      env: project.env,
      plan: project.plan,
      layers: project.layers.map(({ blob: _blob, ...info }) => ({ ...info, png })),
    });
    const preview = vi.fn(async () => plane);
    const restored = await parseLayerProjectArchive(file, preview);
    expect(restored).not.toHaveProperty("id");
    expect(restored.previewBlob).toBe(plane);
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({ env: project.env, layers: restored.layers }),
    );
    expect(restored.plan).toEqual(project.plan);
    expect(restored.sourceBlob.type).toBe("image/webp");
    expect(await restored.sourceBlob.arrayBuffer()).toEqual(await project.sourceBlob.arrayBuffer());
    expect(restored.layers).toEqual(project.layers);
    for (const { blob } of restored.layers) {
      expect(blob.type).toBe("image/png");
      expect(await blob.arrayBuffer()).toEqual(await plane.arrayBuffer());
    }
  });

  it("supports quick splits without a plan or matting flag", async () => {
    const { usedMatting: _flag, ...part } = project.layers[0];
    const file = await serializeLayerProjectArchive({
      ...project,
      plan: [],
      layers: [{ ...part, role: "polygon" }],
    });
    const parsed = await parseLayerProjectArchive(await file.text(), async () => plane);
    expect(parsed.layers).toEqual([{ ...part, role: "polygon" }]);
    expect(parsed.plan).toEqual([]);
  });

  it("refuses duplicate and excessive lighting before preview generation", async () => {
    const raw = JSON.parse(await (await serializeLayerProjectArchive(project)).text());
    const preview = vi.fn(async () => plane);
    for (const count of [2, 64]) {
      raw.env.lights = Array(count).fill(project.env.lights[0]);
      await expect(parseLayerProjectArchive(JSON.stringify(raw), preview)).rejects.toThrow();
    }
    expect(preview).not.toHaveBeenCalled();
  });

  it("checks the final UTF-8 archive size including metadata", async () => {
    const size = vi.spyOn(Blob.prototype, "size", "get");
    const original = Object.getOwnPropertyDescriptor(Blob.prototype, "type")!.get!;
    size.mockImplementation(function (this: Blob) {
      return original.call(this) === "application/json" ? 384 * 1024 * 1024 + 1 : 1;
    });
    try {
      await expect(serializeLayerProjectArchive(project)).rejects.toThrow("384 MiB");
    } finally {
      size.mockRestore();
    }
  });

  it("rejects malformed files, unsupported versions, invalid settings and broken images before rendering", async () => {
    const raw = JSON.parse(await (await serializeLayerProjectArchive(project)).text());
    const preview = vi.fn(async () => plane);
    await expect(parseLayerProjectArchive("{", preview)).rejects.toThrow(/JSON/);
    for (const change of [
      { version: 2 },
      { format: "image" },
      { id: "overwrite-me" },
      { layers: [] },
      { layers: [raw.layers[0], raw.layers[0]] },
      { layers: [{ ...raw.layers[0], opacity: 2 }] },
      { layers: [{ ...raw.layers[0], provider: "unknown" }] },
      { layers: [{ ...raw.layers[0], unknown: true }] },
      { layers: [{ ...raw.layers[0], png: webp }] },
      { layers: [{ ...raw.layers[0], png: png.slice(0, -2) }] },
      { layers: [{ ...raw.layers[0], png: "AAAA" }] },
      { source: { ...raw.source, data: "%%%%" } },
      { source: { ...raw.source, data: `${webp} ` } },
      { source: { ...raw.source, mimeType: "image/jpeg" } },
      { env: { ...raw.env, v: 2 } },
      { width: 2 },
      { height: 0 },
    ]) {
      await expect(
        parseLayerProjectArchive(JSON.stringify({ ...raw, ...change }), preview),
      ).rejects.toThrow();
    }
    expect(preview).not.toHaveBeenCalled();
  });

  it("propagates decoder errors without producing a savable project", async () => {
    const file = await serializeLayerProjectArchive(project);
    await expect(
      parseLayerProjectArchive(file, async () => {
        throw new Error("broken pixels");
      }),
    ).rejects.toThrow("broken pixels");
  });

  it("suggests portable names and keeps only one extension", () => {
    expect(suggestedArchiveName(" 나무:집/봄? ")).toBe("나무_집_봄_.archilayer");
    expect(suggestedArchiveName("CON")).toBe("_CON.archilayer");
    expect(suggestedArchiveName("..")).toBe("레이어 분해.archilayer");
    expect(suggestedArchiveName("겨울.ARCHILAYER")).toBe("겨울.archilayer");
    expect(Buffer.byteLength(suggestedArchiveName("🏠".repeat(300)))).toBeLessThan(256);
  });
});
