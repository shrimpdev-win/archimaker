import { z } from "zod";
import { translate } from "@/lib/i18n";

export type LightingMode = "original" | "fixed" | "realtime";
export type LightKind = "point" | "spot" | "window";
export type WeatherKind = "rain" | "snow" | "fog" | "sunbeams" | "leaves";
export type DepthBand = "back" | "mid" | "front";

export type SceneLight = {
  id: string;
  name: string;
  kind: LightKind;
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  radius: number; // normalized 0.05..0.8 (fraction of max(w,h))
  intensity: number; // 0..2
  color: string; // "#rrggbb"
  depth: number; // 0 (behind all props, over background) .. 1 (front-most)
  enabled: boolean;
};

export type WeatherEffect = {
  id: string;
  kind: WeatherKind;
  intensity: number; // 0..1 (density / opacity)
  size: number; // 0.3..2.0 (streak length / flake size)
  wind: number; // -1..1 (slant left/right)
  depth: DepthBand; // where to interleave among layers
  enabled: boolean;
};

export type ColorGrading = {
  brightness: number; // -50..50 (default 0)
  contrast: number; // 0.5..1.6 (default 1)
  saturation: number; // 0..2 (default 1)
  temperature: number; // -50..50 (default 0; negative=cool blue, positive=warm amber)
  vignette: number; // 0..1 (default 0)
  fog: number; // 0..1 (distance depth haze, default 0)
  nightGlow: number; // 0..2 (bright window/sign glow, default 0)
  grain: number; // 0..1 (film grain, default 0)
  sharpness: number; // 0..1 (unsharp mask, default 0)
};

export type SceneLighting = {
  mode: LightingMode; // "original" | "fixed" | "realtime"
  timeMinutes: number; // 0..1439 (e.g. 735 = 12:15, 1252 = 20:52)
  ambient: number; // 0..1.5 (default 1)
  lightIntensity: number; // 0..2 (multiplier for all placed lights, default 1)
};

export type SceneEnvironment = {
  v: 1;
  presetId?: string;
  lighting: SceneLighting;
  lights: SceneLight[];
  weather: WeatherEffect[];
  grading: ColorGrading;
};

export type EnvironmentPreset = {
  id: string;
  name: string;
  category: "day" | "dusk" | "night" | "weather" | "custom";
  desc: string;
  env: SceneEnvironment;
};

