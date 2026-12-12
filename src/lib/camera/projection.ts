import { cameraLayout } from "@/lib/camera/layout";
import { type CameraSpec, effectiveCamera, HEIGHT_M, LENS_MM } from "@/lib/camera/spec";
import { translate } from "@/lib/i18n";

export const BUILDING_MASS: Record<string, { width: number; depth: number; height: number }> = {
  house: { width: 14, depth: 10, height: 7 },
  apartment: { width: 40, depth: 15, height: 30 },
  office: { width: 35, depth: 25, height: 40 },
  tower: { width: 30, depth: 30, height: 150 },
  pavilion: { width: 12, depth: 12, height: 5 },
  default: { width: 20, depth: 15, height: 12 },
};

export function getBuildingMass(buildingType?: string): {
  width: number;
  depth: number;
  height: number;
} {
  if (buildingType && Object.hasOwn(BUILDING_MASS, buildingType)) {
    return BUILDING_MASS[buildingType];
  }
  return BUILDING_MASS.default;
}

export type Point2D = { x: number; y: number };
export type Segment2D = { x1: number; y1: number; x2: number; y2: number };
export type FaceId = "top" | "front" | "back" | "left" | "right";
export type ProjectedFace = {
  id: FaceId;
  points: Point2D[];
  shade: string; // top: "#e5e7eb", front: "#cbd5e1", left/right/back: "#94a3b8"
  depth: number;
};
export type ProjectedBBox = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  fill: number; // Math.max(width / frameWidth, height / frameHeight)
  centerX: number;
  centerY: number;
};
export type ProjectedScene = {
  width: number;
  height: number;
  horizonY: number | null;
  gridLines: Segment2D[];
  faces: ProjectedFace[];
  bbox: ProjectedBBox;
  leadingLines: Segment2D[];
  foregroundFrame: { x: number; y: number; width: number; height: number }[];
  fovDeg: number;
  azimuthDeg: number;
};

type Vec3 = { x: number; y: number; z: number };

type FaceDef = {
  id: FaceId;
  normal: Vec3;
  shade: string;
  vertices: Vec3[];
};

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const NEAR_PLANE = 0.2;

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function dist3(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.hypot(dx, dy, dz);
}

function createBoxVertices(W: number, D: number, H: number): Vec3[] {
  const hw = W / 2;
  const hd = D / 2;
  return [
    { x: -hw, y: 0, z: hd },
    { x: hw, y: 0, z: hd },
    { x: hw, y: H, z: hd },
    { x: -hw, y: H, z: hd },
    { x: -hw, y: 0, z: -hd },
    { x: hw, y: 0, z: -hd },
    { x: hw, y: H, z: -hd },
    { x: -hw, y: H, z: -hd },
  ];
}

function createBoxFaces(W: number, D: number, H: number): FaceDef[] {
  const hw = W / 2;
  const hd = D / 2;
  return [
    {
      id: "top",
      normal: { x: 0, y: 1, z: 0 },
      shade: "#e5e7eb",
      vertices: [
        { x: -hw, y: H, z: hd },
        { x: hw, y: H, z: hd },
        { x: hw, y: H, z: -hd },
        { x: -hw, y: H, z: -hd },
      ],
    },
    {
      id: "front",
      normal: { x: 0, y: 0, z: 1 },
      shade: "#cbd5e1",
      vertices: [
        { x: -hw, y: 0, z: hd },
        { x: hw, y: 0, z: hd },
        { x: hw, y: H, z: hd },
        { x: -hw, y: H, z: hd },
      ],
    },
    {
      id: "back",
      normal: { x: 0, y: 0, z: -1 },
      shade: "#64748b",
      vertices: [
        { x: hw, y: 0, z: -hd },
        { x: -hw, y: 0, z: -hd },
        { x: -hw, y: H, z: -hd },
        { x: hw, y: H, z: -hd },
      ],
    },
    {
      id: "right",
      normal: { x: 1, y: 0, z: 0 },
      shade: "#94a3b8",
      vertices: [
        { x: hw, y: 0, z: hd },
        { x: hw, y: 0, z: -hd },
        { x: hw, y: H, z: -hd },
        { x: hw, y: H, z: hd },
      ],
    },
    {
      id: "left",
      normal: { x: -1, y: 0, z: 0 },
      shade: "#94a3b8",
      vertices: [
        { x: -hw, y: 0, z: -hd },
        { x: -hw, y: 0, z: hd },
        { x: -hw, y: H, z: hd },
        { x: -hw, y: H, z: -hd },
      ],
    },
  ];
}

