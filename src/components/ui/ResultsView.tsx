"use client";

import { type CSSProperties, type ReactNode, useState } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { CompareSlider } from "@/components/ui/CompareSlider";
import { Elapsed, EmptyState, Segmented } from "@/components/ui/controls";
import { ArtCompose } from "@/components/ui/Illustrations";
import { Lightbox } from "@/components/ui/Lightbox";
import { SendToMenu } from "@/components/ui/SendToMenu";
import { UnsavedResults } from "@/components/ui/UnsavedResults";
import { UpscaleButton } from "@/components/ui/UpscaleButton";
import { Frame } from "@/components/ui/workspace";
import type { ResultItem, ResultMeta } from "@/hooks/useResults";
import { useSaveImage } from "@/hooks/useSaveImage";
import { extensionFor } from "@/lib/client/image";

type Props = {
  title?: string;
  tool: string; // current tool path, excluded from "send to"
  items: ResultItem[];
  meta: ResultMeta | null;
  busy: boolean;
  startedAt: number | null;
  expected: number;
  localProcessing?: boolean;
  onCancel: () => void;
  // When set, a single result is shown as a before/after wipe.
  beforeUrl?: string;
  // Requested output ratio ("16:9"), used to shape the rendering placeholder.
  aspectRatio?: string;
  // `className` matches the surrounding buttons (overlay vs. toolbar style).
  extraActions?: (item: ResultItem, className: string) => ReactNode;
  emptyTitle: string;
  emptyText: string;
  emptyArt?: ReactNode;
  emptySteps?: string[];
  emptyCompact?: boolean;
};

const VIEW_OPTIONS = [
  { id: "compare", label: "원본 비교" },
  { id: "result", label: "결과만" },
] as const;

function filename(item: ResultItem, i: number) {
  // Local wall-clock time — toISOString() is UTC and reads 9 hours off in KST.
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
  return `archimaker-${stamp}-${i + 1}.${extensionFor(item.blob.type)}`;
}

function ratioVar(aspect: string | undefined): CSSProperties | undefined {
  if (!aspect) return undefined;
  const [w, h] = aspect.split(":").map(Number);
  return w && h ? ({ "--ar": `${w} / ${h}` } as CSSProperties) : undefined;
}

