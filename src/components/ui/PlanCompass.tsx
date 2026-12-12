"use client";

import { type KeyboardEvent, type PointerEvent, useRef } from "react";
import { useTranslate } from "@/components/shell/language";
import { type CameraSpec, orbitFromSpec, updateCameraOrbit, wrapDeg180 } from "@/lib/camera/spec";

const CENTER = 60;
const R_MIN = 18;
const R_MAX = 52;
const FILL_MIN = 0.25;
const FILL_MAX = 1.4;

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function fillToRadius(fill: number): number {
  const t = clamp((fill - FILL_MIN) / (FILL_MAX - FILL_MIN), 0, 1);
  return R_MAX - t * (R_MAX - R_MIN);
}

function radiusToFill(r: number): number {
  const clampedR = clamp(r, R_MIN, R_MAX);
  const t = (R_MAX - clampedR) / (R_MAX - R_MIN);
  return Number((FILL_MIN + t * (FILL_MAX - FILL_MIN)).toFixed(2));
}

export function PlanCompass({
  camera,
  onChange,
  disabled = false,
}: {
  camera: CameraSpec;
  onChange: (next: CameraSpec) => void;
  disabled?: boolean;
}) {
  const tr = useTranslate();
  const dragging = useRef(false);
  const orbit = orbitFromSpec(camera);

  const r = fillToRadius(orbit.fill);
  const rad = (orbit.azimuthDeg * Math.PI) / 180;
  const cx = CENTER + Math.sin(rad) * r;
  const cy = CENTER - Math.cos(rad) * r;

  const lookAngle = Math.atan2(CENTER - cy, CENTER - cx);
  const halfFov = Math.atan(18 / clamp(orbit.focalMm, 14, 135));
  const rayLen = Math.max(12, r - 2);
  const x1 = cx + Math.cos(lookAngle - halfFov) * rayLen;
  const y1 = cy + Math.sin(lookAngle - halfFov) * rayLen;
  const x2 = cx + Math.cos(lookAngle + halfFov) * rayLen;
  const y2 = cy + Math.sin(lookAngle + halfFov) * rayLen;
  const fovPath = `M ${cx.toFixed(2)} ${cy.toFixed(2)} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${rayLen.toFixed(2)} ${rayLen.toFixed(2)} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;

  const applyFromEvent = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = ((e.clientX - rect.left) / rect.width) * 120;
    const y = ((e.clientY - rect.top) / rect.height) * 120;
    const dx = x - CENTER;
    const dy = y - CENTER;
    const dist = Math.hypot(dx, dy);
    const deg = dist < 1 ? orbit.azimuthDeg : Math.round(Math.atan2(dx, -dy) * (180 / Math.PI));
    const nextFill = radiusToFill(dist);
    const base = orbitFromSpec(camera);
    onChange(
      updateCameraOrbit(camera, {
        ...base,
        azimuthDeg: deg,
        fill: nextFill,
      }),
    );
  };

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (disabled || e.button !== 0) return;
    e.currentTarget.focus();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragging.current = true;
    applyFromEvent(e);
  };

  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!dragging.current || disabled) return;
    applyFromEvent(e);
  };

  const onPointerUp = (e: PointerEvent<SVGSVGElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const onKeyDown = (e: KeyboardEvent<SVGSVGElement>) => {
    if (disabled || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
    const azimuthStep = e.key === "ArrowLeft" ? -15 : e.key === "ArrowRight" ? 15 : 0;
    const fillStep = e.key === "ArrowUp" ? 0.05 : e.key === "ArrowDown" ? -0.05 : 0;
    if (!azimuthStep && !fillStep) return;
    e.preventDefault();
    onChange(
      updateCameraOrbit(camera, {
        ...orbit,
        azimuthDeg: wrapDeg180(orbit.azimuthDeg + azimuthStep),
        fill: clamp(Number((orbit.fill + fillStep).toFixed(2)), FILL_MIN, FILL_MAX),
      }),
    );
  };

  return (
    <div className={`plan-compass ${disabled ? "disabled" : ""}`}>
      <svg
        width={120}
        height={120}
        viewBox="0 0 120 120"
        className="plan-compass-svg"
        role="application"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled}
        aria-label={tr(
          "평면 나침반: 방위 {0}°, 화면 채움 {1}%. 좌우 방향키로 방위, 상하 방향키로 거리를 조절합니다.",
          Math.round(orbit.azimuthDeg),
          Math.round(orbit.fill * 100),
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
      >
        <circle cx={CENTER} cy={CENTER} r={54} className="plan-compass-ring" />
        <circle cx={CENTER} cy={CENTER} r={35} className="plan-compass-ring-inner" />
        <line x1={CENTER} y1={6} x2={CENTER} y2={114} className="plan-compass-axis" />
        <line x1={6} y1={CENTER} x2={114} y2={CENTER} className="plan-compass-axis" />

        <path d={fovPath} className="plan-compass-fov" />
        <line x1={cx} y1={cy} x2={CENTER} y2={CENTER} className="plan-compass-sight" />

        <rect x={49} y={52} width={22} height={16} rx={2} className="plan-compass-building" />
        <line x1={50} y1={52} x2={70} y2={52} className="plan-compass-facade" />
        <text x={CENTER} y={14} textAnchor="middle" className="plan-compass-label">
          {tr("정면")}
        </text>

        <circle cx={cx} cy={cy} r={5.5} className="plan-compass-cam" />
      </svg>
    </div>
  );
}
