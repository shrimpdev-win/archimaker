"use client";

import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import {
  ENTOURAGE_KINDS,
  formatMeters,
  kindOf,
  NOTE_MAX,
  type Placement,
  placementBox,
  positionLabel,
  type Scene,
  type Size,
} from "@/lib/entourage";

function KindIllustration({ kind, className }: { kind: string; className: string }) {
  return (
    // biome-ignore lint/performance/noImgElement: bundled transparent thumbnails load directly from the static export.
    <img
      className={className}
      src={`/entourage/${kind}.png`}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  );
}

// Kind palette: what the next click on the ground places.
export function EntouragePalette({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (id: string) => void;
  disabled: boolean;
}) {
  const tr = useTranslate();
  return (
    <fieldset className="ent-palette" aria-label={tr("배치할 종류")}>
      {ENTOURAGE_KINDS.map((k) => (
        <button
          key={k.id}
          type="button"
          className={`ent-kind ${value === k.id ? "active" : ""}`}
          aria-pressed={value === k.id}
          disabled={disabled}
          onClick={() => onChange(k.id)}
        >
          <KindIllustration kind={k.id} className="ent-kind-shape" />
          <span className="ent-kind-label">{tr(k.label)}</span>
          <span className="ent-kind-height">{formatMeters(k.heightM)}</span>
        </button>
      ))}
    </fieldset>
  );
}

// Placed objects: select, change kind, add a note, delete.
export function EntourageList({
  placements,
  scene,
  size,
  selectedId,
  disabled,
  onSelect,
  onChange,
  onRemove,
}: {
  placements: Placement[];
  scene: Scene;
  size: Size;
  selectedId: string | null;
  disabled: boolean;
  onSelect: (id: string) => void;
  onChange: (id: string, patch: Partial<Pick<Placement, "kind" | "note">>) => void;
  onRemove: (id: string) => void;
}) {
  const tr = useTranslate();
  if (!placements.length) {
    return <p className="hint ent-empty">{tr("아직 배치한 것이 없습니다.")}</p>;
  }
  return (
    <ol className="ent-list">
      {placements.map((p, i) => {
        const placed = placementBox(p, scene, size);
        const kind = kindOf(p.kind);
        const n = i + 1;
        const status =
          placed.box.h <= 0
            ? { cls: "bad", text: tr("눈높이 선 위 — 아래로 옮기세요") }
            : placed.tooSmall
              ? { cls: "warn", text: tr("너무 작음 ({0}px)", Math.round(placed.box.h)) }
              : placed.isClipped
                ? { cls: "", text: tr("이미지 밖으로 잘림") }
                : null;
        return (
          <li key={p.id} className={`ent-row ${p.id === selectedId ? "selected" : ""}`}>
            <button
              type="button"
              className="ent-row-main"
              aria-pressed={p.id === selectedId}
              aria-label={tr("{0}번 선택: {1} · {2}", n, tr(kind.label), positionLabel(p, scene))}
              onClick={() => onSelect(p.id)}
            >
              <span className="ent-row-num" aria-hidden="true">
                {n}
              </span>
              <KindIllustration kind={kind.id} className="ent-row-shape" />
              <span className="ent-row-text">
                <span className="ent-row-title">{tr(kind.label)}</span>
                <span className="ent-row-meta">
                  {positionLabel(p, scene)}
                  {placed.box.h > 0 && ` · ${Math.round(placed.box.h)}px`}
                </span>
                {status && <span className={`ent-row-status ${status.cls}`}>{status.text}</span>}
              </span>
            </button>
            <button
              type="button"
              className="btn-icon btn-xs"
              aria-label={tr("{0}번 삭제", n)}
              data-tip={tr("삭제 (Delete)")}
              disabled={disabled}
              onClick={() => onRemove(p.id)}
            >
              <Icons.Trash size={14} />
            </button>
            {p.id === selectedId && (
              <div className="ent-row-edit">
                <select
                  className="input input-sm"
                  aria-label={tr("{0}번 종류", n)}
                  value={kind.id}
                  disabled={disabled}
                  onChange={(e) => onChange(p.id, { kind: e.target.value })}
                >
                  {ENTOURAGE_KINDS.map((k) => (
                    <option key={k.id} value={k.id}>
                      {tr(k.label)} ({formatMeters(k.heightM)})
                    </option>
                  ))}
                </select>
                <input
                  className="input input-sm"
                  type="text"
                  aria-label={tr("{0}번 메모", n)}
                  placeholder={tr("메모(선택) 예) 빨간 코트를 입은 여성")}
                  maxLength={NOTE_MAX}
                  value={p.note}
                  disabled={disabled}
                  onChange={(e) => onChange(p.id, { note: e.target.value })}
                />
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