export function ResultsView(p: Props) {
  const tr = useTranslate();
  const save = useSaveImage();
  const [zoom, setZoom] = useState<number | null>(null);
  const [view, setView] = useState<"compare" | "result">("compare");
  const zoomed = zoom !== null ? p.items[zoom] : undefined;

  if (p.busy) {
    return (
      <Frame
        busy
        title={
          <>
            <span className="spinner sm" /> {p.localProcessing ? tr("보정 중") : tr("생성 중")}{" "}
            <Elapsed since={p.startedAt} />
          </>
        }
        meta={p.localProcessing ? tr("1장 · AI 호출 없이 처리") : tr("{0}장 요청", p.expected)}
        actions={
          <button type="button" className="btn-secondary btn-sm" onClick={p.onCancel}>
            <Icons.X size={14} /> {tr("취소")}
          </button>
        }
      >
        <div className={`result-grid ${p.expected === 1 ? "single" : ""}`}>
          {Array.from({ length: p.expected }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
            <div key={i} className="render-card" style={ratioVar(p.aspectRatio)}>
              <span className="spinner lg" />
              <span className="render-label">
                {p.localProcessing
                  ? tr("이미지의 수직선을 보정하는 중")
                  : tr("모델이 이미지를 그리는 중")}
              </span>
              <span className="render-sub">
                {p.expected > 1 ? `${i + 1} / ${p.expected} · ` : ""}
                {p.aspectRatio ?? tr("자동 비율")}
              </span>
            </div>
          ))}
        </div>
      </Frame>
    );
  }

  if (p.items.length === 0) {
    if (!p.emptyTitle) return null;
    return (
      <EmptyState
        art={p.emptyArt ?? <ArtCompose />}
        title={p.emptyTitle}
        steps={p.emptySteps}
        compact={p.emptyCompact}
        fill={!p.emptyCompact}
      >
        {p.emptyText}
      </EmptyState>
    );
  }

  const canCompare = Boolean(p.beforeUrl) && p.items.length === 1;
  const showCompare = canCompare && view === "compare";
  const first = p.items[0];

  return (
    <Frame
      icon="Photo"
      title={
        <>
          {p.title ?? tr("결과")}
          <span className="badge badge-mute">
            {p.items.length}
            {tr("장")}
          </span>
        </>
      }
      meta={p.meta?.model}
      actions={
        canCompare && (
          <Segmented
            options={VIEW_OPTIONS}
            value={view}
            onChange={setView}
            size="sm"
            label={tr("결과 보기 방식")}
          />
        )
      }
    >
      <UnsavedResults blobs={p.items.filter((item) => item.id === null).map((item) => item.blob)} />
      {p.meta?.warnings?.map((warning) => (
        <p key={warning} className="notice">
          {warning}
        </p>
      ))}
      {showCompare && p.beforeUrl ? (
        <>
          <CompareSlider before={p.beforeUrl} after={first.url} />
          <div className="result-actions-row">
            <ItemActions
              {...p}
              item={first}
              index={0}
              onZoom={() => setZoom(0)}
              onSave={save}
              plain
            />
          </div>
        </>
      ) : (
        <div className={`result-grid ${p.items.length === 1 ? "single" : ""}`}>
          {p.items.map((item, i) => (
            <div key={item.url} className="result-card">
              <button
                type="button"
                className="result-open"
                onClick={() => setZoom(i)}
                aria-label={tr("결과 {0} 크게 보기", i + 1)}
              >
                {/* biome-ignore lint/performance/noImgElement: blob: object URLs can't go through next/image */}
                <img src={item.url} alt={tr("결과 {0}", i + 1)} />
              </button>
              {p.items.length > 1 && (
                <span className="badge badge-glass result-index">#{i + 1}</span>
              )}
              <span className="badge badge-glass result-dims">
                {item.width}×{item.height}
              </span>
              <div className="result-actions">
                <ItemActions {...p} item={item} index={i} onZoom={() => setZoom(i)} onSave={save} />
              </div>
            </div>
          ))}
        </div>
      )}

      {p.meta && (
        <details className="prompt-used">
          <summary>
            <Icons.Chevron size={12} /> {tr("모델에 전달된 프롬프트")}
          </summary>
          <pre>{p.meta.prompt}</pre>
        </details>
      )}

      {zoomed && zoom !== null && (
        <Lightbox
          src={zoomed.url}
          title={tr("결과 {0}", zoom + 1)}
          meta={`${zoomed.width}×${zoomed.height} · ${p.meta?.model ?? ""}`}
          onClose={() => setZoom(null)}
          nav={{
            index: zoom,
            total: p.items.length,
            onPrev: () => setZoom(Math.max(0, zoom - 1)),
            onNext: () => setZoom(Math.min(p.items.length - 1, zoom + 1)),
          }}
          actions={
            <>
              {zoomed.id && <SendToMenu historyId={zoomed.id} exclude={p.tool} direction="down" />}
              <button
                type="button"
                className="glass-btn"
                onClick={() => void save(zoomed.blob, filename(zoomed, zoom))}
              >
                <Icons.Download size={14} /> {tr("파일로 저장")}
              </button>
            </>
          }
        />
      )}
    </Frame>
  );
}

function ItemActions(
  p: Props & {
    item: ResultItem;
    index: number;
    onZoom: () => void;
    onSave: (blob: Blob, name: string) => Promise<void>;
    plain?: boolean;
  },
) {
  const tr = useTranslate();
  const cls = p.plain ? "btn-secondary btn-sm" : "glass-btn";
  return (
    <>
      {p.extraActions?.(p.item, cls)}
      <button type="button" className={cls} onClick={p.onZoom}>
        <Icons.Expand size={14} /> {tr("크게")}
      </button>
      <button
        type="button"
        className={cls}
        onClick={() => void p.onSave(p.item.blob, filename(p.item, p.index))}
      >
        <Icons.Download size={14} /> {tr("저장")}
      </button>
      <UpscaleButton item={p.item} className={cls} fileName={() => filename(p.item, p.index)} />
      {p.item.id && <SendToMenu historyId={p.item.id} exclude={p.tool} className={cls} />}
    </>
  );
}
