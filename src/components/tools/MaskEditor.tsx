"use client";

import {
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { InfoTip, RangeField } from "@/components/ui/controls";
import { canvasToBlob, ctx2d, makeCanvas, type SourceImage } from "@/lib/client/image";
import { maskCoverage } from "@/lib/client/mask";

type Tool = "brush" | "eraser" | "rect" | "poly";
type Pt = { x: number; y: number; dx: number; dy: number };
type Vertex = { x: number; y: number; id: number };

// Clicking within this many screen pixels of the first vertex closes the shape.
const CLOSE_RADIUS = 10;

const MAX_UNDO = 30;
const RECT_FIELDS = [
  { key: "x", label: "왼쪽 위치", initial: 25 },
  { key: "y", label: "위쪽 위치", initial: 25 },
  { key: "w", label: "너비", initial: 50 },
  { key: "h", label: "높이", initial: 50 },
] as const;

function defaultBrush(longEdge: number) {
  return Math.max(4, Math.min(Math.max(8, Math.round(longEdge / 4)), Math.round(longEdge * 0.04)));
}

// Imperative API for painting computed shapes (e.g. regions found by the AI)
// into the mask. Points are in source pixels.
export type MaskEditorHandle = {
  isRestoring: () => boolean;
  // Fills (add) or erases (subtract) every polygon as one undo step. Returns
  // false when nothing was painted (disabled, no canvas or no usable polygon).
  fillPolygons: (
    polygons: readonly { x: number; y: number }[][],
    op: "add" | "subtract",
  ) => boolean;
};

// The paint color is display-only (the mask is its alpha) and is defined once,
// as --mask-tint in studio.css, so the canvas and the CSS cursor/legend match.
function maskTint(el: Element): string {
  return getComputedStyle(el).getPropertyValue("--mask-tint").trim();
}

// Paints the edit region onto a transparent canvas at the source's native
// resolution, overlaid on the image. The page reads the canvas through
// `maskRef` to build provider-specific masks.
export function MaskEditor({
  ref,
  source,
  maskRef,
  onChange,
  disabled: readOnly = false,
  overlay,
}: {
  ref?: Ref<MaskEditorHandle>;
  source: SourceImage;
  maskRef: RefObject<HTMLCanvasElement | null>;
  onChange: (hasMask: boolean) => void;
  disabled?: boolean;
  // Drawn over the mask inside the image frame (display only, not part of the
  // mask). Should not take pointer events, or it blocks painting.
  overlay?: ReactNode;
}) {
  const tr = useTranslate();
  const longEdge = Math.max(source.width, source.height);
  const [tool, setTool] = useState<Tool>("brush");
  const maxBrush = Math.max(8, Math.round(longEdge / 4));
  const [size, setSize] = useState(() => defaultBrush(longEdge));
  const [cursor, setCursor] = useState<{ x: number; y: number; d: number } | null>(null);
  const [rect, setRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [undoCount, setUndoCount] = useState(0);
  const [coverage, setCoverage] = useState(0);
  // Polygon in progress, in canvas pixels; `hover` previews the next edge.
  const [poly, setPoly] = useState<Vertex[]>([]);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const vertexId = useRef(0);
  const undo = useRef<Promise<Blob>[]>([]);
  const restoring = useRef(false);
  const [undoBusy, setUndoBusy] = useState(false);
  const disabled = readOnly || undoBusy;
  // The tint is read once per stroke, not on every pointer move.
  const stroke = useRef<{ start: Pt; last: Pt; tint: string } | null>(null);

  // New source → fresh canvas (keyed below), so drop history and re-size the
  // brush. Keyed on the source only: re-running for a new `onChange` identity
  // would wipe the undo stack on every parent render.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    undo.current = [];
    setUndoCount(0);
    setCoverage(0);
    setSize(defaultBrush(Math.max(source.width, source.height)));
    stroke.current = null;
    setRect(null);
    setCursor(null);
    setPoly([]);
    setHover(null);
    onChange(false);
  }, [source]);

  const selectTool = (next: Tool) => {
    // Re-picking the active tool must not throw away a polygon in progress.
    if (next === tool) return;
    setTool(next);
    setPoly([]);
    setHover(null);
  };

  const canvas = () => maskRef.current;

  const point = (e: PointerEvent<HTMLCanvasElement>): Pt => {
    const c = e.currentTarget;
    const r = c.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    return { x: (dx * c.width) / r.width, y: (dy * c.height) / r.height, dx, dy };
  };

  const pushUndo = () => {
    const c = canvas();
    if (!c) return;
    // toBlob copies the bitmap synchronously, so the snapshot is the
    // pre-stroke state even though encoding finishes later.
    const step = canvasToBlob(c, "image/png");
    // The original promise remains rejected for doUndo to handle.
    void step.catch(() => {});
    undo.current = [...undo.current.slice(-(MAX_UNDO - 1)), step];
    setUndoCount(undo.current.length);
  };

  const emit = () => {
    const c = canvas();
    if (!c) return;
    const cov = maskCoverage(c);
    setCoverage(cov);
    onChange(cov > 0);
  };

  const paint = (a: Pt, b: Pt, tint: string) => {
    const c = canvas();
    if (!c) return;
    const ctx = ctx2d(c);
    ctx.globalCompositeOperation = tool === "eraser" ? "destination-out" : "source-over";
    ctx.strokeStyle = tint;
    ctx.fillStyle = tint;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = size;
    if (a.x === b.x && a.y === b.y) {
      ctx.beginPath();
      ctx.arc(a.x, a.y, size / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over";
  };

  // Fills the polygon into the mask as one undo step.
  const closePoly = () => {
    const c = canvas();
    if (disabled || restoring.current || !c || poly.length < 3) return;
    pushUndo();
    const ctx = ctx2d(c);
    ctx.fillStyle = maskTint(c);
    ctx.beginPath();
    ctx.moveTo(poly[0].x, poly[0].y);
    for (const v of poly.slice(1)) ctx.lineTo(v.x, v.y);
    ctx.closePath();
    ctx.fill();
    setPoly([]);
    setHover(null);
    emit();
  };

  useImperativeHandle(ref, () => ({
    isRestoring: () => restoring.current,
    fillPolygons: (polygons, op) => {
      const c = canvas();
      const shapes = polygons.filter((p) => p.length >= 3);
      if (disabled || restoring.current || !c || !shapes.length) return false;
      pushUndo();
      const ctx = ctx2d(c);
      ctx.globalCompositeOperation = op === "subtract" ? "destination-out" : "source-over";
      ctx.fillStyle = maskTint(c);
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      // One path per polygon: with a single path, overlapping regions would
      // cancel out under the nonzero rule when their windings differ.
      for (const shape of shapes) {
        ctx.beginPath();
        ctx.moveTo(shape[0].x, shape[0].y);
        for (const v of shape.slice(1)) ctx.lineTo(v.x, v.y);
        ctx.closePath();
        ctx.fill();
        // Erasing only the fill leaves faint anti-aliased edge pixels, which
        // still count as mask; widen the cut by a pixel to remove them.
        if (op === "subtract") ctx.stroke();
      }
      ctx.globalCompositeOperation = "source-over";
      emit();
      return true;
    },
  }));

  const onDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (disabled || restoring.current || e.button !== 0 || !e.isPrimary) return;
    const p = point(e);
    if (tool === "poly") {
      const first = poly[0];
      const scale = e.currentTarget.width / e.currentTarget.getBoundingClientRect().width;
      if (poly.length >= 3 && Math.hypot(p.x - first.x, p.y - first.y) <= CLOSE_RADIUS * scale) {
        closePoly();
      } else {
        vertexId.current += 1;
        setPoly([...poly, { x: p.x, y: p.y, id: vertexId.current }]);
      }
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    stroke.current = { start: p, last: p, tint: maskTint(e.currentTarget) };
    // A rectangle only becomes an undo step once it has an area (see onUp).
    if (tool !== "rect") {
      pushUndo();
      paint(p, p, stroke.current.tint);
    }
  };

  const onMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (restoring.current) return;
    if (!e.isPrimary) return;
    const p = point(e);
    if (tool === "poly") {
      setHover(poly.length && !disabled ? { x: p.x, y: p.y } : null);
      return;
    }
    const scale = e.currentTarget.getBoundingClientRect().width / e.currentTarget.width;
    setCursor(tool === "rect" ? null : { x: p.dx, y: p.dy, d: size * scale });
    const s = stroke.current;
    if (!s) return;
    if (tool === "rect") {
      setRect({
        x: Math.min(s.start.dx, p.dx),
        y: Math.min(s.start.dy, p.dy),
        w: Math.abs(p.dx - s.start.dx),
        h: Math.abs(p.dy - s.start.dy),
      });
    } else {
      paint(s.last, p, s.tint);
      s.last = p;
    }
  };

  const onUp = (e: PointerEvent<HTMLCanvasElement>) => {
    if (restoring.current) return;
    if (!e.isPrimary) return;
    const s = stroke.current;
    if (!s) return;
    stroke.current = null;
    if (tool === "rect") {
      const p = point(e);
      const c = canvas();
      const w = Math.abs(p.x - s.start.x);
      const h = Math.abs(p.y - s.start.y);
      if (c && w >= 1 && h >= 1) {
        pushUndo();
        const ctx = ctx2d(c);
        ctx.fillStyle = s.tint;
        ctx.fillRect(Math.min(s.start.x, p.x), Math.min(s.start.y, p.y), w, h);
      }
      setRect(null);
    }
    emit();
  };

  const doUndo = async () => {
    const c = canvas();
    const last = undo.current.at(-1);
    if (disabled || restoring.current || stroke.current || !c || !last) return;
    restoring.current = true;
    setUndoBusy(true);
    try {
      const bmp = await createImageBitmap(await last);
      try {
        if (canvas() !== c || undo.current.at(-1) !== last) return;
        const ctx = ctx2d(c);
        ctx.save();
        try {
          ctx.globalCompositeOperation = "copy";
          ctx.drawImage(bmp, 0, 0);
        } finally {
          ctx.restore();
        }
        undo.current.pop();
        setUndoCount(undo.current.length);
        emit();
      } finally {
        bmp.close();
      }
    } catch (err) {
      console.error("mask undo failed", err);
    } finally {
      restoring.current = false;
      setUndoBusy(false);
    }
  };

  const clear = () => {
    if (disabled || restoring.current) return;
    const c = canvas();
    if (!c) return;
    pushUndo();
    ctx2d(c).clearRect(0, 0, c.width, c.height);
    emit();
  };

  const invert = () => {
    if (disabled || restoring.current) return;
    const c = canvas();
    if (!c) return;
    pushUndo();
    const copy = makeCanvas(c.width, c.height);
    ctx2d(copy).drawImage(c, 0, 0);
    const ctx = ctx2d(c);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = maskTint(c);
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.globalCompositeOperation = "destination-out";
    ctx.drawImage(copy, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    emit();
  };

  // Keyboard: B/E/R tools, [ ] brush size, Ctrl/Cmd+Z undo. No deps array on
  // purpose — re-subscribing each render keeps the handler's state fresh.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      // Text entry keeps its keys; sliders/toggles don't (after dragging the
      // brush-size slider, focus stays on it).
      const typing = t?.closest(
        'textarea, select, [contenteditable], input:not([type="range"]):not([type="checkbox"])',
      );
      if (disabled || restoring.current || typing || document.querySelector('[aria-modal="true"]'))
        return;
      if (tool === "poly" && poly.length > 0 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.code === "Enter" || e.code === "NumpadEnter" || e.code === "Escape") {
          e.preventDefault();
          if (e.code === "Escape") {
            setPoly([]);
            setHover(null);
          } else closePoly();
          return;
        }
        if (e.code === "Backspace") {
          e.preventDefault();
          setPoly(poly.slice(0, -1));
          return;
        }
      }
      // e.code, not e.key: with the Korean IME on, B/E/R arrive as ㅠ/ㄷ/ㄱ.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyZ") {
        e.preventDefault();
        void doUndo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === "KeyB") selectTool("brush");
      else if (e.code === "KeyE") selectTool("eraser");
      else if (e.code === "KeyR") selectTool("rect");
      else if (e.code === "KeyP") selectTool("poly");
      else if (e.code === "BracketLeft") setSize((s) => Math.max(4, Math.round(s * 0.85)));
      else if (e.code === "BracketRight") setSize((s) => Math.min(maxBrush, Math.round(s * 1.18)));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const tools: { id: Tool; label: string; icon: keyof typeof Icons; key: string }[] = [
    { id: "brush", label: tr("브러시"), icon: "Brush", key: "B" },
    { id: "eraser", label: tr("지우개"), icon: "Eraser", key: "E" },
    { id: "rect", label: tr("사각형"), icon: "Rect", key: "R" },
    { id: "poly", label: tr("다각형"), icon: "Polygon", key: "P" },
  ];
  const dot = Math.max(3, Math.round(longEdge * 0.005));

  return (
    <div
      className="mask-editor"
      style={{ "--ratio": source.width / source.height } as CSSProperties}
    >
      <div className="mask-toolbar" role="toolbar" aria-label={tr("마스크 도구")}>
        <div className="tool-group">
          {tools.map((t) => {
            const I = Icons[t.icon];
            return (
              <button
                key={t.id}
                type="button"
                className={`tool-btn ${tool === t.id ? "active" : ""}`}
                aria-pressed={tool === t.id}
                data-tip={`${tr(t.label)} (${t.key})`}
                disabled={disabled}
                onClick={() => selectTool(t.id)}
              >
                <I size={15} /> {tr(t.label)}
                <span className="kbd">{t.key}</span>
              </button>
            );
          })}
        </div>
        {tool === "poly" && (
          <InfoTip
            label={tr("다각형 사용법")}
            text={tr(
              "클릭해 꼭짓점을 찍고 첫 점을 다시 누르거나 Enter로 닫으면 영역이 칠해집니다. Backspace 마지막 점 지우기 · Esc 취소",
            )}
          />
        )}
        <span className="tool-sep" />
        <RangeField
          className="inline mask-size"
          label={tr("크기")}
          value={size}
          min={4}
          max={maxBrush}
          onChange={setSize}
          format={(v) => `${v}px`}
          disabled={disabled || tool === "rect" || tool === "poly"}
        />
        <span className="tool-sep" />
        <button
          type="button"
          className="btn-icon btn-sm"
          aria-label={tr("실행 취소 (Ctrl+Z)")}
          data-tip={tr("실행 취소 · Ctrl+Z")}
          disabled={disabled || undoCount === 0}
          onClick={() => void doUndo()}
        >
          <Icons.Undo size={16} />
        </button>
        <button
          type="button"
          className="btn-icon btn-sm"
          aria-label={tr("마스크 반전")}
          data-tip={tr("마스크 반전")}
          disabled={disabled}
          onClick={invert}
        >
          <Icons.Compare size={16} />
        </button>
        <button
          type="button"
          className="btn-icon btn-sm"
          aria-label={tr("마스크 모두 지우기")}
          data-tip={tr("모두 지우기")}
          disabled={disabled || coverage === 0}
          onClick={clear}
        >
          <Icons.Trash size={16} />
        </button>
        <span className="mask-coverage" aria-live="polite">
          <span className="mask-swatch" aria-hidden="true" />
          {coverage > 0 ? (
            <>
              {tr("편집 영역")}{" "}
              <b className="mono">{(coverage * 100).toFixed(coverage < 0.1 ? 1 : 0)}%</b>
            </>
          ) : (
            tr("바꿀 영역을 칠하세요")
          )}
        </span>
      </div>

      {tool === "rect" && (
        <form
          className="mask-rect-form"
          onSubmit={(e) => {
            e.preventDefault();
            const c = canvas();
            if (disabled || restoring.current || !c) return;
            const data = new FormData(e.currentTarget);
            const x = Number(data.get("x"));
            const y = Number(data.get("y"));
            const w = Number(data.get("w"));
            const h = Number(data.get("h"));
            const left = Math.floor((c.width * x) / 100);
            const top = Math.floor((c.height * y) / 100);
            const right = Math.ceil((c.width * Math.min(100, x + w)) / 100);
            const bottom = Math.ceil((c.height * Math.min(100, y + h)) / 100);
            pushUndo();
            const ctx = ctx2d(c);
            ctx.fillStyle = maskTint(c);
            ctx.fillRect(left, top, right - left, bottom - top);
            emit();
          }}
        >
          <fieldset className="field" disabled={disabled}>
            <legend>
              {tr("사각형 영역 직접 입력")}{" "}
              <InfoTip
                label={tr("사각형 입력")}
                text={tr(
                  "원본 크기에 대한 비율(%)을 입력하세요. 이미지 경계를 넘는 부분은 잘립니다.",
                )}
              />
            </legend>
            <div className="settings-inline">
              {RECT_FIELDS.map(({ key, label, initial }) => (
                <label key={key} className="inline-field">
                  {label} (%)
                  <input
                    className="input"
                    type="number"
                    name={key}
                    required
                    defaultValue={initial}
                    min={key === "x" || key === "y" ? 0 : 1}
                    max={key === "x" || key === "y" ? 99 : 100}
                    step={1}
                  />
                </label>
              ))}
              <button type="submit" className="btn-secondary btn-sm">
                {tr("사각형 적용")}
              </button>
            </div>
          </fieldset>
        </form>
      )}
      <div className="mask-stage">
        <div className="mask-frame">
          {/* biome-ignore lint/performance/noImgElement: blob: object URLs can't go through next/image */}
          <img src={source.url} alt={tr("편집할 이미지")} draggable={false} />
          <canvas
            key={source.url}
            ref={maskRef}
            width={source.width}
            height={source.height}
            className={`mask-canvas ${tool === "rect" || tool === "poly" ? "precise" : ""}`}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={(e) => {
              if (!e.isPrimary) return;
              stroke.current = null;
              setCursor(null);
              setRect(null);
              emit();
            }}
            onPointerLeave={() => {
              setCursor(null);
              setHover(null);
            }}
            // A double-click on the first vertex closes the shape on its first
            // press; the second press then starts a stray one-point polygon.
            onDoubleClick={() => {
              if (poly.length >= 3) closePoly();
              else if (!disabled) {
                setPoly([]);
                setHover(null);
              }
            }}
          />
          {overlay}
          {poly.length > 0 && (
            <svg
              className="mask-poly"
              viewBox={`0 0 ${source.width} ${source.height}`}
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <polygon
                points={[...poly, ...(hover ? [hover] : [])].map((v) => `${v.x},${v.y}`).join(" ")}
              />
              {poly.map((v, i) => (
                <circle
                  key={v.id}
                  cx={v.x}
                  cy={v.y}
                  r={i === 0 && poly.length >= 3 ? dot * 1.6 : dot}
                  className={i === 0 ? "first" : undefined}
                />
              ))}
            </svg>
          )}
          {cursor && (
            <span
              className="mask-cursor"
              style={{ left: cursor.x, top: cursor.y, width: cursor.d, height: cursor.d }}
            />
          )}
          {rect && (
            <span
              className="mask-rect-preview"
              style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
