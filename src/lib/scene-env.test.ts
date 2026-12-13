import { describe, expect, it } from "vitest";
import {
  BUILTIN_ENV_PRESETS,
  cloneSceneEnvironment,
  DEFAULT_SCENE_ENV,
  describeSceneEnvironment,
  formatTimeMinutes,
  isDefaultEnvironment,
  normalizeSceneEnvironment,
  SceneEnvironmentSchema,
  summarizeSceneEnvironment,
  timePeriodLabel,
} from "@/lib/scene-env";

function fromPreset(id: string) {
  return cloneSceneEnvironment(BUILTIN_ENV_PRESETS.find((p) => p.id === id)!.env);
}

describe("scene environments", () => {
  it("validates every built-in and isolates edits to nested properties", () => {
    expect(BUILTIN_ENV_PRESETS.map((p) => p.id)).toEqual([
      "original",
      "bright-noon",
      "golden-hour",
      "blue-hour",
      "neon-rain-night",
      "winter-snow",
      "morning-mist",
      "rainy-overcast",
    ]);
    for (const { env, id } of BUILTIN_ENV_PRESETS) {
      expect(SceneEnvironmentSchema.parse(env)).toEqual(env);
      expect(normalizeSceneEnvironment(JSON.parse(JSON.stringify(env)))).toEqual(env);
      expect(isDefaultEnvironment(env)).toBe(id === "original");
      const copy = cloneSceneEnvironment(env);
      expect(copy).toEqual(env);
      for (const key of ["lighting", "grading", "weather", "lights"] as const)
        expect(copy[key]).not.toBe(env[key]);
      if (env.lights.length) expect(copy.lights[0]).not.toBe(env.lights[0]);
      if (env.weather.length) expect(copy.weather[0]).not.toBe(env.weather[0]);
    }
  });
  it("rejects duplicate or excessive effects in strict data and bounds legacy recovery", () => {
    const env = fromPreset("blue-hour");
    const light = env.lights[0];
    const weather = fromPreset("winter-snow").weather[0];
    const duplicate = { ...env, lights: Array(64).fill(light) };
    expect(SceneEnvironmentSchema.safeParse(duplicate).success).toBe(false);
    expect(SceneEnvironmentSchema.safeParse({ ...env, lights: [light, light] }).success).toBe(
      false,
    );
    expect(SceneEnvironmentSchema.safeParse({ ...env, weather: [weather, weather] }).success).toBe(
      false,
    );
    expect(normalizeSceneEnvironment(duplicate).lights).toEqual([light]);
    const many = {
      ...env,
      lights: Array.from({ length: 13 }, (_, i) => ({ ...light, id: String(i) })),
      weather: Array.from({ length: 9 }, (_, i) => ({ ...weather, id: String(i) })),
    };
    expect(SceneEnvironmentSchema.safeParse(many).success).toBe(false);
    expect(normalizeSceneEnvironment(many).lights).toHaveLength(12);
    expect(normalizeSceneEnvironment(many).weather).toHaveLength(8);
  });

  it("ignores disabled effects and unused original-mode sliders, checks every grade", () => {
    const env = fromPreset("original");
    env.lighting.ambient = 0.5;
    env.lighting.lightIntensity = 0;
    env.lights = fromPreset("blue-hour").lights;
    env.weather = fromPreset("bright-noon").weather;
    env.weather[0].enabled = false;
    expect(isDefaultEnvironment(env)).toBe(false);
    env.lights[0].enabled = false;
    expect(isDefaultEnvironment(env)).toBe(true);
    expect(summarizeSceneEnvironment(env)).toBe("원본 그대로");
    for (const field of Object.keys(env.grading) as (keyof typeof env.grading)[]) {
      expect(isDefaultEnvironment({ ...env, grading: { ...env.grading, [field]: 0.6 } })).toBe(
        false,
      );
    }
    env.weather[0].enabled = true;
    expect(isDefaultEnvironment(env)).toBe(false);
  });
  it("recovers partial projects, clamps numeric fields and removes invalid items", () => {
    for (const raw of [null, false, [], "broken", { grading: 5, lighting: null, lights: [{}] }]) {
      expect(normalizeSceneEnvironment(raw)).toEqual(DEFAULT_SCENE_ENV);
    }
    const raw = {
      v: 0,
      lighting: { mode: "fixed", timeMinutes: 3000, ambient: -1, lightIntensity: 5 },
      grading: {
        contrast: Infinity,
        brightness: 90,
        sharpness: -1,
        saturation: "2",
        temperature: -55,
      },
      lights: [{ ...fromPreset("blue-hour").lights[0], x: 1.8, y: -5, radius: 0 }, null],
      weather: [{ ...fromPreset("winter-snow").weather[0], wind: -3, size: 5 }, { kind: "hail" }],
    };
    expect(SceneEnvironmentSchema.safeParse(raw).success).toBe(false);
    const env = normalizeSceneEnvironment(raw);
    expect(env.lighting).toEqual({
      mode: "fixed",
      timeMinutes: 1439,
      ambient: 0,
      lightIntensity: 2,
    });
    expect(env.grading).toEqual({ ...DEFAULT_SCENE_ENV.grading, brightness: 50, temperature: -50 });
    expect(env.lights).toHaveLength(1);
    expect(env.lights[0]).toMatchObject({ x: 1, y: 0, radius: 0.05 });
    expect(env.weather).toHaveLength(1);
    expect(env.weather[0]).toMatchObject({ wind: -1, size: 2 });
    expect(
      normalizeSceneEnvironment({ lighting: { timeMinutes: 12.8 } }).lighting.timeMinutes,
    ).toBe(13);
  });
  it("formats clock values and labels all boundaries", () => {
    expect([0, 735, 1252, 1439].map(formatTimeMinutes)).toEqual([
      "00:00",
      "12:15",
      "20:52",
      "23:59",
    ]);
    expect(
      [0, 299, 300, 419, 420, 659, 660, 959, 960, 1109, 1110, 1229, 1230, 1439].map(
        timePeriodLabel,
      ),
    ).toEqual([
      "심야",
      "심야",
      "새벽",
      "새벽",
      "아침",
      "아침",
      "낮",
      "낮",
      "노을",
      "노을",
      "황혼",
      "황혼",
      "밤",
      "밤",
    ]);
  });
  it("describes active controls without treating arbitrary object names as prompt text", () => {
    const env = fromPreset("neon-rain-night");
    env.lights = fromPreset("blue-hour").lights;
    env.lights[0].name = "arbitrary user text";
    env.lights.push({ ...env.lights[0], id: "hidden", kind: "window", enabled: false });
    env.weather.push({ ...fromPreset("winter-snow").weather[0], enabled: false });
    const description = describeSceneEnvironment(env);
    for (const phrase of [
      "20:52",
      "night",
      "sun below",
      "55%",
      "point light",
      "54%",
      "67%",
      "19%",
      "#ffb96b",
      "1.25x",
      "mid rain",
      "front rain",
      "38% to the left",
      "distance fog",
      "night glow 0.85x",
      "vignette 35%",
      "film grain 6%",
      "sharpness 50%",
      "contrast 1.08x",
      "saturation 1.14x",
    ])
      expect(description).toContain(phrase);
    expect(description).not.toMatch(/snow|window light|arbitrary user text/);
    expect(summarizeSceneEnvironment(env)).toBe("밤 20:52 · 비 · 광원 1");
    expect(describeSceneEnvironment(DEFAULT_SCENE_ENV)).toContain("preserve original");
  });
});
