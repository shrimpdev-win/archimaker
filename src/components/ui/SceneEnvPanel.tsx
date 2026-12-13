"use client";

import { useEffect, useRef, useState } from "react";
import { Icons } from "@/components/Icon";
import { useConfirm } from "@/components/shell/Confirm";
import { useTranslate } from "@/components/shell/language";
import { useToast } from "@/components/shell/Toast";
import {
  ChipGroup,
  PanelSection,
  PromptInput,
  RangeField,
  Segmented,
  Switch,
} from "@/components/ui/controls";
import { withTime } from "@/components/ui/SceneTimelineBar";
import {
  deleteCustomEnvPreset,
  exportEnvPresetJson,
  listCustomEnvPresets,
  onCustomEnvPresetsChange,
  parseEnvPresetJson,
  saveCustomEnvPreset,
} from "@/lib/client/envPresets";
import { downloadBlob } from "@/lib/client/image";
import { translate } from "@/lib/i18n";
import {
  BUILTIN_ENV_PRESETS,
  type ColorGrading,
  DEFAULT_SCENE_ENV,
  type EnvironmentPreset,
  formatTimeMinutes,
  type LightKind,
  MAX_ENV_LIGHTS,
  MAX_ENV_WEATHER,
  type SceneEnvironment,
  type SceneLight,
  timePeriodLabel,
  type WeatherEffect,
  type WeatherKind,
} from "@/lib/scene-env";

const SECTIONS = [
  { id: "presets", label: "프리셋" },
  { id: "time", label: "조명·시간" },
  { id: "lights", label: "광원" },
  { id: "weather", label: "날씨" },
  { id: "grading", label: "색감" },
  { id: "ai", label: "AI 실사" },
] as const;
const KINDS = [
  { id: "point", label: "포인트" },
  { id: "spot", label: "스팟(업라이트)" },
  { id: "window", label: "창문 불빛" },
] as const;
const COLORS = [
  ["따뜻한 전구", "#ffba66"],
  ["주백색", "#fff4e0"],
  ["네온 시안", "#4de8ff"],
  ["네온 마젠타", "#ff4db8"],
  ["석양 주황", "#ff7b3b"],
] as const;
const WEATHER = { rain: "비", snow: "눈", fog: "안개", sunbeams: "햇살", leaves: "낙엽" } as const;
const DEPTHS = [
  { id: "back", label: "원경" },
  { id: "mid", label: "중경" },
  { id: "front", label: "전경" },
] as const;
const GRADES: [keyof ColorGrading, string, number, number, "shift" | "gain" | "percent"][] = [
  ["brightness", "밝기", -50, 50, "shift"],
  ["contrast", "대비", 0.5, 1.6, "gain"],
  ["saturation", "채도", 0, 2, "gain"],
  ["temperature", "색온도", -50, 50, "shift"],
  ["vignette", "비네트", 0, 1, "percent"],
  ["fog", "원경 안개", 0, 1, "percent"],
  ["nightGlow", "야간 불빛", 0, 2, "gain"],
  ["grain", "필름 그레인", 0, 1, "percent"],
  ["sharpness", "선명도", 0, 1, "percent"],
];
const gain = (v: number) => `×${v.toFixed(2)}`;
const signed = (v: number) => (v > 0 ? `+${v}` : String(v));

function Percent({
  label,
  value,
  min = 0,
  max = 100,
  onChange,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  onChange: (n: number) => void;
}) {
  return (
    <RangeField
      label={label}
      value={Math.round(value * 100)}
      min={min}
      max={max}
      format={(v) => `${v}%`}
      onChange={(v) => onChange(v / 100)}
    />
  );
}

export function newLight(kind: LightKind, index: number, x: number, y: number): SceneLight {
  return {
    id: crypto.randomUUID(),
    kind,
    name: `${translate(KINDS.find((k) => k.id === kind)?.label ?? kind)} ${index}`,
    x,
    y,
    color: COLORS[0][1],
    radius: kind === "window" ? 0.1 : 0.2,
    intensity: 1,
    depth: 1,
    enabled: true,
  };
}

