"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icons } from "@/components/Icon";
import { ActiveJobsButton } from "@/components/shell/ActiveJobs";
import { useConfirm } from "@/components/shell/Confirm";
import { LogoMark } from "@/components/shell/Logo";
import { useTranslate } from "@/components/shell/language";
import { isActive, NAV, NAV_ITEMS } from "@/components/shell/nav";
import { useProvider } from "@/components/shell/ProviderContext";
import { THEME_LABEL, type ThemePref, useTheme } from "@/components/shell/theme";
import { Keys } from "@/components/ui/controls";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { useUnsavedResults } from "@/hooks/useUnsavedResults";
import { apiGuardTone, formatWindow, usageTone } from "@/lib/ai/status";
import { inDesktopApp } from "@/lib/ai/tauri";

// The window has no native frame, so this single bar is also the window's drag
// handle and hosts the window buttons. "deep" makes every non-interactive
// descendant draggable (Tauri skips links, buttons and inputs on its own), and
// a double click on empty space toggles maximize.

function UsageChip() {
  const tr = useTranslate();
  const { provider, codex, current } = useProvider();
  const now = useMinuteClock();
  const pathname = usePathname();
  const w =
    provider === "codex" && current.activeMode === "cli"
      ? codex?.rateLimits?.rateLimits?.primary
      : null;
  if (!w) return null;
  const pct = Math.min(100, Math.max(0, w.usedPercent));
  return (
    <Link
      prefetch={false}
      href={`/settings?returnTo=${encodeURIComponent(pathname)}#codex`}
      className="usage-chip"
      data-tip={tr("ChatGPT 구독 사용량 — {0}", formatWindow(w, now))}
    >
      <span className={`meter ${usageTone(pct)}`} aria-hidden="true">
        <span className="meter-fill" style={{ width: `${pct}%` }} />
      </span>
      <span className="num">{pct}%</span>
    </Link>
  );
}

function ApiGuardChip() {
  const tr = useTranslate();
  const { desktop, current, apiGuard } = useProvider();
  const pathname = usePathname();
  if (!desktop || current.activeMode !== "api_key" || !apiGuard) return null;
  if (!apiGuard.emergencyStopped && apiGuard.dailyLimit === null) return null;
  const tone = apiGuardTone(apiGuard);
  const label = apiGuard.emergencyStopped
    ? tr("API 중지됨")
    : `API ${apiGuard.usedToday}/${apiGuard.dailyLimit}`;
  const tip = apiGuard.emergencyStopped
    ? tr("직접 API 요청이 긴급 중지되어 있습니다 — 클릭해 설정에서 해제")
    : tr(
        "오늘 직접 API 요청 {0}/{1}회 — 클릭해 API 사용 보호 열기",
        apiGuard.usedToday,
        apiGuard.dailyLimit ?? 0,
      );
  return (
    <Link
      prefetch={false}
      href={`/settings?returnTo=${encodeURIComponent(pathname)}#api-guard`}
      className={`usage-chip api-guard-chip ${tone}`}
      data-tip={tip}
      aria-label={tip}
    >
      <span className={`dot ${tone || "ok"}`} aria-hidden="true" />
      <span className="num">{label}</span>
    </Link>
  );
}

function ProviderSwitch() {
  const tr = useTranslate();
  const { provider, setProvider, providers, loaded } = useProvider();
  return (
    <fieldset className="seg-switch" aria-label={tr("AI 공급자 선택")}>
      {loaded ? (
        providers.map((p) => (
          <button
            key={p.id}
            type="button"
            aria-pressed={provider === p.id}
            aria-label={tr(p.label)}
            data-tip={`${tr(p.label)} · ${p.model}\n${p.hint}`}
            onClick={() => setProvider(p.id)}
          >
            <span className={`dot ${p.loading ? "busy" : p.textReady ? "ok" : "warn"}`} />
            {tr(p.label).split(" ")[0]}
          </button>
        ))
      ) : (
        <button type="button" disabled aria-label={tr("연결 확인 중")}>
          <span className="spinner sm" />
        </button>
      )}
    </fieldset>
  );
}

const THEME_ORDER: ThemePref[] = ["light", "dark", "system"];

