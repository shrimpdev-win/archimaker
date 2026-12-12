import { AZIMUTH_DEG, type CameraSpec, DISTANCE_FILL, wrapDeg180 } from "@/lib/camera/spec";

function snapAngle(deg: number, candidates: readonly number[]): number {
  let best = candidates[0];
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const diff = Math.abs(wrapDeg180(deg - candidate));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = candidate;
    }
  }
  return best;
}

// Shared by the guide and its text instructions. Input is a normalized spec.
export function cameraLayout(spec: CameraSpec): {
  azimuthDeg: number;
  fill: number;
  normX: number;
  normY: number;
} {
  let azimuthDeg = spec.orbit
    ? spec.orbit.azimuthDeg
    : spec.azimuth
      ? AZIMUTH_DEG[spec.azimuth]
      : 0;
  if (spec.projection === "isometric") {
    azimuthDeg = !spec.azimuth && !spec.orbit ? -45 : snapAngle(azimuthDeg, [-45, 45, -135, 135]);
  } else if (spec.projection === "orthographic" || spec.projection === "one-point") {
    azimuthDeg = snapAngle(azimuthDeg, [0, 90, 180, -90]);
  }

  const fill = spec.orbit
    ? spec.orbit.fill
    : spec.composition === "minimal" && spec.distance === "context"
      ? 0.25
      : spec.distance
        ? DISTANCE_FILL[spec.distance]
        : spec.composition === "minimal"
          ? 0.3
          : spec.composition === "framed"
            ? 0.45
            : 0.6;

  const center =
    spec.composition === "thirds"
      ? { normX: azimuthDeg < 0 ? 2 / 3 : 1 / 3, normY: 0.55 }
      : spec.composition === "minimal"
        ? { normX: 0.5, normY: 2 / 3 }
        : { normX: 0.5, normY: 0.55 };

  const effectiveFill =
    spec.distance === "detail" ? Math.max(fill, 1.04 + 2 * Math.abs(center.normX - 0.5)) : fill;
  return { azimuthDeg, fill: effectiveFill, ...center };
}