type EnvProps = { env: SceneEnvironment; onChange: (env: SceneEnvironment) => void };
export type RelightSettings = {
  extraPrompt: string;
  adherence: "strict" | "balanced";
  quality: "standard" | "high";
};

function Presets({ env, onChange }: EnvProps) {
  const tr = useTranslate();
  const [custom, setCustom] = useState<EnvironmentPreset[]>([]);
  const [name, setName] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const confirm = useConfirm();
  useEffect(() => {
    const refresh = () => setCustom(listCustomEnvPresets());
    refresh();
    return onCustomEnvPresetsChange(refresh);
  }, []);
  const active = [...BUILTIN_ENV_PRESETS, ...custom].find((p) => p.id === env.presetId);
  const apply = (p: EnvironmentPreset) => {
    onChange({ ...p.env, presetId: p.id });
    setName("");
  };
  const report = (error: unknown) =>
    toast.error(error instanceof Error ? error.message : tr("프리셋을 처리하지 못했습니다."));
  const store = (preset: Pick<EnvironmentPreset, "name" | "desc" | "env">) => {
    try {
      apply(saveCustomEnvPreset(preset.name, preset.env, preset.desc));
      toast.success(tr("환경 프리셋을 저장했습니다."));
    } catch (error) {
      report(error);
    }
  };
  const remove = async (p: EnvironmentPreset) => {
    if (
      !(await confirm({
        title: tr("프리셋을 삭제할까요?"),
        message: p.name,
        confirmLabel: tr("삭제"),
        tone: "danger",
      }))
    )
      return;
    try {
      deleteCustomEnvPreset(p.id);
    } catch (error) {
      report(error);
    }
  };
  const read = async (file: File) => {
    const field = input.current;
    try {
      const preset = parseEnvPresetJson(await file.text());
      if (field?.isConnected && !field.matches(":disabled")) store(preset);
    } catch (error) {
      report(error);
    }
  };
  const download = () => {
    const title = name.trim() || active?.name || tr("현재 환경");
    try {
      const json = exportEnvPresetJson({ name: title, desc: active?.desc ?? "", env });
      downloadBlob(
        new Blob([json], { type: "application/json" }),
        `${title.replace(/[<>:"/\\|?*]/g, "_")}.json`,
      );
    } catch (error) {
      report(error);
    }
  };
  return (
    <>
      <PanelSection
        label={tr("환경 프리셋")}
        hint={tr("프리셋을 선택하면 조명과 배치한 광원, 날씨, 색감이 함께 바뀝니다.")}
      >
        <div className="lyr-presets">
          {BUILTIN_ENV_PRESETS.map((p) => (
            <button
              type="button"
              className="btn-secondary btn-sm"
              key={p.id}
              data-tip={tr(p.desc)}
              aria-pressed={p.id === env.presetId || (!env.presetId && env === DEFAULT_SCENE_ENV)}
              onClick={() => apply(p)}
            >
              {tr(p.name)}
            </button>
          ))}
        </div>
      </PanelSection>
      <PanelSection label={tr("내 프리셋")}>
        <div className="lyr-input">
          <input
            className="input input-sm"
            value={name}
            aria-label={tr("프리셋 이름")}
            placeholder={tr("프리셋 이름")}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
          />
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={!name.trim()}
            onClick={() => store({ name, env, desc: "" })}
          >
            {tr("현재 환경 저장")}
          </button>
        </div>
        <div className="lyr-actions">
          <button type="button" className="btn-ghost btn-sm" onClick={download}>
            <Icons.Download size={14} />
            {tr("JSON 내보내기")}
          </button>
          <button type="button" className="btn-ghost btn-sm" onClick={() => input.current?.click()}>
            <Icons.Upload size={14} />
            {tr("JSON 불러오기")}
          </button>
          <input
            ref={input}
            hidden
            type="file"
            accept=".json"
            aria-label={tr("환경 JSON 파일")}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void read(file);
            }}
          />
        </div>
        {custom.map((p) => (
          <div key={p.id} className="lyr-input">
            <button
              type="button"
              className="btn-secondary btn-sm lyr-choice"
              aria-pressed={p.id === env.presetId}
              data-tip={p.desc || p.name}
              onClick={() => apply(p)}
            >
              <span className="lyr-label">{p.name}</span>
            </button>
            <button
              type="button"
              className="btn-icon btn-sm"
              aria-label={tr("{0} 프리셋 삭제", p.name)}
              onClick={() => void remove(p)}
            >
              <Icons.Trash size={14} />
            </button>
          </div>
        ))}
      </PanelSection>
    </>
  );
}

