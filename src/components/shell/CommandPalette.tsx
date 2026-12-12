"use client";

import { useRouter } from "next/navigation";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { type IconName, Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { NAV_ITEMS, shortcutFor } from "@/components/shell/nav";
import { useProvider } from "@/components/shell/ProviderContext";
import { useTheme } from "@/components/shell/theme";
import { Keys } from "@/components/ui/controls";

type Command = {
  id: string;
  group: string;
  label: string;
  desc?: string;
  icon: IconName;
  keywords?: string;
  keys?: string[];
  checked?: boolean;
  run: () => void;
};

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, "");

// Ctrl+K launcher: jump to any tool, switch AI provider or theme.
export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return <PaletteDialog onClose={onClose} />;
}

function PaletteDialog({ onClose }: { onClose: () => void }) {
  const tr = useTranslate();
  const router = useRouter();
  const { providers, provider, setProvider, refresh, desktop } = useProvider();
  const theme = useTheme();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  // Capture the previously focused element, focus the search box, and hand
  // focus back on close. Done in one effect (not autoFocus) so React's dev
  // double-mount can't leave focus behind on the opener.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    return () => opener?.focus?.();
  }, []);

  const commands: Command[] = [
    ...NAV_ITEMS.map((it) => {
      const key = shortcutFor(it.href);
      return {
        id: `go:${it.href}`,
        group: tr("도구로 이동"),
        label: tr(it.label),
        desc: tr(it.desc),
        icon: it.icon,
        keywords: `${tr(it.short)} ${it.code}`,
        keys: key ? ["Ctrl", key] : undefined,
        run: () => router.push(it.href),
      };
    }),
    ...providers.map((p) => ({
      id: `ai:${p.id}`,
      group: tr("AI 공급자"),
      label: tr("{0} 사용", tr(p.label)),
      desc: p.hint,
      icon: (p.id === "codex" ? "Sparkles" : "Globe") as IconName,
      keywords: p.id === "codex" ? "chatgpt codex openai" : "gemini antigravity google",
      checked: provider === p.id,
      run: () => setProvider(p.id),
    })),
    ...(desktop
      ? [
          {
            id: "ai:refresh",
            group: tr("AI 공급자"),
            label: tr("연결 상태 새로고침"),
            desc: tr("로그인·사용량 정보를 다시 읽습니다"),
            icon: "Refresh" as IconName,
            run: () => void refresh(),
          },
        ]
      : []),
    {
      id: "theme:light",
      group: tr("화면"),
      label: tr("라이트 테마"),
      icon: "Sun",
      keywords: tr("light theme 밝게"),
      checked: theme.pref === "light",
      run: () => theme.setPref("light"),
    },
    {
      id: "theme:dark",
      group: tr("화면"),
      label: tr("다크 테마"),
      icon: "Moon",
      keywords: tr("dark theme 어둡게"),
      checked: theme.pref === "dark",
      run: () => theme.setPref("dark"),
    },
    {
      id: "theme:system",
      group: tr("화면"),
      label: tr("시스템 테마 따르기"),
      icon: "Monitor",
      keywords: tr("system theme auto 자동"),
      checked: theme.pref === "system",
      run: () => theme.setPref("system"),
    },
  ];

  const q = norm(query);
  const shown = q
    ? commands.filter((c) => norm(`${c.label} ${c.desc ?? ""} ${c.keywords ?? ""}`).includes(q))
    : commands;
  const safeActive = Math.min(active, Math.max(0, shown.length - 1));

  // Keep the highlighted row in view while arrowing through the list.
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${safeActive}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [safeActive]);

  const exec = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    c.run();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The IME uses arrows and Enter to choose a Korean composition candidate.
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((safeActive + 1) % Math.max(1, shown.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((safeActive - 1 + shown.length) % Math.max(1, shown.length));
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      exec(shown[safeActive]);
    } else if (e.key === "Tab") {
      // Focus stays in the search box; the list is driven by ↑/↓.
      e.preventDefault();
    }
  };

  const groups: { name: string; items: { c: Command; i: number }[] }[] = [];
  shown.forEach((c, i) => {
    const last = groups.at(-1);
    if (last?.name === c.group) last.items.push({ c, i });
    else groups.push({ name: c.group, items: [{ c, i }] });
  });
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: backdrop click closes; Escape is handled by the dialog
    <div
      className="cmdk-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="cmdk"
        role="dialog"
        aria-modal="true"
        aria-label={tr("명령 팔레트")}
        onKeyDown={onKeyDown}
        onMouseDown={(e) => {
          // Clicking a non-focusable part (group label, footer) would move
          // focus to <body>, where Esc and the arrow keys no longer reach us.
          if (!(e.target as HTMLElement).closest("input, button, a, [tabindex]")) {
            e.preventDefault();
          }
        }}
      >
        <div className="cmdk-search">
          <Icons.Search size={18} />
          <input
            ref={inputRef}
            role="combobox"
            aria-label={tr("도구 및 명령 검색")}
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="cmdk-list"
            aria-activedescendant={shown[safeActive] ? `cmdk-${shown[safeActive].id}` : undefined}
            placeholder={tr("도구 이름이나 명령을 입력하세요")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
          />
          <span className="kbd">Esc</span>
        </div>
        {shown.length === 0 && (
          <div className="cmdk-empty">
            ‘{query}
            {tr("’에 맞는 항목이 없습니다")}
          </div>
        )}
        <div
          className="cmdk-list"
          id="cmdk-list"
          role="listbox"
          aria-label={tr("명령")}
          ref={listRef}
          hidden={shown.length === 0}
        >
          {groups.map((g, gi) => (
            // biome-ignore lint/a11y/useSemanticElements: ARIA listbox groups are role="group"; a fieldset is not valid inside a listbox
            <div key={g.name} role="group" aria-labelledby={`cmdk-group-${gi}`}>
              <div className="cmdk-group" id={`cmdk-group-${gi}`} role="presentation">
                {g.name}
              </div>
              {g.items.map(({ c, i }) => {
                const I = Icons[c.icon];
                return (
                  <button
                    key={c.id}
                    type="button"
                    id={`cmdk-${c.id}`}
                    role="option"
                    aria-selected={i === safeActive}
                    data-index={i}
                    className="cmdk-item"
                    tabIndex={-1}
                    onMouseMove={() => i !== safeActive && setActive(i)}
                    onClick={() => exec(c)}
                  >
                    <span className="cmdk-item-icon">
                      <I size={16} />
                    </span>
                    <span className="cmdk-item-text">
                      <span className="cmdk-item-label">{c.label}</span>
                      {c.desc && <span className="cmdk-item-desc">{c.desc}</span>}
                    </span>
                    {c.checked && <Icons.Check size={16} className="cmdk-check" />}
                    {c.keys && <Keys keys={c.keys} />}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="cmdk-foot">
          <span>
            <span className="kbd">↑</span>
            <span className="kbd">↓</span> {tr("이동")}
          </span>
          <span>
            <span className="kbd">Enter</span> {tr("실행")}
          </span>
          <span>
            <span className="kbd">Esc</span> {tr("닫기")}
          </span>
        </div>
      </div>
    </div>
  );
}
