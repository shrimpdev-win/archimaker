"use client";

import { type DragEvent, useEffect, useRef, useState } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { useToast } from "@/components/shell/Toast";
import {
  GalleryPickerModal,
  GalleryThumbnail,
  useGalleryPick,
} from "@/components/ui/GalleryPickerModal";
import { ArtUpload } from "@/components/ui/Illustrations";
import { useHistoryList } from "@/hooks/useHistoryList";
import { TOOL_LABEL } from "@/lib/client/history";
import { imageFromClipboard } from "@/lib/client/image";

export function useImageDrop() {
  const tr = useTranslate();
  const toast = useToast();
  return (files: FileList, onFile: (file: File) => void) => {
    const file = Array.from(files).find(
      (candidate) =>
        candidate.type.startsWith("image/") ||
        (!candidate.type && /\.(png|jpe?g|webp)$/i.test(candidate.name)),
    );
    if (!file) {
      toast.error(tr("이미지를 열 수 없습니다. PNG, JPEG 또는 WebP 파일을 선택하세요."));
      return;
    }
    if (files.length > 1) toast.info(tr("원본은 한 장만 사용할 수 있어 첫 번째 이미지를 엽니다."));
    if (file.type) {
      onFile(file);
      return;
    }
    const type = /\.png$/i.test(file.name)
      ? "image/png"
      : /\.webp$/i.test(file.name)
        ? "image/webp"
        : "image/jpeg";
    onFile(new File([file], file.name, { type, lastModified: file.lastModified }));
  };
}

// The hero is the whole canvas drop target. Compact omits the recent strip.
export function ImageDropzone({
  onFile,
  title: titleProp,
  sub,
  compact = false,
  disabled = false,
  listenPaste = true,
}: {
  onFile: (file: File) => void;
  title?: string;
  sub?: string;
  compact?: boolean;
  disabled?: boolean;
  listenPaste?: boolean;
}) {
  const tr = useTranslate();
  const title = titleProp ?? tr("이미지를 끌어다 놓거나 선택하세요");
  const inputRef = useRef<HTMLInputElement>(null);
  const selectImage = useImageDrop();
  const [over, setOver] = useState(false);
  const [open, setOpen] = useState(false);
  const { entries, total } = useHistoryList(6);
  const { busy, pick } = useGalleryPick(([file]) => onFile(file));
  const locked = disabled || busy;
  const openLocal = () => inputRef.current?.click();

  useEffect(() => {
    if (!listenPaste || locked) return;
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        e.defaultPrevented ||
        target?.closest("input, textarea, [contenteditable]") ||
        document.querySelector('[aria-modal="true"]')
      )
        return;
      const file = imageFromClipboard(e);
      if (file) {
        e.preventDefault();
        onFile(file);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [listenPaste, locked, onFile]);

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setOver(false);
    if (locked) return;
    if (e.dataTransfer.types.includes("Files")) {
      e.stopPropagation();
      selectImage(e.dataTransfer.files, onFile);
    }
  };

  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: drag target only, keyboard users have separate file and gallery buttons */}
      <div
        className={`dropzone ${compact ? "compact" : "hero"} ${over ? "over" : ""}`}
        aria-busy={busy}
        data-disabled={disabled}
        onDragOver={(e) => {
          e.preventDefault();
          if (!locked) setOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
        }}
        onDrop={onDrop}
      >
        {compact ? (
          <Icons.Upload size={20} className="dropzone-art" />
        ) : (
          <span className="dropzone-art">
            <ArtUpload size={148} />
          </span>
        )}
        <span className="dropzone-title">{over ? tr("놓으면 불러옵니다") : title}</span>
        {sub && <span className="dropzone-sub">{sub}</span>}
        <div className="dropzone-cta">
          <button
            type="button"
            className="btn-primary btn-sm"
            disabled={locked}
            onClick={() => setOpen(true)}
          >
            {busy ? <span className="spinner sm" /> : <Icons.Grid size={15} />}
            {compact ? tr("내 작업물") : tr("내 작업물에서 선택")}
            {total > 0 && <span className="dropzone-count">({total})</span>}
          </button>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={locked}
            onClick={openLocal}
          >
            <Icons.Folder size={15} /> {compact ? tr("파일 선택") : tr("PC 파일 선택")}
          </button>
          {!compact && listenPaste && (
            <span>
              {tr("또는")} <span className="kbd">Ctrl</span> <span className="kbd">V</span>{" "}
              {tr("붙여넣기")}
            </span>
          )}
        </div>
        {!compact && (
          <span className="dropzone-formats">
            <span className="tag">PNG</span>
            <span className="tag">JPEG</span>
            <span className="tag">WebP</span>
          </span>
        )}
        {!compact && entries.length > 0 && (
          <div className="dropzone-recent">
            <div className="dropzone-recent-head">
              {tr("최근 만든 작업물에서 바로 열기")}
              {total > 6 && (
                <button
                  type="button"
                  className="btn-ghost btn-xs"
                  disabled={locked}
                  onClick={() => setOpen(true)}
                >
                  {tr("전체 보기 (")}
                  {total}
                  {tr("장)")} <Icons.Chevron size={12} />
                </button>
              )}
            </div>
            <div className="dropzone-recent-grid">
              {entries.slice(0, 6).map((item, i) => {
                const label = `${tr(TOOL_LABEL[item.tool])} · ${item.prompt || `${item.width}×${item.height}`}`;
                return (
                  <button
                    type="button"
                    key={item.id}
                    className="dropzone-recent-item"
                    aria-label={tr("최근 작업물 {0} 열기 · {1}", i + 1, label)}
                    data-tip={label}
                    disabled={locked}
                    onClick={() => void pick([item.id])}
                  >
                    <GalleryThumbnail item={item} />
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        disabled={locked}
        onChange={(e) => {
          if (e.target.files?.length) selectImage(e.target.files, onFile);
          e.target.value = "";
        }}
      />
      <GalleryPickerModal
        open={open && !locked}
        onClose={() => setOpen(false)}
        onPick={([file]) => onFile(file)}
        onOpenLocalFile={openLocal}
      />
    </>
  );
}
