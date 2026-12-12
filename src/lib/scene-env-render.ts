import { translate } from "@/lib/i18n";
import { pixelCount } from "@/lib/image/budget";
import { composeRgbaLayers, type RgbaLayer } from "@/lib/layers";
import {
  type ColorGrading,
  isDefaultEnvironment,
  type SceneEnvironment,
  type SceneLight,
  type WeatherEffect,
} from "@/lib/scene-env";
export type RenderEnvOptions = {
  layers: readonly RgbaLayer[]; // back-to-front visible/invisible layers
  env: SceneEnvironment;
  width: number;
  height: number;
  timeMs?: number; // animation clock for weather particles (default 0 = deterministic still)
  previewScale?: number; // optional 0.25..1 for fast interactive drag preview
  skipEnv?: boolean; // true = raw composeRgbaLayers (for before/after compare)
};

type Pixels = Uint8ClampedArray<ArrayBuffer>;
type Frame = { data: Pixels; width: number; height: number };
type RGB = [number, number, number];
type Sky = { gain: RGB; haze: RGB };

// RGB irradiance and aerial perspective color. Repeat midnight to close the cycle.
const skyKeys: [number, RGB, RGB][] = [
  [0, [0.23, 0.32, 0.56], [46, 63, 106]],
  [330, [0.82, 0.64, 0.8], [250, 184, 166]],
  [480, [1, 0.98, 0.94], [236, 235, 222]],
  [750, [1, 1, 1], [211, 231, 248]],
  [1065, [1.1, 0.85, 0.65], [255, 199, 139]],
  [1170, [0.57, 0.71, 0.97], [127, 158, 213]],
  [1290, [0.31, 0.41, 0.69], [57, 79, 132]],
  [1440, [0.23, 0.32, 0.56], [46, 63, 106]],
];

function timeLightingCurve(timeMinutes: number, ambient: number): Sky {
  const m = Math.max(0, Math.min(timeMinutes, 1440));
  let i = 1;
  while (m > skyKeys[i][0]) i++;
  const [t0, g0, h0] = skyKeys[i - 1];
  const [t1, g1, h1] = skyKeys[i];
  const u = (1 - Math.cos((Math.PI * (m - t0)) / (t1 - t0))) / 2;
  const mix = (a: RGB, b: RGB, scale: number): RGB => [
    (a[0] + (b[0] - a[0]) * u) * scale,
    (a[1] + (b[1] - a[1]) * u) * scale,
    (a[2] + (b[2] - a[2]) * u) * scale,
  ];
  return { gain: mix(g0, g1, ambient), haze: mix(h0, h1, Math.sqrt(ambient)) };
}

function channelTable(gain: number, sky: number, haze: number) {
  const values = new Float32Array(256);
  for (let i = 0; i < 256; i++) values[i] = i * gain * (1 - haze) + sky * haze;
  return values;
}

