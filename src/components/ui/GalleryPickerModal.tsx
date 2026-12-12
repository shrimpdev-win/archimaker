"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { useToast } from "@/components/shell/Toast";
import { GALLERY_PAGE_SIZE, useHistoryImage, useHistoryList } from "@/hooks/useHistoryList";
import {
  getHistory,
  type HistoryPreview,
  type HistoryTool,
  TOOL_LABEL,
} from "@/lib/client/history";
import { extensionFor } from "@/lib/client/image";
import { translate } from "@/lib/i18n";

export type GalleryPickerModalProps = {
  open: boolean;
  onClose: () => void;
  title?: string;
  multi?: boolean;
  max?: number;
  onPick: (files: File[]) => void;
  onOpenLocalFile?: () => void;
};

const tools = Object.keys(TOOL_LABEL) as HistoryTool[];

async function originalFile(id: string) {
  const item = await getHistory(id);
  if (!item) throw new Error(translate("갤러리에서 원본 이미지를 찾을 수 없습니다."));
  const name = `archimaker-${item.tool}-${item.id.slice(0, 8)}.${extensionFor(item.blob.type)}`;
  return new File([item.blob], name, { type: item.blob.type, lastModified: item.createdAt });
}

// Both the recent strip and the dialog can disappear while IndexedDB is reading.
export function useGalleryPick(onPick: (files: File[]) => void) {
  const tr = useTranslate();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  useEffect(
    () => () => {
      pending.current = false;
    },
    [],
  );

  const pick = async (ids: string[]) => {
    if (pending.current || !ids.length) return;
    pending.current = true;
    setBusy(true);
    try {
      const files = await Promise.all(ids.map(originalFile));
      if (pending.current) onPick(files);
    } catch (err) {
      if (pending.current)
        toast.error(err instanceof Error ? err.message : tr("원본 이미지를 불러오지 못했습니다."));
    } finally {
      if (pending.current) {
        pending.current = false;
        setBusy(false);
      }
    }
  };
  return { busy, pick };
}

export function GalleryThumbnail({ item }: { item: HistoryPreview }) {
  const url = useHistoryImage(item.thumbnail);
  if (!url) return <Icons.Photo size={22} />;
  // biome-ignore lint/performance/noImgElement: IndexedDB thumbnail object URL
  return <img src={url} alt="" />;
}

export function GalleryPickerModal({ open, ...props }: GalleryPickerModalProps) {
  // Mount a fresh session only on demand, outside scrolling/transformed ancestors.
  return open && typeof document !== "undefined"
    ? createPortal(<Picker {...props} />, document.body)
    : null;
}

