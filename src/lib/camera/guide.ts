"use client";

import { type ProjectedScene, projectScene } from "@/lib/camera/projection";
import type { CameraSpec } from "@/lib/camera/spec";
import {
  canvasToBlob,
  ctx2d,
  encodeSource,
  makeCanvas,
  type SourceImage,
} from "@/lib/client/image";
import { translate } from "@/lib/i18n";
import type { AspectRatio } from "@/lib/presets";

function toEvenPixel(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

export function aspectDimensions(
  aspectRatio: AspectRatio,
  longEdge = 1536,
): { width: number; height: number } {
  if (!Number.isSafeInteger(longEdge) || longEdge <= 0) {
    throw new RangeError(translate("가이드 해상도는 양의 정수여야 합니다."));
  }
  const [rw, rh] = aspectRatio.split(":").map(Number);
  if (!rw || !rh || !Number.isFinite(rw) || !Number.isFinite(rh)) {
    const edge = toEvenPixel(longEdge);
    return { width: edge, height: edge };
  }
  if (rw >= rh) {
    return {
      width: toEvenPixel(longEdge),
      height: toEvenPixel((longEdge * rh) / rw),
    };
  }
  return {
    width: toEvenPixel((longEdge * rw) / rh),
    height: toEvenPixel(longEdge),
  };
}

export function drawCameraGuide(
  canvas: HTMLCanvasElement,
  opts: { camera?: CameraSpec; buildingType?: string; modelInput?: boolean },
): ProjectedScene {
  const width = canvas.width;
  const height = canvas.height;
  const scene = projectScene({
    camera: opts.camera,
    buildingType: opts.buildingType,
    width,
    height,
  });

  const ctx = ctx2d(canvas);

  // 1. Always fill solid white background (model input, no text)
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);

  // 2. Horizon line
  if (scene.horizonY !== null && Number.isFinite(scene.horizonY)) {
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(0, scene.horizonY);
    ctx.lineTo(width, scene.horizonY);
    ctx.stroke();
  }

  // 3. Ground perspective grid
  if (!opts.modelInput && scene.gridLines.length > 0) {
    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.beginPath();
    for (const seg of scene.gridLines) {
      ctx.moveTo(seg.x1, seg.y1);
      ctx.lineTo(seg.x2, seg.y2);
    }
    ctx.stroke();
  }

  // 4. Leading lines
  if (!opts.modelInput && scene.leadingLines.length > 0) {
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    for (const seg of scene.leadingLines) {
      ctx.moveTo(seg.x1, seg.y1);
      ctx.lineTo(seg.x2, seg.y2);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // 5. Building mass faces (painter's algorithm order)
  const edgeWidth = Math.max(1.5, Math.round(Math.max(width, height) / 512) * 1.5);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  for (const face of scene.faces) {
    if (face.points.length < 3) continue;
    ctx.beginPath();
    ctx.moveTo(face.points[0].x, face.points[0].y);
    for (let i = 1; i < face.points.length; i++) {
      ctx.lineTo(face.points[i].x, face.points[i].y);
    }
    ctx.closePath();
    ctx.fillStyle = face.shade;
    ctx.fill();
    ctx.strokeStyle = "#1e293b";
    ctx.lineWidth = edgeWidth;
    ctx.stroke();
  }

  // 6. Foreground framing bands
  if (!opts.modelInput && scene.foregroundFrame.length > 0) {
    ctx.fillStyle = "#475569";
    for (const rect of scene.foregroundFrame) {
      ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    }
  }

  return scene;
}

export function renderCameraGuideCanvas(opts: {
  camera?: CameraSpec;
  buildingType?: string;
  aspectRatio: AspectRatio;
  longEdge?: number;
  modelInput?: boolean;
}): HTMLCanvasElement {
  const { width, height } = aspectDimensions(opts.aspectRatio, opts.longEdge ?? 1536);
  const canvas = makeCanvas(width, height);
  drawCameraGuide(canvas, {
    camera: opts.camera,
    buildingType: opts.buildingType,
    modelInput: opts.modelInput,
  });
  return canvas;
}

export function renderCameraGuideBlob(opts: {
  camera?: CameraSpec;
  buildingType?: string;
  aspectRatio: AspectRatio;
  longEdge?: number;
}): Promise<Blob> {
  // The preview retains navigation cues; model input omits decorative lines
  // and frame bands that previously appeared as architecture in the output.
  const canvas = renderCameraGuideCanvas({ ...opts, modelInput: true });
  return canvasToBlob(canvas, "image/png");
}

// A reference photo chosen as the composition guide, as the photo itself or
// as its edge map.
export type PhotoGuide = {
  source: SourceImage;
  edges: SourceImage;
  mode: "photo-edges" | "photo";
};

/**
 * Summarize local parallel-line directions on a fixed grid. Every mark has a
 * fixed midpoint and length, so windows, roof outlines and towers cannot be
 * traced from the guide. A textureless or isotropic tile contributes no mark.
 */
export function photoDirectionMarks(data: Uint8ClampedArray, width: number, height: number) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    data.length !== width * height * 4
  ) {
    throw new RangeError(translate("윤곽선 이미지 크기가 올바르지 않습니다."));
  }
  const tile = Math.max(1, Math.ceil(Math.max(width, height) / 8));
  const marks: { x: number; y: number; dx: number; dy: number }[] = [];
  for (let top = 0; top < height; top += tile) {
    for (let left = 0; left < width; left += tile) {
      const right = Math.min(width, left + tile);
      const bottom = Math.min(height, top + tile);
      let xx = 0;
      let xy = 0;
      let yy = 0;
      let samples = 0;
      for (let y = Math.max(1, top); y < Math.min(bottom, height - 1); y++) {
        for (let x = Math.max(1, left); x < Math.min(right, width - 1); x++) {
          const i = 4 * (y * width + x);
          // The supplied line-art is grayscale, so one channel is sufficient.
          const gx = data[i + 4] - data[i - 4];
          const gy = data[i + 4 * width] - data[i - 4 * width];
          if (gx * gx + gy * gy < 12 * 12) continue;
          xx += gx * gx;
          xy += gx * gy;
          yy += gy * gy;
          samples++;
        }
      }
      if (samples < Math.max(4, tile / 2) || Math.hypot(xx - yy, 2 * xy) < 0.45 * (xx + yy))
        continue;
      const angle = 0.5 * Math.atan2(2 * xy, xx - yy) + Math.PI / 2;
      const radius = Math.min(right - left, bottom - top) * 0.36;
      marks.push({
        x: (left + right) / 2,
        y: (top + bottom) / 2,
        dx: Math.cos(angle) * radius,
        dy: Math.sin(angle) * radius,
      });
    }
  }
  return marks;
}

