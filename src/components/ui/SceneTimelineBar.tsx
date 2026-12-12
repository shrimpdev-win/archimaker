"use client";

import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { formatTimeMinutes, type SceneLighting, timePeriodLabel } from "@/lib/scene-env";

export function withTime(lighting: SceneLighting, timeMinutes: number): SceneLighting {
  return { ...lighting, timeMinutes, mode: lighting.mode === "original" ? "fixed" : lighting.mode };
}

export function SceneTimelineBar({
  lighting,
  playing,
  compare,
  disabled,
  onPlay,
  onCompare,
  onTime,
}: {
  lighting: SceneLighting;
  playing: boolean;
  compare: boolean;
  disabled: boolean;
  onPlay: () => void;
  onCompare: () => void;
  onTime: (time: number) => void;
}) {
  const tr = useTranslate();
  const time = formatTimeMinutes(lighting.timeMinutes);
  const period =
    lighting.mode === "original" || compare ? tr("원본") : timePeriodLabel(lighting.timeMinutes);
  const PlayIcon = playing ? Icons.Pause : Icons.Play;
  return (
    <div className="lyr-timeline">
      <button
        type="button"
        className="btn-icon btn-sm"
        disabled={disabled || compare}
        aria-label={playing ? tr("일시정지") : tr("재생")}
        onClick={onPlay}
        data-tip={playing ? tr("일시정지") : tr("날씨 재생 · 실시간 모드에서는 시각도 흐릅니다")}
      >
        <PlayIcon size={16} />
      </button>
      <time>{time}</time>
      <input
        aria-label={tr("타임라인 시각")}
        type="range"
        min={0}
        max={1439}
        value={lighting.timeMinutes}
        aria-valuetext={time}
        disabled={disabled}
        onChange={(e) => onTime(e.target.valueAsNumber)}
      />
      <span>{tr(period)}</span>
      <button
        type="button"
        className="btn-secondary btn-sm"
        aria-pressed={compare}
        onClick={onCompare}
        disabled={disabled}
      >
        <Icons.Compare size={14} />
        {tr("원본 비교")}
      </button>
    </div>
  );
}