// Sample directly from the original layer, including its translation. This
// avoids allocating or walking full-sized temporary layers during preview.
function compositeLayer(
  frame: Frame,
  layer: RgbaLayer,
  opts: RenderEnvOptions,
  sky: Sky,
  depth: number,
) {
  if (!layer.visible || layer.opacity <= 0) return;
  const { width, height, data } = frame;
  const { rgba, offsetX, offsetY } = layer;
  if (rgba.length !== pixelCount(layer.width, layer.height) * 4)
    throw new Error(translate("이미지 크기가 레이어와 다릅니다."));
  // Multiply before dividing in both directions so half-pixel ties agree
  // even for non-integer ratios such as a 230px source sampled at 173px.
  const left = Math.max(0, Math.ceil((offsetX * width) / opts.width - 0.5));
  const right = Math.min(width, Math.ceil(((offsetX + layer.width) * width) / opts.width - 0.5));
  const top = Math.max(0, Math.ceil((offsetY * height) / opts.height - 0.5));
  const bottom = Math.min(
    height,
    Math.ceil(((offsetY + layer.height) * height) / opts.height - 0.5),
  );
  if (left >= right || top >= bottom) return;
  const { fog, nightGlow } = opts.env.grading;
  const haze = fog * (1 - depth * 0.78) ** 1.3;
  const [red, green, blue] = sky.gain.map((gain, i) => channelTable(gain, sky.haze[i], haze));
  const opacity = Math.min(1, layer.opacity);
  // Keep emissive highlights above the bloom threshold when darkening a scene.
  const emission = Math.min(1, nightGlow * 1.5) * Math.max(0, 1 - sky.gain[1]) * (1 - haze);
  const columns = new Int32Array(width);
  for (let x = left; x < right; x++)
    columns[x] = (Math.floor(((x + 0.5) * opts.width) / width) - offsetX) * 4;
  for (let y = top; y < bottom; y++) {
    const row = (Math.floor(((y + 0.5) * opts.height) / height) - offsetY) * layer.width * 4;
    let p = (y * width + left) * 4;
    for (let x = left; x < right; x++, p += 4) {
      const s = row + columns[x];
      const src = rgba[s + 3] * opacity;
      if (!src) continue;
      const r = rgba[s],
        g = rgba[s + 1],
        b = rgba[s + 2];
      const highlight = emission
        ? emission * Math.max(0, (r * 0.2126 + g * 0.7152 + b * 0.0722 - 190) / 65)
        : 0;
      if (src === 255 || !data[p + 3]) {
        data[p] = red[r] + highlight * r;
        data[p + 1] = green[g] + highlight * g;
        data[p + 2] = blue[b] + highlight * b;
        data[p + 3] = src;
        continue;
      }
      const dst = data[p + 3] * (1 - src / 255);
      const alpha = src + dst;
      data[p] = ((red[r] + highlight * r) * src + data[p] * dst) / alpha;
      data[p + 1] = ((green[g] + highlight * g) * src + data[p + 1] * dst) / alpha;
      data[p + 2] = ((blue[b] + highlight * b) * src + data[p + 2] * dst) / alpha;
      data[p + 3] = alpha;
    }
  }
}

// Screen in straight RGB without changing the layer stack's alpha.
function screen(data: Pixels, p: number, color: RGB, amount: number) {
  if (!data[p + 3] || amount <= 0) return;
  const a = Math.min(1, amount) / 255;
  data[p] += (255 - data[p]) * color[0] * a;
  data[p + 1] += (255 - data[p + 1]) * color[1] * a;
  data[p + 2] += (255 - data[p + 2]) * color[2] * a;
}

function drawLight({ width, height, data }: Frame, light: SceneLight, multiplier: number) {
  const power = light.intensity * multiplier;
  if (!power) return;
  const cx = light.x * (width - 1),
    cy = light.y * (height - 1);
  const radius = Math.max(1, light.radius * Math.max(width, height));
  const hex = Number.parseInt(light.color.slice(1), 16);
  const color: RGB = [hex >> 16, (hex >> 8) & 255, hex & 255];
  const right = Math.min(width, Math.ceil(cx + radius + 1));
  const bottom = Math.min(height, Math.ceil(cy + radius + 1));
  for (let y = Math.max(0, Math.floor(cy - radius)); y < bottom; y++) {
    const dy = (y - cy) / radius;
    for (let x = Math.max(0, Math.floor(cx - radius)); x < right; x++) {
      const dx = (x - cx) / radius;
      const d2 = dx * dx + dy * dy;
      if (d2 > 1) continue;
      let glow: number;
      if (light.kind === "spot") {
        const cone = Math.max(0, 1 - Math.abs(dx) / (0.055 + 0.46 * Math.abs(dy)));
        const pool = dx * dx * 7 + (dy - 0.78) ** 2 * 145;
        glow = 0.82 * Math.exp(-d2 * 98) + 0.56 * Math.exp(-pool);
        if (dy >= 0) glow += cone * cone * (1 - dy) * 0.86;
      } else if (light.kind === "window") {
        const box = Math.max(Math.abs(dx) * 3.7, Math.abs(dy) * 5.8);
        glow = 0.62 * Math.min(1, Math.max(0, (1.2 - box) * 4)) + 0.45 * Math.exp(-5 * d2);
      } else {
        glow = 0.74 * Math.exp(-5 * d2) + 0.46 * Math.exp(-45 * d2);
      }
      screen(data, (y * width + x) * 4, color, 1 - Math.exp(-glow * power * 1.5));
    }
  }
}

