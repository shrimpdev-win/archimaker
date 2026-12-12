"use client";

import { useEffect, useRef, useState } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { useToast } from "@/components/shell/Toast";
import { CameraOrbit } from "@/components/ui/CameraOrbit";
import { PanelSection, Segmented } from "@/components/ui/controls";
import { GalleryPickerModal } from "@/components/ui/GalleryPickerModal";
import { PlanCompass } from "@/components/ui/PlanCompass";
import { useSaveImage } from "@/hooks/useSaveImage";
import { type PhotoGuide, renderCameraGuideBlob } from "@/lib/camera/guide";
import {
  type CameraAxis,
  type CameraAzimuth,
  type CameraSpec,
  type GuideMode,
  isCameraEmpty,
  isCameraOptionDisabled,
  normalizeCamera,
  setCameraAxis,
  summarizeCamera,
} from "@/lib/camera/spec";
import {
  encodeSource,
  fromCanvas,
  loadSource,
  releaseSource,
  type SourceImage,
} from "@/lib/client/image";
import { edgeMap } from "@/lib/client/preprocess";
import {
  type AspectRatio,
  CAMERA_AZIMUTHS,
  CAMERA_COMPOSITIONS,
  CAMERA_DISTANCES,
  CAMERA_HEIGHTS,
  CAMERA_LENSES,
  CAMERA_PROJECTIONS,
  CAMERA_VERTICALS,
  type Preset,
} from "@/lib/presets";

export type PhotoGuideState = PhotoGuide;

const PHOTO_WORK_EDGE = 1536;
type PhotoAction = "none" | "extract" | "attach";

const GUIDE_MODE_OPTIONS: readonly { id: GuideMode; label: string }[] = [
  { id: "off", label: "끔" },
  { id: "balanced", label: "균형" },
  { id: "strict", label: "엄격" },
];

const PHOTO_MODE_OPTIONS: readonly { id: "photo-edges" | "photo"; label: string }[] = [
  { id: "photo-edges", label: "윤곽선 (권장)" },
  { id: "photo", label: "원본 사진" },
];

const AZIMUTH_GRID: readonly (CameraAzimuth | null)[] = [
  "front-left",
  "front",
  "front-right",
  "left",
  null,
  "right",
  "back-left",
  "back",
  "back-right",
];

const AXIS_GROUPS: readonly {
  axis: Exclude<CameraAxis, "azimuth">;
  label: string;
  options: readonly Preset[];
}[] = [
  { axis: "projection", label: "투시 방식", options: CAMERA_PROJECTIONS },
  { axis: "height", label: "시점 높이", options: CAMERA_HEIGHTS },
  { axis: "lens", label: "렌즈", options: CAMERA_LENSES },
  { axis: "distance", label: "거리·프레이밍", options: CAMERA_DISTANCES },
  { axis: "composition", label: "구도", options: CAMERA_COMPOSITIONS },
  { axis: "verticals", label: "수직선", options: CAMERA_VERTICALS },
];

const AUTO_SWITCH_TOOLTIP = "선택 시 호환되는 투시·시점으로 자동 전환됩니다";

