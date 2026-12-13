"use client";

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { canvasToBlob } from "@/lib/client/image";
import { translate } from "@/lib/i18n";
import {
  type CameraPresetId,
  PRIMITIVE_LABEL,
  type PrimitiveKind,
  type TransformMode,
  type ViewStyle,
} from "@/lib/scene3d/catalog";
import {
  MAX_MODEL_VERTICES,
  modelLabel,
  pickModelFile,
  validateSelection,
} from "@/lib/scene3d/files";
import { loadModel } from "@/lib/scene3d/import-model";
import {
  canCorrectVerticals,
  FILM_GAUGE_MM,
  lensShiftNdc,
  verticalFovDeg,
} from "@/lib/scene3d/math";
import {
  assertVertexBudget,
  collectResources,
  type MaterialSlot,
  releaseResources,
  validatedBounds,
  vertexCount,
} from "@/lib/scene3d/resources";

// WebGL scene for the 3D studio: orbit/pan/zoom like any 3D viewer, a
// move/rotate/scale gizmo on the selected object, glTF/OBJ import, and
// offscreen renders (clay, line, depth or original materials) that become the
// structural guide image for the AI render.

export type SceneObjectInfo = { id: string; label: string; heightM: number };

export type CameraInfo = {
  heightM: number;
  focalMm: number;
  distanceM: number;
  pitchDeg: number;
  azimuthDeg: number;
  corrected: boolean;
  // Correction is on but the camera is too steep for it to apply.
  correctionBlocked: boolean;
};

export type ImportResult = {
  id: string;
  label: string;
  missing: string[];
  scaleNote: string | null;
};

export type Scene3DViewerOptions = {
  onContextChange?: (lost: boolean) => void;
  onObjectsChange: (list: SceneObjectInfo[]) => void;
  onSelect: (id: string | null) => void;
  onCameraChange: (info: CameraInfo) => void;
  onModeChange: (mode: TransformMode) => void;
};

const MIN_CAMERA_Y = 0.2;
// Imported models whose longest side is below this are almost certainly not
// in meters (game kits often use 1 unit per tile).
const MIN_PLAUSIBLE_BUILDING_M = 3;
const DEFAULT_IMPORT_HEIGHT_M = 7;
const BACKGROUND: Record<ViewStyle, number> = {
  material: 0xcfdae6,
  clay: 0xe4e8ed,
  line: 0xffffff,
  depth: 0x000000,
};

const DEG = Math.PI / 180;
// A bounding-sphere fit is conservative; presets can come closer and still
// keep the scene in frame for typical low, wide building layouts.
const PRESET_TIGHTEN = 0.8;

type PrimitiveDef = { build: () => THREE.Object3D };

function standard(color: number): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0 });
}

function meshOf(geometry: THREE.BufferGeometry, color: number): THREE.Mesh {
  return new THREE.Mesh(geometry, standard(color));
}

const PRIMITIVES: Record<PrimitiveKind, PrimitiveDef> = {
  mass: {
    build: () => meshOf(new THREE.BoxGeometry(12, 7, 10).translate(0, 3.5, 0), 0xd9d4cc),
  },
  gable: {
    build: () => {
      const s = new THREE.Shape();
      s.moveTo(-5, 0);
      s.lineTo(5, 0);
      s.lineTo(5, 5);
      s.lineTo(0, 7.5);
      s.lineTo(-5, 5);
      s.closePath();
      const g = new THREE.ExtrudeGeometry(s, { depth: 12, bevelEnabled: false }).translate(
        0,
        0,
        -6,
      );
      return meshOf(g, 0xe7e2da);
    },
  },
  cylinder: {
    build: () => meshOf(new THREE.CylinderGeometry(4, 4, 12, 48).translate(0, 6, 0), 0xd6dbe0),
  },
  tree: {
    build: () => {
      const g = new THREE.Group();
      g.add(meshOf(new THREE.CylinderGeometry(0.18, 0.25, 2.4, 12).translate(0, 1.2, 0), 0x6b4f3a));
      const crown = meshOf(new THREE.IcosahedronGeometry(2.2, 1).translate(0, 4.3, 0), 0x5f8f4e);
      (crown.material as THREE.MeshStandardMaterial).flatShading = true;
      g.add(crown);
      return g;
    },
  },
  person: {
    // A plain capsule reads as a bollard to image models; a separate head
    // and shoulders make it read as a person. Legs+torso 0–1.45 m, head to 1.70 m.
    build: () => {
      const g = new THREE.Group();
      g.add(meshOf(new THREE.CapsuleGeometry(0.17, 1.05, 6, 12).translate(0, 0.7, 0), 0x7a8494));
      g.add(
        meshOf(
          new THREE.CapsuleGeometry(0.1, 0.36, 4, 8).rotateZ(Math.PI / 2).translate(0, 1.36, 0),
          0x7a8494,
        ),
      );
      g.add(meshOf(new THREE.SphereGeometry(0.12, 16, 12).translate(0, 1.58, 0), 0x7a8494));
      return g;
    },
  },
  car: {
    build: () => {
      const g = new THREE.Group();
      g.add(meshOf(new THREE.BoxGeometry(4.5, 0.8, 1.8).translate(0, 0.6, 0), 0x8fa3b8));
      g.add(meshOf(new THREE.BoxGeometry(2.4, 0.6, 1.6).translate(-0.2, 1.3, 0), 0x8fa3b8));
      return g;
    },
  },
};