function randomStream(id: string) {
  let state = 2166136261;
  for (let i = 0; i < id.length; i++) state = Math.imul(state ^ id.charCodeAt(i), 16777619);
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
function wrap(v: number) {
  return v - Math.floor(v);
}

const rainColor: RGB = [183, 214, 245];
const snowColor: RGB = [247, 250, 255];
const sunColor: RGB = [255, 215, 143];

function rain(frame: Frame, x: number, y: number, length: number, slant: number, alpha: number) {
  const { width, height, data } = frame;
  const radius = Math.max(0.9, length * 0.036);
  for (let row = Math.max(0, Math.ceil(y - length)); row <= Math.min(height - 1, y); row++) {
    const t = (y - row) / length;
    const cx = x - (y - row) * slant;
    const strength = alpha * (1 - t) * (0.5 + t);
    for (
      let col = Math.max(0, Math.ceil(cx - radius));
      col <= Math.min(width - 1, cx + radius);
      col++
    ) {
      screen(
        data,
        (row * width + col) * 4,
        rainColor,
        strength * (1 - Math.abs(cx - col) / radius),
      );
    }
  }
}

function puff(
  { width, height, data }: Frame,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  color: RGB,
  alpha: number,
) {
  const invRadius = 1 / rx;
  for (let y = Math.max(0, Math.ceil(cy - ry)); y <= Math.min(height - 1, cy + ry); y++) {
    const falloff = 1 - ((y - cy) / ry) ** 2;
    const span = rx * Math.sqrt(falloff);
    const left = Math.max(0, Math.ceil(cx - span));
    const right = Math.min(width - 1, cx + span);
    for (let x = left; x <= right; x++) {
      const weight = falloff - ((x - cx) * invRadius) ** 2;
      screen(data, (y * width + x) * 4, color, alpha * weight * weight);
    }
  }
}

function leaf(
  { width, height, data }: Frame,
  cx: number,
  cy: number,
  r: number,
  angle: number,
  alpha: number,
) {
  const c = Math.cos(angle) / r,
    s = Math.sin(angle) / r;
  const green = 99 + 42 * Math.sin(angle);
  for (let y = Math.max(0, Math.ceil(cy - r)); y <= Math.min(height - 1, cy + r); y++) {
    for (let x = Math.max(0, Math.ceil(cx - r)); x <= Math.min(width - 1, cx + r); x++) {
      const u = (x - cx) * c + (y - cy) * s,
        v = (y - cy) * c - (x - cx) * s;
      const a = Math.min(1, (1 - u * u - Math.abs(v) * 2) * 3) * alpha;
      const p = (y * width + x) * 4;
      if (a <= 0 || !data[p + 3]) continue;
      data[p] += (182 - data[p]) * a;
      data[p + 1] += (green - data[p + 1]) * a;
      data[p + 2] += (45 - data[p + 2]) * a;
    }
  }
}

function sunbeams(
  { width, height, data }: Frame,
  e: WeatherEffect,
  seconds: number,
  random: () => number,
) {
  const slope = e.wind * 0.65 + 0.23;
  for (let i = 0; i < 9; i++) {
    const start = (0.08 + random() * 0.77 + Math.sin(seconds * 0.14 + i) * 0.014) * width;
    const size = (0.012 + random() * 0.072) * e.size * width;
    for (let y = 0; y < height; y++) {
      const t = y / height;
      const center = start + slope * y;
      const radius = Math.max(1, size * (1 + t));
      const a = e.intensity * (1 - t) ** 2 * 0.58;
      for (
        let x = Math.max(0, Math.ceil(center - radius));
        x <= Math.min(width - 1, center + radius);
        x++
      ) {
        const weight = 1 - ((x - center) / radius) ** 2;
        screen(data, (y * width + x) * 4, sunColor, weight * weight * a);
      }
    }
  }
}

function drawWeather(frame: Frame, e: WeatherEffect, seconds: number, haze: RGB) {
  const { width, height } = frame;
  const random = randomStream(e.id);
  if (e.kind === "sunbeams") return sunbeams(frame, e, seconds, random);
  if (e.kind === "fog") {
    for (let i = 0; i < 12; i++) {
      const rx = Math.max(2, width * (0.24 + random() * 0.32) * e.size);
      const ry = Math.max(1, height * (0.06 + random() * 0.14) * e.size);
      const x = wrap(random() + seconds * e.wind * 0.025) * width;
      const y = (0.36 + random() * 0.42 + 0.025 * Math.sin(seconds * 0.3 + i)) * height;
      // Wrap the full cloud, not just its center, across the frame boundary.
      for (let cx = x - width; cx < width + rx; cx += width) {
        if (cx + rx >= 0) puff(frame, cx, y, rx, ry, haze, e.intensity * 0.24);
      }
    }
    return;
  }
  const near = e.depth === "front" ? 1 : e.depth === "mid" ? 0.7 : 0.43;
  const density = e.kind === "rain" ? 1250 : e.kind === "snow" ? 570 : 105;
  const count = Math.ceil(density * e.intensity);
  const span = Math.max(width, height);
  for (let i = 0; i < count; i++) {
    const speed = (0.7 + random() * 0.6) * near;
    const scale = e.size * (0.6 + random() * 0.8) * near * span;
    const alpha = (0.45 + random() * 0.55) * near * Math.sqrt(e.intensity);
    const phase = random() * Math.PI * 2;
    const falling = seconds * speed * (e.kind === "rain" ? 0.84 : 0.086);
    const y = wrap(random() + falling) * height;
    const slant = e.wind * (e.kind === "rain" ? 0.55 : 1.6);
    const sway = e.kind === "rain" ? 0 : 0.032 * Math.sin(phase + seconds * speed * 1.9);
    const x = wrap(random() + (falling * slant * height) / width + sway) * width;
    if (e.kind === "rain") rain(frame, x, y, Math.max(2, 0.033 * scale), slant, alpha);
    else if (e.kind === "snow") {
      const r = Math.max(1, 0.0045 * scale);
      puff(frame, x, y, r, r, snowColor, alpha);
    } else leaf(frame, x, y, Math.max(1.6, 0.006 * scale), phase + seconds * speed * 2.4, alpha);
  }
}

// Blur only the reduced highlight buffer. A separable binomial kernel keeps
// isolated illuminated windows visible without a full-resolution blur pass.
function blurLine(src: Float32Array, dst: Float32Array, start: number, stride: number, n: number) {
  for (let i = 0; i < n; i++) {
    const p = start + i * stride;
    dst[p] =
      (src[start + Math.max(0, i - 2) * stride] +
        4 * src[start + Math.max(0, i - 1) * stride] +
        6 * src[p] +
        4 * src[start + Math.min(n - 1, i + 1) * stride] +
        src[start + Math.min(n - 1, i + 2) * stride]) /
      16;
  }
}

function bloom({ data, width, height }: Frame, amount: number) {
  const step = Math.ceil(Math.max(width, height) / 260);
  const w = Math.ceil(width / step),
    h = Math.ceil(height / step);
  const bright = new Float32Array(w * h);
  const temp = new Float32Array(w * h);
  let any = false;
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / step) * w;
    for (let x = 0, p = y * width * 4; x < width; x++, p += 4) {
      const luma = 0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2];
      if (luma <= 178 || !data[p + 3]) continue;
      const index = row + Math.floor(x / step);
      bright[index] = Math.max(bright[index], ((luma - 178) * data[p + 3]) / (77 * 255));
      any = true;
    }
  }
  if (!any) return;
  for (let y = 0; y < h; y++) blurLine(bright, temp, y * w, 1, w);
  for (let x = 0; x < w; x++) blurLine(temp, bright, x, w, h);
  const glow: RGB = [255, 221, 174];
  for (let y = 0; y < height; y++) {
    const fy = Math.max(0, (y + 0.5) / step - 0.5);
    const top = Math.floor(fy) * w,
      bottom = Math.min(top + w, (h - 1) * w);
    const dy = fy - Math.floor(fy);
    for (let x = 0, p = y * width * 4; x < width; x++, p += 4) {
      const fx = Math.max(0, (x + 0.5) / step - 0.5);
      const left = Math.floor(fx),
        right = Math.min(w - 1, left + 1);
      const dx = fx - left;
      const a = bright[top + left] * (1 - dx) + bright[top + right] * dx;
      const b = bright[bottom + left] * (1 - dx) + bright[bottom + right] * dx;
      screen(data, p, glow, (a * (1 - dy) + b * dy) * amount * 0.63);
    }
  }
}

