"use client";

import { type CSSProperties, type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import { useTranslate } from "@/components/shell/language";
import { EntourageSilhouette } from "@/components/ui/EntourageSilhouette";
import type { SourceImage } from "@/lib/client/image";
import {
  clampFoot,
  formatHorizon,
  kindOf,
  type Placement,
  placementBox,
  positionLabel,
  type Scene,
} from "@/lib/entourage";
import type { NormPoint } from "@/lib/spatial";

// The horizon slider covers views where it lies outside the frame (aerial,
// worm's-eye) — the AI may report such values too.
export const HORIZON_MIN = -0.5;
export const HORIZON_MAX = 1.5;
const KEY_STEP = 0.005;
const KEY_STEP_LARGE = 0.02;
const KEY_STEP_PAGE = 0.1;
// Pointer travel (screen px) that turns a click into a drag.
const DRAG_SLOP = 4;

type Drag =
  | { mode: "horizon"; id: number }
  | { mode: "move"; id: number; placement: string; dx: number; dy: number }
  | { mode: "place"; id: number; x: number; y: number };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const pctStyle = (box: { x: number; y: number; w: number; h: number }, w: number, h: number) =>
  ({
    left: `${(box.x / w) * 100}%`,
    top: `${(box.y / h) * 100}%`,
    width: `${(box.w / w) * 100}%`,
    height: `${(box.h / h) * 100}%`,
  }) as CSSProperties;

// The image with its ground overlay: horizon line (draggable), the AI's ground
// areas, a ghost of the next object under the pointer, and the placed boxes
// with their silhouettes. Clicks below the horizon place; boxes drag to move.
export function EntourageStage({
  source,
  scene,
  ground,
  placements,
  selectedId,
  nextKind,
  disabled,
  onPlace,
  onMove,
  onSelect,
  onRemove,
  onHorizon,
}: {
  source: SourceImage;
  scene: Scene;
  ground: { label: string; polygon: NormPoint[] }[];
  placements: Placement[];
  selectedId: string | null;
  nextKind: string;
  disabled: boolean;
  onPlace: (x: number, y: number) => void;
  onMove: (id: string, footX: number, footY: number) => void;
  onSelect: (id: string | null) => void;
  onRemove: (id: string) => void;
  onHorizon: (y: number) => void;
}) {
  const tr = useTranslate();
  const frameRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const size = { width: source.width, height: source.height };

  const toImage = (e: PointerEvent) => {
    const r = frameRef.current?.getBoundingClientRect();
    if (!r?.width || !r.height) return null;
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };

  const startHorizon = (e: PointerEvent<HTMLElement>) => {
    if (disabled || !e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    frameRef.current?.setPointerCapture(e.pointerId);
    setHover(null);
    drag.current = { mode: "horizon", id: e.pointerId };
  };

  const startMove = (e: PointerEvent<HTMLElement>, p: Placement) => {
    if (disabled || !e.isPrimary || e.button !== 0) return;
    const pt = toImage(e);
    if (!pt) return;
    e.preventDefault();
    e.stopPropagation();
    onSelect(p.id);
    e.currentTarget.focus();
    frameRef.current?.setPointerCapture(e.pointerId);
    setHover(null);
    drag.current = {
      mode: "move",
      id: e.pointerId,
      placement: p.id,
      dx: p.footX - pt.x,
      dy: p.footY - pt.y,
    };
  };

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || !e.isPrimary || e.button !== 0) return;
    const pt = toImage(e);
    if (!pt) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { mode: "place", id: e.pointerId, x: e.clientX, y: e.clientY };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const pt = toImage(e);
    if (!pt) return;
    const d = drag.current;
    if (!d || d.id !== e.pointerId) {
      setHover(e.pointerType === "mouse" && !disabled ? pt : null);
      return;
    }
    if (d.mode === "horizon") {
      onHorizon(clamp(Math.round(pt.y * 1000) / 1000, HORIZON_MIN, HORIZON_MAX));
    } else if (d.mode === "move") {
      const foot = clampFoot(pt.x + d.dx, pt.y + d.dy, scene.horizonY);
      if (foot) onMove(d.placement, foot.footX, foot.footY);
    } else if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > DRAG_SLOP) {
      // A drag on empty ground is not a click; drop it.
      drag.current = null;
    }
  };

  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (d.mode !== "place") return;
    const pt = toImage(e);
    if (pt) onPlace(pt.x, pt.y);
  };

  const onItemKey = (e: KeyboardEvent<HTMLButtonElement>, p: Placement) => {
    if (disabled) return;
    const step = e.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const m = moves[e.code];
    if (m) {
      e.preventDefault();
      const foot = clampFoot(p.footX + m[0], p.footY + m[1], scene.horizonY);
      if (foot) onMove(p.id, foot.footX, foot.footY);
    } else if (e.code === "Delete" || e.code === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      onRemove(p.id);
    } else if (e.code === "Escape") {
      onSelect(null);
    }
  };

  // The value is the line's position from the top, so Up moves it up (smaller
  // value); Home/End jump to the range ends, PageUp/PageDown by 10%.
  const onHorizonKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const step = e.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
    const y = scene.horizonY;
    const next: Record<string, number> = {
      ArrowUp: y - step,
      ArrowDown: y + step,
      PageUp: y - KEY_STEP_PAGE,
      PageDown: y + KEY_STEP_PAGE,
      Home: HORIZON_MIN,
      End: HORIZON_MAX,
    };
    const v = next[e.code];
    if (v === undefined) return;
    e.preventDefault();
    onHorizon(clamp(Math.round(v * 1000) / 1000, HORIZON_MIN, HORIZON_MAX));
  };

  const horizonPct = Math.round(scene.horizonY * 100);
  const horizonEdge = scene.horizonY < 0 ? "above" : scene.horizonY > 1 ? "below" : null;
  const horizonTop = `${clamp(scene.horizonY, 0, 1) * 100}%`;

  const placed = placements.map((p, i) => {
    const box = placementBox(p, scene, size);
    return {
      p,
      box,
      invalid: box.box.h <= 0,
      label: tr("{0}번 {1} · {2}", i + 1, tr(kindOf(p.kind).label), positionLabel(p, scene)),
    };
  });

  const ghost =
    hover && hover.y > scene.horizonY
      ? placementBox(
          { id: "ghost", kind: nextKind, footX: hover.x, footY: hover.y, note: "" },
          scene,
          size,
        )
      : null;

  return (
    <div className="ent-stage" style={{ "--ratio": size.width / size.height } as CSSProperties}>
      <div
        ref={frameRef}
        className={`ent-frame ${disabled ? "disabled" : ""}`}
        onPointerDown={onDown}
        onPointerMove={onPointerMove}
        onPointerUp={onUp}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onPointerLeave={() => setHover(null)}
      >
        {/* biome-ignore lint/performance/noImgElement: blob: object URLs can't go through next/image */}
        <img src={source.url} alt={tr("배치할 이미지")} draggable={false} />
        <div
          className="ent-sky"
          style={{ height: horizonTop }}
          aria-hidden="true"
          data-edge={horizonEdge ?? undefined}
        />
        {ground.length > 0 && (
          <svg
            className="ent-ground"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {ground.map((g, i) => (
              <polygon
                // biome-ignore lint/suspicious/noArrayIndexKey: AI ground areas have no ids
                key={i}
                points={g.polygon.map((p) => `${p.x * 100},${p.y * 100}`).join(" ")}
              />
            ))}
          </svg>
        )}
        {ghost && ghost.box.h > 0 && (
          <div
            className="ent-ghost"
            style={pctStyle(ghost.box, size.width, size.height)}
            aria-hidden="true"
          >
            <EntourageSilhouette kind={nextKind} />
          </div>
        )}
        {placed.map(({ p, box, label, invalid }) => {
          return (
            <button
              key={p.id}
              type="button"
              className={`ent-item ${p.id === selectedId ? "selected" : ""} ${box.tooSmall ? "small" : ""} ${box.isClipped ? "clipped" : ""} ${invalid ? "invalid" : ""}`}
              style={
                invalid
                  ? { left: `${p.footX * 100}%`, top: `${p.footY * 100}%` }
                  : pctStyle(box.box, size.width, size.height)
              }
              aria-label={tr(
                "{0}{1}. 화살표로 이동, Delete로 삭제",
                label,
                box.isClipped ? tr(", 이미지 밖으로 잘림") : "",
              )}
              aria-pressed={p.id === selectedId}
              data-tip={label}
              disabled={disabled}
              onPointerDown={(e) => startMove(e, p)}
              onFocus={() => onSelect(p.id)}
              onKeyDown={(e) => onItemKey(e, p)}
            >
              <EntourageSilhouette kind={p.kind} />
            </button>
          );
        })}
        {/* Number badges sit on the visible part of each box (the frame clips
            whatever extends past the image), drawn above all boxes. */}
        {placed.map(({ p, box, invalid }, i) => (
          <span
            key={p.id}
            className={`ent-item-num ${box.isClipped ? "clipped" : ""} ${p.id === selectedId ? "selected" : ""}`}
            style={
              invalid
                ? { left: `${p.footX * 100}%`, top: `${p.footY * 100}%` }
                : {
                    left: `${(box.clipped.x / size.width) * 100}%`,
                    top: `${(box.clipped.y / size.height) * 100}%`,
                  }
            }
            aria-hidden="true"
          >
            {i + 1}
            {box.isClipped && !invalid && ` ${tr("· 잘림")}`}
          </span>
        ))}
        <div
          className={`ent-horizon ${horizonEdge ? `off ${horizonEdge}` : ""}`}
          style={{ top: horizonTop }}
        >
          <div
            role="slider"
            tabIndex={disabled ? -1 : 0}
            className="ent-horizon-handle"
            aria-label={tr("눈높이 선(지평선) 위치")}
            aria-orientation="vertical"
            aria-valuemin={Math.round(HORIZON_MIN * 100)}
            aria-valuemax={Math.round(HORIZON_MAX * 100)}
            aria-valuenow={horizonPct}
            aria-valuetext={formatHorizon(horizonPct)}
            aria-disabled={disabled || undefined}
            onPointerDown={startHorizon}
            onKeyDown={onHorizonKey}
          >
            {tr("눈높이")}
            {horizonEdge === "above" && ` ${tr("↑ 화면 위")}`}
            {horizonEdge === "below" && ` ${tr("↓ 화면 아래")}`}
          </div>
        </div>
      </div>
    </div>
  );
}
