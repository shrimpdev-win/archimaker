"use client";

import {
  type CSSProperties,
  isValidElement,
  type ReactNode,
  useEffect,
  useId,
  useState,
} from "react";
import { type IconName, Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { AspectShape } from "@/components/ui/Glyphs";

type Option<T extends string> = { id: T; label: string };

// Label of the selected option, for collapsed-section summaries.
export function labelOf(
  list: readonly { id: string; label: string }[],
  id: string | undefined,
): string | undefined {
  return id ? list.find((o) => o.id === id)?.label : undefined;
}

// Single-select chip row. With `allowNone`, clicking the active chip clears it.
export function ChipGroup<T extends string>({
  options,
  value,
  onChange,
  allowNone = false,
  disabled = false,
  size,
}: {
  options: readonly Option<T>[];
  value: T | undefined;
  onChange: (v: T | undefined) => void;
  allowNone?: boolean;
  disabled?: boolean;
  size?: "sm";
}) {
  const tr = useTranslate();
  return (
    <div className="chips">
      {options.map((o) => {
        const active = value === o.id;
        return (
          <button
            key={o.id}
            type="button"
            className={`chip ${size ?? ""} ${active ? "active" : ""}`}
            aria-pressed={active}
            disabled={disabled}
            onClick={() => onChange(active && allowNone ? undefined : o.id)}
          >
            {tr(o.label)}
          </button>
        );
      })}
    </div>
  );
}

// Option grid with a pictogram per option (views, lighting, control maps…).
export function TileGroup<T extends string>({
  options,
  value,
  onChange,
  glyph,
  allowNone = false,
  disabled = false,
  columns = 4,
  compact = false,
  label,
}: {
  options: readonly (Option<T> & { title?: string })[];
  value: T | undefined;
  onChange: (v: T | undefined) => void;
  glyph: (id: T) => ReactNode;
  allowNone?: boolean;
  disabled?: boolean;
  columns?: number;
  compact?: boolean;
  label?: string;
}) {
  const tr = useTranslate();
  return (
    <fieldset
      className={`tiles ${compact ? "compact" : ""}`}
      style={{ "--cols": columns } as CSSProperties}
      aria-label={label}
    >
      {options.map((o) => {
        const active = value === o.id;
        return (
          <button
            key={o.id}
            type="button"
            className={`tile ${active ? "active" : ""}`}
            aria-pressed={active}
            data-tip={o.title && tr(o.title)}
            disabled={disabled}
            onClick={() => onChange(active && allowNone ? undefined : o.id)}
          >
            {glyph(o.id)}
            <span className="tile-label">{tr(o.label)}</span>
          </button>
        );
      })}
    </fieldset>
  );
}

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  block = false,
  disabled = false,
  label,
  size,
}: {
  options: readonly { id: T; label: string; title?: string }[];
  value: T;
  onChange: (v: T) => void;
  block?: boolean;
  disabled?: boolean;
  label?: string;
  size?: "sm";
}) {
  const tr = useTranslate();
  return (
    <fieldset className={`segmented ${block ? "block" : ""} ${size ?? ""}`} aria-label={label}>
      {options.map((o) => (
        <button
          key={String(o.id)}
          type="button"
          aria-pressed={value === o.id}
          className={value === o.id ? "active" : ""}
          data-tip={o.title && tr(o.title)}
          disabled={disabled}
          onClick={() => onChange(o.id)}
        >
          {tr(o.label)}
        </button>
      ))}
    </fieldset>
  );
}