// Gear popover: the way into Settings, plus the theme choice that used to sit
// in the app bar and status bar.
function SettingsMenu() {
  const tr = useTranslate();
  const router = useRouter();
  const pathname = usePathname();
  const theme = useTheme();
  const { current, loaded, desktop } = useProvider();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // Same signal as the provider dot: the selected AI can't answer yet.
  const attention = loaded && desktop && !current.loading && !current.textReady;
  const onSettings = pathname === "/settings";

  const items = () =>
    Array.from(menuRef.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? []);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>("[role^=menuitem]")?.focus();
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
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

  // Navigating elsewhere (Ctrl+1…9, palette) closes the menu.
  // biome-ignore lint/correctness/useExhaustiveDependencies: pathname-only trigger is intentional
  useEffect(() => setOpen(false), [pathname]);

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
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
    else if (e.key === "Tab") setOpen(false);
  };

  const label = attention ? tr("설정 — {0} 연결 필요", tr(current.label)) : tr("설정");
  return (
    <div className="menu-wrap" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`btn-icon tb-settings ${onSettings ? "is-current" : ""}`}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-tip={open ? undefined : label}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <Icons.Cog size={17} />
        {attention && <span className="dot warn" aria-hidden="true" />}
      </button>
      {open && (
        <div
          ref={menuRef}
          className="menu down tb-menu"
          role="menu"
          aria-label={tr("설정")}
          data-tauri-drag-region="false"
          onKeyDown={onMenuKey}
        >
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              setOpen(false);
              const back = onSettings ? "" : `?returnTo=${encodeURIComponent(pathname)}`;
              router.push(`/settings${back}`);
            }}
          >
            <Icons.Cog size={16} />
            <span className="tb-menu-text">{tr("설정 열기")}</span>
          </button>
          <div className="menu-sep" aria-hidden="true" />
          <div className="menu-label" aria-hidden="true">
            {tr("화면 테마")}
          </div>
          {THEME_ORDER.map((pref) => {
            const I = pref === "light" ? Icons.Sun : pref === "dark" ? Icons.Moon : Icons.Monitor;
            const checked = theme.pref === pref;
            return (
              <button
                key={pref}
                type="button"
                role="menuitemradio"
                aria-checked={checked}
                tabIndex={-1}
                onClick={() => theme.setPref(pref)}
              >
                <I size={16} />
                <span className="tb-menu-text">{tr(THEME_LABEL[pref])}</span>
                {checked && <Icons.Check size={14} className="tb-menu-check" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// Registered by the lazy editor module. Its writer outlives route changes.
let flushLayers: (() => Promise<boolean>) | undefined;
export function registerLayerCloseGuard(flush: () => Promise<boolean>) {
  flushLayers = flush;
}

type WinAction = "minimize" | "toggleMaximize";

function WindowControls() {
  const tr = useTranslate();
  const [maximized, setMaximized] = useState(false);
  const confirm = useConfirm();
  const unsaved = useUnsavedResults();
  const latest = useRef({ confirm, unsaved, tr });
  const requestClose = useRef<(() => Promise<void>) | null>(null);
  useLayoutEffect(() => {
    latest.current = { confirm, unsaved, tr };
  });

  useEffect(() => {
    let disposed = false;
    let closing = false;
    let stop: (() => void) | undefined;
    const install = async () => {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      if (disposed) return;
      const win = getCurrentWindow();
      const listen = async () => {
        const unlisten = await win.onCloseRequested((event) => {
          event.preventDefault();
          if (!disposed) void close();
        });
        if (disposed) unlisten();
        else stop = unlisten;
      };
      const close = async () => {
        if (closing || disposed || document.querySelector('dialog:modal, [role="alertdialog"]'))
          return;
        closing = true;
        try {
          const committed = await flushLayers?.().catch(() => false);
          if (disposed) return;
          const { confirm, unsaved, tr } = latest.current;
          if (
            (committed === false || unsaved.length > 0) &&
            !(await confirm({
              title: tr("닫기"),
              message: tr(
                "저장되지 않은 변경 사항이나 작업 결과가 있습니다. 지금 닫으면 유실될 수 있습니다.",
              ),
              confirmLabel: tr("닫기"),
              tone: "danger",
            }))
          )
            return;
          if (disposed) return;
          // The app grants close, not destroy. Remove our listener before requesting close again.
          await stop?.();
          stop = undefined;
          try {
            await win.close();
          } catch (error) {
            if (!disposed) await listen();
            throw error;
          }
        } catch (error) {
          console.error("Window close failed", error);
        } finally {
          closing = false;
        }
      };
      requestClose.current = close;
      await listen();
    };
    void install().catch((error) => console.warn("Close guard unavailable", error));
    return () => {
      disposed = true;
      requestClose.current = null;
      stop?.();
    };
  }, []);

  useEffect(() => {
    let off: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      const sync = async () => {
        const m = await win.isMaximized();
        if (!cancelled) setMaximized(m);
      };
      await sync();
      const un = await win.onResized(() => void sync());
      if (cancelled) un();
      else off = un;
    })().catch((err) => {
      // The buttons still work; only the maximize/restore glyph may be stale.
      console.warn("창 상태를 읽지 못했습니다.", err);
    });
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);

  const act = (fn: WinAction) => () => {
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow()[fn]())
      .catch((err) => console.error(`창 동작(${fn})이 실패했습니다.`, err));
  };

  const glyph = {
    width: 10,
    height: 10,
    viewBox: "0 0 10 10",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1,
  } as const;
  return (
    <div className="win-controls">
      <button type="button" className="win-btn" aria-label={tr("최소화")} onClick={act("minimize")}>
        <svg {...glyph} aria-hidden="true">
          <path d="M0 5.5h10" />
        </svg>
      </button>
      <button
        type="button"
        className="win-btn"
        aria-label={maximized ? tr("이전 크기로 복원") : tr("최대화")}
        onClick={act("toggleMaximize")}
      >
        <svg {...glyph} aria-hidden="true">
          {maximized ? (
            <>
              <rect x="0.5" y="2.5" width="7" height="7" rx="1" />
              <path d="M2.5 2.5v-1a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-1" />
            </>
          ) : (
            <rect x="0.5" y="0.5" width="9" height="9" rx="1" />
          )}
        </svg>
      </button>
      <button
        type="button"
        className="win-btn win-close"
        aria-label={tr("닫기")}
        onClick={() => void requestClose.current?.()}
      >
        <svg {...glyph} aria-hidden="true">
          <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" />
        </svg>
      </button>
    </div>
  );
}

export function Titlebar({ onOpenPalette }: { onOpenPalette: () => void }) {
  const tr = useTranslate();
  const pathname = usePathname();
  const { loaded, desktop } = useProvider();
  // Tauri is detected after mount: the static prerender has no window buttons.
  const [tauri, setTauri] = useState(false);
  useEffect(() => setTauri(inDesktopApp()), []);
  const current = NAV_ITEMS.find((it) => isActive(pathname, it.href));
  const section = current ? NAV.find((s) => s.items.includes(current)) : undefined;
  const hasCrumb = !!current && current.href !== "/";

  return (
    <header className="titlebar" data-tauri-drag-region="deep">
      <div className="tb-left">
        <Link
          prefetch={false}
          href="/"
          className={`tb-brand ${hasCrumb ? "is-parent" : ""}`}
          aria-label={tr("ArchiMaker 홈")}
        >
          <LogoMark size={18} />
          <span className="tb-name" aria-hidden="true">
            ArchiMaker
          </span>
        </Link>
        {hasCrumb && (
          <nav className="tb-crumbs" aria-label={tr("현재 위치")}>
            <Icons.Chevron size={12} className="tb-sep" aria-hidden="true" />
            {section && section.items.length > 1 && (
              <>
                <span className="tb-crumb">{tr(section.title)}</span>
                <Icons.Chevron size={12} className="tb-sep" aria-hidden="true" />
              </>
            )}
            <span className="tb-crumb current" aria-current="page">
              {tr(current.label)}
            </span>
          </nav>
        )}
        {loaded && !desktop && (
          <span
            className="tb-chip"
            data-tip={tr("AI 기능은 ArchiMaker 데스크톱 앱에서 동작합니다")}
          >
            {tr("브라우저 미리보기")}
          </span>
        )}
      </div>

      <div className="tb-center">
        <button
          type="button"
          className="cmd-trigger"
          aria-keyshortcuts="Control+K"
          onClick={onOpenPalette}
        >
          <Icons.Search size={14} />
          <span className="cmd-trigger-text">{tr("도구 이동 · 명령 검색")}</span>
          <Keys keys={["Ctrl", "K"]} />
        </button>
      </div>

      <div className="tb-right">
        <ActiveJobsButton />
        <UsageChip />
        <ApiGuardChip />
        <ProviderSwitch />
        <SettingsMenu />
      </div>
      {tauri && <WindowControls />}
    </header>
  );
}
