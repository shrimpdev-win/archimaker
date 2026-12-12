"use client";

import { useRouter } from "next/navigation";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { navItem } from "@/components/shell/nav";

// Tools that accept an image handed over from the gallery or another tool.
const SEND_HREFS = [
  "/generate",
  "/control",
  "/transform",
  "/inpaint",
  "/entourage",
  "/layers",
  "/describe",
] as const;

export const SEND_TARGETS = SEND_HREFS.flatMap((href) => {
  const it = navItem(href);
  return it ? [{ href, label: it.label, icon: it.icon, desc: it.desc }] : [];
});

// "Send to tool" menu. Tools pick up the image via ?from=<historyId>.
// Keyboard: ↓/Enter/Space opens on the first item, ↑/↓/Home/End move,
// Esc closes back to the trigger, Tab closes.
export function SendToMenu({
  historyId,
  exclude,
  direction = "up",
  className = "glass-btn",
}: {
  historyId: string;
  exclude?: string;
  direction?: "up" | "down";
  className?: string;
}) {
  const tr = useTranslate();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const targets = SEND_TARGETS.filter((t) => t.href !== exclude);

  const items = () =>
    Array.from(menuRef.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? []);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    // Capture phase so a lightbox underneath doesn't also close on Esc.
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    // A menu above the lightbox owns navigation until it closes.
    if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End") e.stopPropagation();
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => {
      e.preventDefault();
      list[(i + list.length) % list.length]?.focus();
    };
    if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(list.length - 1);
    else if (e.key === "Tab") close(false);
  };

  return (
    <div className="menu-wrap" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className={className}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <Icons.ArrowRight size={14} /> {tr("보내기")}
      </button>
      {open && (
        <div
          ref={menuRef}
          className={`menu ${direction === "down" ? "down" : ""}`}
          role="menu"
          aria-label={tr("이 이미지로 계속하기")}
          onKeyDown={onMenuKey}
        >
          <div className="menu-label" aria-hidden="true">
            {tr("이 이미지로 계속하기")}
          </div>
          {targets.map((t) => {
            const I = Icons[t.icon];
            return (
              <button
                key={t.href}
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => router.push(`${t.href}?from=${encodeURIComponent(historyId)}`)}
              >
                <I size={16} /> {tr(t.label)}
                {t.href === "/generate" ? ` ${tr("· 스타일 참조로")}` : ""}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