function Picker({
  onClose,
  title: titleProp,
  multi = false,
  max = Infinity,
  onPick,
  onOpenLocalFile,
}: Omit<GalleryPickerModalProps, "open">) {
  const tr = useTranslate();
  const title = titleProp ?? tr("내 작업물에서 선택");
  const dialog = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<HistoryTool | null>(null);
  const [limit, setLimit] = useState(GALLERY_PAGE_SIZE);
  const [selected, setSelected] = useState<string[]>([]);
  const { busy, pick } = useGalleryPick((files) => {
    onPick(files);
    onClose();
  });
  const q = query.trim().toLowerCase();
  // History pages already come newest first. Search across all pages, render one at a time.
  const { entries, total, loaded, error, retry } = useHistoryList(q || filter ? Infinity : limit);
  const matches = entries.filter(
    (e) =>
      (!filter || filter === e.tool) &&
      (!q || e.prompt.toLowerCase().includes(q) || e.model.toLowerCase().includes(q)),
  );
  const count = q || filter ? matches.length : total;
  const empty = loaded && !error && !total;
  const resetPage = () => {
    setLimit(GALLERY_PAGE_SIZE);
    if (list.current) list.current.scrollTop = 0;
  };

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    search.current?.focus();
    return () => opener?.focus?.();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "Tab") {
        const items = dialog.current?.querySelectorAll<HTMLElement>(
          "input:enabled, button:enabled",
        );
        if (!items?.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (
          !dialog.current?.contains(document.activeElement) ||
          document.activeElement === (e.shiftKey ? first : last)
        ) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const localButton = onOpenLocalFile && (
    <button
      type="button"
      className="btn-secondary btn-sm"
      disabled={busy}
      onClick={() => {
        onClose();
        onOpenLocalFile();
      }}
    >
      <Icons.Folder size={14} /> {tr("PC 파일에서 선택")}
    </button>
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: backdrop dismissal also has a close button and Escape
    <div
      className="gallery-picker-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialog}
        className="gallery-picker"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="gallery-picker-head">
          <Icons.Grid size={18} />
          <h2>{title}</h2>
          {!empty && localButton}
          <button
            type="button"
            className="btn-ghost btn-sm"
            aria-label={tr("닫기 (Esc)")}
            onClick={onClose}
          >
            <Icons.X size={16} />
          </button>
        </div>
        <div className="gallery-picker-tools">
          <label className="search-field">
            <Icons.Search size={15} />
            <input
              ref={search}
              className="input"
              aria-label={tr("프롬프트 또는 모델 검색")}
              placeholder={tr("프롬프트 또는 모델 검색")}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                resetPage();
              }}
            />
          </label>
          <fieldset className="filter-tabs" aria-label={tr("도구별 필터")}>
            {[null, ...tools].map((tool) => (
              <button
                key={tool ?? "all"}
                type="button"
                className="filter-tab"
                aria-pressed={filter === tool}
                onClick={() => {
                  setFilter(tool);
                  resetPage();
                }}
              >
                {tool ? tr(TOOL_LABEL[tool]) : tr("전체")}
              </button>
            ))}
          </fieldset>
        </div>
        <div ref={list} className="gallery-picker-list" aria-busy={!loaded || busy}>
          {error ? (
            <div className="gallery-picker-empty">
              <p role="alert">{error}</p>
              <button type="button" className="btn-secondary btn-sm" onClick={retry}>
                {tr("다시 불러오기")}
              </button>
            </div>
          ) : empty ? (
            <div className="gallery-picker-empty">
              <Icons.Grid size={30} />
              <strong>{tr("아직 저장된 작업물이 없습니다")}</strong>
              <p>{tr("이미지를 만들거나 편집하면 여기에 표시됩니다.")}</p>
              {localButton}
            </div>
          ) : loaded && !matches.length ? (
            <div className="gallery-picker-empty">
              <p>{tr("조건에 맞는 작업물이 없습니다.")}</p>
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => {
                  setFilter(null);
                  setQuery("");
                  resetPage();
                  search.current?.focus();
                }}
              >
                {tr("검색 및 필터 초기화")}
              </button>
            </div>
          ) : (
            <>
              <div className="gallery-picker-grid">
                {matches.slice(0, limit).map((item) => {
                  const checked = selected.includes(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="gallery-picker-card"
                      aria-pressed={multi ? checked : undefined}
                      disabled={busy || (multi && !checked && selected.length >= max)}
                      onClick={() => {
                        if (!multi) void pick([item.id]);
                        else
                          setSelected(
                            checked
                              ? selected.filter((id) => id !== item.id)
                              : [...selected, item.id],
                          );
                      }}
                    >
                      <span className="gallery-picker-image">
                        <GalleryThumbnail item={item} />
                        <span className="badge badge-glass">{tr(TOOL_LABEL[item.tool])}</span>
                        {multi && (
                          <span className="gallery-picker-check">
                            {checked && <Icons.Check size={14} />}
                          </span>
                        )}
                      </span>
                      <span className="gallery-picker-prompt">
                        {item.prompt.trim() || tr("프롬프트 없음")}
                      </span>
                      <span className="num">
                        {item.width}×{item.height}
                      </span>
                    </button>
                  );
                })}
              </div>
              {loaded && count > limit && (
                <button
                  type="button"
                  className="btn-secondary btn-sm gallery-picker-more"
                  onClick={() => setLimit(limit + GALLERY_PAGE_SIZE)}
                >
                  {tr("더 보기 (")}
                  {limit} / {count})
                </button>
              )}
            </>
          )}
        </div>
        <div className="gallery-picker-foot">
          <span role="status">
            {busy || !loaded ? (
              <>
                <span className="spinner sm" />{" "}
                {busy ? tr("원본을 불러오는 중…") : tr("작업물을 불러오는 중…")}
              </>
            ) : multi ? (
              tr(
                "{0}장 선택{1}",
                selected.length,
                Number.isFinite(max) ? ` ${tr("· 최대 {0}장", max)}` : "",
              )
            ) : (
              tr("{0}장 · 최신순", count)
            )}
          </span>
          <button type="button" className="btn-ghost btn-sm" onClick={onClose}>
            {tr("취소")}
          </button>
          {multi && (
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={!selected.length || selected.length > max || busy}
              onClick={() => void pick(selected)}
            >
              {selected.length}
              {tr("장 선택 완료")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
