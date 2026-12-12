"use client";

import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";
import { type IconName, Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { Segmented } from "@/components/ui/controls";

// Small, dependency-free charts for the home dashboard. Single series only:
// marks use the accent (--viz-mark), the de-emphasised period uses
// --viz-muted, text always uses ink tokens. Every chart has a table twin.

// 1-2-5 rounding for the top of a count axis.
export function niceCeil(n: number): number {
  if (n <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(n));
  for (const m of [1, 2, 5, 10]) if (m * p >= n) return m * p;
  return 10 * p;
}

export function StatTile({
  icon,
  label,
  value,
  unit,
  text = false,
  foot,
  children,
}: {
  icon: IconName;
  label: string;
  value: ReactNode;
  unit?: string;
  text?: boolean;
  foot?: ReactNode;
  children?: ReactNode;
}) {
  const I = Icons[icon];
  return (
    <div className="stat">
      <div className="stat-label">
        <I size={14} /> {label}
      </div>
      <div className={`stat-value ${text ? "text" : ""}`}>
        {value}
        {unit && <span className="stat-unit">{unit}</span>}
      </div>
      {children}
      {foot && <div className="stat-foot">{foot}</div>}
    </div>
  );
}

// Mini column sparkline: earlier period muted, the current period in accent.
export function SparkBars({ values, current }: { values: number[]; current: number }) {
  const max = Math.max(1, ...values);
  const w = 100 / values.length;
  return (
    <svg className="sparkline" viewBox="0 0 100 26" preserveAspectRatio="none" aria-hidden="true">
      {values.map((v, i) => {
        const h = v === 0 ? 1.2 : Math.max(2.5, (v / max) * 24);
        return (
          <rect
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed-length series
            key={i}
            x={i * w + w * 0.18}
            y={26 - h}
            width={w * 0.64}
            height={h}
            rx={0.8}
            className={`chart-bar ${i < values.length - current ? "muted" : ""}`}
          />
        );
      })}
    </svg>
  );
}

export type ColumnDatum = {
  key: string;
  label: string;
  full: string;
  value: number;
  emphasis?: boolean;
};

export function ColumnChart({
  title,
  subtitle,
  data,
  unit,
}: {
  title: string;
  subtitle?: string;
  data: ColumnDatum[];
  unit: string;
}) {
  const tr = useTranslate();
  const [mode, setMode] = useState<"chart" | "table">("chart");
  const [hover, setHover] = useState<number | null>(null);
  // Roving tabindex: one Tab stop for the whole chart, ←/→/Home/End move
  // between days and show the same tooltip as hovering.
  const [focusIdx, setFocusIdx] = useState(data.length - 1);
  const colsRef = useRef<HTMLUListElement>(null);
  const max = Math.max(0, ...data.map((d) => d.value));
  const top = niceCeil(max);
  const ticks = top >= 4 && top % 2 === 0 ? [0, top / 2, top] : [0, top];
  const peak = max > 0 ? data.findIndex((d) => d.value === max) : -1;
  const hovered = hover !== null ? data[hover] : null;

  return (
    <div className="chart-card">
      <div className="chart-head">
        <div>
          <h3>{title}</h3>
          {subtitle && <p>{subtitle}</p>}
        </div>
        <Segmented
          size="sm"
          label={tr("표시 방식")}
          options={[
            { id: "chart", label: tr("차트") },
            { id: "table", label: tr("표") },
          ]}
          value={mode}
          onChange={setMode}
        />
      </div>
      {mode === "chart" ? (
        <div className="colchart">
          <div className="colchart-grid" aria-hidden="true">
            {ticks.map((t) => (
              <div
                key={t}
                className={`colchart-gridline ${t === 0 ? "base" : ""}`}
                style={{ bottom: `${(t / top) * 100}%` }}
              >
                <span className="colchart-tick">{t}</span>
              </div>
            ))}
          </div>
          <ul
            ref={colsRef}
            className="colchart-cols"
            aria-label={tr("{0} — ←/→로 날짜 이동", title)}
            onKeyDown={(e: KeyboardEvent<HTMLUListElement>) => {
              const next =
                e.key === "ArrowRight"
                  ? Math.min(data.length - 1, focusIdx + 1)
                  : e.key === "ArrowLeft"
                    ? Math.max(0, focusIdx - 1)
                    : e.key === "Home"
                      ? 0
                      : e.key === "End"
                        ? data.length - 1
                        : null;
              if (next === null) return;
              e.preventDefault();
              setFocusIdx(next);
              colsRef.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
            }}
          >
            {data.map((d, i) => (
              <li key={d.key} className="colchart-col">
                <button
                  type="button"
                  className="colchart-hit"
                  tabIndex={i === Math.min(focusIdx, data.length - 1) ? 0 : -1}
                  aria-label={`${d.full}: ${d.value}${unit}`}
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={() => setHover(null)}
                  onFocus={() => {
                    setFocusIdx(i);
                    setHover(i);
                  }}
                  onBlur={() => setHover(null)}
                >
                  <span className="colchart-bar-wrap">
                    <span
                      className={`colchart-bar ${d.value === 0 ? "zero" : ""}`}
                      style={d.value === 0 ? undefined : { height: `${(d.value / top) * 100}%` }}
                    >
                      {i === peak && <span className="colchart-value">{d.value}</span>}
                    </span>
                  </span>
                  <span className={`colchart-label ${d.emphasis ? "today" : ""}`}>
                    {tr(d.label)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {hovered && hover !== null && (
            <div
              className="chart-tip"
              style={{
                left: `calc(28px + (100% - 28px) * ${(hover + 0.5) / data.length})`,
                top: `calc(16px + (100% - 38px) * ${1 - hovered.value / top})`,
              }}
            >
              <strong>
                {hovered.value}
                {unit}
              </strong>
              {hovered.full}
            </div>
          )}
        </div>
      ) : (
        <div className="chart-table-wrap">
          <table className="chart-table">
            <thead>
              <tr>
                <th>{tr("날짜")}</th>
                <th style={{ textAlign: "right" }}>{tr("생성")}</th>
              </tr>
            </thead>
            <tbody>
              {[...data].reverse().map((d) => (
                <tr key={d.key}>
                  <td>{d.full}</td>
                  <td className="n">
                    {d.value}
                    {unit}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function HBarList({
  title,
  subtitle,
  rows,
  unit,
}: {
  title: string;
  subtitle?: string;
  rows: { key: string; label: string; value: number }[];
  unit: string;
}) {
  const tr = useTranslate();
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="chart-card">
      <div className="chart-head">
        <div>
          <h3>{title}</h3>
          {subtitle && <p>{subtitle}</p>}
        </div>
      </div>
      <ul className="hbar-list" aria-label={title}>
        {rows.map((r) => (
          <li key={r.key} className="hbar">
            <span className="hbar-label">{tr(r.label)}</span>
            <span className="hbar-track" aria-hidden="true">
              <span
                className={`hbar-bar ${r.value === 0 ? "zero" : ""}`}
                style={{ width: r.value === 0 ? 2 : `${(r.value / max) * 100}%` }}
              />
            </span>
            <span className="hbar-value">
              {r.value}
              <span className="sr-only">{unit}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