function grade({ data, width, height }: Frame, g: ColorGrading) {
  const { brightness, contrast, saturation, temperature, vignette, grain } = g;
  if (!brightness && contrast === 1 && saturation === 1 && !temperature && !vignette && !grain)
    return;
  const offset = 128 * (1 - contrast) + brightness * 2.55;
  const warmth = temperature * 0.85;
  const random = randomStream("film");
  const radial = new Float32Array(width);
  for (let x = 0; x < width; x++) radial[x] = ((x + 0.5) / width - 0.5) ** 2;
  for (let y = 0; y < height; y++) {
    const dy = ((y + 0.5) / height - 0.5) ** 2;
    for (let x = 0, p = y * width * 4; x < width; x++, p += 4) {
      if (!data[p + 3]) continue;
      const r = data[p],
        green = data[p + 1],
        b = data[p + 2];
      const luma = r * 0.2126 + green * 0.7152 + b * 0.0722;
      const shade = 1 - vignette * 4 * (radial[x] + dy) ** 2;
      const noise = grain ? (random() - 0.5) * grain * 72 : 0;
      const base = (offset + luma * (1 - saturation) * contrast) * shade + noise;
      const scale = saturation * contrast * shade;
      data[p] = r * scale + base + warmth * shade;
      data[p + 1] = green * scale + base;
      data[p + 2] = b * scale + base - warmth * shade;
    }
  }
}

