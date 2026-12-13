// @vitest-environment jsdom
import * as THREE from "three";
import { type GLTF, GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_MODEL_BYTES,
  MAX_MODEL_FILES,
  SelectedFiles,
  validateSelection,
} from "@/lib/scene3d/files";
import { validateObj } from "@/lib/scene3d/import-model";
import { collectResources, releaseResources, validatedBounds } from "@/lib/scene3d/resources";
import { SceneViewer } from "@/lib/scene3d/viewer";

vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three")>();
  return {
    ...actual,
    WebGLRenderer: class {
      domElement = document.createElement("canvas");
      shadowMap = {};
      capabilities = { maxTextureSize: 8192 };
      dpr = 1;
      getContext() {
        return { isContextLost: () => false };
      }
      setSize(w: number, h: number) {
        this.domElement.width = w * this.dpr;
        this.domElement.height = h * this.dpr;
      }
      setPixelRatio(dpr: number) {
        this.dpr = dpr;
      }
      getPixelRatio() {
        return this.dpr;
      }
      render() {}
      dispose() {}
    },
  };
});

function file(name: string, contents = "", webkitRelativePath = "") {
  const f = new File([contents], name);
  Object.defineProperties(f, {
    webkitRelativePath: { value: webkitRelativePath },
    text: { value: async () => contents },
    arrayBuffer: { value: async () => new TextEncoder().encode(contents).buffer },
  });
  return f;
}