const unit = z.number().min(0).max(1);
const gain = z.number().min(0).max(2);
const shift = z.number().min(-50).max(50);
const id = z.string().trim().min(1);
const lightingSchema = z.strictObject({
  mode: z.enum(["original", "fixed", "realtime"]),
  timeMinutes: z.number().int().min(0).max(1439),
  ambient: z.number().min(0).max(1.5),
  lightIntensity: gain,
});
const lightSchema = z.strictObject({
  id,
  name: z.string(),
  kind: z.enum(["point", "spot", "window"]),
  x: unit,
  y: unit,
  radius: z.number().min(0.05).max(0.8),
  intensity: gain,
  color: z.string().regex(/^#[a-f\d]{6}$/i),
  depth: unit,
  enabled: z.boolean(),
});
const weatherSchema = z.strictObject({
  id,
  kind: z.enum(["rain", "snow", "fog", "sunbeams", "leaves"]),
  intensity: unit,
  size: z.number().min(0.3).max(2),
  wind: z.number().min(-1).max(1),
  depth: z.enum(["back", "mid", "front"]),
  enabled: z.boolean(),
});
const gradingSchema = z.strictObject({
  brightness: shift,
  contrast: z.number().min(0.5).max(1.6),
  saturation: gain,
  temperature: shift,
  vignette: unit,
  fog: unit,
  nightGlow: gain,
  grain: unit,
  sharpness: unit,
});

export const MAX_ENV_LIGHTS = 12;
export const MAX_ENV_WEATHER = 8;

function distinctIds(items: { id: string }[]) {
  return new Set(items.map((item) => item.id)).size === items.length;
}

export const SceneEnvironmentSchema: z.ZodType<SceneEnvironment> = z.strictObject({
  v: z.literal(1),
  presetId: id.optional(),
  lighting: lightingSchema,
  lights: z.array(lightSchema).max(MAX_ENV_LIGHTS).refine(distinctIds),
  weather: z.array(weatherSchema).max(MAX_ENV_WEATHER).refine(distinctIds),
  grading: gradingSchema,
});

export const DEFAULT_SCENE_ENV: SceneEnvironment = {
  v: 1,
  lighting: { mode: "original", timeMinutes: 720, ambient: 1, lightIntensity: 1 },
  lights: [],
  weather: [],
  grading: {
    brightness: 0,
    contrast: 1,
    saturation: 1,
    temperature: 0,
    vignette: 0,
    fog: 0,
    nightGlow: 0,
    grain: 0,
    sharpness: 0,
  },
};

export function cloneSceneEnvironment(env: SceneEnvironment): SceneEnvironment {
  return {
    ...env,
    lighting: { ...env.lighting },
    grading: { ...env.grading },
    lights: env.lights.map((light) => ({ ...light })),
    weather: env.weather.map((effect) => ({ ...effect })),
  };
}

function weather(
  kind: WeatherKind,
  depth: DepthBand,
  intensity: number,
  size: number,
  wind: number,
): WeatherEffect {
  return { id: `${kind}-${depth}`, kind, depth, intensity, size, wind, enabled: true };
}

function preset(
  id: string,
  name: string,
  category: EnvironmentPreset["category"],
  desc: string,
  timeMinutes: number,
  ambient: number,
  grading: Partial<ColorGrading>,
  effects: WeatherEffect[] = [],
  lights: SceneLight[] = [],
): EnvironmentPreset {
  return {
    id,
    name,
    category,
    desc,
    env: {
      v: 1,
      presetId: id,
      lighting: { mode: "fixed", timeMinutes, ambient, lightIntensity: 1 },
      grading: { ...DEFAULT_SCENE_ENV.grading, ...grading },
      weather: effects,
      lights,
    },
  };
}

export const BUILTIN_ENV_PRESETS: readonly EnvironmentPreset[] = [
  {
    id: "original",
    name: "원본 그대로",
    category: "day",
    desc: "원본의 빛과 색을 유지합니다.",
    env: cloneSceneEnvironment(DEFAULT_SCENE_ENV),
  },
  preset(
    "bright-noon",
    "맑은 한낮",
    "day",
    "밝은 자연광과 가벼운 햇살로 외벽의 질감을 살립니다.",
    735,
    1.04,
    { contrast: 1.03, saturation: 1.04, sharpness: 0.18 },
    [weather("sunbeams", "back", 0.24, 0.85, 0.25)],
  ),
  preset(
    "golden-hour",
    "골든아워 노을",
    "dusk",
    "낮은 황금빛 햇살과 옅은 연무가 겹치는 저녁입니다.",
    1065,
    1,
    { temperature: 28, contrast: 1.08, saturation: 1.12, fog: 0.08 },
    [weather("sunbeams", "mid", 0.58, 1.25, 0.6)],
  ),
  preset(
    "blue-hour",
    "블루아워 황혼",
    "dusk",
    "푸른 잔광 속 현관의 따뜻한 조명을 강조합니다.",
    1160,
    0.72,
    { temperature: -20, nightGlow: 0.7, fog: 0.14 },
    [],
    [
      {
        id: "entry",
        name: "현관 조명",
        kind: "point",
        x: 0.54,
        y: 0.67,
        radius: 0.19,
        intensity: 1.25,
        color: "#ffb96b",
        depth: 0.55,
        enabled: true,
      },
    ],
  ),
  preset(
    "neon-rain-night",
    "네온 야경 · 비",
    "night",
    "비 내리는 밤, 짙은 그림자와 번지는 간판 불빛을 살립니다.",
    1252,
    0.55,
    {
      contrast: 1.08,
      saturation: 1.14,
      vignette: 0.35,
      nightGlow: 0.85,
      grain: 0.06,
      sharpness: 0.5,
    },
    [weather("rain", "mid", 0.7, 0.85, -0.32), weather("rain", "front", 0.48, 1.4, -0.38)],
  ),
  preset(
    "winter-snow",
    "겨울 설경",
    "weather",
    "차가운 겨울 아침, 거리와 눈앞에 크기가 다른 눈송이가 내립니다.",
    630,
    1.03,
    { temperature: -16, fog: 0.18, saturation: 0.82, brightness: 5 },
    [weather("snow", "mid", 0.65, 0.85, 0.18), weather("snow", "front", 0.45, 1.4, 0.24)],
  ),
  preset(
    "morning-mist",
    "새벽 안개",
    "weather",
    "새벽빛과 낮게 흐르는 안개가 멀리 있는 건물의 윤곽을 부드럽게 합니다.",
    370,
    1.05,
    { contrast: 0.84, saturation: 0.8, fog: 0.42 },
    [weather("fog", "back", 0.72, 1.35, 0.16), weather("fog", "mid", 0.44, 0.9, 0.23)],
  ),
  preset(
    "rainy-overcast",
    "비 오는 흐린 낮",
    "weather",
    "채도를 낮춘 흐린 하늘 아래 비가 비스듬히 내립니다.",
    870,
    0.86,
    { temperature: -12, saturation: 0.85, contrast: 1.06, fog: 0.2 },
    [weather("rain", "front", 0.58, 0.94, 0.38)],
  ),
];

const gradeKeys = Object.keys(DEFAULT_SCENE_ENV.grading) as (keyof ColorGrading)[];

export function isDefaultEnvironment(env: SceneEnvironment): boolean {
  return (
    env.lighting.mode === "original" &&
    !env.lights.some((l) => l.enabled) &&
    !env.weather.some((w) => w.enabled) &&
    gradeKeys.every((k) => env.grading[k] === DEFAULT_SCENE_ENV.grading[k])
  );
}

function record(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

// Stored projects can predate individual fields. Reuse the import schema's bounds
// while recovering only recognized properties, never arbitrary keys from disk.
function recover(shape: Record<string, z.ZodType>, raw: unknown) {
  const input = record(raw);
  const result: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(shape)) {
    let value = input[key];
    if (value === undefined) continue;
    if (field instanceof z.ZodNumber && typeof value === "number" && Number.isFinite(value)) {
      value = Math.max(
        field.minValue ?? -Infinity,
        Math.min(field.maxValue ?? Infinity, field.isInt ? Math.round(value) : value),
      );
    }
    const parsed = field.safeParse(value);
    if (parsed.success) result[key] = parsed.data;
  }
  return result;
}

function recoverList<T extends z.ZodObject>(schema: T, raw: unknown, limit: number): z.output<T>[] {
  if (!Array.isArray(raw)) return [];
  const result: z.output<T>[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, limit)) {
    const parsed = schema.safeParse({ enabled: true, ...recover(schema.shape, item) });
    if (!parsed.success) continue;
    const key = parsed.data.id;
    if (typeof key !== "string" || seen.has(key)) continue;
    seen.add(key);
    result.push(parsed.data);
  }
  return result;
}