type CameraBasis = {
  right: Vec3;
  up: Vec3;
  forward: Vec3;
};

/**
 * Builds an orthonormal camera basis from azimuth θ (radians) and pitch φ (radians).
 * θ = 0 is at +z looking toward -z; θ > 0 moves camera toward +x.
 * φ = 0 is horizontal; φ > 0 looks up; φ < 0 looks down (φ = -π/2 is straight down).
 */
function buildCameraBasis(thetaRad: number, pitchRad: number): CameraBasis {
  const sinT = Math.sin(thetaRad);
  const cosT = Math.cos(thetaRad);
  const sinP = Math.sin(pitchRad);
  const cosP = Math.cos(pitchRad);

  const right: Vec3 = { x: cosT, y: 0, z: -sinT };
  const forward: Vec3 = {
    x: -sinT * cosP,
    y: sinP,
    z: -cosT * cosP,
  };
  const up: Vec3 = {
    x: sinT * sinP,
    y: cosP,
    z: cosT * sinP,
  };

  return { right, up, forward };
}

function createGroundGridSegments(W: number, D: number): [Vec3, Vec3][] {
  const step = Math.max(2, Math.round(Math.max(W, D) / 4));
  const count = 14;
  const extent = count * step;
  const segments: [Vec3, Vec3][] = [];

  for (let i = -count; i <= count; i++) {
    const coord = i * step;
    // Line along x at z = coord
    segments.push([
      { x: -extent, y: 0, z: coord },
      { x: extent, y: 0, z: coord },
    ]);
    // Line along z at x = coord
    segments.push([
      { x: coord, y: 0, z: -extent },
      { x: coord, y: 0, z: extent },
    ]);
  }
  return segments;
}