export function photoDirectionGuide(edges: SourceImage): HTMLCanvasElement {
  const scale = Math.min(1, 384 / Math.max(edges.width, edges.height));
  const w = Math.max(1, Math.round(edges.width * scale));
  const h = Math.max(1, Math.round(edges.height * scale));
  const canvas = makeCanvas(w, h);
  const ctx = ctx2d(canvas);
  ctx.drawImage(edges.canvas, 0, 0, w, h);
  const marks = photoDirectionMarks(ctx.getImageData(0, 0, w, h).data, w, h);
  if (!marks.length)
    throw new Error(
      translate(
        "사진에서 뚜렷한 선 방향을 찾지 못했습니다. 원본 사진이나 카메라 가이드를 선택하세요.",
      ),
    );
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "#475569";
  ctx.lineWidth = Math.max(1, Math.max(w, h) / 220);
  ctx.beginPath();
  for (const { x, y, dx, dy } of marks) {
    ctx.moveTo(x - dx, y - dy);
    ctx.lineTo(x + dx, y + dy);
  }
  ctx.stroke();
  return canvas;
}

/**
 * The composition guide image a tool sends to the model: the chosen photo
 * guide if there is one, otherwise the generated camera diagram.
 */
export function compositionGuideBlob(
  photo: PhotoGuide | null,
  diagram: { camera: CameraSpec; aspectRatio: AspectRatio; buildingType?: string },
): Promise<Blob> {
  if (!photo) return renderCameraGuideBlob(diagram);
  if (photo.mode === "photo") return encodeSource(photo.source, "image/png");
  return canvasToBlob(photoDirectionGuide(photo.edges), "image/png");
}
