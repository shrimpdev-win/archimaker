"use client";

import { useRef, useState } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { GalleryPickerModal } from "@/components/ui/GalleryPickerModal";
import { closestAspectRatio } from "@/lib/camera/spec";
import type { SourceImage } from "@/lib/client/image";

// Inspector row for a tool's input image: thumbnail, size, ratio and a
// replace action. Without a source it renders nothing — the canvas's
// full-size dropzone is the one place to add the first image.
export function SourcePicker({
  source,
  loading,
  onFile,
  disabled,
  showThumb = true,
}: {
  source: SourceImage | null;
  loading: boolean;
  onFile: (file: File) => void;
  disabled?: boolean;
  showThumb?: boolean;
  // Kept for compatibility; the empty dropzone now lives on the canvas.
  title?: string;
}) {
  const tr = useTranslate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const openLocal = () => inputRef.current?.click();

  if (!source) {
    return loading ? (
      <div className="source-loading" aria-busy="true">
        <span className="spinner sm" />
        {tr("이미지를 불러오는 중…")}
      </div>
    ) : null;
  }

  return (
    <div className="source-card">
      {showThumb && (
        <div className="source-thumb">
          {/* biome-ignore lint/performance/noImgElement: blob: object URLs can't go through next/image */}
          <img src={source.url} alt={tr("입력 이미지")} />
        </div>
      )}
      <div className="source-meta">
        {!showThumb && <Icons.Photo size={15} />}
        <span className="num">
          {source.width}×{source.height}
        </span>
        <span className="badge badge-mute">
          ≈ {closestAspectRatio(source.width, source.height)}
        </span>
        <div className="source-actions">
          <button
            type="button"
            className="btn-ghost btn-xs"
            data-tip={tr("앱 내 갤러리 작업물에서 교체")}
            disabled={disabled || loading}
            onClick={() => setOpen(true)}
          >
            <Icons.Grid size={13} /> {tr("작업물")}
          </button>
          <button
            type="button"
            className="btn-ghost btn-xs"
            data-tip={tr("PC 파일에서 교체")}
            disabled={disabled || loading}
            onClick={openLocal}
          >
            {loading ? <span className="spinner sm" /> : <Icons.Upload size={13} />} {tr("파일")}
          </button>
        </div>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onFile(file);
          e.target.value = "";
        }}
      />
      <GalleryPickerModal
        open={open && !disabled && !loading}
        title={tr("입력 이미지 교체")}
        onClose={() => setOpen(false)}
        onPick={([file]) => onFile(file)}
        onOpenLocalFile={openLocal}
      />
    </div>
  );
}
