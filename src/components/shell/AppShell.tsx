"use client";

import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { CommandPalette } from "@/components/shell/CommandPalette";
import { ConfirmProvider } from "@/components/shell/Confirm";
import { useTranslate } from "@/components/shell/language";
import { NAV_ITEMS, navItem } from "@/components/shell/nav";
import { ProviderProvider } from "@/components/shell/ProviderContext";
import { Sidebar } from "@/components/shell/Sidebar";
import { Titlebar } from "@/components/shell/Titlebar";
import { ToastProvider } from "@/components/shell/Toast";
import { TooltipLayer } from "@/components/shell/TooltipLayer";
import { useReferences } from "@/components/ui/ReferenceImages";
import { markToolSeen } from "@/lib/client/jobStore";

// Manual files and gallery references belong to the session. Keep the
// original hook as the sole owner of its reservations and preview URLs.
type ReferenceTool = "generate" | "control" | "scene3d";
type ReferenceOptions = { max: number; fromId: string | null };
const ReferenceContext = createContext<{
  groups: Record<ReferenceTool, ReturnType<typeof useReferences>>;
  configure: Dispatch<SetStateAction<ReferenceOptions>>;
} | null>(null);

function ReferenceProvider({ children }: { children: ReactNode }) {
  const [options, configure] = useState<ReferenceOptions>({
    max: 4,
    fromId: null,
  });
  const generate = useReferences(options.max, options.fromId);
  const control = useReferences(3);
  const scene3d = useReferences(3);
  return (
    <ReferenceContext.Provider value={{ groups: { generate, control, scene3d }, configure }}>
      {children}
    </ReferenceContext.Provider>
  );
}

export function useToolReferences(tool: ReferenceTool, max = 3, fromId?: string | null) {
  const context = useContext(ReferenceContext);
  const configure = context?.configure;
  useLayoutEffect(() => {
    if (tool === "generate") {
      configure?.((prev) => ({ max, fromId: fromId === undefined ? prev.fromId : fromId }));
    }
  }, [tool, max, fromId, configure]);
  if (!context) throw new Error("Missing ReferenceProvider");
  return context.groups[tool];
}

const STANDALONE_ROUTES = new Set<string>(["/login"]);

// Desktop workstation frame: one titlebar (the window has no native frame),
// then the tool rail beside the workspace.
// Global shortcuts: Ctrl+K command palette, Ctrl+1…9 switch tools.
export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const tr = useTranslate();
  useEffect(() => {
    const item = navItem(pathname);
    document.title =
      item && pathname !== "/"
        ? `${tr(item.label)} — ArchiMaker`
        : tr("ArchiMaker — 건축 설계 AI 스튜디오");
  }, [tr, pathname]);

  // A file dropped outside a drop target would make the webview navigate
  // to it and leave the app; drop targets handle their own events first.
  useEffect(() => {
    const guard = (e: DragEvent) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) {
        e.preventDefault();
      }
    };
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, []);

  // The workspace scrolls inside <main>, not the window, so a new page would
  // otherwise open at the previous page's scroll offset.
  useEffect(() => {
    markToolSeen(pathname);
    // A #section link (e.g. /settings#gemini) has already been scrolled to by
    // the router; resetting here would undo it.
    if (window.location.hash) return;
    document.getElementById("main")?.scrollTo({ top: 0 });
  }, [pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat) return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      // Keep confirmation dialogs and image viewers in control of focus.
      // Ctrl+K may still close the palette that owns the shortcut.
      // e.code, not e.key: with the Korean IME active, K arrives as "ㅏ".
      const isK = e.code === "KeyK";
      if (document.querySelector('[aria-modal="true"]') && !(paletteOpen && isK)) {
        return;
      }
      if (isK) {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      // Physical digit keys, like KeyK above. Keypad digits only count with
      // NumLock on; otherwise Numpad1 is End and Ctrl+End must keep working.
      const m = /^(Digit|Numpad)([1-9])$/.exec(e.code);
      const digit = m && (m[1] === "Digit" || e.key === m[2]) ? m[2] : undefined;
      if (digit) {
        const item = NAV_ITEMS[Number(digit) - 1];
        if (!item) return;
        e.preventDefault();
        setPaletteOpen(false);
        router.push(item.href);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, paletteOpen]);

  if (STANDALONE_ROUTES.has(pathname)) return <ToastProvider>{children}</ToastProvider>;
  return (
    <ProviderProvider>
      <ToastProvider>
        <ConfirmProvider>
          <div className="app">
            <Titlebar onOpenPalette={() => setPaletteOpen(true)} />
            <Sidebar />
            <main className="app-main" id="main">
              <ReferenceProvider>{children}</ReferenceProvider>
            </main>
            <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
            <TooltipLayer />
          </div>
        </ConfirmProvider>
      </ToastProvider>
    </ProviderProvider>
  );
}
