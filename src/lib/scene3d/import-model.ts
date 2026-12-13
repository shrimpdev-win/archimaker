import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MTLLoader } from "three/addons/loaders/MTLLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { translate } from "@/lib/i18n";
import { sniffImage } from "@/lib/image/image-meta";
import {
  directoryOf,
  extensionOf,
  MAX_MODEL_VERTICES,
  MAX_SELECTION_BYTES,
  MAX_TEXTURE_PIXELS,
  type ModelFormat,
  SelectedFiles,
  selectionPath,
} from "@/lib/scene3d/files";
import { assertVertexBudget, collectResources, releaseResources } from "@/lib/scene3d/resources";

const BLANK_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC";

type Gltf = {
  buffers?: { uri?: string; byteLength: number }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number }[];
  images?: { uri?: string; bufferView?: number }[];
  accessors?: { count: number; type: string; componentType: number }[];
  meshes?: { primitives: { attributes: { POSITION?: number }; indices?: number }[] }[];
  nodes?: {
    mesh?: number;
    extensions?: { EXT_mesh_gpu_instancing?: { attributes: Record<string, number> } };
  }[];
};

function gltfDocument(data: string | ArrayBuffer) {
  if (typeof data === "string") return { json: JSON.parse(data) as Gltf, bin: undefined };
  const view = new DataView(data);
  if (
    view.byteLength < 20 ||
    view.getUint32(0, true) !== 0x46546c67 ||
    view.getUint32(8, true) !== data.byteLength ||
    view.getUint32(16, true) !== 0x4e4f534a
  )
    throw new Error(translate("유효한 GLB 헤더를 찾지 못했습니다."));
  const length = view.getUint32(12, true);
  const offset = 20 + length;
  if (offset > data.byteLength) throw new Error(translate("GLB 데이터가 잘렸습니다."));
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, length))) as Gltf;
  const bin =
    offset + 8 <= data.byteLength && view.getUint32(offset + 4, true) === 0x004e4942
      ? new Uint8Array(data, offset + 8, view.getUint32(offset, true))
      : undefined;
  return { json, bin };
}

function inlineBytes(uri: string) {
  const comma = uri.indexOf(",");
  if (comma < 0 || !uri.slice(0, comma).endsWith(";base64"))
    throw new Error(translate("지원하지 않는 내장 리소스 형식입니다."));
  return Uint8Array.from(atob(uri.slice(comma + 1)), (c) => c.charCodeAt(0));
}

