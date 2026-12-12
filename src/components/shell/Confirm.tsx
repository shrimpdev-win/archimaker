"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { type IconName, Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";

type ConfirmOptions = {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "default";
  icon?: IconName;
};
type Pending = ConfirmOptions & { resolve: (ok: boolean) => void };

const Ctx = createContext<((o: ConfirmOptions) => Promise<boolean>) | null>(null);

// In-app replacement for window.confirm (which WebView2 renders as an
// unstyled "tauri.localhost says…" box). `await confirm({...})` resolves to
// true only when the user explicitly confirms.
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);

  const confirm = (o: ConfirmOptions) =>
    new Promise<boolean>((resolve) => setPending({ ...o, resolve }));

  const settle = (ok: boolean) => {
    pending?.resolve(ok);
    setPending(null);
  };

  return (
    <Ctx.Provider value={confirm}>
      {children}
      {pending && <ConfirmDialog {...pending} onSettle={settle} />}
    </Ctx.Provider>
  );
}

function ConfirmDialog({
  title,
  message,
  confirmLabel: confirmLabelProp,
  cancelLabel: cancelLabelProp,
  tone = "default",
  icon,
  onSettle,
}: ConfirmOptions & { onSettle: (ok: boolean) => void }) {
  const tr = useTranslate();
  const cancelLabel = cancelLabelProp ?? tr("취소");
  const confirmLabel = confirmLabelProp ?? tr("확인");
  const titleId = useId();
  const descId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);
  const I = Icons[icon ?? (tone === "danger" ? "Trash" : "Info")];
  const settleRef = useRef(onSettle);
  useEffect(() => {
    settleRef.current = onSettle;
  });

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    // Destructive dialogs start on the safe choice.
    (tone === "danger" ? cancelRef : okRef).current?.focus();
    // Capture phase so viewers underneath (lightbox ←/→/Esc) don't react.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        settleRef.current(false);
      } else if (e.key === "Tab") {
        e.preventDefault();
        const next = document.activeElement === cancelRef.current ? okRef : cancelRef;
        next.current?.focus();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      prev?.focus?.();
    };
  }, [tone]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: backdrop click cancels; Escape does the same from the keyboard
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onSettle(false);
      }}
    >
      <div
        className={`dialog ${tone}`}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={message ? descId : undefined}
      >
        <div className="dialog-body">
          <span className="dialog-icon" aria-hidden="true">
            <I size={20} />
          </span>
          <div>
            <h2 id={titleId} className="dialog-title">
              {title}
            </h2>
            {message && (
              <p id={descId} className="dialog-message">
                {message}
              </p>
            )}
          </div>
        </div>
        <div className="dialog-actions">
          <button
            ref={cancelRef}
            type="button"
            className="btn-secondary"
            onClick={() => onSettle(false)}
          >
            {cancelLabel}
          </button>
          <button
            ref={okRef}
            type="button"
            className={tone === "danger" ? "btn-primary danger" : "btn-primary"}
            onClick={() => onSettle(true)}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function useConfirm() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useConfirm must be used inside ConfirmProvider");
  return v;
}