function isMesh(o: THREE.Object3D): o is THREE.Mesh {
  return (o as THREE.Mesh).isMesh === true;
}

// Object3D.clone() deep-copies userData through JSON, so per-mesh runtime
// state (original materials, edge overlays) lives in WeakMaps instead.
const EDGES_NAME = "__archimaker_edges";

function lineGeometry(mesh: THREE.Mesh) {
  const edges = new THREE.EdgesGeometry(mesh.geometry, 30);
  if (!(mesh instanceof THREE.InstancedMesh)) return edges;
  // Bake local instance transforms once, keeping one draw call per source mesh.
  try {
    const source = edges.getAttribute("position");
    const positions = new THREE.BufferAttribute(new Float32Array(source.count * mesh.count * 3), 3);
    const matrix = new THREE.Matrix4();
    const point = new THREE.Vector3();
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      for (let j = 0; j < source.count; j++) {
        point.fromBufferAttribute(source, j).applyMatrix4(matrix);
        positions.setXYZ(i * source.count + j, point.x, point.y, point.z);
      }
    }
    return new THREE.BufferGeometry().setAttribute("position", positions);
  } finally {
    edges.dispose();
  }
}

export class SceneViewer {
  private readonly container: HTMLElement;
  private readonly cb: Scene3DViewerOptions;
  private readonly renderer: THREE.WebGLRenderer;
  private offscreen: THREE.WebGLRenderer | null = null;
  private readonly scene = new THREE.Scene();
  private readonly content = new THREE.Group();
  private readonly helpers: THREE.Object3D[] = [];
  private readonly orbitCam = new THREE.PerspectiveCamera();
  private readonly viewCam = new THREE.PerspectiveCamera();
  private readonly orbit: OrbitControls;
  private readonly transform: TransformControls;
  private readonly sun = new THREE.DirectionalLight(0xffffff, 2.4);
  private readonly ground: THREE.Mesh;
  private readonly groundMaterial = standard(0xd9dcd6);
  private readonly selectionBox: THREE.BoxHelper;
  private readonly resizeObserver: ResizeObserver;

  private readonly clayMaterial = new THREE.MeshStandardMaterial({
    color: 0xf1f0ee,
    roughness: 0.92,
  });
  private readonly clayGround = new THREE.MeshStandardMaterial({ color: 0xcdd2d8, roughness: 1 });
  private readonly lineFill = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  private readonly lineMaterial = new THREE.LineBasicMaterial({ color: 0x111111 });
  private readonly depthMaterial = new THREE.ShaderMaterial({
    uniforms: { uNear: { value: 1 }, uFar: { value: 100 } },
    vertexShader: `
      #include <common>
      #include <morphtarget_pars_vertex>
      #include <skinning_pars_vertex>
      varying float vDepth;
      void main() {
        #include <skinbase_vertex>
        #include <morphinstance_vertex>
        #include <begin_vertex>
        #include <morphtarget_vertex>
        #include <skinning_vertex>
        #include <project_vertex>
        vDepth = -mvPosition.z;
      }
    `,
    fragmentShader:
      "uniform float uNear;\nuniform float uFar;\nvarying float vDepth;\nvoid main() {\n  float t = clamp((vDepth - uNear) / (uFar - uNear), 0.0, 1.0);\n  gl_FragColor = vec4(vec3(pow(1.0 - t, 1.2)), 1.0);\n}",
    side: THREE.DoubleSide,
  });

  private readonly originals = new WeakMap<THREE.Mesh, MaterialSlot>();
  private readonly edgesOf = new WeakMap<THREE.Mesh, THREE.LineSegments>();
  private style: ViewStyle = "clay";
  private focalMm = 35;
  private correctVerticals = true;
  private readonly sharedMaterials = new Set<THREE.Material>([
    this.clayMaterial,
    this.clayGround,
    this.lineFill,
    this.lineMaterial,
    this.depthMaterial,
    this.groundMaterial,
  ]);
  private mainContextLost = false;
  private exportContextLost = false;
  private disposed = false;
  private contextGeneration = 0;
  private cameraTimer?: number;
  private dprQuery?: MediaQueryList;
  private selectedId: string | null = null;
  private dirty = true;
  private raf: number | null = null;
  private lastCameraEmit = 0;
  private pointerDown: { x: number; y: number } | null = null;
  private gizmoGrabbed = false;
  private seq = 0;

