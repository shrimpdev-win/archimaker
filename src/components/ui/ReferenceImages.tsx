"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { useToast } from "@/components/shell/Toast";
import { GalleryPickerModal } from "@/components/ui/GalleryPickerModal";
import { useOwnedImage } from "@/hooks/useOwnedImage";
import { getHistory } from "@/lib/client/history";
import { encodeSource, loadSource, releaseSource, type SourceImage } from "@/lib/client/image";

const REF_EDGE = 1024;

export function useReferences(max: number, fromId: string | null = null) {
  const tr = useTranslate();
  const toast = useToast();
  const [manual, setManual] = useState<SourceImage[]>([]);
  const latest = useRef<SourceImage[]>([]);
  const mounted = useRef(true);
  const [pendingFiles, setPendingFiles] = useState(0);
  const reserved = useRef(0);
  const generation = useRef(0);
  const clearManual = useCallback(() => {
    generation.current++;
    const count = latest.current.length;
    for (const image of latest.current) releaseSource(image);
    latest.current = [];
    reserved.current = 0;
    setPendingFiles(0);
    setManual([]);
    return count;
  }, []);
  const [galleryImage, setGalleryImage] = useOwnedImage();
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const galleryPending = Boolean(fromId && loadedId !== fromId);
  const galleryRef = fromId && loadedId === fromId ? galleryImage : null;
  const refs = galleryRef ? [galleryRef, ...manual] : manual;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const r of latest.current) releaseSource(r);
      latest.current = [];
    };
  }, []);

  // The handoff is a separate owned slot, so overlapping route changes can
  // replace it without deleting files the user selected on this screen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch only on a new gallery handoff
  useEffect(() => {
    let alive = true;
    setGalleryImage(null);
    setLoadedId(null);
    if (!fromId) return;
    const load = async () => {
      try {
        const item = await getHistory(fromId);
        if (!alive) return;
        if (!item) throw new Error(tr("갤러리에서 참조 이미지를 찾을 수 없습니다."));
        const img = await loadSource(item.blob, REF_EDGE);
        if (!alive) {
          releaseSource(img);
          return;
        }
        setGalleryImage(img);
        toast.info(tr("갤러리 이미지를 스타일 참조에 추가했습니다."));
      } catch (err) {
        if (alive)
          toast.error(err instanceof Error ? err.message : tr("참조 이미지를 읽지 못했습니다."));
      } finally {
        if (alive) setLoadedId(fromId);
      }
    };
    void load();
    return () => {
      alive = false;
    };
  }, [fromId]);

  const add = async (files: File[]) => {
    const room =
      max - latest.current.length - (galleryRef || galleryPending ? 1 : 0) - reserved.current;
    if (room <= 0) return toast.info(tr("참조 이미지는 최대 {0}장입니다.", max));
    const mine = generation.current;
    const active = () => mounted.current && generation.current === mine;
    const selected = files.slice(0, room);
    reserved.current += selected.length;
    setPendingFiles(reserved.current);
    // Decode in sequence: full-size originals may each be much larger than
    // the normalized preview, particularly when several drawings are picked.
    try {
      for (const file of selected) {
        if (!active()) return;
        try {
          const img = await loadSource(file, REF_EDGE);
          if (!active()) {
            releaseSource(img);
            return;
          }
          latest.current = [...latest.current, img];
          setManual(latest.current);
        } catch (err) {
          if (active())
            toast.error(err instanceof Error ? err.message : tr("이미지를 불러오지 못했습니다."));
        }
      }
      if (active() && files.length > room)
        toast.info(tr("참조 이미지는 최대 {0}장입니다. 넘친 이미지는 추가하지 않았습니다.", max));
    } finally {
      if (active()) {
        reserved.current -= selected.length;
        setPendingFiles(reserved.current);
      }
    }
  };

  const remove = (index: number) => {
    if (galleryRef && index === 0) {
      setGalleryImage(null);
      return;
    }
    const i = index - (galleryRef ? 1 : 0);
    releaseSource(latest.current[i]);
    latest.current = latest.current.filter((_, j) => j !== i);
    setManual(latest.current);
  };

  const blobs = () => Promise.all(refs.slice(0, max).map((r) => encodeSource(r, "image/jpeg")));
  return {
    refs,
    add,
    remove,
    clearManual,
    blobs,
    max,
    pending: pendingFiles + Number(galleryPending),
  };
}

export function ReferenceImages({
  state,
  disabled,
}: {
  state: ReturnType<typeof useReferences>;
  disabled?: boolean;
}) {
  const tr = useTranslate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const remaining = state.max - state.refs.length;
  const locked = disabled || state.pending > 0;
  const openLocal = () => inputRef.current?.click();
  return (
    <div className="ref-strip">
      {state.refs.map((r, i) => (
        <div key={r.url} className="ref-item">
          {/* biome-ignore lint/performance/noImgElement: the resized reference is a local object URL */}
          <img src={r.url} alt={tr("참조 {0}", i + 1)} />
          <span className="ref-index">{i < state.max ? i + 1 : tr("전송 제외")}</span>
          <button
            type="button"
            className="ref-remove"
            aria-label={tr("참조 이미지 {0} 제거", i + 1)}
            disabled={disabled}
            onClick={() => state.remove(i)}
          >
            <Icons.X size={12} />
          </button>
        </div>
      ))}
      {remaining > 0 && (
        <div className="ref-add-group">
          <button
            type="button"
            className="btn-tonal btn-xs"
            disabled={locked}
            data-tip={tr("작업물에서 스타일 참조 추가")}
            onClick={() => setOpen(true)}
          >
            <Icons.Grid size={13} /> {tr("작업물")}
          </button>
          <button
            type="button"
            className="btn-secondary btn-xs"
            data-tip={tr("PC 파일에서 스타일 참조 추가")}
            disabled={locked}
            onClick={openLocal}
          >
            <Icons.Upload size={13} /> {tr("파일")}
          </button>
          <span className="num">
            {state.refs.length} / {state.max}
          </span>
        </div>
      )}
      {state.pending > 0 && (
        <span className="hint" role="status">
          {tr("참조 이미지 준비 중…")}
        </span>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length) void state.add(files);
          e.target.value = "";
        }}
      />
      <GalleryPickerModal
        open={open && !locked && remaining > 0}
        multi
        max={remaining}
        title={tr("스타일 참조 추가")}
        onClose={() => setOpen(false)}
        onPick={(files) => void state.add(files)}
        onOpenLocalFile={openLocal}
      />
    </div>
  );
}
