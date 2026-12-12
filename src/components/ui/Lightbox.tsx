"use client";

import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";

export type LightboxNav = {
  index: number;
  total: number;
  nextPending?: boolean;
  onPrev: () => void;
  onNext: () => void;
};

// Full-screen viewer. Esc closes, ←/→ step through `nav`, clicking the image
// toggles between fit-to-screen and actual pixels.
export function Lightbox({
  src,
  loadError,
  onRetry,
  title,
  meta,
  actions,
  details,
  nav,
  onClose,
}: {
  src: string | undefined;
  loadError?: string;
  onRetry?: () => void;
  title: string;
  meta?: string;
  actions?: ReactNode;
  details?: { label: string; value: string }[];
  nav?: LightboxNav;
  onClose: () => void;
}) {
  const tr = useTranslate();
  // Actual-pixel mode belongs to one image; stepping to another opens fitted.
  const [actualFor, setActualFor] = useState<string | null>(null);
  const actual = actualFor === src;
  const toggleActual = () => {
    if (src) setActualFor(actual ? null : src);
  };
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  // Move focus into the viewer and give it back to the opener on close.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => opener?.focus?.();
  }, []);

  useEffect(() => {
    if (!src && document.activeElement === document.body) closeRef.current?.focus();
  }, [src]);

  // Keep Tab inside the dialog.
  const trapTab = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const items = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), [href], [tabindex]:not([tabindex="-1"])',
      ) ?? [],
    ).filter((el) => el.offsetParent !== null);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  // Callers pass fresh `nav`/`onClose` objects each render; read them through
  // a ref so the window listener is attached once.
  const latest = useRef({ onClose, nav });
  useEffect(() => {
    latest.current = { onClose, nav };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Already handled by something on top (command palette, menus, dialogs).
      if (e.defaultPrevented) return;
      const { onClose: close, nav: n } = latest.current;
      if (e.key === "Escape") close();
      else if (n && e.key === "ArrowLeft" && n.index > 0) n.onPrev();
      else if (n && e.key === "ArrowRight" && n.index < n.total - 1 && !n.nextPending) n.onNext();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div
      ref={dialogRef}
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onKeyDown={trapTab}
    >
      <div className="lightbox-bar">
        <div className="lightbox-heading">
          <div className="lightbox-title">{title}</div>
          {meta && <div className="lightbox-meta">{meta}</div>}
        </div>
        {nav && nav.total > 1 && (
          <span className="lightbox-counter">
            {nav.index + 1} / {nav.total}
          </span>
        )}
        <div className="lightbox-actions">
          {actions}
          <span className="lightbox-sep" aria-hidden="true" />
          <button
            type="button"
            className="glass-btn"
            disabled={!src}
            aria-pressed={actual}
            onClick={toggleActual}
          >
            {actual ? <Icons.Shrink size={14} /> : <Icons.Expand size={14} />}
            {actual ? tr("화면 맞춤") : tr("원본 크기")}
          </button>
          <button
            ref={closeRef}
            type="button"
            className="glass-btn"
            onClick={onClose}
            aria-label={tr("닫기 (Esc)")}
          >
            <Icons.X size={15} /> {tr("닫기")}
          </button>
        </div>
      </div>
      <div className="lightbox-body">
        <div className="lightbox-main">
          {/* biome-ignore lint/a11y/noStaticElementInteractions: clicking the dimmed area closes; Esc does the same from the keyboard */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: Esc closes the viewer */}
          <div
            className={`lightbox-stage ${actual ? "actual" : ""}`}
            onClick={(e) => {
              if (e.target === e.currentTarget) onClose();
            }}
          >
            {src ? (
              <button
                type="button"
                className="lightbox-img"
                aria-label={actual ? tr("화면에 맞추기") : tr("원본 크기로 보기")}
                onClick={toggleActual}
              >
                {/* biome-ignore lint/performance/noImgElement: blob: object URLs can't go through next/image */}
                <img src={src} alt={title} />
              </button>
            ) : loadError ? (
              <div>
                <p role="alert">{loadError}</p>
                {onRetry && (
                  <button type="button" className="glass-btn" onClick={onRetry}>
                    {tr("다시 불러오기")}
                  </button>
                )}
              </div>
            ) : (
              <output>{tr("이미지를 불러오는 중…")}</output>
            )}
          </div>
          {nav && nav.total > 1 && (
            <>
              <button
                type="button"
                className="lightbox-nav prev"
                aria-label={tr("이전 이미지")}
                disabled={nav.index === 0}
                onClick={nav.onPrev}
              >
                <Icons.ChevronLeft size={20} />
              </button>
              <button
                type="button"
                className="lightbox-nav next"
                aria-label={tr("다음 이미지")}
                disabled={nav.index >= nav.total - 1 || nav.nextPending}
                onClick={nav.onNext}
              >
                <Icons.Chevron size={20} />
              </button>
            </>
          )}
        </div>
        {details && details.length > 0 && (
          <aside className="lightbox-side" aria-label={tr("이미지 정보")}>
            {details.map((d) => (
              <div key={d.label}>
                <div className="k">{tr(d.label)}</div>
                <pre>{d.value}</pre>
              </div>
            ))}
          </aside>
        )}
      </div>
    </div>
  );
}