function LightSettings({
  light,
  update,
}: {
  light: SceneLight;
  update: (patch: Partial<SceneLight>) => void;
}) {
  const tr = useTranslate();
  return (
    <div className="lyr-settings">
      <div className="lyr-swatches">
        {COLORS.map(([name, color]) => (
          <button
            key={color}
            type="button"
            className="lyr-swatch"
            style={{ backgroundColor: color }}
            aria-label={tr(name)}
            data-tip={tr(name)}
            aria-pressed={light.color === color}
            onClick={() => update({ color })}
          />
        ))}
        <input
          type="color"
          aria-label={tr("광원 색상")}
          value={light.color}
          onChange={(e) => update({ color: e.target.value })}
        />
      </div>
      <Percent
        label={tr("반경")}
        min={5}
        max={80}
        value={light.radius}
        onChange={(radius) => update({ radius })}
      />
      <Percent
        label={tr("세기")}
        max={200}
        value={light.intensity}
        onChange={(intensity) => update({ intensity })}
      />
      <Percent
        label={tr("깊이 위치")}
        value={light.depth}
        onChange={(depth) => update({ depth })}
      />
      <div className="lyr-position">
        <span>{tr("배경 위 0%")}</span>
        <span>{tr("최전경 100%")}</span>
      </div>
    </div>
  );
}

function Weather({ env, onChange }: EnvProps) {
  const tr = useTranslate();
  const [chosen, setChosen] = useState<string>();
  const active = env.weather.find((w) => w.id === chosen) ?? env.weather[0];
  const update = (item: WeatherEffect, patch: Partial<WeatherEffect>) =>
    onChange({ ...env, weather: env.weather.map((w) => (w === item ? { ...w, ...patch } : w)) });
  const add = (kind: WeatherKind) => {
    if (env.weather.length >= MAX_ENV_WEATHER) return;
    const depth =
      DEPTHS.find((d) => !env.weather.some((w) => w.kind === kind && w.depth === d.id))?.id ??
      "front";
    const item: WeatherEffect = {
      id: crypto.randomUUID(),
      kind,
      depth,
      intensity: 0.5,
      size: 1,
      wind: 0,
      enabled: true,
    };
    onChange({ ...env, weather: [...env.weather, item] });
    setChosen(item.id);
  };
  return (
    <PanelSection
      label={tr("날씨·파티클")}
      hint={tr("같은 효과도 여러 번 추가해 거리별로 조절할 수 있습니다.")}
    >
      <div className="chips">
        {(Object.keys(WEATHER) as WeatherKind[]).map((kind) => (
          <button
            key={kind}
            type="button"
            className="chip sm"
            aria-label={tr("{0} 추가", tr(WEATHER[kind]))}
            disabled={env.weather.length >= MAX_ENV_WEATHER}
            onClick={() => add(kind)}
          >
            <Icons.Plus size={12} />
            {tr(WEATHER[kind])}
          </button>
        ))}
      </div>
      {env.weather.map((item, i) => {
        const name = `${tr(WEATHER[item.kind])} ${i + 1}`;
        return (
          <div key={item.id} className="lyr-settings">
            <div className="lyr-input">
              <button
                type="button"
                className="btn-ghost btn-sm lyr-choice"
                aria-expanded={active === item}
                onClick={() => setChosen(item.id)}
              >
                <Icons.Cloud size={15} />
                {name} · {tr(DEPTHS.find((d) => d.id === item.depth)?.label ?? "")}
              </button>
              <Switch
                label={tr("{0} 켜기", name)}
                checked={item.enabled}
                onChange={(enabled) => update(item, { enabled })}
              />
              <button
                type="button"
                className="btn-icon btn-xs"
                aria-label={tr("{0} 삭제", name)}
                onClick={() => onChange({ ...env, weather: env.weather.filter((w) => w !== item) })}
              >
                <Icons.Trash size={14} />
              </button>
            </div>
            {active === item && (
              <>
                <Segmented
                  block
                  label={tr("날씨 깊이")}
                  options={DEPTHS}
                  value={item.depth}
                  onChange={(depth) => update(item, { depth })}
                />
                <Percent
                  label={tr("강도")}
                  value={item.intensity}
                  onChange={(intensity) => update(item, { intensity })}
                />
                <RangeField
                  label={tr("크기")}
                  min={0.3}
                  max={2}
                  step={0.01}
                  value={item.size}
                  format={gain}
                  onChange={(size) => update(item, { size })}
                />
                <RangeField
                  label={tr("바람")}
                  min={-100}
                  max={100}
                  value={Math.round(item.wind * 100)}
                  format={signed}
                  onChange={(v) => update(item, { wind: v / 100 })}
                />
              </>
            )}
          </div>
        );
      })}
    </PanelSection>
  );
}

