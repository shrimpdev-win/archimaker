import { describe, expect, it } from "vitest";
import {
  extensionOf,
  isRequiredSidecar,
  missingRequiredMessage,
  modelLabel,
  pickModelFile,
  resourceKey,
} from "@/lib/scene3d/files";

const f = (name: string) => ({ name });

describe("resourceKey", () => {
  it("matches loader URLs to selected files by case-insensitive base name", () => {
    expect(resourceKey("textures/Wall_Diffuse.PNG")).toBe("wall_diffuse.png");
    expect(resourceKey("C:\\models\\house\\scene.bin")).toBe("scene.bin");
    expect(resourceKey("scene.bin?v=2#frag")).toBe("scene.bin");
  });

  it("decodes percent-encoded names, and keeps names that are not encoded", () => {
    expect(resourceKey("tex/%EB%B2%BD%EB%8F%8C.jpg")).toBe("벽돌.jpg");
    expect(resourceKey("100%_white.png")).toBe("100%_white.png");
  });
});

describe("extensionOf", () => {
  it("returns the lower-case extension, or nothing", () => {
    expect(extensionOf("House.GLB")).toBe("glb");
    expect(extensionOf("dir.v2/model")).toBe("");
    expect(extensionOf("archive.tar.gz")).toBe("gz");
  });
});

describe("pickModelFile", () => {
  it("prefers GLB, then glTF, then OBJ in a mixed selection", () => {
    expect(pickModelFile([f("a.obj"), f("b.gltf"), f("c.glb")])).toEqual({
      file: f("c.glb"),
      format: "glb",
    });
    expect(pickModelFile([f("a.obj"), f("scene.bin"), f("b.GLTF")])?.format).toBe("gltf");
    expect(pickModelFile([f("a.mtl"), f("a.OBJ")])?.format).toBe("obj");
  });

  it("returns null when only sidecar files were selected", () => {
    expect(pickModelFile([f("scene.bin"), f("wall.png"), f("a.mtl")])).toBeNull();
    expect(pickModelFile([])).toBeNull();
  });
});

describe("modelLabel", () => {
  it("drops the folder and model extension, with a fallback for empty names", () => {
    expect(modelLabel("C:\\work\\Pavilion.glb")).toBe("Pavilion");
    expect(modelLabel("site/plan.v2.OBJ")).toBe("plan.v2");
    expect(modelLabel(".glb")).toBe("3D 모델");
  });
});

describe("missing sidecar files", () => {
  it("treats only geometry buffers as required", () => {
    expect(isRequiredSidecar("scene.bin")).toBe(true);
    expect(isRequiredSidecar("SCENE.BIN")).toBe(true);
    for (const optional of [
      "wall.JPG",
      "roof.webp",
      "wall.tga",
      "facade.tif",
      "glass.dds",
      "stone.ktx2",
      "model.mtl",
      "noext",
    ]) {
      expect(isRequiredSidecar(optional)).toBe(false);
    }
  });

  it("allows missing textures in any format but names a missing geometry buffer", () => {
    expect(missingRequiredMessage(["wall.png", "roof.jpg"])).toBeNull();
    // MTL maps often point at tga/tif/dds; those only turn surfaces white.
    expect(missingRequiredMessage(["wall.tga", "facade.tiff", "glass.dds"])).toBeNull();
    expect(missingRequiredMessage([])).toBeNull();
    const msg = missingRequiredMessage(new Set(["wall.png", "scene.bin"]));
    expect(msg).toContain("1개(scene.bin)");
    expect(msg).toContain("함께 선택");
  });

  it("lists at most three missing files", () => {
    const msg = missingRequiredMessage(["a.bin", "b.bin", "c.bin", "d.bin"]);
    expect(msg).toContain("4개(a.bin, b.bin, c.bin 등)");
  });
});