async function checkGltf(
  data: string | ArrayBuffer,
  selected: SelectedFiles,
  base: string,
  textureBudget: (bytes: Uint8Array) => void,
  checkFileTexture: (file: File) => Promise<void>,
  available: () => number,
) {
  const { json, bin } = gltfDocument(data);
  const buffers = json.buffers ?? [];
  let bytes = 0;
  for (const buffer of buffers) {
    if (buffer.uri && /^blob:/i.test(buffer.uri))
      throw new Error(translate("모델 버퍼를 파일로 함께 선택하세요."));
    bytes += buffer.byteLength;
    if (
      !Number.isSafeInteger(buffer.byteLength) ||
      buffer.byteLength < 0 ||
      bytes > MAX_SELECTION_BYTES
    )
      throw new Error(translate("모델 버퍼 크기가 범위를 벗어났습니다."));
    if (buffer.uri && !buffer.uri.startsWith("data:") && !selected.resolve(buffer.uri, base))
      throw new Error(translate("모델에 필요한 파일을 찾지 못했습니다: {0}", buffer.uri));
  }
  let vertices = 0;
  let indices = 0;
  let components = 0;
  const accessors = json.accessors ?? [];
  for (const a of accessors) {
    if (!Number.isSafeInteger(a.count) || a.count < 0)
      throw new Error(translate("모델 정점 수가 유효하지 않습니다."));
    const width = (
      { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 } as Record<string, number>
    )[a.type];
    if (!width) throw new Error(translate("모델 속성 형식이 유효하지 않습니다."));
    components += a.count * width;
    if (components * 4 > MAX_SELECTION_BYTES)
      throw new Error(translate("모델의 속성 데이터가 너무 큽니다."));
  }
  const accessorCount = (index: number) => {
    const count = accessors[index]?.count;
    if (!Number.isSafeInteger(index) || !count)
      throw new Error(translate("모델 정점 수가 유효하지 않습니다."));
    return count;
  };
  const costs = (json.meshes ?? []).map((mesh) => {
    let positions = 0;
    let faces = 0;
    for (const p of mesh.primitives) {
      if (p.attributes.POSITION === undefined)
        throw new Error(translate("모델 정점 수가 유효하지 않습니다."));
      positions += accessorCount(p.attributes.POSITION);
      if (p.indices !== undefined) faces += accessorCount(p.indices);
    }
    vertices += positions;
    indices += faces;
    return { positions, faces };
  });
  if (vertices > MAX_MODEL_VERTICES || indices > MAX_MODEL_VERTICES * 3)
    throw new Error(translate("모델의 정점 또는 면 수가 너무 많습니다."));

  // Charge each mesh reference, including nodes outside the default scene.
  let expanded = 0;
  let expandedIndices = 0;
  for (const node of json.nodes ?? []) {
    if (node.mesh === undefined) continue;
    const cost = costs[node.mesh];
    if (!Number.isSafeInteger(node.mesh) || !cost?.positions)
      throw new Error(translate("모델 정점 수가 유효하지 않습니다."));
    const ext = node.extensions?.EXT_mesh_gpu_instancing;
    let instances = 1;
    if (ext) {
      const counts = Object.values(ext.attributes ?? {}).map(accessorCount);
      if (!counts.length || counts.some((n) => n !== counts[0]))
        throw new Error(translate("모델 정점 수가 유효하지 않습니다."));
      instances = counts[0];
    }
    expanded += cost.positions * instances;
    expandedIndices += cost.faces * instances;
    assertVertexBudget(expanded);
    if (expandedIndices > MAX_MODEL_VERTICES * 3)
      throw new Error(translate("모델의 정점 또는 면 수가 너무 많습니다."));
  }

  const cache = new Map<number, Uint8Array>();
  for (const image of json.images ?? []) {
    if (image.uri && image.bufferView !== undefined)
      throw new Error(translate("텍스처 이미지 경로와 버퍼가 중복 지정되었습니다."));
    if (image.uri) {
      if (/^blob:/i.test(image.uri))
        throw new Error(translate("텍스처를 이미지 파일로 함께 선택하세요."));
      if (image.uri.startsWith("data:")) textureBudget(inlineBytes(image.uri));
      else {
        const file = selected.resolve(image.uri, base);
        if (file) await checkFileTexture(file);
      }
      continue;
    }
    const view = image.bufferView === undefined ? undefined : json.bufferViews?.[image.bufferView];
    if (!view) throw new Error(translate("텍스처 버퍼를 찾지 못했습니다."));
    let src = cache.get(view.buffer);
    if (!src) {
      const uri = buffers[view.buffer]?.uri;
      if (!uri) src = bin;
      else if (uri.startsWith("data:")) src = inlineBytes(uri);
      else {
        const f = selected.resolve(uri, base);
        if (f) src = new Uint8Array(await f.arrayBuffer());
      }
      if (!src) throw new Error(translate("모델에 필요한 텍스처 버퍼를 찾지 못했습니다."));
      cache.set(view.buffer, src);
    }
    const start = view.byteOffset ?? 0;
    textureBudget(src.subarray(start, start + view.byteLength));
  }
  assertVertexBudget(expanded || vertices, available());
}

export function validateObj(text: string, limit = MAX_MODEL_VERTICES) {
  // OBJLoader joins continuation lines before trimming their indentation.
  const normalized = text.replace(/\r\n/g, "\n").replace(/\\\n/g, "");
  let vertices = 0;
  let normals = 0;
  let uvs = 0;
  let corners = 0;
  for (const [raw] of normalized.matchAll(/[^\n]+/g)) {
    const line = raw.trimStart();
    if (/^v(?:\s|$)/.test(line)) vertices++;
    else if (/^vn(?:\s|$)/.test(line)) normals++;
    else if (/^vt(?:\s|$)/.test(line)) uvs++;
    else if (line[0] === "f") {
      let count = 0;
      for (const _ of line.slice(1).matchAll(/\S+/g)) {
        if (++count > 2) corners += 3;
        if (corners > limit) throw new Error(translate("모델의 정점 또는 면 수가 너무 많습니다."));
      }
    } else if (line[0] === "l" || line[0] === "p") {
      // OBJLoader splits line and point records on each individual space.
      corners++;
      for (const _ of line.slice(1).trim().matchAll(/ /g)) corners++;
    }
    if (Math.max(vertices, normals, uvs, corners) > limit)
      throw new Error(translate("모델의 정점 또는 면 수가 너무 많습니다."));
  }
  return normalized;
}

