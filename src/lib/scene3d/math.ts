import { type CameraSpec, quantize } from "@/lib/camera/spec";

// Pure camera math for the 3D studio. Kept free of three.js so it runs in
// Vitest; the WebGL viewer feeds it plain numbers.

// three.js PerspectiveCamera.filmGauge: the long side of a full-frame sensor.
export const FILM_GAUGE_MM = 36;

// Past this pitch a "corrected" two-point view would need an absurd lens
// shift (and is no longer how architectural photos are taken), so the
// viewer renders the plain tilted camera instead.
export const MAX_CORRECTED_PITCH_DEG = 50;

const DEG = Math.PI / 180;

/** Vertical FOV (deg) for a focal length, matching three.js filmGauge semantics. */
export function verticalFovDeg(focalMm: number, aspect: number): number {
  const filmHeight = FILM_GAUGE_MM / Math.max(aspect, 1);
  return (2 * Math.atan(filmHeight / 2 / focalMm)) / DEG;
}

/**
 * Lens-shift amount (NDC units, written to the projection matrix) that puts a
 * point back at the vertical center of a level camera. `upM` is the point's
 * height above the camera axis, `forwardM` its distance in front.
 */
export function lensShiftNdc(upM: number, forwardM: number, vFovDeg: number): number {
  if (forwardM <= 0) return 0;
  return upM / forwardM / Math.tan((vFovDeg * DEG) / 2);
}

export function canCorrectVerticals(pitchDeg: number): boolean {
  return Math.abs(pitchDeg) <= MAX_CORRECTED_PITCH_DEG;
}

export type ViewCameraState = {
  heightM: number;
  focalMm: number;
  pitchDeg: number; // negative = looking down
  verticalsCorrected: boolean;
};

/**
 * Camera words for the prompt, derived from the real 3D camera. The rendered
 * guide already fixes the angle, so only axes that are unambiguous without
 * knowing which side of an imported model is its "front" are reported
 * (azimuth, distance and composition are left to the image).
 */
export function cameraSpecFromView(v: ViewCameraState): CameraSpec {
  const q = quantize({ azimuthDeg: 0, heightM: v.heightM, focalMm: v.focalMm, fill: 0.6 });
  // A steep oblique still exposes facades. Reserve plan language for near-nadir captures.
  const steep = v.pitchDeg <= -89;
  const corrected = v.verticalsCorrected && canCorrectVerticals(v.pitchDeg);
  if (steep) return { height: "top", lens: q.lens };
  return {
    // "top" means looking straight down, not merely "very high".
    height: q.height === "top" ? "aerial" : q.height,
    lens: q.lens,
    verticals: corrected ? "corrected" : "natural",
    ...(corrected
      ? { projection: "two-point" as const }
      : Math.abs(v.pitchDeg) > 20
        ? { projection: "three-point" as const }
        : {}),
  };
}