// Three rolling rows of alpha-weighted horizontal sums form a 3x3 Gaussian
// mask. Transparent pixels do not contribute black fringes to cutout edges.
function sharpen({ data, width, height }: Frame, amount: number) {
  const stride = width * 4;
  const rows = [new Float32Array(stride), new Float32Array(stride), new Float32Array(stride)];
  function horizontal(y: number) {
    const row = rows[y % 3];
    for (let i = 0; i < stride; i += 4) {
      const p = y * stride + i;
      const l = i ? p - 4 : p,
        r = i + 4 < stride ? p + 4 : p;
      const a = data[l + 3],
        b = data[p + 3] * 2,
        c = data[r + 3];
      for (let k = 0; k < 3; k++) row[i + k] = a * data[l + k] + b * data[p + k] + c * data[r + k];
      row[i + 3] = a + b + c;
    }
  }
  horizontal(0);
  for (let y = 0; y < height; y++) {
    if (y + 1 < height) horizontal(y + 1);
    const above = rows[Math.max(y - 1, 0) % 3],
      current = rows[y % 3],
      below = rows[Math.min(height - 1, y + 1) % 3];
    for (let i = 0, p = y * stride; i < stride; i += 4, p += 4) {
      if (!data[p + 3]) continue;
      const weight = above[i + 3] + 2 * current[i + 3] + below[i + 3];
      for (let k = i; k < i + 3; k++) {
        const blur = (above[k] + 2 * current[k] + below[k]) / weight;
        data[p + k - i] += amount * (data[p + k - i] - blur);
      }
    }
  }
}

