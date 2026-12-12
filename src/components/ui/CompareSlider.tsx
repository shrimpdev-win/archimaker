"use client";

import { useState } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";

// Before/after wipe. The "after" image is clipped from the left; the invisible
// range input on top provides drag + keyboard control.
export function CompareSlider({
  before,
  after,
  beforeLabel: beforeLabelProp,
  afterLabel: afterLabelProp,
}: {
  before: string;
  after: string;
  beforeLabel?: string;
  afterLabel?: string;
}) {
  const tr = useTranslate();
  const afterLabel = afterLabelProp ?? tr("결과");
  const beforeLabel = beforeLabelProp ?? tr("원본");
  const [pos, setPos] = useState(50);
  return (
    <div className="compare">
      {/* biome-ignore lint/performance/noImgElement: blob: object URLs can't go through next/image */}
      <img src={before} alt={beforeLabel} />
      {/* biome-ignore lint/performance/noImgElement: blob: object URLs can't go through next/image */}
      <img
        className="compare-after"
        src={after}
        alt={afterLabel}
        style={{ clipPath: `inset(0 0 0 ${pos}%)`, objectFit: "contain" }}
      />
      <div className="compare-line" style={{ left: `${pos}%` }}>
        <span className="compare-knob">
          <Icons.Compare size={16} />
        </span>
      </div>
      <span className="compare-tag badge badge-glass" style={{ left: 10 }}>
        {beforeLabel}
      </span>
      <span className="compare-tag badge badge-glass" style={{ right: 10 }}>
        {afterLabel}
      </span>
      <input
        type="range"
        min={0}
        max={100}
        step={0.5}
        value={pos}
        aria-label={tr("원본/결과 비교 위치")}
        onChange={(e) => setPos(Number(e.target.value))}
      />
    </div>
  );
}