// Aspect ratio picker with proportional frames.
export function AspectPicker<T extends string>({
  options,
  value,
  onChange,
  disabled = false,
}: {
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  const tr = useTranslate();
  return (
    <fieldset className="aspect-grid" aria-label={tr("화면 비율")}>
      {options.map((r) => (
        <button
          key={r}
          type="button"
          className={`aspect-opt ${value === r ? "active" : ""}`}
          aria-pressed={value === r}
          disabled={disabled}
          onClick={() => onChange(r)}
        >
          <AspectShape ratio={r} />
          {r}
        </button>
      ))}
    </fieldset>
  );
}

export function RangeField({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  format = (v) => String(v),
  disabled = false,
  className = "",
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
  disabled?: boolean;
  className?: string;
}) {
  const pct = max > min ? ((Math.min(max, Math.max(min, value)) - min) / (max - min)) * 100 : 0;
  // One row: label | hairline slider | value.
  return (
    <label className={`range ${className}`}>
      <span className="range-label">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        aria-valuetext={format(value)}
        disabled={disabled}
        style={{ "--fill": `${pct}%` } as CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="range-value">{format(value)}</span>
    </label>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  desc,
  disabled = false,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  desc?: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  const descText = desc ? textOf(desc) : "";
  // The ⓘ is a button, so it sits beside the <label>, never inside it.
  return (
    <div className={`switch-row ${disabled ? "disabled" : ""}`}>
      <label className="switch-label" htmlFor={id}>
        {label}
      </label>
      {descText ? (
        <InfoTip text={descText} label={label} />
      ) : (
        desc && <span className="switch-desc">{desc}</span>
      )}
      <span className="switch">
        <input
          id={id}
          type="checkbox"
          role="switch"
          aria-checked={checked}
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="switch-track" />
      </span>
    </div>
  );
}

// Textarea with a character counter and an optional footer slot.
export function PromptInput({
  value,
  onChange,
  placeholder,
  rows = 5,
  maxLength = 4000,
  disabled = false,
  footer,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  rows?: number;
  maxLength?: number;
  disabled?: boolean;
  footer?: ReactNode;
  label: string;
}) {
  return (
    <div className={`prompt-field ${disabled ? "disabled" : ""}`}>
      <textarea
        rows={rows}
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        disabled={disabled}
        aria-label={label}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className="prompt-field-foot">
        {footer}
        <span className={`prompt-count ${value.length > maxLength * 0.9 ? "near" : ""}`}>
          {value.length.toLocaleString()} / {maxLength.toLocaleString()}
        </span>
      </div>
    </div>
  );
}

// Inspector property group. Collapsible groups show their current value in
// the header while closed, so nothing hides silently.
export function PanelSection({
  label,
  optional,
  aside,
  hint,
  children,
  collapsible = false,
  defaultOpen = true,
  summary,
  peek,
}: {
  label: string;
  optional?: boolean;
  // Header actions; stay visible while collapsed (e.g. a reset button).
  aside?: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
  // One-line text after the title while collapsed.
  summary?: ReactNode;
  // Body content shown only while collapsed — a richer preview than `summary`.
  peek?: ReactNode;
}) {
  const tr = useTranslate();
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  const isOpen = !collapsible || open;
  // Explanations go behind an ⓘ beside the title; markup that has no plain
  // text (rare) still renders under the body.
  const hintText = hint ? textOf(hint) : "";
  const title = (
    <>
      <span className="section-title">{label}</span>
      {optional && <span className="section-opt">{tr("선택")}</span>}
    </>
  );
  return (
    <section className="section" data-open={isOpen}>
      <div className="section-head">
        {collapsible ? (
          <button
            type="button"
            className="section-toggle"
            aria-expanded={open}
            aria-controls={open ? bodyId : undefined}
            onClick={() => setOpen((v) => !v)}
          >
            <Icons.ChevronDown size={14} className="section-chevron" />
            {title}
            {!open && summary && (
              <span className="section-summary">
                {typeof summary === "string" ? tr(summary) : summary}
              </span>
            )}
          </button>
        ) : (
          title
        )}
        {hintText && <InfoTip text={hintText} label={label} />}
        {aside && <span className="section-aside">{aside}</span>}
      </div>
      {isOpen ? (
        <div className="section-body" id={bodyId}>
          {children}
          {hint && !hintText && <div className="hint">{hint}</div>}
        </div>
      ) : (
        peek && <div className="section-body">{peek}</div>
      )}
    </section>
  );
}

// Plain text of a ReactNode (strings, numbers, fragments and element
// children), for moving a hint into a tooltip.
export function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

// ⓘ with the explanation in a tooltip (focus or hover shows it). Screens show
// names and values; explanations stay out of the layout until asked for.
export function InfoTip({ text, label: labelProp }: { text: string; label?: string }) {
  const tr = useTranslate();
  const label = labelProp ?? tr("설명");
  return (
    <button
      type="button"
      className="info-tip"
      aria-label={`${label}: ${text}`}
      data-tip={text}
      data-tip-toggle
    >
      <Icons.Info size={14} />
    </button>
  );
}

export function Field({
  label,
  aside,
  children,
}: {
  label: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <span className="field-label">
        {label}
        {aside}
      </span>
      {children}
    </div>
  );
}

// Header for scrolling document pages (home, gallery, settings).
export function PageHeader({
  eyebrow,
  title,
  desc,
  actions,
}: {
  eyebrow: string;
  title: string;
  desc?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="page-header">
      <div>
        <div className="page-eyebrow">{eyebrow}</div>
        <h1>{title}</h1>
        {desc && <p className="desc">{desc}</p>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </div>
  );
}

export function EmptyState({
  icon,
  art,
  title,
  children,
  steps,
  actions,
  compact = false,
  fill = false,
}: {
  icon?: IconName;
  art?: ReactNode;
  title: string;
  children?: ReactNode;
  steps?: string[];
  actions?: ReactNode;
  compact?: boolean;
  // Fills the whole canvas (a tool's empty screen) instead of a card.
  fill?: boolean;
}) {
  const I = icon ? Icons[icon] : null;
  return (
    <div className={`empty ${compact ? "compact" : ""} ${fill ? "fill" : ""}`}>
      {art ? (
        <div className="empty-art">{art}</div>
      ) : (
        I && (
          <div className="empty-art">
            <I size={28} />
          </div>
        )
      )}
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {steps && steps.length > 0 && (
        <ol className="empty-steps">
          {steps.map((s, i) => (
            <li key={s} className="empty-step">
              <span className="empty-step-n">{i + 1}</span>
              {s}
            </li>
          ))}
        </ol>
      )}
      {actions && <div className="empty-actions">{actions}</div>}
    </div>
  );
}

export function formatElapsed(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function Elapsed({ since }: { since: number | null }) {
  const [now, setNow] = useState(since ?? 0);
  useEffect(() => {
    if (since === null) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [since]);
  if (since === null) return null;
  return (
    <span className="elapsed">{formatElapsed(Math.max(0, Math.floor((now - since) / 1000)))}</span>
  );
}

export function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="kbd-group">
      {keys.map((k) => (
        <span key={k} className="kbd">
          {k}
        </span>
      ))}
    </span>
  );
}

export const COUNT_OPTIONS = [
  { id: 1, label: "1장" },
  { id: 2, label: "2장" },
  { id: 4, label: "4장" },
] as const;
export type Count = (typeof COUNT_OPTIONS)[number]["id"];
