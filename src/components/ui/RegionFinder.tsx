"use client";

import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { useProvider } from "@/components/shell/ProviderContext";
import { useToast } from "@/components/shell/Toast";
import { PanelSection } from "@/components/ui/controls";
import { useAiTask } from "@/hooks/useAiTask";
import { segment } from "@/lib/ai";
import { encodeSource, type SourceImage } from "@/lib/client/image";
import {
  confidencePercent,
  type PixelPoint,
  selectedPixelPolygons,
} from "@/lib/image/region-geometry";
import type { Region } from "@/lib/spatial";

const MAX_REGIONS = 12;

// Common architectural targets. `query` is what the model is asked to find.
const QUICK: readonly { label: string; query: string }[] = [
  { label: "하늘", query: "하늘" },
  { label: "창문", query: "창문 전부" },
  { label: "사람·차량", query: "사람과 차량 전부" },
  { label: "나무·조경", query: "나무와 조경 식재 전부" },
  { label: "바닥", query: "바닥면(도로·보도·광장·잔디)" },
  { label: "지붕", query: "지붕" },
];

// State of "말로 영역 찾기": the analysis model finds the regions a user names
// and the page paints the selected ones into its mask. Held by the page so the
// inspector panel and the canvas overlay share it.
export function useRegionFinder(opts: {
  source: SourceImage | null;
  bindSource: (signal: AbortSignal) => AbortSignal;
}) {
  const tr = useTranslate();
  const { provider, current } = useProvider();
  const toast = useToast();
  const task = useAiTask();
  const [query, setQuery] = useState("");
  const [regions, setRegions] = useState<Region[]>([]);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [highlight, setHighlight] = useState<string | null>(null);
  // Screen-reader announcement of the last search, and a counter bumped when
  // a search finishes so the panel can move focus to its results.
  const [announce, setAnnounce] = useState("");
  const [doneSeq, setDoneSeq] = useState(0);

  // Outlines belong to the image they were found in. A new source aborts an
  // in-flight search through bindSource; this drops the finished ones.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the source changes
  useEffect(() => {
    setRegions([]);
    setSelected(new Set());
    setHighlight(null);
    setAnnounce("");
  }, [opts.source]);

  const ready = Boolean(current?.visionReady);

  const find = (text: string = query) => {
    const q = text.trim();
    const src = opts.source;
    if (!src || !q || !ready || task.busy) return;
    const searching = tr("'{0}' 영역을 찾는 중입니다.", q);
    setAnnounce(searching);
    void task
      .run(async (taskSignal) => {
        const signal = opts.bindSource(taskSignal);
        const image = await encodeSource(src, "image/jpeg");
        signal.throwIfAborted();
        const res = await segment({ provider, query: q, maxRegions: MAX_REGIONS }, image, signal);
        signal.throwIfAborted();
        setRegions(res.regions);
        setSelected(new Set(res.regions.map((r) => r.id)));
        setHighlight(null);
        setDoneSeq((n) => n + 1);
        if (!res.regions.length) {
          setAnnounce(tr("'{0}'을(를) 찾지 못했습니다.", q));
          toast.info(tr("'{0}'을(를) 찾지 못했습니다. 다른 말로 다시 찾아 보세요.", q));
        } else {
          setAnnounce(tr("'{0}' 영역 {1}개를 찾았습니다.", q, res.regions.length));
        }
      })
      .then(() => {
        // Cancelled or failed (the toast says why): drop the "searching" text.
        setAnnounce((a) => (a === searching ? "" : a));
      });
  };

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const clear = () => {
    setRegions([]);
    setSelected(new Set());
    setHighlight(null);
    setAnnounce("");
  };

  // Selected outlines in source pixels, ready for MaskEditor.fillPolygons.
  const selectedPolygons = (): PixelPoint[][] =>
    opts.source
      ? selectedPixelPolygons(regions, selected, opts.source.width, opts.source.height)
      : [];

  return {
    ready,
    hint: current?.hint,
    busy: task.busy,
    cancel: task.cancel,
    query,
    setQuery,
    find,
    regions,
    selected,
    toggle,
    setAll: (on: boolean) => setSelected(new Set(on ? regions.map((r) => r.id) : [])),
    highlight,
    setHighlight,
    clear,
    selectedPolygons,
    announce,
    doneSeq,
  };
}

export type RegionFinderState = ReturnType<typeof useRegionFinder>;