  constructor(container: HTMLElement, callbacks: Scene3DViewerOptions) {
    this.container = container;
    this.cb = callbacks;

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.configureRenderer(this.renderer);
    this.watchContext(this.renderer);
    const canvas = this.renderer.domElement;
    canvas.className = "scene3d-canvas";
    canvas.tabIndex = 0;
    container.appendChild(canvas);

    for (const cam of [this.orbitCam, this.viewCam]) {
      cam.filmGauge = FILM_GAUGE_MM;
      cam.near = 0.1;
      cam.far = 5000;
    }

    this.scene.add(this.content);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x9aa3ad, 1.6));
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.scene.add(this.sun, this.sun.target);

    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), this.groundMaterial);
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);

    const fine = new THREE.GridHelper(60, 60, 0xc2c9d2, 0xd6dbe1);
    const coarse = new THREE.GridHelper(600, 60, 0xaab3be, 0xaab3be);
    for (const grid of [fine, coarse]) {
      grid.position.y = 0.01;
      const mat = grid.material as THREE.Material;
      mat.transparent = true;
      mat.opacity = 0.7;
      mat.depthWrite = false;
      this.scene.add(grid);
      this.helpers.push(grid);
    }

    this.selectionBox = new THREE.BoxHelper(new THREE.Object3D(), 0x3d66f0);
    this.selectionBox.visible = false;
    this.scene.add(this.selectionBox);
    this.helpers.push(this.selectionBox);

    this.orbit = new OrbitControls(this.orbitCam, canvas);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.12;
    // Pan slides along the ground plane, like walking the site.
    this.orbit.screenSpacePanning = false;
    this.orbit.zoomToCursor = true;
    this.orbit.minDistance = 0.3;
    this.orbit.maxDistance = 3000;
    // Allows a worm's-eye view looking up; the camera itself is kept above
    // ground in the render loop.
    this.orbit.maxPolarAngle = Math.PI * 0.62;
    this.orbit.addEventListener("change", this.invalidate);

    this.transform = new TransformControls(this.viewCam, canvas);
    this.transform.setSize(0.9);
    const gizmo = this.transform.getHelper();
    this.scene.add(gizmo);
    this.helpers.push(gizmo);
    this.transform.addEventListener("change", () => {
      this.selectionBox.update();
      this.invalidate();
    });
    this.transform.addEventListener("dragging-changed", (e) => {
      this.orbit.enabled = !(e as unknown as { value: boolean }).value;
    });
    this.transform.addEventListener("mouseDown", () => {
      this.gizmoGrabbed = true;
    });
    this.transform.addEventListener("mouseUp", () => {
      this.updateSun();
      this.emitObjects();
    });

    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("keydown", this.onKeyDown);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.setFocal(this.focalMm);
    this.applyStyle(this.style);
    this.updateSun();
    this.watchDpr();
    window.addEventListener("resize", this.invalidate);
  }

  // ---------- public API ----------

  loadStarterScene() {
    this.addPrimitive("gable", { x: 0, z: 0 });
    this.addPrimitive("tree", { x: 9, z: 5 });
    this.addPrimitive("person", { x: 3.5, z: 8 });
    this.select(null);
    this.applyPreset("eye-left");
  }

  addPrimitive(kind: PrimitiveKind, at?: { x: number; z: number }): string {
    const object = PRIMITIVES[kind].build();
    try {
      assertVertexBudget(vertexCount(object), this.availableVertices());
    } catch (error) {
      releaseResources(collectResources(object));
      throw error;
    }
    const count = this.content.children.filter((c) => c.userData.kind === kind).length + 1;
    const base = translate(PRIMITIVE_LABEL[kind]);
    const label = count > 1 ? `${base} ${count}` : base;
    const wrapper = this.wrap(object, label, kind);
    const spot = at ?? this.freeSpot(wrapper);
    wrapper.position.set(spot.x, 0, spot.z);
    return this.addWrapper(wrapper);
  }

  async importFiles(files: File[]): Promise<ImportResult> {
    const picked = pickModelFile(files);
    if (!picked) {
      throw new Error("GLB·glTF·OBJ 모델 파일이 없습니다. 모델 파일을 함께 선택하세요.");
    }
    validateSelection(files);
    this.assertAlive();
    const { root, missing } = await loadModel(
      files,
      picked,
      () => this.assertAlive(),
      this.availableVertices,
    );
    let wrapper: THREE.Object3D | undefined;
    try {
      this.assertAlive();
      const box = validatedBounds(root, this.availableVertices());
      const size = box.getSize(new THREE.Vector3());
      const longest = Math.max(size.x, size.y, size.z);
      let scaleNote: string | null = null;
      if (longest > 1000) {
        root.scale.multiplyScalar(0.001);
        scaleNote = translate(
          "가장 긴 변이 {0}이라 mm 단위로 보고 1/1000로 줄였습니다.",
          Math.round(longest),
        );
      } else if (longest < MIN_PLAUSIBLE_BUILDING_M) {
        const basis = size.y > 0.01 ? size.y : longest;
        root.scale.multiplyScalar(DEFAULT_IMPORT_HEIGHT_M / basis);
        scaleNote = translate(
          "원본 크기({0})가 건물로 보기엔 작아 높이 {1}m로 맞췄습니다. '실제 높이'에서 바꿀 수 있습니다.",
          longest.toFixed(2),
          DEFAULT_IMPORT_HEIGHT_M,
        );
      }
      root.updateMatrixWorld(true);
      const placed = new THREE.Box3().setFromObject(root);
      const center = placed.getCenter(new THREE.Vector3());
      if (![...center, ...placed.min, ...placed.max].every(Number.isFinite))
        throw new Error("모델 크기를 변환할 수 없습니다.");
      root.position.x -= center.x;
      root.position.z -= center.z;
      root.position.y -= placed.min.y;
      const label = modelLabel(picked.file.name);
      wrapper = this.wrap(root, label, "model");
      const spot = this.freeSpot(wrapper);
      wrapper.position.set(spot.x, 0, spot.z);
      const id = this.addWrapper(wrapper);
      this.frame(wrapper);
      return { id, label, missing, scaleNote };
    } catch (err) {
      if (wrapper) this.content.remove(wrapper);
      releaseResources(
        collectResources(wrapper ?? root, this.originals),
        undefined,
        this.sharedMaterials,
      );
      throw err;
    }
  }

  remove(id: string) {
    const w = this.find(id);
    if (!w) return;
    if (this.selectedId === id) this.select(null);
    this.content.remove(w);
    releaseResources(
      collectResources(w, this.originals),
      collectResources(this.content, this.originals),
      this.sharedMaterials,
    );
    this.afterContentChange();
  }

  duplicate(id: string): string | null {
    const w = this.find(id);
    if (!w) return null;
    assertVertexBudget(vertexCount(w, this.edgesOf), this.availableVertices());
    const copy = w.clone(true);
    const from: THREE.Mesh[] = [];
    const to: THREE.Mesh[] = [];
    w.traverse((o) => isMesh(o) && from.push(o));
    copy.traverse((o) => isMesh(o) && to.push(o));
    to.forEach((mesh, i) => {
      const original = this.originals.get(from[i]);
      if (original) this.originals.set(mesh, original);
      const edges = mesh.children.find((c) => c.name === EDGES_NAME) as
        | THREE.LineSegments
        | undefined;
      if (edges) {
        edges.raycast = () => {};
        this.edgesOf.set(mesh, edges);
      }
    });
    copy.userData = {
      ...w.userData,
      id: this.nextId(),
      label: translate("{0} 복제", w.userData.label),
      sourceId: w.userData.sourceId ?? w.userData.id,
    };
    copy.position.x += 3;
    copy.position.z += 3;
    return this.addWrapper(copy);
  }

  select(id: string | null) {
    const w = id ? this.find(id) : undefined;
    this.selectedId = w ? (w.userData.id as string) : null;
    if (w) {
      this.transform.attach(w);
      this.selectionBox.setFromObject(w);
      this.selectionBox.visible = true;
    } else {
      this.transform.detach();
      this.selectionBox.visible = false;
    }
    this.invalidate();
    this.cb.onSelect(this.selectedId);
  }

  setTransformMode(mode: TransformMode) {
    this.transform.setMode(mode);
    // Buildings rotate about the vertical axis only.
    const rotate = mode === "rotate";
    this.transform.showX = !rotate;
    this.transform.showZ = !rotate;
    this.invalidate();
  }

  setStyle(style: ViewStyle) {
    this.style = style;
    this.applyStyle(style);
  }

  setFocal(mm: number) {
    if (!Number.isFinite(mm) || mm <= 0) return;
    this.focalMm = mm;
    this.orbitCam.setFocalLength(mm);
    this.invalidate();
  }

  setVerticalCorrection(on: boolean) {
    this.correctVerticals = on;
    this.invalidate();
  }

  setCameraHeight(m: number) {
    if (!Number.isFinite(m)) return;
    this.orbitCam.position.y = Math.max(MIN_CAMERA_Y, m);
    this.orbit.update();
    this.invalidate();
  }

  setObjectHeight(id: string, heightM: number) {
    const w = this.find(id);
    if (!w || !Number.isFinite(heightM) || !(heightM > 0)) return;
    const box = new THREE.Box3().setFromObject(w);
    const current = box.max.y - box.min.y;
    if (current <= 0) return;
    w.scale.multiplyScalar(heightM / current);
    this.dropToGround(id);
  }

  dropToGround(id: string) {
    const w = this.find(id);
    if (!w) return;
    w.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(w);
    w.position.y -= box.min.y;
    this.afterContentChange();
  }

  frameSelection() {
    const w = this.selectedId ? this.find(this.selectedId) : undefined;
    this.frame(w ?? this.content);
  }

  applyPreset(id: CameraPresetId) {
    const { center, size, radius } = this.bounds(this.content);
    const dist = this.fitDistance(radius) * PRESET_TIGHTEN;
    const h = size.y;
    const at = (azDeg: number, horizontal: number, y: number) =>
      new THREE.Vector3(
        center.x + Math.sin(azDeg * DEG) * horizontal,
        y,
        center.z + Math.cos(azDeg * DEG) * horizontal,
      );
    const orbitAt = (azDeg: number, elevDeg: number, d: number) =>
      at(azDeg, Math.cos(elevDeg * DEG) * d, center.y + Math.sin(elevDeg * DEG) * d);
    const eyeTarget = new THREE.Vector3(center.x, Math.max(1.6, h * 0.45), center.z);

    let position: THREE.Vector3;
    let target = center.clone();
    switch (id) {
      case "eye-front":
        position = at(0, dist, 1.6);
        target = eyeTarget;
        break;
      case "eye-left":
        position = at(-45, dist, 1.6);
        target = eyeTarget;
        break;
      case "eye-right":
        position = at(45, dist, 1.6);
        target = eyeTarget;
        break;
      case "worm":
        position = at(-30, dist * 0.75, 0.35);
        target = new THREE.Vector3(center.x, h * 0.6, center.z);
        break;
      case "drone":
        position = orbitAt(-35, 30, dist * 1.2);
        break;
      case "aerial":
        position = orbitAt(-45, 55, dist * 1.5);
        break;
      case "top":
        position = new THREE.Vector3(center.x, center.y + dist * 1.3, center.z + 0.01);
        break;
    }
    this.orbit.target.copy(target);
    this.orbitCam.position.copy(position);
    this.orbit.update();
    this.invalidate();
  }

  getCameraInfo(): CameraInfo {
    const pos = this.orbitCam.position;
    const t = this.orbit.target;
    const dir = new THREE.Vector3().subVectors(t, pos);
    const distance = dir.length();
    const pitchDeg =
      distance > 0 ? Math.asin(THREE.MathUtils.clamp(dir.y / distance, -1, 1)) / DEG : 0;
    const corrected =
      this.correctVerticals &&
      canCorrectVerticals(pitchDeg) &&
      dir.x * dir.x + dir.z * dir.z > 1e-8;
    return {
      heightM: pos.y,
      focalMm: this.focalMm,
      distanceM: distance,
      pitchDeg,
      azimuthDeg: Math.atan2(pos.x - t.x, pos.z - t.z) / DEG,
      corrected,
      correctionBlocked: this.correctVerticals && !corrected,
    };
  }

  /** Renders the current camera without helpers at the requested size. */
  async renderImage(opts: { style: ViewStyle; width: number; height: number }): Promise<Blob> {
    return (await this.renderImageWithCamera(opts)).blob;
  }

  async renderImageWithCamera(opts: {
    style: ViewStyle;
    width: number;
    height: number;
  }): Promise<{ blob: Blob; camera: CameraInfo }> {
    this.assertAlive();
    if (this.offscreen && (this.exportContextLost || this.offscreen.getContext().isContextLost())) {
      this.contextGeneration++;
      this.disposeRenderer(this.offscreen);
      this.offscreen = null;
      this.exportContextLost = false;
    }
    this.assertRenderable();
    if (
      ![opts.width, opts.height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 8192) ||
      opts.width * opts.height > 16_777_216
    )
      throw new Error("내보낼 이미지 크기가 지원 범위를 벗어났습니다.");
    const generation = this.contextGeneration;
    if (!this.offscreen) {
      this.offscreen = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      this.watchContext(this.offscreen);
      this.configureRenderer(this.offscreen);
      this.offscreen.setPixelRatio(1);
    }
    const r = this.offscreen;
    this.assertRenderable();
    if (opts.width > r.capabilities.maxTextureSize || opts.height > r.capabilities.maxTextureSize)
      throw new Error("그래픽 장치가 지원하는 이미지 크기를 초과했습니다.");
    r.setSize(opts.width, opts.height, false);
    const cam = new THREE.PerspectiveCamera();
    cam.filmGauge = FILM_GAUGE_MM;
    cam.near = this.viewCam.near;
    cam.far = this.viewCam.far;
    this.buildViewCamera(cam, opts.width / opts.height);

    const camera = this.getCameraInfo();
    let encoded: Promise<Blob>;
    const hidden = this.helpers.filter((h) => h.visible);
    for (const h of hidden) h.visible = false;
    const previous = this.style;
    try {
      this.applyStyle(opts.style);
      this.updateDepthRange(cam);
      r.render(this.scene, cam);
      this.assertRenderable();
      encoded = canvasToBlob(r.domElement, "image/png");
    } finally {
      for (const h of hidden) h.visible = true;
      this.applyStyle(previous);
      this.invalidate();
    }
    const blob = await encoded;
    this.assertRenderable();
    if (generation !== this.contextGeneration)
      throw new Error("캡처 도중 그래픽 연결이 변경되었습니다. 다시 시도하세요.");
    return { blob, camera };
  }

  isContextLost(): boolean {
    return this.mainContextLost || this.renderer.getContext().isContextLost();
  }

  private assertAlive() {
    if (this.disposed) throw new Error("3D 뷰어가 닫혔습니다.");
  }

  private assertRenderable() {
    this.assertAlive();
    if (
      this.isContextLost() ||
      this.exportContextLost ||
      this.offscreen?.getContext().isContextLost()
    )
      throw new Error("그래픽 연결이 끊겼습니다. 복구 후 다시 시도하세요.");
  }

  private onContextLost = (event: Event) => {
    event.preventDefault();
    this.contextGeneration++;
    if (event.currentTarget === this.renderer.domElement) {
      this.mainContextLost = true;
      this.cb.onContextChange?.(true);
    } else {
      this.exportContextLost = true;
    }
  };
  private onContextRestored = (event: Event) => {
    if (event.currentTarget !== this.renderer.domElement) {
      this.exportContextLost = false;
      return;
    }
    this.mainContextLost = false;
    this.invalidate();
    this.cb.onContextChange?.(this.isContextLost());
  };

  private watchContext(renderer: THREE.WebGLRenderer) {
    renderer.domElement.addEventListener("webglcontextlost", this.onContextLost);
    renderer.domElement.addEventListener("webglcontextrestored", this.onContextRestored);
  }

  private disposeRenderer(renderer: THREE.WebGLRenderer) {
    renderer.domElement.removeEventListener("webglcontextlost", this.onContextLost);
    renderer.domElement.removeEventListener("webglcontextrestored", this.onContextRestored);
    renderer.dispose();
  }

  private availableVertices = () => MAX_MODEL_VERTICES - vertexCount(this.content, this.edgesOf);

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    window.clearTimeout(this.cameraTimer);
    window.removeEventListener("resize", this.invalidate);
    this.dprQuery?.removeEventListener("change", this.watchDpr);
    this.orbit.removeEventListener("change", this.invalidate);
    this.resizeObserver.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener("pointerdown", this.onPointerDown);
    canvas.removeEventListener("pointerup", this.onPointerUp);
    canvas.removeEventListener("keydown", this.onKeyDown);
    this.transform.detach();
    this.scene.remove(this.transform.getHelper());
    this.transform.dispose();
    this.orbit.dispose();
    releaseResources(collectResources(this.scene, this.originals), undefined, this.sharedMaterials);
    for (const mat of this.sharedMaterials) mat.dispose();
    this.sun.shadow.dispose();
    this.disposeRenderer(this.renderer);
    if (this.offscreen) this.disposeRenderer(this.offscreen);
    canvas.remove();
  }

  // ---------- internals ----------

  private configureRenderer(r: THREE.WebGLRenderer) {
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
  }

  private nextId(): string {
    this.seq += 1;
    return `obj-${Date.now().toString(36)}-${this.seq}`;
  }

  private wrap(object: THREE.Object3D, label: string, kind: string): THREE.Group {
    const wrapper = new THREE.Group();
    wrapper.add(object);
    wrapper.userData = { id: this.nextId(), label, kind };
    object.traverse((o) => {
      if (!isMesh(o)) return;
      o.castShadow = true;
      o.receiveShadow = true;
      this.originals.set(o, o.material);
    });
    return wrapper;
  }

  private addWrapper(wrapper: THREE.Object3D): string {
    this.content.add(wrapper);
    this.applyStyleTo(wrapper, this.style);
    this.afterContentChange();
    const id = wrapper.userData.id as string;
    this.select(id);
    return id;
  }

  private find(id: string): THREE.Object3D | undefined {
    return this.content.children.find((c) => c.userData.id === id);
  }

  private afterContentChange() {
    if (this.selectedId) {
      const w = this.find(this.selectedId);
      if (w) this.selectionBox.setFromObject(w);
    }
    this.updateSun();
    this.emitObjects();
    this.invalidate();
  }

  private emitObjects() {
    this.cb.onObjectsChange(
      this.content.children.map((w) => {
        const box = new THREE.Box3().setFromObject(w);
        return {
          id: w.userData.id as string,
          label: w.userData.label as string,
          heightM: box.isEmpty() ? 0 : box.max.y - box.min.y,
        };
      }),
    );
  }

  private bounds(object: THREE.Object3D) {
    const box = new THREE.Box3().setFromObject(object);
    if (box.isEmpty())
      box.setFromCenterAndSize(new THREE.Vector3(0, 3, 0), new THREE.Vector3(10, 6, 10));
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    return { box, center, size, radius: Math.max(1, size.length() / 2) };
  }

  private fitDistance(radius: number): number {
    const aspect = this.orbitCam.aspect || 16 / 9;
    const vFov = verticalFovDeg(this.focalMm, aspect) * DEG;
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
    return (radius / Math.sin(Math.min(vFov, hFov) / 2)) * 1.05;
  }

  // Next to the existing objects, so new things don't land inside them.
  private freeSpot(wrapper: THREE.Object3D): { x: number; z: number } {
    if (this.content.children.length === 0) return { x: 0, z: 0 };
    const existing = new THREE.Box3().setFromObject(this.content);
    const own = new THREE.Box3().setFromObject(wrapper);
    const halfWidth = own.isEmpty() ? 2 : (own.max.x - own.min.x) / 2;
    return { x: existing.max.x + halfWidth + 3, z: (existing.min.z + existing.max.z) / 2 };
  }

  private frame(object: THREE.Object3D) {
    const { center, radius } = this.bounds(object);
    const dir = new THREE.Vector3().subVectors(this.orbitCam.position, this.orbit.target);
    if (dir.lengthSq() < 1e-6) dir.set(0, 0.3, 1);
    dir.normalize().multiplyScalar(this.fitDistance(radius));
    this.orbit.target.copy(center);
    this.orbitCam.position.copy(center).add(dir);
    if (this.orbitCam.position.y < MIN_CAMERA_Y) this.orbitCam.position.y = MIN_CAMERA_Y;
    this.orbit.update();
    this.invalidate();
  }

  private updateSun() {
    const { center, radius } = this.bounds(this.content);
    const r = Math.max(radius, 10);
    this.sun.position.set(center.x + r * 1.1, center.y + r * 2.2, center.z + r * 0.8);
    this.sun.target.position.copy(center);
    const cam = this.sun.shadow.camera;
    cam.left = -r * 1.5;
    cam.right = r * 1.5;
    cam.top = r * 1.5;
    cam.bottom = -r * 1.5;
    cam.near = 0.5;
    cam.far = r * 6;
    cam.updateProjectionMatrix();
    this.invalidate();
  }

  private applyStyle(style: ViewStyle) {
    this.scene.background = new THREE.Color(BACKGROUND[style]);
    this.ground.material =
      style === "material"
        ? this.groundMaterial
        : style === "clay"
          ? this.clayGround
          : style === "line"
            ? this.lineFill
            : this.depthMaterial;
    this.applyStyleTo(this.content, style);
    this.invalidate();
  }

  private applyStyleTo(root: THREE.Object3D, style: ViewStyle) {
    const meshes: THREE.Mesh[] = [];
    root.traverse((o) => {
      if (isMesh(o) && this.originals.has(o)) meshes.push(o);
    });
    for (const mesh of meshes) {
      mesh.material =
        style === "material"
          ? (this.originals.get(mesh) as MaterialSlot)
          : style === "clay"
            ? this.clayMaterial
            : style === "line"
              ? this.lineFill
              : this.depthMaterial;
      let edges = this.edgesOf.get(mesh);
      if (style === "line" && !edges) {
        edges = new THREE.LineSegments(lineGeometry(mesh), this.lineMaterial);
        edges.name = EDGES_NAME;
        edges.raycast = () => {};
        mesh.add(edges);
        this.edgesOf.set(mesh, edges);
      }
      if (edges) edges.visible = style === "line";
    }
  }

  // Normalizes depth to the objects actually in view so the gradient isn't
  // wasted on empty ground.
  private updateDepthRange(cam: THREE.Camera) {
    const box = new THREE.Box3().setFromObject(this.content);
    let near = 0.5;
    let far = 200;
    if (!box.isEmpty()) {
      near = Number.POSITIVE_INFINITY;
      far = 0;
      const v = new THREE.Vector3();
      for (const x of [box.min.x, box.max.x])
        for (const y of [box.min.y, box.max.y])
          for (const z of [box.min.z, box.max.z]) {
            const d = -v.set(x, y, z).applyMatrix4(cam.matrixWorldInverse).z;
            near = Math.min(near, d);
            far = Math.max(far, d);
          }
      near = Math.max(0.05, near * 0.9);
      far = Math.max(near + 1, far * 1.25);
    }
    this.depthMaterial.uniforms.uNear.value = near;
    this.depthMaterial.uniforms.uFar.value = far;
  }

  /**
   * Copies the orbit camera into `cam` for an output aspect. With vertical
   * correction the camera is leveled and the image is lens-shifted so the
   * orbit target stays where it was — a two-point perspective, as in
   * architectural photography.
   */
  private buildViewCamera(cam: THREE.PerspectiveCamera, aspect: number) {
    cam.position.copy(this.orbitCam.position);
    cam.quaternion.copy(this.orbitCam.quaternion);
    cam.aspect = aspect;
    cam.setFocalLength(this.focalMm); // also updates the projection matrix

    const dir = new THREE.Vector3().subVectors(this.orbit.target, cam.position);
    const len = dir.length();
    const pitchDeg = len > 0 ? Math.asin(THREE.MathUtils.clamp(dir.y / len, -1, 1)) / DEG : 0;
    const horizontal = new THREE.Vector3(dir.x, 0, dir.z);
    if (this.correctVerticals && canCorrectVerticals(pitchDeg) && horizontal.lengthSq() > 1e-8) {
      cam.up.set(0, 1, 0);
      cam.lookAt(cam.position.clone().add(horizontal));
      cam.updateMatrixWorld(true);
      const local = this.orbit.target.clone().applyMatrix4(cam.matrixWorldInverse);
      cam.projectionMatrix.elements[9] = lensShiftNdc(local.y, -local.z, cam.fov);
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    } else {
      cam.updateMatrixWorld(true);
    }
  }

  private resize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setPixelRatio(this.currentDpr());
    this.renderer.setSize(w, h, false);
    this.orbitCam.aspect = w / h;
    this.orbitCam.setFocalLength(this.focalMm);
    this.invalidate();
  }

  private currentDpr() {
    return Math.min(window.devicePixelRatio || 1, 2);
  }

  private watchDpr = () => {
    this.dprQuery?.removeEventListener("change", this.watchDpr);
    this.dprQuery = window.matchMedia?.(`(resolution: ${window.devicePixelRatio}dppx)`);
    this.dprQuery?.addEventListener("change", this.watchDpr);
    this.invalidate();
  };

  private invalidate = () => {
    this.dirty = true;
    if (this.raf === null && !this.disposed && !this.mainContextLost)
      this.raf = requestAnimationFrame(this.loop);
  };

  private emitCamera = () => {
    this.cameraTimer = undefined;
    if (this.disposed || this.isContextLost()) return;
    this.lastCameraEmit = performance.now();
    this.cb.onCameraChange(this.getCameraInfo());
  };

  private loop = () => {
    if (this.disposed || this.isContextLost()) {
      this.raf = null;
      return;
    }
    if (this.renderer.getPixelRatio() !== this.currentDpr()) this.resize();
    const moved = this.orbit.update();
    if (this.orbitCam.position.y < MIN_CAMERA_Y) {
      // Tiny spherical-coordinate roundoff at ground level must not restart damping.
      this.orbitCam.position.y = MIN_CAMERA_Y;
    }
    this.raf = null;
    if (!moved && !this.dirty) return;
    this.dirty = false;
    const canvas = this.renderer.domElement;
    this.buildViewCamera(this.viewCam, canvas.width / Math.max(1, canvas.height));
    if (this.style === "depth") this.updateDepthRange(this.viewCam);
    this.renderer.render(this.scene, this.viewCam);

    if (moved) this.invalidate();
    const delay = 100 - (performance.now() - this.lastCameraEmit);
    if (delay <= 0) {
      window.clearTimeout(this.cameraTimer);
      this.emitCamera();
    } else if (this.cameraTimer === undefined) {
      this.cameraTimer = window.setTimeout(this.emitCamera, delay);
    }
  };

  private onPointerDown = (e: PointerEvent) => {
    this.invalidate();
    this.pointerDown = e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
  };

  // A click (not a drag) selects whatever is under the cursor.
  private onPointerUp = (e: PointerEvent) => {
    const start = this.pointerDown;
    this.pointerDown = null;
    if (this.gizmoGrabbed) {
      this.gizmoGrabbed = false;
      return;
    }
    if (!start || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) return;
    if (this.transform.axis !== null) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return;
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.viewCam);
    const hit = raycaster
      .intersectObjects(this.content.children, true)
      .find((h) => h.object.visible && !(h.object as THREE.LineSegments).isLineSegments);
    let node: THREE.Object3D | null = hit?.object ?? null;
    while (node && node.parent !== this.content) node = node.parent;
    this.select(node ? (node.userData.id as string) : null);
  };

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // Letters by physical key (e.code): with the Korean IME on, e.key is ㅈ/ㄷ/ㄱ/ㄹ.
    const modes: Record<string, TransformMode> = {
      KeyW: "translate",
      KeyE: "rotate",
      KeyR: "scale",
    };
    const mode = modes[e.code];
    if (mode) {
      this.setTransformMode(mode);
      this.cb.onModeChange(mode);
    } else if ((e.key === "Delete" || e.key === "Backspace") && this.selectedId) {
      e.preventDefault();
      this.remove(this.selectedId);
    } else if (e.code === "KeyF") {
      this.frameSelection();
    } else if (e.key === "Escape") {
      this.select(null);
    }
  };
}

export { SceneViewer as Scene3DViewer };
