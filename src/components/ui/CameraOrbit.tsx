"use client";

import { type KeyboardEvent, type PointerEvent, useEffect, useRef } from "react";
import { useTranslate } from "@/components/shell/language";
import { aspectDimensions, drawCameraGuide } from "@/lib/camera/guide";
import {
  type CameraHeight,
  type CameraSpec,
  HEIGHT_M,
  normalizeCamera,
  type OrbitValues,
  orbitFromSpec,
  quantize,
  summarizeCamera,
  updateCameraOrbit,
  wrapDeg180,
} from "@/lib/camera/spec";
import { type AspectRatio, CAMERA_HEIGHTS } from "@/lib/presets";

const HEIGHT_ORDER: readonly CameraHeight[] = CAMERA_HEIGHTS.map((h) => h.id);

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function CameraOrbit({
  camera,
  buildingType,
  aspectRatio,
  onChange,
  disabled = false,
}: {
  camera: CameraSpec;
  buildingType?: string;
  aspectRatio: AspectRatio;
  onChange: (next: CameraSpec) => void;
  disabled?: boolean;
}) {
  const tr = useTranslate();
  const viewerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const pendingSpecRef = useRef<CameraSpec | null>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    startOrbit: OrbitValues;
  } | null>(null);

  const dims = aspectDimensions(aspectRatio, 512);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== dims.width) canvas.width = dims.width;
    if (canvas.height !== dims.height) canvas.height = dims.height;
    drawCameraGuide(canvas, { camera, buildingType });
  }, [camera, buildingType, dims.width, dims.height]);

  useEffect(
    () => () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startOrbit: orbitFromSpec(camera),
    };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || disabled) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const nextAzimuth = Math.round(wrapDeg180(drag.startOrbit.azimuthDeg + dx * 0.5));
    const nextLogH = Math.log(drag.startOrbit.heightM) + -dy * 0.03;
    const nextHeightM = Number(clamp(Math.exp(nextLogH), 0.3, 300).toFixed(2));
    const nextSpec = updateCameraOrbit(camera, {
      ...drag.startOrbit,
      azimuthDeg: nextAzimuth,
      heightM: nextHeightM,
    });

    // Draw the 512px preview immediately and throttle parent state updates with rAF
    const canvas = canvasRef.current;
    if (canvas) {
      drawCameraGuide(canvas, { camera: nextSpec, buildingType });
    }
    pendingSpecRef.current = nextSpec;
    if (rafRef.current === null) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        if (pendingSpecRef.current) {
          onChange(pendingSpecRef.current);
          pendingSpecRef.current = null;
        }
      });
    }
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (pendingSpecRef.current) {
      onChange(pendingSpecRef.current);
      pendingSpecRef.current = null;
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const onWheel = (e: WheelEvent) => {
      // Browser zoom (including trackpad pinch) must remain available.
      if (disabled || e.ctrlKey || e.metaKey || e.deltaY === 0) return;
      e.preventDefault();
      const base = orbitFromSpec(camera);
      const dir = e.deltaY < 0 ? 1 : -1;
      if (e.shiftKey) {
        const nextFocal = clamp(Math.round(base.focalMm + dir * 4), 14, 135);
        onChange(updateCameraOrbit(camera, { ...base, focalMm: nextFocal }));
      } else {
        const nextFill = clamp(Number((base.fill + dir * 0.06).toFixed(2)), 0.15, 1.5);
        onChange(updateCameraOrbit(camera, { ...base, fill: nextFill }));
      }
    };
    // React's wheel listener is passive, so preventDefault there cannot stop
    // the inspector from scrolling while the user adjusts camera distance.
    viewer.addEventListener("wheel", onWheel, { passive: false });
    return () => viewer.removeEventListener("wheel", onWheel);
  }, [camera, disabled, onChange]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return;
    const base = orbitFromSpec(camera);

    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const step = e.key === "ArrowRight" ? 15 : -15;
      onChange(
        updateCameraOrbit(camera, {
          ...base,
          azimuthDeg: wrapDeg180(base.azimuthDeg + step),
        }),
      );
      return;
    }

    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const currentBucket = camera.height ?? quantize(base).height;
      const idx = HEIGHT_ORDER.indexOf(currentBucket);
      const nextIdx = clamp(idx + (e.key === "ArrowUp" ? 1 : -1), 0, HEIGHT_ORDER.length - 1);
      const nextBucket = HEIGHT_ORDER[nextIdx];
      onChange(
        updateCameraOrbit(camera, {
          ...base,
          heightM: HEIGHT_M[nextBucket],
        }),
      );
      return;
    }

    if (e.key === "+" || e.key === "=" || e.key === "-") {
      e.preventDefault();
      const step = e.key === "-" ? -0.1 : 0.1;
      onChange(
        updateCameraOrbit(camera, {
          ...base,
          fill: clamp(Number((base.fill + step).toFixed(2)), 0.15, 1.5),
        }),
      );
      return;
    }

    if (e.key === "[" || e.key === "]") {
      e.preventDefault();
      const step = e.key === "]" ? 5 : -5;
      onChange(
        updateCameraOrbit(camera, {
          ...base,
          focalMm: clamp(Math.round(base.focalMm + step), 14, 135),
        }),
      );
    }
  };

  const onDoubleClick = () => {
    if (disabled) return;
    const { orbit: _drop, ...rest } = camera;
    onChange(normalizeCamera(rest));
  };

  const summary = summarizeCamera(camera) || tr("기본 시점");

  return (
    <div
      ref={viewerRef}
      role="application"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      aria-label={tr("카메라 3D 궤도 뷰어: {0}", summary)}
      aria-description={tr("좌우 방향키: 방위, 상하 방향키: 높이, 더하기·빼기: 거리, 대괄호: 렌즈")}
      className={`camera-orbit-wrap ${disabled ? "disabled" : ""}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      onDoubleClick={onDoubleClick}
    >
      <canvas
        ref={canvasRef}
        width={dims.width}
        height={dims.height}
        className="camera-orbit-canvas"
      />
    </div>
  );
}