function render(opts: RenderEnvOptions, width: number, height: number): Pixels {
  const { layers, env, timeMs = 0 } = opts;
  const { lighting, grading } = env;
  const data = new Uint8ClampedArray(pixelCount(width, height) * 4);
  const frame = { width, height, data };
  const sky: Sky =
    lighting.mode === "original"
      ? { gain: [1, 1, 1], haze: [220, 232, 245] }
      : timeLightingCurve(lighting.timeMinutes, lighting.ambient);
  const last = Math.max(0, layers.length - 1);
  const bands = { back: 0, mid: Math.floor(last / 2), front: last };
  for (let i = 0; i < layers.length; i++) {
    compositeLayer(frame, layers[i], opts, sky, i / Math.max(1, last));
    for (const light of env.lights) {
      if (light.enabled && Math.round(light.depth * last) === i)
        drawLight(frame, light, lighting.lightIntensity);
    }
    for (const effect of env.weather) {
      if (effect.enabled && effect.intensity > 0 && bands[effect.depth] === i)
        drawWeather(frame, effect, timeMs / 1000, sky.haze);
    }
  }
  if (grading.nightGlow > 0) bloom(frame, grading.nightGlow);
  grade(frame, grading);
  if (grading.sharpness > 0) sharpen(frame, grading.sharpness);
  return data;
}

export function renderSceneEnvironmentToRgba(
  opts: Omit<RenderEnvOptions, "previewScale">,
): Uint8ClampedArray<ArrayBuffer> {
  const { layers, env, width, height } = opts;
  if (opts.skipEnv || isDefaultEnvironment(env)) return composeRgbaLayers(layers, width, height);
  return render(opts, width, height);
}

const previews = new WeakMap<HTMLCanvasElement, HTMLCanvasElement>();

export function renderSceneEnvironment(target: HTMLCanvasElement, opts: RenderEnvOptions): void {
  const { width, height, previewScale = 1 } = opts;
  pixelCount(width, height);
  const scale =
    opts.skipEnv || isDefaultEnvironment(opts.env) || !Number.isFinite(previewScale)
      ? 1
      : Math.min(1, Math.max(0.25, previewScale));
  const w = Math.max(1, Math.round(width * scale)),
    h = Math.max(1, Math.round(height * scale));
  const ctx = target.getContext("2d");
  if (!ctx) throw new Error(translate("환경 미리보기 캔버스를 사용할 수 없습니다."));
  if (target.width !== width) target.width = width;
  if (target.height !== height) target.height = height;
  if (w === width && h === height) {
    ctx.putImageData(new ImageData(renderSceneEnvironmentToRgba(opts), width, height), 0, 0);
    return;
  }
  let buffer = previews.get(target);
  if (!buffer) {
    buffer = target.ownerDocument.createElement("canvas");
    previews.set(target, buffer);
  }
  if (buffer.width !== w) buffer.width = w;
  if (buffer.height !== h) buffer.height = h;
  const staging = buffer.getContext("2d");
  if (!staging) throw new Error(translate("환경 미리보기 버퍼를 사용할 수 없습니다."));
  staging.putImageData(new ImageData(render(opts, w, h), w, h), 0, 0);
  ctx.save();
  ctx.resetTransform();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "copy";
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(buffer, 0, 0, width, height);
  ctx.restore();
}
