"use client";

import Link from "next/link";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";

type Kind = "success" | "error" | "info";
// `bump` counts repeats of the same message; each repeat restarts the timer.
type ToastAction = { label: string; href: string };
type ToastItem = { action?: ToastAction; id: number; kind: Kind; message: string; bump: number };
type ToastApi = Record<Kind, (message: string) => void>;

const Ctx = createContext<ToastApi | null>(null);

const DURATION: Record<Kind, number> = { success: 3000, info: 3500, error: 7000 };
const ICON = { success: Icons.CheckCircle, error: Icons.Warning, info: Icons.Info } as const;
let seq = 0;
type Receiver = (kind: Kind, message: string, action?: ToastAction) => void;
const receivers = new Set<Receiver>();

export function emitToast(kind: Kind, message: string, action?: ToastAction) {
  for (const receive of receivers) receive(kind, message, action);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const tr = useTranslate();
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = (id: number) => setItems((prev) => prev.filter((t) => t.id !== id));

  const receive = useCallback<Receiver>((kind, message, action) => {
    const matches = (t: ToastItem) =>
      t.kind === kind && t.message === message && t.action?.href === action?.href;
    const id = ++seq;
    // Repeated failures (e.g. clicking run again) shouldn't stack identical
    // cards — but the existing card must stay up long enough to be read again.
    setItems((prev) =>
      prev.some(matches)
        ? prev.map((t) => (matches(t) ? { ...t, bump: t.bump + 1 } : t))
        : [...prev.slice(-3), { id, kind, message, action, bump: 0 }],
    );
  }, []);
  useEffect(() => {
    receivers.add(receive);
    return () => {
      receivers.delete(receive);
    };
  }, [receive]);
  const push = (kind: Kind) => (message: string) => receive(kind, message);
  const api: ToastApi = { success: push("success"), error: push("error"), info: push("info") };

  return (
    <Ctx.Provider value={api}>
      {children}
      {/* One persistent live region: cards inserted into it are announced
          reliably, which a role on each new card alone does not guarantee. */}
      <section className="toasts" aria-live="polite" aria-label={tr("알림")}>
        {items.map((t) => (
          <ToastCard key={t.id} item={t} onDismiss={dismiss} />
        ))}
      </section>
    </Ctx.Provider>
  );
}

// The countdown pauses while the pointer is over the card or it has focus,
// so long error messages can actually be read.
function ToastCard({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  const tr = useTranslate();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const remaining = useRef(DURATION[item.kind]);
  const seenBump = useRef(item.bump);
  const I = ICON[item.kind];

  // biome-ignore lint/correctness/useExhaustiveDependencies: the timer only restarts on pause/resume or a repeat
  useEffect(() => {
    if (seenBump.current !== item.bump) {
      seenBump.current = item.bump;
      remaining.current = DURATION[item.kind];
    }
    if (paused) return;
    const started = Date.now();
    const timer = setTimeout(() => onDismiss(item.id), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (Date.now() - started));
    };
  }, [paused, item.bump]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover/focus only pause the timer; the close button is the control
    <div
      className={`toast ${item.kind} ${paused ? "paused" : ""}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
      }}
    >
      <I className="toast-icon" />
      <div className="toast-message">
        {tr(item.message)}
        {item.action && (
          <Link className="toast-action" href={item.action.href} onClick={() => onDismiss(item.id)}>
            {tr(item.action.label)}
          </Link>
        )}
      </div>
      <button
        type="button"
        className="toast-close"
        aria-label={tr("알림 닫기")}
        onClick={() => onDismiss(item.id)}
      >
        <Icons.X size={14} />
      </button>
      <span className="toast-timer" style={{ animationDuration: `${DURATION[item.kind]}ms` }} />
    </div>
  );
}

export function useToast(): ToastApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useToast must be used inside ToastProvider");
  return v;
}