// Inspector section: query box, quick targets, found regions and the
// add/subtract actions. `onApply` paints the selected outlines into the mask.
export function RegionFinder({
  finder,
  hasSource,
  disabled = false,
  onApply,
}: {
  finder: RegionFinderState;
  hasSource: boolean;
  // Other work in progress (editing, loading): no new search, no mask changes.
  disabled?: boolean;
  onApply: (polygons: PixelPoint[][], op: "add" | "subtract") => void;
}) {
  const tr = useTranslate();
  const { busy, ready, regions, selected } = finder;
  const locked = disabled || busy || !hasSource;
  const canFind = !locked && ready && finder.query.trim().length > 0;
  const count = regions.length;
  const chosen = regions.filter((r) => selected.has(r.id)).length;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const actionRef = useRef<HTMLButtonElement | null>(null);
  const firstChipRef = useRef<HTMLButtonElement | null>(null);

  // When a search finishes, continue from where it was started: the first
  // result, or the query box when nothing was found. Only if focus is still in
  // this panel (or was dropped), so typing elsewhere meanwhile is not stolen.
  // Waits for `busy` to clear: the result chips stay disabled until then.
  const focusedSeq = useRef(0);
  useEffect(() => {
    if (busy || finder.doneSeq === focusedSeq.current) return;
    focusedSeq.current = finder.doneSeq;
    const active = document.activeElement;
    const inPanel = !active || active === document.body || rootRef.current?.contains(active);
    if (!inPanel) return;
    (firstChipRef.current ?? inputRef.current)?.focus();
  }, [finder.doneSeq, busy]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // Enter confirms a Korean IME composition first; only a plain Enter after
    // that searches. Ctrl+Enter stays the page's run shortcut.
    if (e.key !== "Enter" || e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }
    e.preventDefault();
    if (canFind) finder.find();
  };

  const apply = (op: "add" | "subtract") => {
    const polys = finder.selectedPolygons();
    if (polys.length) onApply(polys, op);
  };

  return (
    <PanelSection
      label={tr("말로 영역 찾기")}
      hint={tr("AI 윤곽은 대략적입니다. 추가한 뒤 '영역 여유'와 브러시·지우개로 다듬으세요.")}
    >
      <div ref={rootRef} className="rf-root">
        <div className="rf-search">
          {/* Read-only (not disabled) while searching, and one button that turns
            from 찾기 into 취소, so keyboard focus survives the search. */}
          <input
            ref={inputRef}
            className="input"
            type="text"
            value={finder.query}
            onChange={(e) => finder.setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={tr("예) 창문 전부, 하늘, 왼쪽 가로수")}
            aria-label={tr("찾을 영역")}
            maxLength={200}
            readOnly={busy}
            disabled={disabled || !hasSource}
          />
          <button
            ref={actionRef}
            type="button"
            className={`${busy ? "btn-secondary" : "btn-primary"} btn-sm`}
            disabled={busy ? false : !canFind}
            onClick={() => (busy ? finder.cancel() : finder.find())}
          >
            {busy ? (
              tr("취소")
            ) : (
              <>
                <Icons.Search size={14} /> {tr("찾기")}
              </>
            )}
          </button>
        </div>
        <fieldset className="chips rf-quick">
          <legend className="sr-only">{tr("자주 찾는 영역")}</legend>
          {QUICK.map((q) => (
            <button
              key={q.label}
              type="button"
              className="chip sm"
              data-tip={tr("'{0}' 찾기", tr(q.query))}
              disabled={locked || !ready}
              onClick={() => {
                finder.setQuery(tr(q.query));
                finder.find(tr(q.query));
                // The chip is disabled while searching; keep focus on the
                // button that now cancels (after React has re-rendered it).
                requestAnimationFrame(() => actionRef.current?.focus());
              }}
            >
              {tr(q.label)}
            </button>
          ))}
        </fieldset>
        {/* Always mounted so screen readers pick up each change. */}
        <p className="sr-only" aria-live="polite">
          {finder.announce}
        </p>
        {busy && (
          <p className="hint rf-status">
            {tr("영역을 찾는 중입니다… 끝날 때까지 편집 실행은 잠시 멈춥니다.")}
          </p>
        )}
        {!ready && hasSource && (
          <p className="hint">
            {finder.hint ?? tr("AI 연결을 확인하세요.")}{" "}
            {tr("영역 찾기는 분석 연결이 준비되어야 합니다.")}
          </p>
        )}
        {count > 0 && (
          <div className="rf-results">
            <div className="rf-results-head">
              <span className="rf-count">
                {tr("찾은 영역")} <b className="mono">{count}</b> {tr("· 선택")}{" "}
                <b className="mono">{chosen}</b>
              </span>
              <button
                type="button"
                className="btn-ghost btn-xs"
                disabled={locked}
                onClick={() => finder.setAll(chosen < count)}
              >
                {chosen < count ? tr("모두 선택") : tr("모두 해제")}
              </button>
            </div>
            <ul className="rf-list" aria-label={tr("찾은 영역 — 눌러서 선택·해제")}>
              {regions.map((r, i) => {
                const on = selected.has(r.id);
                return (
                  <li key={r.id}>
                    <button
                      ref={i === 0 ? firstChipRef : undefined}
                      type="button"
                      className={`chip sm rf-chip ${on ? "active" : ""}`}
                      aria-pressed={on}
                      aria-label={tr(
                        "{0}, 확신도 {1}",
                        tr(r.label),
                        confidencePercent(r.confidence),
                      )}
                      disabled={locked}
                      onClick={() => finder.toggle(r.id)}
                      onMouseEnter={() => finder.setHighlight(r.id)}
                      onMouseLeave={() => finder.setHighlight(null)}
                      onFocus={() => finder.setHighlight(r.id)}
                      onBlur={() => finder.setHighlight(null)}
                    >
                      {on && <Icons.Check size={12} />}
                      <span className="rf-chip-label">{tr(r.label)}</span>
                      <span className="rf-conf mono">{confidencePercent(r.confidence)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {count >= MAX_REGIONS && (
              // The model keeps only the most prominent ones past the cap (live: 12 of
              // ~20 people in a street scene, 2026-12-11).
              <p className="hint">
                {tr("한 번에")} {MAX_REGIONS}
                {tr(
                  "개까지 찾습니다. 더 있다면 &lsquo;왼쪽 사람&rsquo;처럼 범위를 좁혀 다시 찾으세요.",
                )}
              </p>
            )}
            <div className="rf-actions">
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={locked || chosen === 0}
                onClick={() => apply("add")}
              >
                <Icons.Plus size={14} /> {tr("마스크에 추가")}
              </button>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={locked || chosen === 0}
                onClick={() => apply("subtract")}
              >
                <Icons.Minus size={14} /> {tr("마스크에서 빼기")}
              </button>
              <button
                type="button"
                className="btn-ghost btn-sm"
                disabled={busy}
                onClick={finder.clear}
              >
                {tr("목록 지우기")}
              </button>
            </div>
          </div>
        )}
      </div>
    </PanelSection>
  );
}
