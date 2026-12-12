"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

type Placement = "bottom" | "top" | "left" | "right";
type Tip = { text: string; rect: DOMRect; placement: Placement };

const ID = "app-tooltip";
const GAP = 8;
const EDGE = 8;
const DELAY = 380;
const MAX_CHARS = 220;

// One tooltip for the whole app. Any element with `data-tip="…"` gets it on
// hover or keyboard focus; `data-tip-pos` picks the preferred side. The bubble
// is fixed-positioned outside every scroll container, flips when there is no
// room and is clamped to the window, so it is never clipped by the inspector
// or the canvas. While shown it is linked via aria-describedby.
export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const bubble = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let target: HTMLElement | null = null;
    let pinned = false;
    let prevDescribedBy: string | null = null;

    const detach = () => {
      if (!target) return;
      if (prevDescribedBy) target.setAttribute("aria-describedby", prevDescribedBy);
      else target.removeAttribute("aria-describedby");
      target = null;
    };
    const hide = () => {
      pinned = false;
      clearTimeout(timer);
      detach();
      setTip(null);
      setPos(null);
    };
    const show = (el: HTMLElement, delay: number) => {
      if (el === target) return;
      hide();
      const raw = el.dataset.tip;
      if (!raw) return;
      const text = raw.length > MAX_CHARS ? `${raw.slice(0, MAX_CHARS).trimEnd()}…` : raw;
      target = el;
      prevDescribedBy = el.getAttribute("aria-describedby");
      timer = setTimeout(() => {
        if (target !== el || !el.isConnected) return;
        el.setAttribute("aria-describedby", [prevDescribedBy, ID].filter(Boolean).join(" "));
        const pref = el.dataset.tipPos;
        setTip({
          text,
          rect: el.getBoundingClientRect(),
          placement: pref === "top" || pref === "left" || pref === "right" ? pref : "bottom",
        });
      }, delay);
    };

    const tipTarget = (node: EventTarget | null) =>
      node instanceof Element ? node.closest<HTMLElement>("[data-tip]") : null;

    const onOver = (e: PointerEvent) => {
      if (e.pointerType === "touch" || pinned) return;
      const el = tipTarget(e.target);
      if (el) show(el, DELAY);
      else if (target) hide();
    };
    // Leaving the window fast skips the final pointerover; relatedTarget is
    // null exactly when the pointer went outside the page.
    const onOut = (e: PointerEvent) => {
      if (!e.relatedTarget && target && !pinned) hide();
    };
    const onFocusIn = (e: FocusEvent) => {
      // The focused element itself decides keyboard vs. mouse focus; the tip
      // may sit on a wrapper around it.
      const el = tipTarget(e.target);
      if (el && e.target instanceof Element && e.target.matches(":focus-visible")) show(el, 120);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && target) hide();
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!pinned || tipTarget(e.target) !== target) hide();
    };
    const onClick = (e: MouseEvent) => {
      const el = tipTarget(e.target);
      if (!el?.hasAttribute("data-tip-toggle")) return;
      const close = pinned && target === el;
      hide();
      if (!close) {
        show(el, 0);
        pinned = true;
      }
    };

    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerout", onOut);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", hide);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("click", onClick);
    document.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", hide);
    return () => {
      hide();
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerout", onOut);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("click", onClick);
      document.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", hide);
    };
  }, []);

  // Measure the rendered bubble, then place it: preferred side, flip if it
  // would leave the window, clamp along the other axis.
  useLayoutEffect(() => {
    const el = bubble.current;
    if (!tip || !el) return;
    const { width: w, height: h } = el.getBoundingClientRect();
    const r = tip.rect;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let side = tip.placement;
    if (side === "bottom" && r.bottom + GAP + h > vh - EDGE) side = "top";
    else if (side === "top" && r.top - GAP - h < EDGE) side = "bottom";
    else if (side === "right" && r.right + GAP + w > vw - EDGE) side = "left";
    else if (side === "left" && r.left - GAP - w < EDGE) side = "right";

    let left: number;
    let top: number;
    if (side === "bottom" || side === "top") {
      left = r.left + r.width / 2 - w / 2;
      top = side === "bottom" ? r.bottom + GAP : r.top - GAP - h;
    } else {
      left = side === "right" ? r.right + GAP : r.left - GAP - w;
      top = r.top + r.height / 2 - h / 2;
    }
    left = Math.min(Math.max(EDGE, left), vw - EDGE - w);
    top = Math.min(Math.max(EDGE, top), vh - EDGE - h);
    setPos({ left, top });
  }, [tip]);

  if (!tip) return null;
  return (
    <div
      ref={bubble}
      id={ID}
      role="tooltip"
      className={`tooltip ${pos ? "shown" : ""}`}
      style={pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0 }}
    >
      {tip.text}
    </div>
  );
}
