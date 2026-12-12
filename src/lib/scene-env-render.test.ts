import { describe, expect, it, vi } from "vitest";
import { composeRgbaLayers, type RgbaLayer } from "@/lib/layers";
import {
  BUILTIN_ENV_PRESETS,
  cloneSceneEnvironment,
  DEFAULT_SCENE_ENV,
  type SceneEnvironment,
  type WeatherEffect,
} from "@/lib/scene-env";
import { renderSceneEnvironment, renderSceneEnvironmentToRgba } from "@/lib/scene-env-render";

function solid(width = 63, height = 47, value = 75): RgbaLayer {
  const rgba = new Uint8ClampedArray(width * height * 4).fill(value);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  return {
    id: "bg",
    name: "test",
    role: "background",
    width,
    height,
    rgba,
    visible: true,
    opacity: 1,
    offsetX: 0,
    offsetY: 0,
    coverage: 1,
  };
}

function scene() {
  return cloneSceneEnvironment(DEFAULT_SCENE_ENV);
}

function render(env: SceneEnvironment, layers = [solid()], timeMs = 0) {
  const { width, height } = layers[0];
  return renderSceneEnvironmentToRgba({ env, layers, width, height, timeMs });
}

function effect(
  kind: WeatherEffect["kind"],
  depth: WeatherEffect["depth"] = "front",
): WeatherEffect {
  return { id: "test", kind, depth, enabled: true, wind: 0.4, intensity: 0.65, size: 1.25 };
}

