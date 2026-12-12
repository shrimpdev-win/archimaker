"use client";

import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";

export type LayerRow = {
  key: string;
  name: string;
  coverage: string;
  visible: boolean;
  note?: string;
  opacity: number;
  thumbUrl?: string;
};

export function LayerList({
  rows,
  selected,
  solo,
  onSolo,
  onToggle,
  onSelect,
  disabled = false,
}: {
  rows: LayerRow[];
  selected: string | null;
  solo: string | null;
  onSolo: (key: string) => void;
  onToggle: (key: string) => void;
  onSelect: (key: string) => void;
  disabled?: boolean;
}) {
  const tr = useTranslate();
  return (
    <ul className="lyr-list" aria-label={tr("레이어 목록")}>
      {rows.map((row) => {
        const active = row.key === selected;
        return (
          <li
            key={row.key}
            className={`lyr-row${active ? " active" : ""}`}
            data-hidden={!row.visible}
          >
            <button
              type="button"
              className="lyr-eye"
              aria-pressed={row.visible}
              aria-label={tr("{0} 레이어 보기", row.name)}
              data-tip={row.visible ? tr("보이는 중 · 눌러서 숨기기") : tr("숨김 · 눌러서 보이기")}
              disabled={disabled}
              onClick={() => onToggle(row.key)}
            >
              {row.visible ? <Icons.Eye size={16} /> : <Icons.EyeSlash size={16} />}
            </button>
            <button
              type="button"
              className="lyr-name"
              data-tip={row.name}
              aria-pressed={active}
              disabled={disabled}
              onClick={() => onSelect(row.key)}
            >
              {row.thumbUrl && (
                // biome-ignore lint/performance/noImgElement: local canvas thumbnail
                <img className="lyr-thumb" src={row.thumbUrl} width={36} height={28} alt="" />
              )}
              <span className="lyr-caption">
                <span className="lyr-label">{row.name}</span>
                <span className="lyr-pct">
                  {row.note && <span className="lyr-note">{row.note}</span>}
                  {Math.round(row.opacity * 100)}
                  {tr("% · 면적")} {row.coverage}
                </span>
              </span>
            </button>
            <button
              type="button"
              className="lyr-eye lyr-solo"
              aria-pressed={solo === row.key}
              disabled={disabled}
              onClick={() => onSolo(row.key)}
              data-tip={solo === row.key ? tr("이전 보기 복원") : tr("이 레이어만 보기")}
              aria-label={tr("{0} 단독 보기", row.name)}
            >
              S
            </button>
          </li>
        );
      })}
    </ul>
  );
}
