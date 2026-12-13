"use client";

import {
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type IconName, Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { InfoTip } from "@/components/ui/controls";
import { useImageDrop } from "@/components/ui/ImageDropzone";

// Studio layout: a docked, resizable inspector (settings + run bar) on the
// left and a canvas that fills the rest of the window on the right.
export function Workspace({ children }: { children: ReactNode }) {
  return <div className="workspace">{children}</div>;
}

// ---------- Inspector width / collapsed state ----------
// One preference for every tool, so all screens share the same structure.
// Read from localStorage only once subscribed (after mount): the static
// export's first render always uses the default and hydration never differs.
const PANEL_KEY = "archimaker:inspector";
export const INSPECTOR_MIN = 280;
export const INSPECTOR_MAX = 440;
export const INSPECTOR_DEFAULT = 320;
type PanelPref = { w: number; c: boolean };
const DEFAULT_PREF: PanelPref = { w: INSPECTOR_DEFAULT, c: false };
const panelListeners = new Set<() => void>();
let panelPref: PanelPref | null = null;

const clampWidth = (w: number) => Math.round(Math.min(INSPECTOR_MAX, Math.max(INSPECTOR_MIN, w)));

function readPanelPref(): PanelPref {
  try {
    const raw = localStorage.getItem(PANEL_KEY);
    if (!raw) return DEFAULT_PREF;
    const v = JSON.parse(raw) as Partial<PanelPref>;
    return {
      w: typeof v.w === "number" && Number.isFinite(v.w) ? clampWidth(v.w) : INSPECTOR_DEFAULT,
      c: v.c === true,
    };
  } catch (err) {
    // Unreadable or corrupt entry: fall back to the default layout.
    console.warn("설정 패널 크기를 읽지 못해 기본값을 씁니다.", err);
    return DEFAULT_PREF;
  }
}

function setPanelPref(next: PanelPref, persist = true) {
  const prev = panelPref ?? DEFAULT_PREF;
  if (prev.w === next.w && prev.c === next.c) return;
  panelPref = next;
  if (persist) persistPanelPref(next);
  for (const l of panelListeners) l();
}

function persistPanelPref(next: PanelPref) {
  try {
    localStorage.setItem(PANEL_KEY, JSON.stringify(next));
  } catch (err) {
    // Still applied for this session.
    console.warn("설정 패널 크기를 저장하지 못했습니다.", err);
  }
}

function subscribePanel(cb: () => void) {
  panelListeners.add(cb);
  if (!panelPref) {
    panelPref = readPanelPref();
    // Deliver the stored value to the components mounted with the default.
    queueMicrotask(() => {
      for (const l of panelListeners) l();
    });
  }
  return () => panelListeners.delete(cb);
}

const panelSnapshot = () => panelPref ?? DEFAULT_PREF;
const panelServerSnapshot = () => DEFAULT_PREF;

function usePanelPref() {
  return useSyncExternalStore(subscribePanel, panelSnapshot, panelServerSnapshot);
}

// Drag handle on the inspector's right edge (WAI-ARIA window splitter):
// drag or arrow keys resize, Enter collapses, double-click resets the width.
function Resizer({ pref }: { pref: PanelPref }) {
  const tr = useTranslate();
  const drag = useRef<{ x: number; w: number; pointer: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(
    () => () => {
      document.body.classList.remove("is-resizing");
    },
    [],
  );

  const end = () => {
    drag.current = null;
    setDragging(false);
    document.body.classList.remove("is-resizing");
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || drag.current) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, w: pref.w, pointer: e.pointerId };
    setDragging(true);
    document.body.classList.add("is-resizing");
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    setPanelPref({ w: clampWidth(d.w + e.clientX - d.x), c: false }, false);
  };

  const cancelDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer !== e.pointerId) return;
    setPanelPref({ w: drag.current.w, c: false }, false);
    end();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (drag.current) return;
    const step = e.shiftKey ? 48 : 16;
    let w: number | null = null;
    if (e.code === "ArrowLeft") w = pref.w - step;
    else if (e.code === "ArrowRight") w = pref.w + step;
    else if (e.code === "Home") w = INSPECTOR_MIN;
    else if (e.code === "End") w = INSPECTOR_MAX;
    else if (e.code === "Enter" || e.code === "NumpadEnter") {
      e.preventDefault();
      setPanelPref({ ...pref, c: true });
      return;
    }
    if (w === null) return;
    e.preventDefault();
    setPanelPref({ w: clampWidth(w), c: false });
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable splitter is role="separator" on a div (WAI-ARIA window splitter); <hr> cannot take pointer handlers.
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={tr("설정 패널 너비 (끌거나 ←→ 키로 조절)")}
      aria-valuemin={INSPECTOR_MIN}
      aria-valuemax={INSPECTOR_MAX}
      aria-valuenow={pref.w}
      tabIndex={0}
      className={`inspector-resizer ${dragging ? "dragging" : ""}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => {
        if (drag.current?.pointer !== e.pointerId) return;
        persistPanelPref(panelSnapshot());
        end();
      }}
      onPointerCancel={cancelDrag}
      onLostPointerCapture={cancelDrag}
      onDoubleClick={() => setPanelPref({ w: INSPECTOR_DEFAULT, c: false })}
      onKeyDown={onKeyDown}
    />
  );
}

// The tool's settings column. A slim top row names the tool (the panel's
// anchor; screen readers get it as the page h1) next to ⓘ help and the
// collapse button. `icon` and `eyebrow` are accepted for compatibility but
// no longer drawn.
export function Inspector({
  title,
  help,
  children,
  footer,
}: {
  icon?: IconName;
  eyebrow?: string;
  title: string;
  help?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const tr = useTranslate();
  const pref = usePanelPref();
  const collapsed = pref.c;
  return (
    <aside
      className={`inspector ${collapsed ? "collapsed" : ""}`}
      aria-label={tr("{0} 설정", title)}
      style={{ "--inspector-w": `${pref.w}px` } as CSSProperties}
    >
      {collapsed ? (
        <div className="inspector-strip">
          <h1 className="sr-only">{title}</h1>
          <button
            type="button"
            className="btn-icon btn-sm"
            aria-label={tr("설정 패널 펼치기")}
            aria-expanded={false}
            data-tip={tr("설정 패널 펼치기")}
            data-tip-pos="right"
            onClick={() => setPanelPref({ ...pref, c: false })}
          >
            <Icons.Sidebar size={17} />
          </button>
        </div>
      ) : (
        <div className="inspector-bar">
          <h1 className="inspector-title">{title}</h1>
          {help && <InfoTip text={help} label={tr("도움말")} />}
          <button
            type="button"
            className="btn-icon btn-xs inspector-collapse"
            aria-label={tr("설정 패널 접기")}
            aria-expanded
            data-tip={tr("설정 패널 접기")}
            onClick={() => setPanelPref({ ...pref, c: true })}
          >
            <Icons.Sidebar size={16} />
          </button>
        </div>
      )}
      {/* Stays mounted while collapsed so tool state and the run bar's
          Ctrl+Enter shortcut keep working. */}
      <div className="inspector-content">
        <div className="inspector-body">{children}</div>
        {footer}
      </div>
      {!collapsed && <Resizer pref={pref} />}
    </aside>
  );
}

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");

// The canvas column. With `onFileDrop`, dropping an image anywhere on it
// replaces the tool's source (only pass it once a source exists — the empty
// state's own dropzone handles the first image).
export function Canvas({
  children,
  label,
  onFileDrop,
  dropLabel: dropLabelProp,
}: {
  children: ReactNode;
  label: string;
  onFileDrop?: (file: File) => void;
  dropLabel?: string;
}) {
  const tr = useTranslate();
  const dropLabel = dropLabelProp ?? tr("놓으면 원본 이미지를 교체합니다");
  const [over, setOver] = useState(false);
  const selectImage = useImageDrop();
  // dragenter/leave fire for every child; count them to know when we left.
  const depth = useRef(0);
  const drop = onFileDrop
    ? {
        onDragEnter: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          depth.current += 1;
          setOver(true);
        },
        onDragLeave: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          depth.current = Math.max(0, depth.current - 1);
          if (depth.current === 0) setOver(false);
        },
        onDragOver: (e: DragEvent) => {
          if (hasFiles(e)) e.preventDefault();
        },
        onDrop: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          depth.current = 0;
          setOver(false);
          selectImage(e.dataTransfer.files, onFileDrop);
        },
      }
    : {};
  return (
    <div className="canvas-wrap" {...drop}>
      <section className="canvas" aria-label={label}>
        {children}
      </section>
      {over && (
        <div className="canvas-drop" aria-hidden="true">
          <span className="canvas-drop-card">
            <Icons.Upload size={22} />
            {dropLabel}
          </span>
        </div>
      )}
    </div>
  );
}

// Card on the canvas. `fill` marks the tool's main surface (source image,
// 3D viewport, mask editor…): it takes the height the other frames leave.
export function Frame({
  title,
  icon,
  meta,
  actions,
  children,
  flush = false,
  fill = false,
  busy = false,
  className = "",
}: {
  title?: ReactNode;
  icon?: IconName;
  meta?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  flush?: boolean;
  fill?: boolean;
  busy?: boolean;
  className?: string;
}) {
  const I = icon ? Icons[icon] : null;
  return (
    <div className={`frame ${fill ? "fill" : ""} ${className}`}>
      {busy && <div className="progress" aria-hidden="true" />}
      {(title || actions) && (
        <div className="frame-head">
          {title && (
            <div className="frame-title">
              {I && <I size={15} />}
              {title}
            </div>
          )}
          {meta && <div className="frame-meta">{meta}</div>}
          {actions && <div className="frame-actions">{actions}</div>}
        </div>
      )}
      <div className={`frame-body ${flush ? "flush" : ""}`}>{children}</div>
    </div>
  );
}