describe("scene rendering", () => {
  it("retains every byte for default and bypass, including visibility, clipping and straight alpha", () => {
    const bg = solid(6, 4, 25);
    bg.rgba[3] = 112;
    const fg = { ...solid(4, 5, 160), offsetX: -1, offsetY: -2, opacity: 0.4 };
    const layers = [bg, fg, { ...solid(6, 4), visible: false }];
    const expected = composeRgbaLayers(layers, 6, 4);
    expect(render(scene(), layers)).toEqual(expected);
    const opts = { layers, width: 6, height: 4, env: BUILTIN_ENV_PRESETS[4].env, skipEnv: true };
    expect(renderSceneEnvironmentToRgba(opts)).toEqual(expected);
    const env = scene();
    env.lighting.mode = "fixed";
    env.lighting.timeMinutes = 750;
    expect(render(env, layers)).toEqual(expected);
    expect(fg.rgba[0]).toBe(160);
  });
  it("keeps the scene clock deterministic, with continuous midnight and a cooler dimmer night", () => {
    const env = scene();
    function at(timeMinutes: number, ambient = 1) {
      env.lighting = { ...env.lighting, mode: "realtime", timeMinutes, ambient };
      return render(env, [solid(1, 1, 150)]);
    }
    const day = at(750),
      night = at(0);
    expect(day[0]).toBeGreaterThan(night[0]);
    expect(night[2]).toBeGreaterThan(night[0]);
    expect(at(1065)[0]).toBeGreaterThan(at(1065)[2]);
    expect(at(1439).every((v, i) => Math.abs(v - night[i]) <= 1)).toBe(true);
    expect(at(750, 0.5)[1]).toBeLessThan(day[1]);
    expect(at(750, 0)).toEqual(new Uint8ClampedArray([0, 0, 0, 255]));
  });
  it("adds stronger haze to distant layers and leaves transparent pixels untouched", () => {
    const env = scene();
    env.grading.fog = 0.8;
    const bg = solid(3, 1, 0);
    bg.rgba[11] = 0;
    const prop = { ...solid(1, 1, 0), offsetX: 1 };
    const result = render(env, [bg, prop]);
    expect(result[0]).toBeGreaterThan(result[4] * 4);
    expect(result[4]).toBeGreaterThan(0);
    expect(result.slice(8)).toEqual(new Uint8ClampedArray(4));
  });
  it.each(["point", "spot", "window"] as const)(
    "occludes a %s source behind a foreground object",
    (kind) => {
      const env = scene();
      const light = {
        id: "light",
        kind,
        name: "lamp",
        depth: 0,
        x: 0.5,
        y: 0.5,
        radius: 0.4,
        intensity: 1,
        color: "#ff8030",
        enabled: true,
      };
      env.lights = [light];
      const bg = solid();
      const prop = { ...solid(1, 1, 25), offsetX: 31, offsetY: 23 };
      const center = (23 * bg.width + 31) * 4;
      const behind = render(env, [bg, prop]);
      expect(behind[center]).toBe(25);
      expect(behind[center + 4]).toBeGreaterThan(75);
      light.depth = 1;
      const front = render(env, [bg, prop]);
      expect(front[center]).toBeGreaterThan(100);
      expect(front[center]).toBeGreaterThan(front[center + 2]);
      if (kind === "spot")
        expect(front[center + bg.width * 4 * 19]).toBeGreaterThan(
          front[center - bg.width * 4 * 19],
        );
      env.lighting.lightIntensity = 0;
      expect(render(env, [bg, prop])).toEqual(render(scene(), [bg, prop]));
    },
  );
  it.each(["snow", "rain", "fog", "leaves", "sunbeams"] as const)(
    "renders deterministic animated %s in depth order",
    (kind) => {
      const env = scene();
      const w = effect(kind);
      env.weather = [w];
      const layers = [solid(), solid(), solid()];
      const raw = render(scene(), layers);
      const a = render(env, layers);
      expect(a.some((v, i) => v !== raw[i])).toBe(true);
      expect(a).toEqual(render(env, layers));
      expect(render(env, layers, 540).some((v, i) => v !== a[i])).toBe(true);
      w.depth = "mid";
      expect(render(env, layers)).toEqual(raw);
      layers[2].visible = false;
      expect(render(env, layers).some((v, i) => v !== raw[i])).toBe(true);
      w.depth = "back";
      expect(render(env, layers)).toEqual(raw);
    },
  );
  it("blooms highlights into nearby pixels without lifting unlit areas", () => {
    const env = scene();
    env.grading.nightGlow = 1;
    const bg = solid(13, 13, 10);
    const center = (6 * 13 + 6) * 4;
    expect(render(env, [bg])).toEqual(bg.rgba);
    bg.rgba.fill(255, center, center + 4);
    const pixels = render(env, [bg]);
    expect(pixels[center + 4]).toBeGreaterThan(10);
    expect(pixels[0]).toBe(10);
    env.lighting = { ...env.lighting, mode: "fixed", timeMinutes: 0, ambient: 0.55 };
    expect(render(env, [bg])[center + 4]).toBeGreaterThan(
      render({ ...env, grading: { ...env.grading, nightGlow: 0 } }, [bg])[center + 4],
    );
  });
  it("applies tone, saturation, vignette, seeded grain and edge sharpening", () => {
    const bg = solid(9, 9, 100);
    const center = (4 * 9 + 4) * 4;
    const env = scene();
    env.grading.temperature = 25;
    env.grading.brightness = 10;
    const warm = render(env, [bg]);
    expect(warm[0]).toBeGreaterThan(warm[2]);
    expect(warm[1]).toBeGreaterThan(100);
    bg.rgba[center] = 170;
    env.grading = { ...scene().grading, saturation: 0, vignette: 1 };
    const gray = render(env, [bg]);
    expect(gray[center]).toBe(gray[center + 1]);
    expect(gray[0]).toBeLessThan(gray[center]);
    env.grading = { ...scene().grading, sharpness: 1 };
    const sharp = render(env, [bg]);
    expect(sharp[center]).toBeGreaterThan(170);
    expect(sharp[center + 4]).toBeLessThan(100);
    env.grading = { ...scene().grading, grain: 0.8 };
    const noisy = render(env, [bg], 100);
    expect(noisy).toEqual(render(env, [bg], 900));
    expect(noisy.some((v, i) => v !== bg.rgba[i])).toBe(true);
  });
  it("refuses invalid dimensions and malformed layers before sampling", () => {
    const env = BUILTIN_ENV_PRESETS[1].env;
    expect(() => render(env, [{ ...solid(), width: 0 }])).toThrow(/크기/);
    expect(() => render(env, [{ ...solid(), rgba: new Uint8ClampedArray(1) }])).toThrow(/레이어/);
  });
  it("samples exact half-pixel boundaries without wrapping into the previous row, then scales to the target", () => {
    const layer = solid(230, 4, 20);
    layer.offsetX = 115;
    for (let row = 0; row < 4; row++) layer.rgba[(230 * row + 229) * 4] = 200;
    const env = scene();
    env.lighting.mode = "fixed";
    env.lighting.timeMinutes = 750;
    const putImageData = vi.fn();
    const buffer = { getContext: () => ({ putImageData }) };
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      drawImage: vi.fn(),
      resetTransform: vi.fn(),
      putImageData: vi.fn(),
    };
    const target = {
      getContext: () => ctx,
      ownerDocument: { createElement: () => buffer },
    } as unknown as HTMLCanvasElement;
    vi.stubGlobal(
      "ImageData",
      class {
        constructor(
          readonly data: Uint8ClampedArray,
          readonly width: number,
          readonly height: number,
        ) {}
      },
    );
    try {
      const opts = { env, layers: [layer], width: 230, height: 4, previewScale: 0.75 };
      renderSceneEnvironment(target, opts);
      const image = putImageData.mock.calls[0][0];
      expect(image.width).toBe(173);
      expect(image.height).toBe(3);
      expect(image.data[(173 + 86) * 4]).toBe(20);
      expect(image.data[(173 + 85) * 4 + 3]).toBe(0);
      expect(ctx.drawImage).toHaveBeenCalledWith(buffer, 0, 0, 230, 4);
      renderSceneEnvironment(target, { ...opts, skipEnv: true });
      expect(ctx.putImageData.mock.calls[0][0].data).toEqual(composeRgbaLayers([layer], 230, 4));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