export function projectScene(opts: {
  camera?: CameraSpec;
  buildingType?: string;
  width: number;
  height: number;
}): ProjectedScene {
  const spec = effectiveCamera(opts.camera);
  const { width: frameW, height: frameH } = opts;
  if (![frameW, frameH].every((v) => Number.isSafeInteger(v) && v > 0)) {
    throw new RangeError(translate("가이드 크기는 양의 정수여야 합니다."));
  }
  const mass = getBuildingMass(opts.buildingType);
  const { width: W, depth: D, height: H } = mass;

  const boxVertices = createBoxVertices(W, D, H);
  const boxFaces = createBoxFaces(W, D, H);
  const groundSegments = createGroundGridSegments(W, D);

  const focalMm = spec.orbit ? spec.orbit.focalMm : spec.lens ? LENS_MM[spec.lens] : 35;
  const hfovRad = 2 * Math.atan(18 / focalMm);
  const fovDeg = hfovRad * RAD_TO_DEG;
  let focalPx = frameW / (2 * Math.tan(hfovRad / 2));

  const {
    fill: targetFill,
    azimuthDeg,
    normX: targetNormX,
    normY: targetNormY,
  } = cameraLayout(spec);

  // A detail crops the two horizontal ends, even for a narrow tower.
  const framingFill = (w: number, h: number) =>
    spec.distance === "detail" ? w / frameW : Math.max(w / frameW, h / frameH);

  const isIsometric = spec.projection === "isometric";
  const isOrthographic = spec.projection === "orthographic";
  const isParallel = isIsometric || isOrthographic;
  const isTopDown = spec.height === "top";

  const thetaRad = azimuthDeg * DEG_TO_RAD;
  const targetCenterX = targetNormX * frameW;
  const targetCenterY = targetNormY * frameH;

  // --- Parallel Projection Branch (isometric / orthographic) ---
  if (isParallel) {
    const elevRad = isIsometric ? Math.atan(1 / Math.sqrt(2)) : isTopDown ? Math.PI / 2 : 0;
    const pitchRad = -elevRad;
    const basis = buildCameraBasis(thetaRad, pitchRad);
    const pivot: Vec3 = { x: 0, y: H / 2, z: 0 };

    // Project with scale = 1 first to determine exact scale for targetFill
    let uMinX = Number.POSITIVE_INFINITY;
    let uMaxX = Number.NEGATIVE_INFINITY;
    let uMinY = Number.POSITIVE_INFINITY;
    let uMaxY = Number.NEGATIVE_INFINITY;

    for (const v of boxVertices) {
      const rel = sub(v, pivot);
      const xCam = dot(rel, basis.right);
      const yCam = dot(rel, basis.up);
      if (xCam < uMinX) uMinX = xCam;
      if (xCam > uMaxX) uMaxX = xCam;
      if (yCam < uMinY) uMinY = yCam;
      if (yCam > uMaxY) uMaxY = yCam;
    }

    const unitW = Math.max(1e-6, uMaxX - uMinX);
    const unitH = Math.max(1e-6, uMaxY - uMinY);
    const unitFill = framingFill(unitW, unitH);
    const scale = targetFill / unitFill;

    const projectParallelUnshifted = (p: Vec3): Point2D => {
      const rel = sub(p, pivot);
      const xCam = dot(rel, basis.right);
      const yCam = dot(rel, basis.up);
      return {
        x: frameW / 2 + scale * xCam,
        y: frameH / 2 - scale * yCam,
      };
    };

    const unshiftedPts = boxVertices.map(projectParallelUnshifted);
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const pt of unshiftedPts) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }

    const curCenterX = (minX + maxX) / 2;
    const curCenterY = (minY + maxY) / 2;
    const shiftX = targetCenterX - curCenterX;
    const shiftY = targetCenterY - curCenterY;

    const projectParallel = (p: Vec3): Point2D => {
      const pt = projectParallelUnshifted(p);
      return { x: pt.x + shiftX, y: pt.y + shiftY };
    };

    const bboxW = maxX - minX;
    const bboxH = maxY - minY;
    const bbox: ProjectedBBox = {
      minX: minX + shiftX,
      minY: minY + shiftY,
      maxX: maxX + shiftX,
      maxY: maxY + shiftY,
      width: bboxW,
      height: bboxH,
      fill: Math.max(bboxW / frameW, bboxH / frameH),
      centerX: targetCenterX,
      centerY: targetCenterY,
    };

    // View vector V points from scene toward camera: V = -forward
    const viewDir: Vec3 = {
      x: -basis.forward.x,
      y: -basis.forward.y,
      z: -basis.forward.z,
    };

    const faces: ProjectedFace[] = [];
    for (const f of boxFaces) {
      if (dot(f.normal, viewDir) > 1e-6) {
        const pts = f.vertices.map(projectParallel);
        let sumDepth = 0;
        for (const v of f.vertices) {
          sumDepth += dot(sub(v, pivot), basis.forward);
        }
        faces.push({
          id: f.id,
          points: pts,
          shade: f.shade,
          depth: 1000 + sumDepth / f.vertices.length,
        });
      }
    }
    faces.sort((a, b) => b.depth - a.depth);

    const gridLines: Segment2D[] = [];
    for (const [a, b] of groundSegments) {
      const p1 = projectParallel(a);
      const p2 = projectParallel(b);
      if (
        Number.isFinite(p1.x) &&
        Number.isFinite(p1.y) &&
        Number.isFinite(p2.x) &&
        Number.isFinite(p2.y)
      ) {
        gridLines.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
      }
    }

    const horizonY = isOrthographic && !isTopDown ? projectParallel({ x: 0, y: 0, z: 0 }).y : null;

    const leadingLines: Segment2D[] =
      spec.composition === "leading"
        ? [
            {
              x1: frameW * 0.35,
              y1: frameH,
              x2: bbox.centerX - bbox.width * 0.06,
              y2: bbox.maxY,
            },
            {
              x1: frameW * 0.65,
              y1: frameH,
              x2: bbox.centerX + bbox.width * 0.06,
              y2: bbox.maxY,
            },
          ]
        : [];

    const foregroundFrame =
      spec.composition === "framed"
        ? [
            { x: 0, y: 0, width: frameW, height: frameH * 0.12 },
            { x: 0, y: 0, width: frameW * 0.08, height: frameH },
          ]
        : [];

    return {
      width: frameW,
      height: frameH,
      horizonY,
      gridLines,
      faces,
      bbox,
      leadingLines,
      foregroundFrame,
      fovDeg,
      azimuthDeg,
    };
  }

  // --- Perspective Top-Down Branch (height === "top") ---
  if (isTopDown) {
    const pitchRad = -Math.PI / 2;
    const basis = buildCameraBasis(thetaRad, pitchRad);

    // At height C = (0, H + distAboveRoof, 0), top face is at z_cam = distAboveRoof
    const topFace = boxFaces[0]; // "top"
    let uMinX = Number.POSITIVE_INFINITY;
    let uMaxX = Number.NEGATIVE_INFINITY;
    let uMinY = Number.POSITIVE_INFINITY;
    let uMaxY = Number.NEGATIVE_INFINITY;

    for (const v of topFace.vertices) {
      const xCam = dot(v, basis.right);
      const yCam = dot(v, basis.up);
      if (xCam < uMinX) uMinX = xCam;
      if (xCam > uMaxX) uMaxX = xCam;
      if (yCam < uMinY) uMinY = yCam;
      if (yCam > uMaxY) uMaxY = yCam;
    }

    const topSpanX = Math.max(1e-6, uMaxX - uMinX);
    const topSpanY = Math.max(1e-6, uMaxY - uMinY);
    const distAboveRoof = Math.max(
      NEAR_PLANE + 0.5,
      (focalPx * framingFill(topSpanX, topSpanY)) / targetFill,
    );
    const camPos: Vec3 = { x: 0, y: H + distAboveRoof, z: 0 };

    const pts = topFace.vertices.map((v) => {
      const rel = sub(v, camPos);
      const xCam = dot(rel, basis.right);
      const yCam = dot(rel, basis.up);
      const zCam = Math.max(NEAR_PLANE, dot(rel, basis.forward));
      return {
        x: frameW / 2 + (focalPx * xCam) / zCam,
        y: frameH / 2 - (focalPx * yCam) / zCam,
      };
    });

    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const pt of pts) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }

    const shiftX = targetCenterX - (minX + maxX) / 2;
    const shiftY = targetCenterY - (minY + maxY) / 2;
    const shiftedPts = pts.map((p) => ({ x: p.x + shiftX, y: p.y + shiftY }));

    const bboxW = maxX - minX;
    const bboxH = maxY - minY;
    const bbox: ProjectedBBox = {
      minX: minX + shiftX,
      minY: minY + shiftY,
      maxX: maxX + shiftX,
      maxY: maxY + shiftY,
      width: bboxW,
      height: bboxH,
      fill: Math.max(bboxW / frameW, bboxH / frameH),
      centerX: targetCenterX,
      centerY: targetCenterY,
    };

    const faces: ProjectedFace[] = [
      {
        id: "top",
        points: shiftedPts,
        shade: topFace.shade,
        depth: distAboveRoof,
      },
    ];

    const gridLines: Segment2D[] = [];
    for (const [a, b] of groundSegments) {
      const relA = sub(a, camPos);
      const relB = sub(b, camPos);
      const zA = dot(relA, basis.forward);
      const zB = dot(relB, basis.forward);
      if (zA < NEAR_PLANE || zB < NEAR_PLANE) continue;
      const x1 = frameW / 2 + (focalPx * dot(relA, basis.right)) / zA + shiftX;
      const y1 = frameH / 2 - (focalPx * dot(relA, basis.up)) / zA + shiftY;
      const x2 = frameW / 2 + (focalPx * dot(relB, basis.right)) / zB + shiftX;
      const y2 = frameH / 2 - (focalPx * dot(relB, basis.up)) / zB + shiftY;
      if (
        Number.isFinite(x1) &&
        Number.isFinite(y1) &&
        Number.isFinite(x2) &&
        Number.isFinite(y2)
      ) {
        gridLines.push({ x1, y1, x2, y2 });
      }
    }

    const leadingLines: Segment2D[] =
      spec.composition === "leading"
        ? [
            {
              x1: frameW * 0.35,
              y1: frameH,
              x2: bbox.centerX - bbox.width * 0.06,
              y2: bbox.maxY,
            },
            {
              x1: frameW * 0.65,
              y1: frameH,
              x2: bbox.centerX + bbox.width * 0.06,
              y2: bbox.maxY,
            },
          ]
        : [];

    const foregroundFrame =
      spec.composition === "framed"
        ? [
            { x: 0, y: 0, width: frameW, height: frameH * 0.12 },
            { x: 0, y: 0, width: frameW * 0.08, height: frameH },
          ]
        : [];

    return {
      width: frameW,
      height: frameH,
      horizonY: null,
      gridLines,
      faces,
      bbox,
      leadingLines,
      foregroundFrame,
      fovDeg,
      azimuthDeg,
    };
  }

  // --- Standard Perspective Branch (1-point, 2-point, 3-point) ---
  const rawHeightM = spec.orbit ? spec.orbit.heightM : spec.height ? HEIGHT_M[spec.height] : 1.6;

  const effectiveProjection =
    spec.projection ??
    (spec.height === "drone" || spec.height === "aerial" || spec.height === "worm"
      ? "three-point"
      : "two-point");

  const useZeroPitch =
    effectiveProjection !== "three-point" &&
    (spec.verticals === "corrected" ||
      (spec.verticals !== "natural" &&
        (effectiveProjection === "one-point" || effectiveProjection === "two-point")));

  const sinT = Math.sin(thetaRad);
  const cosT = Math.cos(thetaRad);
  const absSinT = Math.abs(sinT);
  const absCosT = Math.abs(cosT);

  // Horizontal distance to closest vertical edge of the box
  const rBoxHoriz = (W / 2) * absSinT + (D / 2) * absCosT;

  // Minimum horizontal distance so visible side faces stay in front of camera
  let minSideHoriz = rBoxHoriz;
  if (absSinT > 1e-4) {
    minSideHoriz = Math.max(minSideHoriz, W / 2 / absSinT + 0.05);
  }
  if (absCosT > 1e-4) {
    minSideHoriz = Math.max(minSideHoriz, D / 2 / absCosT + 0.05);
  }

  const isAboveRoof = rawHeightM > H;

  // Given horizontal distance Parameter R, compute camera position, pitch, and basis
  const cameraStateAtR = (
    horizR: number,
  ): { camPos: Vec3; pitchRad: number; basis: CameraBasis } => {
    const camY = rawHeightM;

    const camPos: Vec3 = {
      x: horizR * sinT,
      y: camY,
      z: horizR * cosT,
    };

    let pitchRad = 0;
    if (!useZeroPitch) {
      let lookY = H * 0.5;
      if (Math.abs(camY - lookY) < H * 0.15) {
        lookY = camY <= H * 0.5 ? H * 0.65 : H * 0.35;
      }
      pitchRad = Math.atan2(lookY - camY, horizR);
    }

    const basis = buildCameraBasis(thetaRad, pitchRad);
    return { camPos, pitchRad, basis };
  };

  // Evaluate unshifted projected bounding box for a candidate horizontal distance horizR
  const evalAtR = (
    horizR: number,
  ): {
    valid: boolean;
    fill: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    camPos: Vec3;
    pitchRad: number;
    basis: CameraBasis;
  } => {
    const { camPos, pitchRad, basis } = cameraStateAtR(horizR);
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    for (const v of boxVertices) {
      const rel = sub(v, camPos);
      const zCam = dot(rel, basis.forward);
      if (zCam <= NEAR_PLANE) {
        return {
          valid: false,
          fill: Number.POSITIVE_INFINITY,
          minX: 0,
          maxX: 0,
          minY: 0,
          maxY: 0,
          camPos,
          pitchRad,
          basis,
        };
      }
      const xCam = dot(rel, basis.right);
      const yCam = dot(rel, basis.up);
      const px = frameW / 2 + (focalPx * xCam) / zCam;
      const py = frameH / 2 - (focalPx * yCam) / zCam;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }

    const w = maxX - minX;
    const h = maxY - minY;
    const fill = framingFill(w, h);
    return { valid: true, fill, minX, maxX, minY, maxY, camPos, pitchRad, basis };
  };

  // Binary search for horizR in [lowR, highR] so that fill matches targetFill
  let lowR = Math.max(rBoxHoriz + NEAR_PLANE + 0.01, Math.min(minSideHoriz, 2 * Math.max(W, D)));
  let highR = Math.max(W, D, H) * 80 + 500;

  // Ensure highR has fill < targetFill
  while (evalAtR(highR).fill > targetFill && highR < 1e6) {
    highR *= 2;
  }

  for (let iter = 0; iter < 60; iter++) {
    const midR = (lowR + highR) / 2;
    const res = evalAtR(midR);
    if (!res.valid || res.fill > targetFill) {
      lowR = midR;
    } else {
      highR = midR;
    }
  }

  let chosenR = highR;
  let finalEval = evalAtR(chosenR);
  if (!finalEval.valid) {
    chosenR = Math.max(chosenR, minSideHoriz + 1);
    finalEval = evalAtR(chosenR);
  }
  // At a fixed high altitude the requested frame can be tighter than the
  // optical view even at minimum distance. Crop the guide around the subject
  // instead of moving the camera below its requested altitude.
  if (finalEval.valid && finalEval.fill < targetFill - 1e-6) {
    focalPx *= targetFill / finalEval.fill;
    finalEval = evalAtR(chosenR);
  }

  const { camPos, pitchRad, basis } = finalEval;
  const curCenterX = (finalEval.minX + finalEval.maxX) / 2;
  const curCenterY = (finalEval.minY + finalEval.maxY) / 2;
  const bboxW = finalEval.maxX - finalEval.minX;
  const bboxH = finalEval.maxY - finalEval.minY;
  const shiftX = targetCenterX - curCenterX;
  let shiftY = targetCenterY - curCenterY;
  if (
    !isAboveRoof &&
    spec.distance !== "detail" &&
    bboxH > frameH * 0.8 &&
    finalEval.maxY + shiftY > frameH * 0.82
  ) {
    shiftY = frameH * 0.82 - finalEval.maxY;
  }

  const bbox: ProjectedBBox = {
    minX: finalEval.minX + shiftX,
    minY: finalEval.minY + shiftY,
    maxX: finalEval.maxX + shiftX,
    maxY: finalEval.maxY + shiftY,
    width: bboxW,
    height: bboxH,
    fill: Math.max(bboxW / frameW, bboxH / frameH),
    centerX: curCenterX + shiftX,
    centerY: curCenterY + shiftY,
  };

  const projectPoint = (p: Vec3): Point2D => {
    const rel = sub(p, camPos);
    const xCam = dot(rel, basis.right);
    const yCam = dot(rel, basis.up);
    const zCam = Math.max(1e-4, dot(rel, basis.forward));
    return {
      x: frameW / 2 + (focalPx * xCam) / zCam + shiftX,
      y: frameH / 2 - (focalPx * yCam) / zCam + shiftY,
    };
  };

  // Back-face culling and Painter's algorithm
  const faces: ProjectedFace[] = [];
  for (const f of boxFaces) {
    // Use point P on face (first vertex) and outward normal N: dot(N, C - P) > 1e-6
    const pOnFace = f.vertices[0];
    const toCam = sub(camPos, pOnFace);
    if (dot(f.normal, toCam) > 1e-6) {
      const pts = f.vertices.map(projectPoint);
      let distSum = 0;
      for (const v of f.vertices) {
        distSum += dist3(v, camPos);
      }
      faces.push({
        id: f.id,
        points: pts,
        shade: f.shade,
        depth: distSum / f.vertices.length,
      });
    }
  }
  faces.sort((a, b) => b.depth - a.depth);

  // Horizon line
  const rawHorizonY = frameH / 2 + focalPx * Math.tan(pitchRad) + shiftY;
  const horizonY = Number.isFinite(rawHorizonY) ? rawHorizonY : null;

  // Ground grid with near-plane clipping in camera space
  const gridLines: Segment2D[] = [];
  for (const [a, b] of groundSegments) {
    const relA = sub(a, camPos);
    const relB = sub(b, camPos);

    let xA = dot(relA, basis.right);
    let yA = dot(relA, basis.up);
    let zA = dot(relA, basis.forward);

    let xB = dot(relB, basis.right);
    let yB = dot(relB, basis.up);
    let zB = dot(relB, basis.forward);

    if (zA < NEAR_PLANE && zB < NEAR_PLANE) {
      continue;
    }
    if (zA < NEAR_PLANE) {
      const t = (NEAR_PLANE - zA) / (zB - zA);
      xA = xA + t * (xB - xA);
      yA = yA + t * (yB - yA);
      zA = NEAR_PLANE;
    } else if (zB < NEAR_PLANE) {
      const t = (NEAR_PLANE - zB) / (zA - zB);
      xB = xB + t * (xA - xB);
      yB = yB + t * (yA - yB);
      zB = NEAR_PLANE;
    }

    const x1 = frameW / 2 + (focalPx * xA) / zA + shiftX;
    const y1 = frameH / 2 - (focalPx * yA) / zA + shiftY;
    const x2 = frameW / 2 + (focalPx * xB) / zB + shiftX;
    const y2 = frameH / 2 - (focalPx * yB) / zB + shiftY;

    if (Number.isFinite(x1) && Number.isFinite(y1) && Number.isFinite(x2) && Number.isFinite(y2)) {
      gridLines.push({ x1, y1, x2, y2 });
    }
  }

  const leadingLines: Segment2D[] =
    spec.composition === "leading"
      ? [
          {
            x1: frameW * 0.35,
            y1: frameH,
            x2: bbox.centerX - bbox.width * 0.06,
            y2: bbox.maxY,
          },
          {
            x1: frameW * 0.65,
            y1: frameH,
            x2: bbox.centerX + bbox.width * 0.06,
            y2: bbox.maxY,
          },
        ]
      : [];

  const foregroundFrame =
    spec.composition === "framed"
      ? [
          { x: 0, y: 0, width: frameW, height: frameH * 0.12 },
          { x: 0, y: 0, width: frameW * 0.08, height: frameH },
        ]
      : [];

  return {
    width: frameW,
    height: frameH,
    horizonY,
    gridLines,
    faces,
    bbox,
    leadingLines,
    foregroundFrame,
    fovDeg: 2 * Math.atan(frameW / (2 * focalPx)) * RAD_TO_DEG,
    azimuthDeg,
  };
}
