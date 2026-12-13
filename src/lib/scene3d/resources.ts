import * as THREE from "three";
import { translate } from "@/lib/i18n";
import { MAX_MODEL_VERTICES, MAX_TEXTURE_PIXELS } from "@/lib/scene3d/files";

export type MaterialSlot = THREE.Material | THREE.Material[];

export function collectResources(
  root: THREE.Object3D,
  originals?: WeakMap<THREE.Mesh, MaterialSlot>,
) {
  const geometry = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const bitmaps = new Set<ImageBitmap>();
  const skeletons = new Set<THREE.Skeleton>();
  const instances = new Set<THREE.InstancedMesh>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) skeletons.add((o as THREE.SkinnedMesh).skeleton);
    if ((o as THREE.InstancedMesh).isInstancedMesh) instances.add(o as THREE.InstancedMesh);
    if (mesh.geometry) geometry.add(mesh.geometry);
    const slot = originals?.get(mesh) ?? mesh.material;
    if (slot) for (const mat of Array.isArray(slot) ? slot : [slot]) materials.add(mat);
  });
  for (const mat of materials) {
    for (const value of Object.values(mat)) {
      if (!(value instanceof THREE.Texture)) continue;
      textures.add(value);
      if (typeof ImageBitmap !== "undefined" && value.image instanceof ImageBitmap)
        bitmaps.add(value.image);
    }
  }
  return { geometry, materials, textures, bitmaps, skeletons, instances };
}

/** Clones can share source assets while owning different edge overlays. */
export function releaseResources(
  resources: ReturnType<typeof collectResources>,
  retained?: ReturnType<typeof collectResources>,
  sharedMaterials?: ReadonlySet<THREE.Material>,
) {
  for (const geo of resources.geometry) if (!retained?.geometry.has(geo)) geo.dispose();
  for (const mat of resources.materials) {
    if (!sharedMaterials?.has(mat) && !retained?.materials.has(mat)) mat.dispose();
  }
  for (const tex of resources.textures) if (!retained?.textures.has(tex)) tex.dispose();
  for (const bmp of resources.bitmaps) if (!retained?.bitmaps.has(bmp)) bmp.close();
  for (const skeleton of resources.skeletons)
    if (!retained?.skeletons.has(skeleton)) skeleton.dispose();
  for (const mesh of resources.instances) if (!retained?.instances.has(mesh)) mesh.dispose();
}

export function assertVertexBudget(count: number, available = MAX_MODEL_VERTICES) {
  if (!Number.isSafeInteger(count) || count < 0 || count > available)
    throw new Error(translate("모델의 인스턴스·반복 정점 수가 허용 한도를 초과했습니다."));
}

export function vertexCount(
  root: THREE.Object3D,
  overlays?: WeakMap<THREE.Mesh, THREE.LineSegments>,
) {
  let count = 0;
  root.traverse((o) => {
    if (o.parent && overlays?.get(o.parent as THREE.Mesh) === o) return;
    const mesh = o as THREE.InstancedMesh;
    count +=
      (mesh.geometry?.getAttribute("position")?.count ?? 0) *
      (mesh.isInstancedMesh ? mesh.count : 1);
  });
  return count;
}

export function validatedBounds(root: THREE.Object3D, available = MAX_MODEL_VERTICES): THREE.Box3 {
  const vertices = vertexCount(root);
  assertVertexBudget(vertices, available);
  let indices = 0;
  const checked = new Set<THREE.BufferGeometry>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    const position = mesh.geometry?.getAttribute("position");
    if (!position) return;
    const instances = (o as THREE.InstancedMesh).isInstancedMesh
      ? (o as THREE.InstancedMesh).count
      : 1;
    indices += (mesh.geometry.index?.count ?? 0) * instances;
    if (indices > MAX_MODEL_VERTICES * 3)
      throw new Error(translate("모델의 정점 또는 면 수가 너무 많습니다."));
    if (checked.has(mesh.geometry)) return;
    checked.add(mesh.geometry);
    for (let i = 0; i < position.count; i++) {
      if (
        !Number.isFinite(position.getX(i)) ||
        !Number.isFinite(position.getY(i)) ||
        !Number.isFinite(position.getZ(i))
      ) {
        throw new Error(translate("모델 좌표가 유효하지 않습니다."));
      }
    }
    const index = mesh.geometry.index;
    if (index)
      for (let i = 0; i < index.count; i++) {
        const n = index.getX(i);
        if (!Number.isInteger(n) || n < 0 || n >= position.count)
          throw new Error(translate("모델 면에서 참조하는 정점이 유효하지 않습니다."));
      }
    // Importers may populate the cache from file metadata; fit the actual geometry.
    mesh.geometry.computeBoundingBox();
  });
  let pixels = 0;
  const images = new Set<unknown>();
  for (const texture of collectResources(root).textures) {
    const img = texture.image as { width?: number; height?: number } | undefined;
    if (!img || images.has(img)) continue;
    images.add(img);
    pixels += (img.width ?? 0) * (img.height ?? 0);
    if (!Number.isSafeInteger(pixels) || pixels > MAX_TEXTURE_PIXELS)
      throw new Error(translate("텍스처 해상도 합계가 너무 큽니다."));
  }

  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  if (
    !vertices ||
    box.isEmpty() ||
    ![...box.min, ...box.max, size.lengthSq()].every(Number.isFinite) ||
    size.lengthSq() === 0
  )
    throw new Error(translate("모델에 유효한 크기의 형상이 없습니다."));
  return box;
}