export async function loadModel(
  files: File[],
  picked: { file: File; format: ModelFormat },
  stillLive: () => void,
  available: () => number = () => MAX_MODEL_VERTICES,
) {
  const selected = new SelectedFiles(files);
  const base = directoryOf(selectionPath(picked.file));
  const manager = new THREE.LoadingManager();
  const urls = new Map<File, string>();
  const owned = new Set<string>();
  const missing = new Set<string>();
  let texturePixels = 0;
  const budget = (bytes: Uint8Array) => {
    const meta = sniffImage(bytes);
    if (!meta)
      throw new Error(
        translate("텍스처 이미지를 읽을 수 없습니다. PNG/JPEG/WebP 형식을 확인하세요."),
      );
    texturePixels += meta.width * meta.height;
    if (texturePixels > MAX_TEXTURE_PIXELS)
      throw new Error(translate("텍스처 해상도 합계가 너무 큽니다."));
  };
  const checkedTextures = new Set<File>();
  const checkFileTexture = async (file: File) => {
    if (checkedTextures.has(file)) return;
    budget(new Uint8Array(await file.arrayBuffer()));
    checkedTextures.add(file);
    stillLive();
  };
  manager.setURLModifier((uri) => {
    if (uri.startsWith("data:") || uri.startsWith("blob:")) return uri;
    const file = selected.resolve(uri);
    if (!file) {
      missing.add(uri);
      return BLANK_PNG;
    }
    let url = urls.get(file);
    if (!url) {
      url = URL.createObjectURL(file);
      urls.set(file, url);
      owned.add(url);
    }
    return url;
  });

  let root: THREE.Object3D | undefined;
  try {
    if (picked.format === "obj") {
      const source = await picked.file.text();
      stillLive();
      const text = validateObj(source, available());
      const loader = new OBJLoader(manager);
      const libraries = [...text.matchAll(/^\s*mtllib[ \t]+([^\r\n]+)/gm)].map((m) => m[1].trim());
      const creators: MTLLoader.MaterialCreator[] = [];
      const mtlFiles = files.filter((f) => extensionOf(f.name) === "mtl");
      if (!libraries.length && mtlFiles.length === 1) libraries.push(mtlFiles[0].name);
      for (const lib of new Set(libraries)) {
        const file = selected.resolve(lib, base);
        if (!file) {
          missing.add(lib);
          continue;
        }
        const source = await file.text();
        stillLive();
        const dir = directoryOf(selectionPath(file));
        const creator = new MTLLoader(manager).parse(source, dir);
        for (const info of Object.values(creator.materialsInfo)) {
          for (const [key, val] of Object.entries(info)) {
            if (
              typeof val !== "string" ||
              !(key.startsWith("map_") || ["norm", "bump", "disp"].includes(key))
            )
              continue;
            const uri = creator.getTextureParams(val, {}).url;
            if (/^(?:data|blob):/i.test(uri))
              throw new Error(translate("MTL 텍스처를 이미지 파일로 함께 선택하세요."));
            const textureFile = selected.resolve(uri, dir);
            if (textureFile) await checkFileTexture(textureFile);
          }
        }
        creators.push(creator);
      }
      if (creators.length) {
        const materials = new MTLLoader.MaterialCreator();
        materials.create = (name) =>
          (creators.find((c) => Object.hasOwn(c.materialsInfo, name)) ?? creators[0]).create(name);
        loader.setMaterials(materials);
      }
      let started = false;
      const texturesReady = new Promise<void>((resolve) => {
        manager.onStart = () => {
          started = true;
        };
        manager.onLoad = resolve;
        manager.onError = (uri) =>
          missing.add([...urls].find(([, value]) => value === uri)?.[0].name ?? uri);
      });
      root = loader.parse(text);
      if (started) await texturesReady;
    } else {
      const data =
        picked.format === "glb" ? await picked.file.arrayBuffer() : await picked.file.text();
      stillLive();
      await checkGltf(data, selected, base, budget, checkFileTexture, available);
      stillLive();
      manager.onError = (uri) => {
        // GLTFLoader revokes its embedded-image URLs only after a successful decode.
        if (uri.startsWith("blob:") && !owned.has(uri)) URL.revokeObjectURL(uri);
      };
      const gltf = await new GLTFLoader(manager).parseAsync(data, base);
      root = gltf.scene;
      const unused = new THREE.Group();
      for (const scene of gltf.scenes) if (scene !== root) unused.add(scene);
      releaseResources(collectResources(unused), collectResources(root));
    }
    stillLive();
    return { root, missing: [...missing] };
  } catch (err) {
    if (root) releaseResources(collectResources(root));
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(translate("모델을 읽지 못했습니다: {0}", reason));
  } finally {
    for (const url of owned) URL.revokeObjectURL(url);
  }
}
