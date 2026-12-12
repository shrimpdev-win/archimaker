// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deleteCustomEnvPreset,
  exportEnvPresetJson,
  listCustomEnvPresets,
  onCustomEnvPresetsChange,
  parseEnvPresetJson,
  saveCustomEnvPreset,
} from "@/lib/client/envPresets";
import { BUILTIN_ENV_PRESETS, cloneSceneEnvironment, DEFAULT_SCENE_ENV } from "@/lib/scene-env";

const KEY = "archimaker:env-presets:v1";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("custom environment presets", () => {
  it("saves independent snapshots, deletes by id and notifies same-tab and other-tab subscribers", () => {
    const cb = vi.fn();
    const off = onCustomEnvPresetsChange(cb);
    try {
      const env = cloneSceneEnvironment(BUILTIN_ENV_PRESETS[3].env);
      const first = saveCustomEnvPreset(" 황혼 ", env, "현관");
      const second = saveCustomEnvPreset("황혼", env);
      env.lights[0].color = "#ffffff";
      expect(first.env.lights[0].color).toBe("#ffb96b");
      expect(first.id).not.toBe(second.id);
      expect(first).toMatchObject({ category: "custom", name: "황혼", desc: "현관" });
      expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([second, first]);
      expect(listCustomEnvPresets()).toEqual([second, first]);
      deleteCustomEnvPreset(first.id);
      deleteCustomEnvPreset("unknown");
      expect(listCustomEnvPresets()).toEqual([second]);
      window.dispatchEvent(new StorageEvent("storage", { key: "other" }));
      expect(cb).toHaveBeenCalledTimes(3);
      window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
      window.dispatchEvent(new StorageEvent("storage", { key: null }));
      expect(cb).toHaveBeenCalledTimes(5);
    } finally {
      off();
    }
    saveCustomEnvPreset("기본", DEFAULT_SCENE_ENV);
    expect(cb).toHaveBeenCalledTimes(5);
  });
  it("round trips portable JSON without the local id and category", () => {
    for (const preset of BUILTIN_ENV_PRESETS) {
      const { name, desc, env } = preset;
      const json = exportEnvPresetJson(preset);
      expect(parseEnvPresetJson(json)).toEqual({ name, desc, env });
    }
  });
  it("rejects malformed files, unsupported versions, unknown fields, invalid colors and out-of-bounds controls", () => {
    const file = parseEnvPresetJson(exportEnvPresetJson(BUILTIN_ENV_PRESETS[3]));
    const { env } = file;
    expect(() => parseEnvPresetJson("{")).toThrow(/JSON/);
    for (const input of [
      null,
      {},
      { ...file, name: " " },
      { ...file, extra: 1 },
      ...[
        { v: 2 },
        { grading: { ...env.grading, grain: 1.01 } },
        { lighting: { ...env.lighting, timeMinutes: 0.5 } },
        { lights: [{ ...env.lights[0], color: "red" }] },
        { weather: [{ ...BUILTIN_ENV_PRESETS[1].env.weather[0], kind: "hail" }] },
      ].map((patch) => ({ ...file, env: { ...env, ...patch } })),
    ]) {
      expect(() => parseEnvPresetJson(JSON.stringify(input))).toThrow(/프리셋 형식/);
    }
    expect(() => saveCustomEnvPreset(" ", env)).toThrow(/이름/);
    expect(localStorage.length).toBe(0);
  });
  it("does not overwrite unreadable JSON or drop unrecognized records", () => {
    localStorage.setItem(KEY, "{");
    expect(listCustomEnvPresets()).toEqual([]);
    expect(() => saveCustomEnvPreset("보관", DEFAULT_SCENE_ENV)).toThrow(/저장/);
    expect(localStorage.getItem(KEY)).toBe("{");
    localStorage.setItem(KEY, '[{"v":2}]');
    const p = saveCustomEnvPreset("보관", DEFAULT_SCENE_ENV);
    expect(listCustomEnvPresets()).toEqual([p]);
    deleteCustomEnvPreset(p.id);
    expect(localStorage.getItem(KEY)).toBe('[{"v":2}]');
  });
  it("surfaces write failures and does not announce a failed save", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const cb = vi.fn();
    const off = onCustomEnvPresetsChange(cb);
    try {
      expect(() => saveCustomEnvPreset("테스트", DEFAULT_SCENE_ENV)).toThrow(/저장/);
      expect(cb).not.toHaveBeenCalled();
    } finally {
      off();
    }
  });
  it("guards all browser storage access during static rendering", () => {
    vi.stubGlobal("window", undefined);
    expect(listCustomEnvPresets()).toEqual([]);
    expect(() => deleteCustomEnvPreset("unused")).not.toThrow();
    expect(() => onCustomEnvPresetsChange(vi.fn())()).not.toThrow();
    expect(saveCustomEnvPreset("기본", DEFAULT_SCENE_ENV).category).toBe("custom");
  });
});