export function SceneEnvPanel({
  env,
  onChange,
  disabled,
  ready,
  kind,
  setKind,
  placing,
  setPlacing,
  selected,
  setSelected,
  onRelight,
}: EnvProps & {
  disabled: boolean;
  ready: boolean;
  kind: LightKind;
  setKind: (kind: LightKind) => void;
  placing: boolean;
  setPlacing: (placing: boolean) => void;
  selected: string | null;
  setSelected: (id: string) => void;
  onRelight: (settings: RelightSettings) => void;
}) {
  const tr = useTranslate();
  const [section, setSection] = useState<(typeof SECTIONS)[number]["id"]>("presets");
  const [settings, setSettings] = useState<RelightSettings>({
    extraPrompt: "",
    adherence: "strict",
    quality: "standard",
  });
  const { lighting, lights, grading } = env;
  const change = (patch: Partial<SceneEnvironment>) =>
    onChange({ ...env, ...patch, presetId: undefined });
  const update = (item: SceneLight, patch: Partial<SceneLight>) =>
    change({ lights: lights.map((l) => (l === item ? { ...l, ...patch } : l)) });
  const active = lights.find((l) => l.id === selected) ?? lights[0];
  return (
    <fieldset className="lyr-env" disabled={disabled} aria-label={tr("환경 설정")}>
      <div className="lyr-sections">
        <ChipGroup
          options={SECTIONS}
          value={section}
          onChange={(id) => {
            if (id) setSection(id);
            setPlacing(false);
          }}
        />
      </div>
      {section === "presets" && (
        <Presets
          env={env}
          onChange={(next) => {
            setSelected(next.lights[0]?.id ?? "");
            onChange(next);
          }}
        />
      )}
      {section === "time" && (
        <PanelSection
          label={tr("조명·시간")}
          hint={tr("실시간 모드에서 재생하면 1초마다 장면의 시각이 1분씩 흐릅니다.")}
        >
          <Segmented
            block
            label={tr("조명 모드")}
            options={
              [
                { id: "realtime", label: tr("실시간") },
                { id: "fixed", label: tr("고정") },
                { id: "original", label: tr("원본 그대로") },
              ] as const
            }
            value={lighting.mode}
            onChange={(mode) => change({ lighting: { ...lighting, mode } })}
          />
          <RangeField
            label={tr("시각")}
            min={0}
            max={1439}
            value={lighting.timeMinutes}
            format={(v) => `${formatTimeMinutes(v)} · ${tr(timePeriodLabel(v))}`}
            onChange={(v) => change({ lighting: withTime(lighting, v) })}
          />
          <Percent
            label={tr("주변광")}
            max={150}
            value={lighting.ambient}
            onChange={(ambient) =>
              change({ lighting: { ...withTime(lighting, lighting.timeMinutes), ambient } })
            }
          />
          <RangeField
            label={tr("광원 세기")}
            min={0}
            max={2}
            step={0.01}
            value={lighting.lightIntensity}
            format={gain}
            onChange={(lightIntensity) => change({ lighting: { ...lighting, lightIntensity } })}
          />
        </PanelSection>
      )}
      {section === "lights" && (
        <PanelSection
          label={tr("광원 배치")}
          hint={tr("캔버스를 눌러 광원을 추가하고, 마커를 끌거나 방향키로 이동하세요.")}
        >
          <ChipGroup
            size="sm"
            options={KINDS}
            value={kind}
            onChange={(v) => {
              if (v) setKind(v);
            }}
          />
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={!placing && lights.length >= MAX_ENV_LIGHTS}
            aria-pressed={placing}
            onClick={() => setPlacing(!placing)}
          >
            <Icons.Bulb size={14} />
            {tr("캔버스에 광원 찍기")}
          </button>
          {lights.map((l) => (
            <div key={l.id} className="lyr-input">
              <button
                type="button"
                className="btn-icon btn-sm"
                aria-label={tr("{0} 켜기", l.name)}
                aria-pressed={l.enabled}
                onClick={() => update(l, { enabled: !l.enabled })}
              >
                {l.enabled ? <Icons.Eye size={15} /> : <Icons.EyeSlash size={15} />}
              </button>
              <button
                type="button"
                className="btn-secondary btn-sm lyr-choice"
                aria-pressed={l === active}
                onClick={() => setSelected(l.id)}
              >
                <span className="lyr-label">{l.name}</span>
              </button>
              <button
                type="button"
                className="btn-icon btn-sm"
                aria-label={tr("{0} 삭제", l.name)}
                onClick={() => change({ lights: lights.filter((other) => other !== l) })}
              >
                <Icons.Trash size={14} />
              </button>
            </div>
          ))}
          {active && <LightSettings light={active} update={(patch) => update(active, patch)} />}
        </PanelSection>
      )}
      {section === "weather" && <Weather env={env} onChange={(next) => change(next)} />}
      {section === "grading" && (
        <PanelSection
          label={tr("색감·분위기")}
          aside={
            <button
              type="button"
              className="btn-ghost btn-xs"
              onClick={() => change({ grading: DEFAULT_SCENE_ENV.grading })}
            >
              <Icons.Undo size={13} />
              {tr("보정 초기화")}
            </button>
          }
        >
          {GRADES.map(([key, label, min, max, unit]) => {
            const props = {
              label: tr(label),
              value: grading[key],
              onChange: (n: number) => change({ grading: { ...grading, [key]: n } }),
            };
            return unit === "percent" ? (
              <Percent key={key} {...props} />
            ) : (
              <RangeField
                key={key}
                {...props}
                min={min}
                max={max}
                step={unit === "gain" ? 0.01 : 1}
                format={unit === "gain" ? gain : signed}
              />
            );
          })}
        </PanelSection>
      )}
      {section === "ai" && (
        <PanelSection
          label={tr("AI 실사 리라이팅")}
          hint={tr(
            "선택한 이미지 모델에 원본 합성과 현재 환경 미리보기를 함께 보냅니다. Gemini에서는 나노바나나 3을 선택할 수 있습니다.",
          )}
        >
          <PromptInput
            label={tr("추가 환경 지시")}
            rows={3}
            maxLength={800}
            value={settings.extraPrompt}
            onChange={(extraPrompt) => setSettings({ ...settings, extraPrompt })}
            placeholder={tr("빗물에 젖은 아스팔트 반사와 따뜻한 실내 카페 조명 강조 (선택)")}
          />
          <div className="lyr-position">
            {tr("형태 고정")}
            <Segmented
              label={tr("형태 고정")}
              options={
                [
                  { id: "strict", label: tr("엄격") },
                  { id: "balanced", label: tr("균형") },
                ] as const
              }
              value={settings.adherence}
              onChange={(adherence) => setSettings({ ...settings, adherence })}
            />
          </div>
          <div className="lyr-position">
            {tr("품질")}
            <Segmented
              label={tr("환경 품질")}
              options={
                [
                  { id: "standard", label: tr("표준") },
                  { id: "high", label: tr("고품질") },
                ] as const
              }
              value={settings.quality}
              onChange={(quality) => setSettings({ ...settings, quality })}
            />
          </div>
          <button
            type="button"
            className="btn-primary btn-sm"
            disabled={!ready}
            onClick={() => onRelight(settings)}
          >
            <Icons.Sparkles size={14} />
            {tr("AI 실사 환경 적용")}
          </button>
        </PanelSection>
      )}
    </fieldset>
  );
}
