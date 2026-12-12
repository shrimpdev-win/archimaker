// Option catalogs for the 3D studio. Kept apart from viewer.ts so the screen
// can render its controls without loading three.js up front.

export type ViewStyle = "material" | "clay" | "line" | "depth";
export type TransformMode = "translate" | "rotate" | "scale";
export type PrimitiveKind = "mass" | "gable" | "cylinder" | "tree" | "person" | "car";
export type CameraPresetId =
  | "eye-front"
  | "eye-left"
  | "eye-right"
  | "worm"
  | "drone"
  | "aerial"
  | "top";

export const PRIMITIVE_OPTIONS: readonly { id: PrimitiveKind; label: string }[] = [
  { id: "mass", label: "박스 매스" },
  { id: "gable", label: "박공 주택" },
  { id: "cylinder", label: "원통 매스" },
  { id: "tree", label: "수목" },
  { id: "person", label: "사람" },
  { id: "car", label: "차량" },
];

export const PRIMITIVE_LABEL = Object.fromEntries(
  PRIMITIVE_OPTIONS.map((o) => [o.id, o.label]),
) as Record<PrimitiveKind, string>;

export const VIEW_STYLE_OPTIONS: readonly { id: ViewStyle; label: string }[] = [
  { id: "clay", label: "클레이" },
  { id: "material", label: "재질" },
  { id: "line", label: "선화" },
  { id: "depth", label: "깊이" },
];

export const TRANSFORM_MODE_OPTIONS: readonly { id: TransformMode; label: string }[] = [
  { id: "translate", label: "이동 W" },
  { id: "rotate", label: "회전 E" },
  { id: "scale", label: "크기 R" },
];

export const CAMERA_PRESET_OPTIONS: readonly {
  id: CameraPresetId;
  label: string;
  title: string;
}[] = [
  { id: "eye-left", label: "좌 45°", title: "아이레벨(1.6m), 정면 왼쪽 45°" },
  { id: "eye-front", label: "정면", title: "아이레벨(1.6m), 정면" },
  { id: "eye-right", label: "우 45°", title: "아이레벨(1.6m), 정면 오른쪽 45°" },
  { id: "worm", label: "앙각", title: "지면 가까이에서 올려다보기" },
  { id: "drone", label: "드론", title: "드론 저고도, 30° 내려다보기" },
  { id: "aerial", label: "조감", title: "높은 조감, 55° 내려다보기" },
  { id: "top", label: "평면", title: "바로 위에서 내려다보기 (탑뷰)" },
];