export function CameraPanel({
  camera,
  onChange,
  buildingType,
  aspectRatio,
  guideMode,
  onGuideModeChange,
  photoGuide,
  onPhotoGuideChange,
  onExtractFromPhoto,
  onCancelExtract,
  onPhotoBusyChange,
  visionReady = true,
  sourceImage = null,
  extractBusy = false,
  disabled = false,
}: {
  camera: CameraSpec;
  onChange: (next: CameraSpec) => void;
  buildingType?: string;
  aspectRatio: AspectRatio;
  guideMode: GuideMode;
  onGuideModeChange: (mode: GuideMode) => void;
  photoGuide: PhotoGuideState | null;
  onPhotoGuideChange: (next: PhotoGuideState | null) => void;
  onExtractFromPhoto?: (file: Blob) => void;
  onCancelExtract?: () => void;
  onPhotoBusyChange?: (busy: boolean) => void;
  visionReady?: boolean;
  sourceImage?: SourceImage | null;
  extractBusy?: boolean;
  disabled?: boolean;
}) {
  const tr = useTranslate();
  const toast = useToast();
  const save = useSaveImage();
  const [photoBusy, setPhotoBusy] = useState(false);
  const photoEpoch = useRef(0);
  const [loadedPhoto, setLoadedPhoto] = useState<{
    file: Blob;
    source: SourceImage;
    edges: SourceImage;
  } | null>(null);
  const loadedRef = useRef<{
    file: Blob;
    source: SourceImage;
    edges: SourceImage;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingActionRef = useRef<PhotoAction>("none");
  const [galleryAction, setGalleryAction] = useState<PhotoAction | null>(null);

  useEffect(
    () => () => {
      photoEpoch.current += 1;
      if (loadedRef.current) {
        releaseSource(loadedRef.current.source);
        releaseSource(loadedRef.current.edges);
      }
    },
    [],
  );

  const norm = normalizeCamera(camera);
  const summary = summarizeCamera(camera);
  const hasValue =
    !isCameraEmpty(camera) || Boolean(camera.orbit) || guideMode !== "off" || Boolean(photoGuide);

  const handleReset = () => {
    if (loadedRef.current) {
      releaseSource(loadedRef.current.source);
      releaseSource(loadedRef.current.edges);
      loadedRef.current = null;
      setLoadedPhoto(null);
    }
    onChange({});
    onGuideModeChange("off");
    onPhotoGuideChange(null);
  };

  const attachPhotoGuide = (
    source: SourceImage,
    edges: SourceImage,
    mode: "photo-edges" | "photo" = "photo-edges",
  ) => {
    onPhotoGuideChange({ source, edges, mode });
    if (guideMode === "off") {
      onGuideModeChange("balanced");
    }
  };

  const handlePhotoFile = async (file: File, action: PhotoAction) => {
    const epoch = ++photoEpoch.current;

    setPhotoBusy(true);
    onPhotoBusyChange?.(true);
    let source: SourceImage | null = null;
    let edges: SourceImage | null = null;
    try {
      source = await loadSource(file, PHOTO_WORK_EDGE);
      if (epoch !== photoEpoch.current) return;
      const edgeCanvas = edgeMap(source.canvas, { kind: "lineart", strength: 1.6 });
      edges = await fromCanvas(edgeCanvas);
      if (epoch !== photoEpoch.current) return;
      const previous = loadedRef.current;
      // The panel holds one reference photo. If the old one is attached as
      // the guide, the new photo takes its place (same mode) before the old
      // object URLs are released — otherwise the attached preview breaks.
      const replacesAttached = Boolean(previous && photoGuide?.source === previous.source);
      const nextLoaded = { file, source, edges };
      loadedRef.current = nextLoaded;
      setLoadedPhoto(nextLoaded);

      if (action === "attach") {
        attachPhotoGuide(source, edges, "photo-edges");
      } else if (replacesAttached && photoGuide) {
        onPhotoGuideChange({ source, edges, mode: photoGuide.mode });
      }
      if (previous) {
        releaseSource(previous.source);
        releaseSource(previous.edges);
      }
      // Ownership now belongs to loadedRef (replacement or unmount).
      source = null;
      edges = null;
      if (action === "extract" && visionReady) onExtractFromPhoto?.(file);
    } catch (err) {
      if (epoch === photoEpoch.current)
        toast.error(err instanceof Error ? err.message : tr("사진을 불러오지 못했습니다."));
    } finally {
      releaseSource(source);
      releaseSource(edges);
      if (epoch === photoEpoch.current) {
        setPhotoBusy(false);
        onPhotoBusyChange?.(false);
      }
    }
  };

  const handleExtractFromSource = async () => {
    if (!sourceImage || !onExtractFromPhoto || !visionReady) return;
    const epoch = ++photoEpoch.current;
    setPhotoBusy(true);
    onPhotoBusyChange?.(true);
    try {
      const blob = await encodeSource(sourceImage, "image/jpeg");
      if (epoch === photoEpoch.current) onExtractFromPhoto(blob);
    } catch (err) {
      if (epoch === photoEpoch.current)
        toast.error(err instanceof Error ? err.message : tr("원본 이미지를 처리하지 못했습니다."));
    } finally {
      if (epoch === photoEpoch.current) {
        setPhotoBusy(false);
        onPhotoBusyChange?.(false);
      }
    }
  };

  const openFilePicker = (action: PhotoAction) => {
    pendingActionRef.current = action;
    fileInputRef.current?.click();
  };

  const handleSaveGuide = async () => {
    try {
      const blob = photoGuide
        ? await encodeSource(
            photoGuide.mode === "photo" ? photoGuide.source : photoGuide.edges,
            "image/png",
          )
        : await renderCameraGuideBlob({ camera, buildingType, aspectRatio });
      await save(blob, "archimaker-camera-guide.png");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tr("가이드를 저장하지 못했습니다."));
    }
  };

  const summaryBox = (
    <div className={`camera-summary ${hasValue ? "set" : ""}`}>
      <Icons.Camera size={14} />
      <span>
        {summary ||
          (photoGuide
            ? tr("사진 구도 참조 첨부됨")
            : tr("기본 시점 (자유) — 아래에서 방위·높이·렌즈를 지정하세요"))}
      </span>
    </div>
  );

  return (
    <>
      {/* Outside the section body: collapsing the panel while the file dialog
          is open would otherwise unmount the input and drop the pick. */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handlePhotoFile(file, pendingActionRef.current);
          e.target.value = "";
        }}
      />
      {galleryAction && (
        <GalleryPickerModal
          open
          onClose={() => setGalleryAction(null)}
          title={
            galleryAction === "attach"
              ? tr("구도 참조로 첨부할 작업물 선택")
              : galleryAction === "extract"
                ? tr("구도 값을 가져올 작업물 선택")
                : tr("참고 사진 선택")
          }
          onPick={([file]) => void handlePhotoFile(file, galleryAction)}
          onOpenLocalFile={() => openFilePicker(galleryAction)}
        />
      )}
      <PanelSection
        label={tr("카메라·구도")}
        optional
        collapsible
        defaultOpen={false}
        summary={hasValue ? undefined : tr("자유 시점")}
        peek={hasValue ? summaryBox : undefined}
        aside={
          hasValue && (
            <button
              type="button"
              className="btn-ghost btn-xs"
              disabled={disabled}
              onClick={handleReset}
            >
              <Icons.Undo size={12} /> {tr("초기화")}
            </button>
          )
        }
      >
        {summaryBox}
        <div className="camera-visualizer">
          <CameraOrbit
            camera={camera}
            buildingType={buildingType}
            aspectRatio={aspectRatio}
            onChange={onChange}
            disabled={disabled}
          />
          <PlanCompass camera={camera} onChange={onChange} disabled={disabled} />
        </div>
        <div className="hint">
          {tr("드래그: 방위·높이 · 휠: 거리 · Shift+휠: 렌즈 · 더블클릭: 스냅")}
        </div>

        <div className="camera-axis-group">
          <span className="camera-axis-label">{tr("방위 (건물 기준)")}</span>
          <div className="camera-pad">
            {AZIMUTH_GRID.map((id) => {
              if (!id) {
                return (
                  <div key="center" className="camera-pad-center" aria-hidden="true">
                    <Icons.Building size={16} />
                    <span className="camera-pad-front">{tr("↑ 정면")}</span>
                  </div>
                );
              }
              const preset = CAMERA_AZIMUTHS.find((a) => a.id === id)!;
              const active = norm.azimuth === id;
              const incompatible = isCameraOptionDisabled(camera, "azimuth", id);
              return (
                <button
                  key={id}
                  type="button"
                  className={`camera-pad-cell ${active ? "active" : ""}`}
                  aria-pressed={active}
                  disabled={disabled}
                  data-tip={
                    incompatible ? `${tr(preset.label)} — ${tr(AUTO_SWITCH_TOOLTIP)}` : undefined
                  }
                  onClick={() =>
                    onChange(setCameraAxis(camera, "azimuth", active ? undefined : id))
                  }
                >
                  {tr(preset.label)}
                </button>
              );
            })}
          </div>
        </div>

        {AXIS_GROUPS.map(({ axis, label, options }) => (
          <div key={axis} className="camera-axis-group">
            <span className="camera-axis-label">{tr(label)}</span>
            <div className="chips">
              {options.map((option) => {
                const active = norm[axis] === option.id;
                const incompatible = isCameraOptionDisabled(camera, axis, option.id);
                return (
                  <button
                    key={option.id}
                    type="button"
                    className={`chip sm ${active ? "active" : ""}`}
                    aria-pressed={active}
                    disabled={disabled}
                    data-tip={incompatible ? tr(AUTO_SWITCH_TOOLTIP) : undefined}
                    onClick={() =>
                      onChange(
                        setCameraAxis(
                          camera,
                          axis,
                          (active ? undefined : option.id) as CameraSpec[typeof axis],
                        ),
                      )
                    }
                  >
                    {tr(option.label)}
                  </button>
                );
              })}
            </div>
          </div>
        ))}

        <div className="camera-axis-group">
          <span className="camera-axis-label">
            {tr("구도 가이드 첨부")}
            <button
              type="button"
              className="btn-ghost btn-xs"
              disabled={disabled}
              onClick={() => void handleSaveGuide()}
            >
              <Icons.Download size={12} /> {tr("가이드 저장")}
            </button>
          </span>
          <Segmented
            options={GUIDE_MODE_OPTIONS}
            value={guideMode}
            onChange={onGuideModeChange}
            block
            disabled={disabled}
            label={tr("구도 가이드 첨부")}
          />
          <div className="hint">
            {tr(
              "건물 박스와 지평선을 구도 가이드 이미지로 함께 전달합니다. 격자는 미리보기에만 표시됩니다.",
            )}
          </div>
        </div>

        <div className="camera-axis-group">
          <span className="camera-axis-label camera-photo-heading">
            {tr("참고 사진에서 구도 가져오기")}
            <span className="source-actions">
              <button
                type="button"
                className="btn-ghost btn-xs"
                disabled={disabled || photoBusy || extractBusy}
                onClick={() => setGalleryAction("none")}
              >
                <Icons.Grid size={12} /> {tr("작업물")}
              </button>
              <button
                type="button"
                className="btn-ghost btn-xs"
                disabled={disabled || photoBusy || extractBusy}
                onClick={() => openFilePicker("none")}
              >
                {photoBusy ? <span className="spinner sm" /> : <Icons.Upload size={12} />}
                {tr("사진 열기")}
              </button>
            </span>
          </span>

          {(loadedPhoto || photoGuide) && (
            <div className="camera-photo-box">
              <div className="source-thumb">
                {/* biome-ignore lint/performance/noImgElement: blob: object URLs can't go through next/image */}
                <img
                  src={
                    photoGuide
                      ? photoGuide.mode === "photo"
                        ? photoGuide.source.url
                        : photoGuide.edges.url
                      : loadedPhoto!.edges.url
                  }
                  alt={tr("구도 참조 미리보기")}
                />
              </div>
            </div>
          )}

          <div className="camera-photo-actions">
            {extractBusy && onCancelExtract && (
              <button type="button" className="btn-secondary btn-sm" onClick={onCancelExtract}>
                <Icons.X size={14} /> {tr("구도 추출 취소")}
              </button>
            )}
            {sourceImage && onExtractFromPhoto && (
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={disabled || extractBusy || photoBusy || !visionReady}
                onClick={() => void handleExtractFromSource()}
              >
                {extractBusy ? <span className="spinner sm" /> : <Icons.Sparkles size={14} />}
                {tr("원본에서 구도 추출")}
              </button>
            )}
            {onExtractFromPhoto && (
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={disabled || extractBusy || photoBusy || !visionReady}
                onClick={() => {
                  if (loadedPhoto) {
                    onExtractFromPhoto(loadedPhoto.file);
                  } else {
                    setGalleryAction("extract");
                  }
                }}
              >
                {extractBusy ? <span className="spinner sm" /> : <Icons.Sparkles size={14} />}
                {tr("값만 가져오기")}
              </button>
            )}
            {!photoGuide ? (
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={disabled || photoBusy}
                onClick={() => {
                  if (loadedPhoto) {
                    attachPhotoGuide(loadedPhoto.source, loadedPhoto.edges, "photo-edges");
                  } else {
                    setGalleryAction("attach");
                  }
                }}
              >
                <Icons.Photo size={14} /> {tr("사진을 구도 참조로 첨부")}
              </button>
            ) : (
              <button
                type="button"
                className="btn-ghost btn-sm"
                disabled={disabled}
                onClick={() => onPhotoGuideChange(null)}
              >
                <Icons.X size={13} /> {tr("첨부 해제")}
              </button>
            )}
          </div>

          {photoGuide && (
            <div className="camera-photo-mode">
              <Segmented
                options={PHOTO_MODE_OPTIONS}
                value={photoGuide.mode}
                onChange={(mode) => onPhotoGuideChange({ ...photoGuide, mode })}
                block
                disabled={disabled}
                label={tr("사진 구도 참조 방식")}
              />
              {photoGuide.mode === "photo" && (
                <div className="hint">
                  {tr(
                    "원본 사진을 첨부하면 참고 사진의 건물 디자인·재질이 함께 묻어날 수 있습니다.",
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </PanelSection>
    </>
  );
}