function defer<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("scene import and capture", () => {
  let view: SceneViewer;
  let mount: HTMLElement;
  const callbacks = {
    onContextChange: vi.fn(),
    onSelect: vi.fn(),
    onCameraChange: vi.fn(),
    onModeChange: vi.fn(),
    onObjectsChange: vi.fn(),
  };
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    mount = document.createElement("div");
    document.body.appendChild(mount);
    view = new SceneViewer(mount, callbacks);
  });
  afterEach(() => {
    view.dispose();
    mount.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("retains a valid scene when an import has invalid bounds", async () => {
    const id = view.addPrimitive("mass");
    const n = callbacks.onObjectsChange.mock.calls.length;
    await expect(view.importFiles([file("single.obj", "v 1 1 1")])).rejects.toThrow("형상");
    expect(callbacks.onObjectsChange).toHaveBeenCalledTimes(n);
    expect(callbacks.onSelect).toHaveBeenLastCalledWith(id);
  });

  it("refuses malformed GLB and missing extensionless geometry before calling the loader", async () => {
    await expect(view.importFiles([file("bad.glb", "incomplete")])).rejects.toThrow("GLB");
    const parse = vi.spyOn(GLTFLoader.prototype, "parseAsync");
    await expect(
      view.importFiles([
        file("scene.gltf", JSON.stringify({ buffers: [{ uri: "geometry", byteLength: 64 }] })),
      ]),
    ).rejects.toThrow("geometry");
    expect(parse).not.toHaveBeenCalled();
  });
  it("limits oversized inputs and vertex budgets before decode", async () => {
    expect(() =>
      validateSelection(
        Array.from({ length: MAX_MODEL_FILES + 1 }, () => ({ name: "a", size: 1 })),
      ),
    ).toThrow();
    expect(() => validateSelection([{ name: "house.obj", size: MAX_MODEL_BYTES + 1 }])).toThrow();
    const parse = vi.spyOn(GLTFLoader.prototype, "parseAsync");
    await expect(
      view.importFiles([
        file(
          "scene.gltf",
          JSON.stringify({
            accessors: [{ count: 1_000_001, type: "VEC3", componentType: 5126 }],
            meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
          }),
        ),
      ]),
    ).rejects.toThrow("정점");
    expect(parse).not.toHaveBeenCalled();
  });
  it("rejects repeated nodes and GPU instances against the remaining budget before parsing", async () => {
    const parse = vi.spyOn(GLTFLoader.prototype, "parseAsync");
    const model = (count: number, nodes: unknown[]) =>
      file(
        "scene.gltf",
        JSON.stringify({
          accessors: [count, 1001].map((count) => ({ count, type: "VEC3", componentType: 5126 })),
          meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
          nodes,
        }),
      );
    const repeated = Array.from({ length: 1001 }, () => ({ mesh: 0 }));
    const instances = [
      { mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 1 } } } },
    ];
    for (const nodes of [repeated, instances]) {
      await expect(view.importFiles([model(1000, nodes)])).rejects.toThrow("인스턴스·반복");
    }
    const json = await model(1000, instances).text();
    const chunk = new TextEncoder().encode(json.padEnd(Math.ceil(json.length / 4) * 4));
    const glb = new ArrayBuffer(20 + chunk.length);
    const header = new DataView(glb);
    [0x46546c67, 2, glb.byteLength, chunk.length, 0x4e4f534a].forEach((value, i) => {
      header.setUint32(4 * i, value, true);
    });
    new Uint8Array(glb, 20).set(chunk);
    const binary = new File([glb], "scene.glb");
    Object.defineProperty(binary, "arrayBuffer", { value: async () => glb });
    await expect(view.importFiles([binary])).rejects.toThrow("인스턴스·반복");
    view.addPrimitive("mass");
    await expect(view.importFiles([model(1_000_000, [{ mesh: 0 }])])).rejects.toThrow(
      "인스턴스·반복",
    );
    expect(parse).not.toHaveBeenCalled();
  });

  it("projects both instances in depth and batches their transformed outline into one owned buffer", async () => {
    const scene = new THREE.Group();
    const mesh: THREE.InstancedMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(),
      new THREE.MeshBasicMaterial(),
      2,
    );
    mesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-3, 0, 0));
    mesh.setMatrixAt(1, new THREE.Matrix4().makeTranslation(7, 0, 0));
    scene.add(mesh);
    vi.spyOn(GLTFLoader.prototype, "parseAsync").mockResolvedValue({
      scene,
      scenes: [scene],
    } as GLTF);
    const { id } = await view.importFiles([file("two.gltf", "{}")]);
    view.setStyle("depth");
    if (!(mesh.material instanceof THREE.ShaderMaterial)) throw new Error("Expected depth shader");
    const shader = mesh.material.vertexShader;
    expect(shader).toContain("#include <project_vertex>");
    expect(THREE.ShaderChunk.project_vertex).toContain("instanceMatrix * mvPosition");
    expect(shader).toContain("#include <skinning_vertex>");
    expect(shader).toContain("#include <morphtarget_vertex>");
    view.setStyle("line");
    const lines = mesh.children[0] as THREE.LineSegments;
    const positions = lines.geometry.getAttribute("position");
    expect(positions.count).toBe(48);
    const xs = Array.from({ length: positions.count }, (_, i) => positions.getX(i));
    expect(new Set(xs)).toEqual(new Set([-3.5, -2.5, 6.5, 7.5]));
    const dispose = vi.spyOn(lines.geometry, "dispose");
    const copy = view.duplicate(id)!;
    view.remove(id);
    expect(dispose).not.toHaveBeenCalled();
    view.remove(copy);
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("refuses conflicting embedded image sources and temporary texture URLs in a saved model", async () => {
    const parse = vi.spyOn(GLTFLoader.prototype, "parseAsync");
    for (const image of [{ uri: "wall.png", bufferView: 0 }, { uri: "blob:old-session" }]) {
      await expect(
        view.importFiles([file("scene.gltf", JSON.stringify({ images: [image] }))]),
      ).rejects.toThrow("텍스처");
    }
    expect(parse).not.toHaveBeenCalled();
  });

  it("releases parsed geometry if the viewer closes during loading", async () => {
    const pending = defer<GLTF>();
    const started = defer<void>();
    vi.spyOn(GLTFLoader.prototype, "parseAsync").mockImplementation(() => {
      started.resolve();
      return pending.promise;
    });
    const scene = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    scene.add(mesh);
    const cleanup = vi.spyOn(mesh.geometry, "dispose");
    const imported = view.importFiles([file("scene.gltf", "{}")]);
    await started.promise;
    view.dispose();
    pending.resolve({ scene, scenes: [scene] } as GLTF);
    await expect(imported).rejects.toThrow("닫혔습니다");
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(callbacks.onObjectsChange).not.toHaveBeenCalled();
  });
  it("revokes each sidecar URL when parsing fails and resolves model-relative buffers", async () => {
    const create = vi.fn(() => "blob:sidecar");
    const revoke = vi.fn();
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = create;
        static revokeObjectURL = revoke;
      },
    );
    const geo = file("geometry", "mesh", "set/data/geometry");
    const model = file(
      "model.gltf",
      JSON.stringify({ buffers: [{ uri: "../data/geometry", byteLength: 4 }] }),
      "set/models/model.gltf",
    );
    vi.spyOn(GLTFLoader.prototype, "parseAsync").mockImplementation(function (
      this: GLTFLoader,
      _data,
      base,
    ) {
      expect(base).toBe("set/models/");
      expect(this.manager.resolveURL(`${base}../data/geometry`)).toBe("blob:sidecar");
      expect(this.manager.resolveURL(`${base}../data/geometry`)).toBe("blob:sidecar");
      this.manager.itemError("blob:sidecar");
      this.manager.itemError("blob:failed-embedded-image");
      return Promise.reject(new Error("parse failed"));
    });
    await expect(view.importFiles([model, geo])).rejects.toThrow("parse failed");
    expect(create).toHaveBeenCalledExactlyOnceWith(geo);
    expect(revoke.mock.calls).toEqual([["blob:failed-embedded-image"], ["blob:sidecar"]]);
  });
  it("blocks capture on context loss and emits recovery", async () => {
    const canvas = mount.querySelector("canvas")!;
    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    expect(view.isContextLost()).toBe(true);
    expect(callbacks.onContextChange).toHaveBeenLastCalledWith(true);
    await expect(view.renderImage({ width: 8, height: 8, style: "line" })).rejects.toThrow(
      "그래픽",
    );
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    expect(view.isContextLost()).toBe(false);
    expect(callbacks.onContextChange).toHaveBeenLastCalledWith(false);
    await expect(view.renderImage({ width: 0, height: 1, style: "line" })).rejects.toThrow("크기");
  });
  it("returns the camera and correction at capture even when the user moves during encoding", async () => {
    let complete!: BlobCallback;
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
      complete = cb;
    });
    view.applyPreset("eye-front");
    const capture = view.renderImageWithCamera({ width: 32, height: 16, style: "depth" });
    const before = view.getCameraInfo();
    view.setVerticalCorrection(false);
    view.setCameraHeight(12);
    complete(new Blob(["image"]));
    expect((await capture).camera).toEqual(before);
    expect(view.getCameraInfo().corrected).toBe(false);
  });
  it("discards a capture when the context is lost and restored before encoding completes", async () => {
    let complete!: BlobCallback;
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
      complete = cb;
    });
    const capture = view.renderImage({ width: 8, height: 8, style: "line" });
    const canvas = mount.querySelector("canvas")!;
    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    complete(new Blob(["outdated"]));
    await expect(capture).rejects.toThrow("그래픽 연결");
  });
  it("isolates a lost export context and recreates it on the next capture", async () => {
    const canvases: HTMLCanvasElement[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
      this: HTMLCanvasElement,
      cb,
    ) {
      canvases.push(this);
      cb(new Blob(["ok"]));
    });
    const options = { width: 8, height: 8, style: "line" as const };
    await view.renderImage(options);
    canvases[0].dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    expect(view.isContextLost()).toBe(false);
    expect(callbacks.onContextChange).not.toHaveBeenCalledWith(true);
    const render = vi.spyOn(THREE.WebGLRenderer.prototype, "render");
    vi.mocked(requestAnimationFrame).mock.calls.at(-1)?.[0](performance.now());
    expect(render).toHaveBeenCalled();
    await view.renderImage(options);
    expect(canvases[1]).not.toBe(canvases[0]);
  });

  it("sleeps after damping, coalesces changes, and delivers the last camera callback", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const raf = vi.mocked(requestAnimationFrame);
      function settle() {
        for (let i = 0; i < 100; i++) {
          const call = raf.mock.calls.at(-1);
          if (!call) return;
          raf.mockClear();
          call[0](performance.now());
        }
        throw new Error("RAF never slept");
      }
      settle();
      view.setCameraHeight(5);
      view.setStyle("line");
      expect(raf).toHaveBeenCalledOnce();
      settle();
      vi.advanceTimersByTime(120);
      expect(callbacks.onCameraChange).toHaveBeenLastCalledWith(view.getCameraInfo());
      expect(raf).not.toHaveBeenCalled();
      view.setCameraHeight(0);
      settle();
      const canvas = mount.querySelector("canvas")!;
      canvas.setPointerCapture = vi.fn();
      canvas.dispatchEvent(new MouseEvent("pointerdown", { button: 2 }));
      expect(raf).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refreshes the drawing buffer when a window changes monitor DPI", () => {
    Object.defineProperty(mount, "clientWidth", { value: 20 });
    Object.defineProperty(mount, "clientHeight", { value: 10 });
    vi.stubGlobal("devicePixelRatio", 2);
    vi.mocked(requestAnimationFrame).mock.calls.at(-1)?.[0](performance.now());
    expect(mount.querySelector("canvas")?.width).toBe(40);
    expect(mount.querySelector("canvas")?.height).toBe(20);
  });

  it("accepts a simple complete OBJ", async () => {
    const out = await view.importFiles([file("house.obj", "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3")]);
    expect(out.label).toBe("house");
    expect(out.missing).toEqual([]);
  });
  it("counts indented OBJ records and triangulated continuation lines before parsing", () => {
    const triangle = "  v 0 0 0\r\n\tv 1 0 0\r\n v 0 1 0\r\n  f 1 2 \\\r\n 3";
    expect(validateObj(triangle, 3)).toContain("f 1 2  3");
    expect(() => validateObj(`${triangle}\r\n\tv 0 0 1`, 3)).toThrow("정점");
    expect(() => validateObj(`${triangle} 1`, 3)).toThrow("면");
  });
  it.each([
    ["diffuse", "텍스처 이미지"],
    ["data:image/png;base64,AAAA", "이미지 파일로 함께"],
  ])("checks MTL texture %s before constructing OBJ geometry", async (resource, expected) => {
    const parse = vi.spyOn(OBJLoader.prototype, "parse");
    await expect(
      view.importFiles([
        file("model.obj", "mtllib exterior.mtl\nusemtl siding\nv 0 0 0"),
        file("exterior.mtl", `newmtl siding\nmap_Kd -s 1 1 1 ${resource}`),
        file("diffuse", "unsupported image"),
      ]),
    ).rejects.toThrow(expected);
    expect(parse).not.toHaveBeenCalled();
  });
});
describe("owned 3D resources", () => {
  it("resolves relative sidecar paths and reports ambiguity for flat lookups", () => {
    const first = file("wall.png", "", "kit/a/wall.png");
    const second = file("wall.png", "", "kit/b/wall.png");
    const index = new SelectedFiles([first, second]);
    expect(index.resolve("../b/wall.png", "kit/models/")).toBe(second);
    expect(index.resolve("wall.png", "kit/a/")).toBe(first);
    expect(() => index.resolve("wall.png")).toThrow("구분");
  });
  it("releases instance-only overlays immediately and shared textures and bitmaps once", () => {
    class Bitmap {
      close = vi.fn();
    }
    vi.stubGlobal("ImageBitmap", Bitmap);
    try {
      const bitmap = new Bitmap();
      const tex = new THREE.Texture(bitmap as unknown as ImageBitmap);
      const mat = new THREE.MeshBasicMaterial({ map: tex });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(), mat);
      const copy = mesh.clone();
      const lineMat = new THREE.LineBasicMaterial();
      const lines = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry), lineMat);
      mesh.add(lines);
      const source = vi.spyOn(mesh.geometry, "dispose");
      const edges = vi.spyOn(lines.geometry, "dispose");
      const shared = vi.spyOn(lineMat, "dispose");
      const texture = vi.spyOn(tex, "dispose");
      releaseResources(collectResources(mesh), collectResources(copy), new Set([lineMat]));
      expect(source).not.toHaveBeenCalled();
      expect(edges).toHaveBeenCalledOnce();
      expect(shared).not.toHaveBeenCalled();
      expect(texture).not.toHaveBeenCalled();
      releaseResources(collectResources(copy));
      expect(source).toHaveBeenCalledOnce();
      expect(texture).toHaveBeenCalledOnce();
      expect(bitmap.close).toHaveBeenCalledOnce();
      lineMat.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("rejects non-finite positions and an excessive decoded texture budget", () => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    mesh.geometry.getAttribute("position").setX(0, Number.NaN);
    expect(() => validatedBounds(mesh)).toThrow("좌표");
    mesh.geometry.getAttribute("position").setX(0, 1);
    mesh.material.map = new THREE.Texture({ width: 8192, height: 8192 } as HTMLImageElement);
    expect(() => validatedBounds(mesh)).toThrow("해상도");
  });
});