export function normalizeSceneEnvironment(raw: unknown): SceneEnvironment {
  const env = record(raw);
  const presetId = id.safeParse(env.presetId);
  return SceneEnvironmentSchema.parse({
    v: 1,
    ...(presetId.success ? { presetId: presetId.data } : {}),
    lighting: { ...DEFAULT_SCENE_ENV.lighting, ...recover(lightingSchema.shape, env.lighting) },
    grading: { ...DEFAULT_SCENE_ENV.grading, ...recover(gradingSchema.shape, env.grading) },
    lights: recoverList(lightSchema, env.lights, MAX_ENV_LIGHTS),
    weather: recoverList(weatherSchema, env.weather, MAX_ENV_WEATHER),
  });
}

function minute(value: number) {
  return Number.isFinite(value) ? Math.max(0, Math.min(1439, Math.round(value))) : 0;
}

export function formatTimeMinutes(minutes: number): string {
  const m = minute(minutes);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

const periods = [
  [300, "심야", "deep night", "sun well below the horizon"],
  [420, "새벽", "dawn", "sun near the horizon, diffuse first light"],
  [660, "아침", "morning", "low to rising sun, elongated shadows"],
  [960, "낮", "daylight", "high sun, short shadows"],
  [1110, "노을", "golden hour", "low setting sun, long raking shadows"],
  [1230, "황혼", "blue hour", "sun just below the horizon, soft skylight"],
  [1440, "밤", "night", "sun below the horizon, no direct sunlight"],
] as const;

function period(minutes: number) {
  const m = minute(minutes);
  return periods.find(([end]) => m < end)!;
}

export function timePeriodLabel(minutes: number): string {
  return translate(period(minutes)[1]);
}

const weatherNames: Record<WeatherKind, string> = {
  rain: "비",
  snow: "눈",
  fog: "안개",
  sunbeams: "햇살",
  leaves: "낙엽",
};

export function summarizeSceneEnvironment(env: SceneEnvironment): string {
  if (isDefaultEnvironment(env)) return translate("원본 그대로");
  const { mode, timeMinutes } = env.lighting;
  const parts = [
    mode === "original"
      ? translate("원본 조명")
      : `${timePeriodLabel(timeMinutes)} ${formatTimeMinutes(timeMinutes)}`,
  ];
  const effects = new Set(
    env.weather.filter((w) => w.enabled).map((w) => translate(weatherNames[w.kind])),
  );
  if (env.grading.fog && effects.size === 0) effects.add(translate("안개"));
  parts.push(...effects);
  const count = env.lights.filter((l) => l.enabled).length;
  if (count) parts.push(translate("광원 {0}", count));
  if (parts.length === 1 && mode === "original") parts.push(translate("색감 보정"));
  return parts.join(" · ");
}

function percent(value: number) {
  return `${Math.round(value * 1000) / 10}%`;
}

export function describeSceneEnvironment(env: SceneEnvironment): string {
  const { lighting, grading: g } = env;
  const { mode, timeMinutes, ambient, lightIntensity } = lighting;
  const [, , label, sun] = period(timeMinutes);
  const lines = [
    mode === "original"
      ? "Lighting: preserve original time of day, solar elevation, ambient light and shadows."
      : `Lighting: ${mode} at ${formatTimeMinutes(timeMinutes)} (${label}), ${sun}, ambient light ${percent(ambient)}.`,
    `Placed lights (coordinates from top left, depth from background to foreground, global intensity ${lightIntensity}x):`,
  ];
  const lights = env.lights.filter((l) => l.enabled);
  if (!lights.length) lines.push("None.");
  for (const l of lights) {
    lines.push(
      `- ${l.kind} light at x ${percent(l.x)}, y ${percent(l.y)}, depth ${percent(l.depth)}, radius ${percent(l.radius)} of the longer side, color ${l.color}, intensity ${l.intensity}x.`,
    );
  }
  const weather = env.weather.filter((w) => w.enabled);
  lines.push(weather.length ? "Weather by depth:" : "Weather: no added effects.");
  for (const w of weather) {
    const direction =
      w.wind === 0
        ? "still"
        : `${percent(Math.abs(w.wind))} to the ${w.wind < 0 ? "left" : "right"}`;
    lines.push(
      `- ${w.depth} ${w.kind}, intensity ${percent(w.intensity)}, size ${w.size}x, wind ${direction}.`,
    );
  }
  const tone = g.temperature === 0 ? "neutral" : g.temperature > 0 ? "warm amber" : "cool blue";
  lines.push(
    `Atmosphere: distance fog ${percent(g.fog)} concentrated in the background, night glow ${g.nightGlow}x around bright windows and signs.`,
    `Color grade: ${tone} temperature ${g.temperature}, brightness ${g.brightness}, contrast ${g.contrast}x, saturation ${g.saturation}x, vignette ${percent(g.vignette)}, film grain ${percent(g.grain)}, sharpness ${percent(g.sharpness)}.`,
  );
  return lines.join("\n");
}
