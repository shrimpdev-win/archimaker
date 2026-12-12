"use client";

import { type CSSProperties, useEffect, useRef, useState } from "react";
import { Icons } from "@/components/Icon";
import { useToolReferences } from "@/components/shell/AppShell";
import { useTranslate } from "@/components/shell/language";
import { useProvider } from "@/components/shell/ProviderContext";
import { useToast } from "@/components/shell/Toast";
import { CameraPanel } from "@/components/ui/CameraPanel";
import {
  ChipGroup,
  COUNT_OPTIONS,
  type Count,
  Field,
  labelOf,
  PanelSection,
  PromptInput,
  RangeField,
  Segmented,
  TileGroup,
} from "@/components/ui/controls";
import { controlGlyph, lightingGlyph, viewGlyph } from "@/components/ui/Glyphs";
import { ImageDropzone } from "@/components/ui/ImageDropzone";
import { ReferenceImages } from "@/components/ui/ReferenceImages";
import { ResultsView } from "@/components/ui/ResultsView";
import { RunFooter } from "@/components/ui/RunFooter";
import { SourcePicker } from "@/components/ui/SourcePicker";
import { UnsavedResults } from "@/components/ui/UnsavedResults";
import { Canvas, Frame, Inspector, Workspace } from "@/components/ui/workspace";
import { useAiTask } from "@/hooks/useAiTask";
import { useCameraExtract } from "@/hooks/useCameraExtract";
import { useResults } from "@/hooks/useResults";
import { useSaveImage } from "@/hooks/useSaveImage";
import { useSource } from "@/hooks/useSource";
import { retainUnsavedFile } from "@/hooks/useUnsavedResults";
import { useUrlPrefill } from "@/hooks/useUrlPrefill";
import { edit } from "@/lib/ai";
import { abortError } from "@/lib/ai/tauri";
import { compositionGuideBlob } from "@/lib/camera/guide";
import {
  applyViewCameraDefaults,
  type CameraSpec,
  closestAspectRatio,
  type GuideMode,
  type GuideSource,
  isCameraEmpty,
  normalizeCamera,
} from "@/lib/camera/spec";
import { addHistory, deleteHistory, type GenerateRecipe } from "@/lib/client/history";
import {
  base64ToBlob,
  ctx2d,
  encodeSource,
  extensionFor,
  fromCanvas,
  loadSource,
  makeCanvas,
  releaseSource,
  type SourceImage,
} from "@/lib/client/image";
import { edgeMap } from "@/lib/client/preprocess";
import { useSessionPhotoGuide, useToolState } from "@/lib/client/toolSession";
import {
  ADHERENCE,
  CONTROL_TYPES,
  type ControlType,
  LIGHTINGS,
  QUALITIES,
  type Quality,
  STYLES,
  VIEWS,
} from "@/lib/presets";

// Edge detection runs on the main thread; capping its input keeps slider
// feedback responsive. Models don't need finer edges than this anyway.
const EDGE_WORK_EDGE = 1536;

function downscale(src: HTMLCanvasElement, maxEdge: number): HTMLCanvasElement {
  const scale = Math.min(1, maxEdge / Math.max(src.width, src.height));
  if (scale === 1) return src;
  const out = makeCanvas(Math.round(src.width * scale), Math.round(src.height * scale));
  const ctx = ctx2d(out);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, out.width, out.height);
  return out;
}

const CONTROL_HINT: Record<ControlType, string> = {
  canny: "윤곽선을 그대로 따라 렌더합니다. 형태·개구부 위치를 정확히 유지할 때.",
  lineart: "부드러운 선화로 변환합니다. 스케치 느낌 원본이나 디테일이 많은 사진에.",
  depth: "AI가 원근(앞뒤 거리)을 추정합니다. 매스·공간감은 유지하고 표면은 새로 디자인할 때.",
  sketch: "올린 손 스케치·매스 모형 이미지를 그대로 가이드로 사용합니다.",
};

export function ControlStudio() {
  const tr = useTranslate();
  const { provider, current } = useProvider();
  const [photoBusy, setPhotoBusy] = useState(false);
  const toast = useToast();
  const task = useAiTask({ tool: "/control", slot: "main", title: tr("구조 제어 렌더") });
  const depthTask = useAiTask({ tool: "/control", slot: "depth", title: tr("AI 뎁스 추출") });
  const results = useResults("control", "/control");
  const refs = useToolReferences("control", 3);
  const { source, sourceId, load, loading, bindSource } = useSource("/control");
  const save = useSaveImage();
  const [rawMap, setRawMap] = useToolState<SourceImage | null>("/control:map", null);
  const [depthFile, setDepthFile] = useToolState<Blob | null>("/control:depthFile", null);
  const [mapKey, setMapKey] = useToolState<string | null>("/control:mapKey", null);
  const [failedMap, setFailedMap] = useState<string | null>(null);
  const [attempt, setAttempt] = useToolState("/control:attempt", 0);
  const [mapBusy, setMapBusy] = useState(false);
  const seq = useRef(0);

  const [control, setControl] = useToolState<ControlType>("/control:control", "canny");
  const [low, setLow] = useToolState("/control:low", 60);
  const [high, setHigh] = useToolState("/control:high", 160);
  const [strength, setStrength] = useToolState("/control:strength", 1.6);
  const [prompt, setPrompt] = useToolState("/control:prompt", "");
  const [adherence, setAdherence] = useToolState<(typeof ADHERENCE)[number]["id"]>(
    "/control:adherence",
    "balanced",
  );
  const [view, setView] = useToolState<string | undefined>("/control:view", undefined);
  const [style, setStyle] = useToolState<string | undefined>("/control:style", undefined);
  const [lighting, setLighting] = useToolState<string | undefined>("/control:lighting", "golden");
  const [camera, setCamera] = useToolState<CameraSpec>("/control:camera", {});
  const [guideMode, setGuideMode] = useToolState<GuideMode>("/control:guideMode", "off");
  const { photoGuide, setPhotoGuide, restoringPhoto } = useSessionPhotoGuide("/control");
  const [quality, setQuality] = useToolState<Quality>("/control:quality", "standard");
  const [count, setCount] = useToolState<Count>("/control:count", 1);
  const { expected, setExpected } = results;

  useUrlPrefill({
    onCamera: setCamera,
    onHistory: (_item, recipe, { cameraFromUrl }) => {
      if (!recipe) return;
      if (!cameraFromUrl && recipe.camera) setCamera(recipe.camera);
      if (recipe.view) setView(recipe.view);
      if (recipe.style) setStyle(recipe.style);
      if (recipe.lighting) setLighting(recipe.lighting);
      if (recipe.quality) setQuality(recipe.quality);
    },
  });

  const handleViewChange = (nextView: string | undefined) => {
    setView(nextView);
    if (nextView) {
      setCamera((prev) => applyViewCameraDefaults(prev, nextView));
    }
  };

  const extraction = useCameraExtract({ provider, camera, bindSource, onCamera: setCamera });

  // Match the exact input and settings even before the debounced effect runs.
  const edgeSettings =
    control === "canny" ? `${low}/${high}` : control === "lineart" ? strength : "";
  const requestedMap = `${sourceId}/${control}/${edgeSettings}/${attempt}`;
  const map = mapKey === requestedMap ? rawMap : null;
  const setMap = (img: SourceImage | null, key: string | null = null) => {
    setRawMap((previous) => {
      if (previous && previous !== img) releaseSource(previous);
      return img;
    });
    setMapKey(key);
  };

  // Recompute edge maps (debounced) when the source or settings change. The
  // sequence counter drops stale results if settings changed mid-compute.
  // biome-ignore lint/correctness/useExhaustiveDependencies: setMap is stable for our purposes
  useEffect(() => {
    const id = ++seq.current;
    setFailedMap(null);
    if (!source || (control !== "canny" && control !== "lineart")) {
      setMapBusy(false);
      if (control !== "depth") setMap(null);
      return;
    }
    if (map) {
      setMapBusy(false);
      return;
    }
    setMapBusy(true);
    const fail = (err: unknown) => {
      console.error("control map failed", err);
      if (id === seq.current) {
        setMap(null);
        setFailedMap(requestedMap);
        setMapBusy(false);
        toast.error(tr("컨트롤 맵을 만들지 못했습니다. 다른 이미지로 다시 시도하세요."));
      }
    };
    const t = setTimeout(() => {
      // The edge pass runs synchronously here; a throw must not leave the
      // map stuck in its busy state (and the run button disabled).
      let out: HTMLCanvasElement;
      try {
        const work = downscale(source.canvas, EDGE_WORK_EDGE);
        out = edgeMap(
          work,
          control === "canny" ? { kind: "canny", low, high } : { kind: "lineart", strength },
        );
      } catch (err) {
        fail(err);
        return;
      }
      fromCanvas(out)
        .then((img) => {
          if (id === seq.current) {
            setMap(img, requestedMap);
            setMapBusy(false);
          } else {
            URL.revokeObjectURL(img.url);
          }
        })
        .catch(fail);
    }, 250);
    return () => {
      seq.current += 1;
      clearTimeout(t);
    };
  }, [source, control, low, high, strength, requestedMap]);

  // A depth map belongs to the source it was estimated from.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the source changes
  useEffect(() => {
    if (mapKey && !mapKey.startsWith(`${sourceId}/`)) {
      setDepthFile(null);
      setMap(null);
    }
  }, [source]);

  const switchControl = (next: ControlType | undefined) => {
    if (!next || next === control) return;
    setDepthFile(null);
    if (next === "depth" || control === "depth") setMap(null);
    setControl(next);
  };

  const extractDepth = () =>
    depthTask.run(
      async (taskSignal, { success }) => {
        const signal = bindSource(taskSignal);
        if (!source) return;
        if (loading || !current?.imageReady) return;
        const image = await encodeSource(source, "image/jpeg");
        signal.throwIfAborted();
        const res = await edit({ mode: "depth", provider }, { image }, signal);
        signal.throwIfAborted();
        const img = res.images[0];
        const blob = base64ToBlob(img.data, img.mimeType);
        const depth = await loadSource(blob);
        // A cancel that lands while the map is decoding must not apply or save it.
        if (signal.aborted) {
          releaseSource(depth);
          throw abortError();
        }
        const saved = await addHistory([
          {
            tool: "depth",
            prompt: tr("AI 뎁스 맵"),
            provider: res.provider,
            model: res.model,
            blob,
            width: depth.width,
            height: depth.height,
          },
        ]).catch((err: unknown) => {
          console.error("history save failed", err);
          return [];
        });
        if (signal.aborted) {
          releaseSource(depth);
          await Promise.allSettled(saved.map((item) => deleteHistory(item.id)));
          throw abortError();
        }
        if (!saved.length) {
          const key = crypto.randomUUID();
          retainUnsavedFile({
            key,
            blob,
            tool: "depth",
            reason: tr("갤러리에 뎁스 맵을 저장하지 못했습니다."),
            name: `archimaker-depth-${key.slice(0, 8)}.${extensionFor(blob.type)}`,
          });
        }
        setDepthFile(blob);
        setMap(depth, requestedMap);
        success(tr("뎁스 맵을 추출했습니다."), saved);
      },
      { detail: tr("원근과 깊이 분석") },
    );

  const guideReady = control === "sketch" ? Boolean(source) : Boolean(map) && !mapBusy;
  const aspectRatio = closestAspectRatio(source?.width, source?.height);
  const normalizedCam = normalizeCamera(camera);
  const cameraPayload =
    !isCameraEmpty(normalizedCam) || normalizedCam.orbit ? normalizedCam : undefined;

  const run = () =>
    task.run(
      async (taskSignal, { success }) => {
        const signal = bindSource(taskSignal);
        if (!source || loading || photoBusy || refs.pending > 0) return;
        const guide =
          control === "sketch"
            ? await encodeSource(source, "image/jpeg")
            : map
              ? await encodeSource(map, "image/png")
              : null;
        if (!guide) {
          toast.info(
            control === "depth"
              ? tr("먼저 AI 뎁스를 추출하세요.")
              : tr("컨트롤 맵을 준비 중입니다."),
          );
          return;
        }
        setExpected(count);
        const useCompGuide = guideMode !== "off";
        const guideSource: GuideSource = photoGuide ? photoGuide.mode : "generated";
        const compGuideBlob = useCompGuide
          ? await compositionGuideBlob(photoGuide, { camera: normalizedCam, aspectRatio })
          : undefined;
        const styleRefs = await refs.blobs();
        const references = compGuideBlob ? [compGuideBlob, ...styleRefs.slice(0, 3)] : styleRefs;

        signal.throwIfAborted();
        const res = await edit(
          {
            mode: "control",
            provider,
            prompt,
            control,
            adherence,
            view,
            style,
            lighting,
            camera: cameraPayload,
            guide: guideMode,
            ...(useCompGuide ? { guideSource } : {}),
            quality,
            count,
          },
          { image: guide, references },
          signal,
        );
        signal.throwIfAborted();
        const recipe: GenerateRecipe = {
          v: 1,
          prompt,
          promptMode: "compose",
          ...(view ? { view } : {}),
          ...(style ? { style } : {}),
          ...(lighting ? { lighting } : {}),
          ...(cameraPayload ? { camera: cameraPayload } : {}),
          aspectRatio,
          quality,
          ...(useCompGuide ? { guide: guideMode, guideSource } : {}),
        };
        const items = await results.ingest(res, prompt, undefined, recipe, signal);
        success(tr("{0}장 렌더했습니다.", res.images.length), items);
      },
      { detail: prompt, expected: count, aspectRatio: aspectRatio },
    );

  const busy =
    loading || restoringPhoto || photoBusy || task.busy || depthTask.busy || extraction.busy;
  const mapLabel = tr(CONTROL_TYPES.find((c) => c.id === control)?.label ?? "");

  const runHint = !source
    ? tr("원본 이미지를 올리세요")
    : !prompt.trim()
      ? tr("렌더 지시를 입력하세요")
      : control === "depth" && !map && !depthTask.busy
        ? tr("AI 뎁스를 먼저 추출하세요")
        : undefined;

  return (
    <Workspace>
      <Inspector
        icon="Layers"
        eyebrow="STRUCTURE CONTROL"
        title={tr("구조 제어 렌더")}
        help={tr(
          "원본에서 윤곽(Canny)·선화·뎁스를 뽑아 형태와 구도를 고정한 채 새로운 재료·분위기로 렌더합니다. 스케치·매스 모형을 실사로 바꿀 때 쓰세요.",
        )}
        footer={
          <RunFooter
            label={tr("구조 유지하며 렌더")}
            busy={task.busy}
            disabled={
              !source ||
              !prompt.trim() ||
              !guideReady ||
              refs.pending > 0 ||
              loading ||
              restoringPhoto ||
              photoBusy ||
              depthTask.busy ||
              extraction.busy
            }
            requestCount={count}
            onRun={run}
            hint={runHint}
          />
        }
      >
        {(source || loading) && (
          <PanelSection label={tr("원본")}>
            <SourcePicker
              source={source}
              loading={loading}
              onFile={(f) => void load(f)}
              disabled={busy}
            />
          </PanelSection>
        )}

        <PanelSection label={tr("컨트롤 유형")} hint={tr(CONTROL_HINT[control])}>
          <TileGroup
            label={tr("컨트롤 유형")}
            options={CONTROL_TYPES}
            value={control}
            onChange={switchControl}
            glyph={controlGlyph}
            disabled={busy}
          />
          {control === "canny" && (
            <>
              <RangeField
                label={tr("약한 엣지 임계값")}
                value={low}
                min={10}
                max={Math.min(250, high)}
                onChange={setLow}
              />
              <RangeField
                label={tr("강한 엣지 임계값")}
                value={high}
                min={Math.max(20, low)}
                max={400}
                onChange={setHigh}
              />
            </>
          )}
          {control === "lineart" && (
            <RangeField
              label={tr("선 진하기")}
              value={strength}
              min={0.5}
              max={4}
              step={0.1}
              onChange={setStrength}
              format={(v) => v.toFixed(1)}
            />
          )}
          {depthTask.busy && (
            <button type="button" className="btn-secondary btn-block" onClick={depthTask.cancel}>
              <Icons.X size={14} /> {tr("뎁스 추출 취소")}
            </button>
          )}
          {control === "depth" && (
            <button
              type="button"
              className="btn-secondary btn-block"
              disabled={!source || busy || !current?.imageReady}
              onClick={() => void extractDepth()}
            >
              {depthTask.busy ? <span className="spinner sm" /> : <Icons.Layers size={16} />}
              {map ? tr("뎁스 다시 추출") : tr("AI 뎁스 추출")}
            </button>
          )}
        </PanelSection>

        <PanelSection label={tr("렌더 지시")}>
          <PromptInput
            label={tr("렌더 지시")}
            rows={4}
            value={prompt}
            onChange={setPrompt}
            placeholder={tr(
              "예) 노출콘크리트와 따뜻한 목재 루버의 미니멀 주택, 저녁 실내조명이 새어 나오는 장면",
            )}
            disabled={busy}
          />
        </PanelSection>
        <PanelSection
          label={tr("형태 고정 강도")}
          hint={tr("엄격: 윤곽·개구부까지 그대로 / 균형: 매스·구도 유지 / 자유: 구도만 참고")}
        >
          <Segmented
            options={ADHERENCE}
            value={adherence}
            onChange={setAdherence}
            block
            disabled={busy}
            label={tr("형태 고정 강도")}
          />
        </PanelSection>
        <PanelSection label={tr("표현")} optional collapsible summary={labelOf(VIEWS, view)}>
          <TileGroup
            label={tr("표현")}
            options={VIEWS}
            value={view}
            onChange={handleViewChange}
            glyph={viewGlyph}
            allowNone
            disabled={busy}
          />
        </PanelSection>
        <CameraPanel
          camera={camera}
          onChange={setCamera}
          aspectRatio={aspectRatio}
          guideMode={guideMode}
          onGuideModeChange={setGuideMode}
          photoGuide={photoGuide}
          onPhotoGuideChange={setPhotoGuide}
          onExtractFromPhoto={extraction.extract}
          visionReady={Boolean(current?.visionReady)}
          onCancelExtract={extraction.cancel}
          onPhotoBusyChange={setPhotoBusy}
          sourceImage={source}
          extractBusy={extraction.busy}
          disabled={busy}
        />
        <PanelSection label={tr("양식")} optional collapsible summary={labelOf(STYLES, style)}>
          <ChipGroup options={STYLES} value={style} onChange={setStyle} allowNone disabled={busy} />
        </PanelSection>
        <PanelSection
          label={tr("조명·분위기")}
          optional
          collapsible
          summary={labelOf(LIGHTINGS, lighting)}
        >
          <TileGroup
            label={tr("조명·분위기")}
            options={LIGHTINGS}
            value={lighting}
            onChange={setLighting}
            glyph={lightingGlyph}
            columns={5}
            compact
            allowNone
            disabled={busy}
          />
        </PanelSection>
        <PanelSection
          label={tr("스타일 참조 이미지")}
          optional
          collapsible
          summary={refs.refs.length > 0 ? tr("{0}장", refs.refs.length) : undefined}
          hint={tr("재료·색감만 참고합니다. 최대 3장.")}
        >
          <ReferenceImages state={refs} disabled={busy} />
        </PanelSection>
        <PanelSection
          label={tr("출력")}
          hint={tr("출력 비율은 원본에 맞춥니다 (≈ {0}).", aspectRatio)}
        >
          <div className="field-row">
            <Field label={tr("품질")}>
              <Segmented
                options={QUALITIES}
                value={quality}
                onChange={setQuality}
                block
                disabled={busy}
                label={tr("품질")}
              />
            </Field>
            <Field label={tr("개수")}>
              <Segmented
                options={COUNT_OPTIONS}
                value={count}
                onChange={setCount}
                block
                disabled={busy}
                label={tr("개수")}
              />
            </Field>
          </div>
        </PanelSection>
      </Inspector>

      <Canvas
        label={tr("입력과 결과")}
        onFileDrop={
          source
            ? (f) =>
                busy ? toast.info(tr("작업이 끝난 뒤에 원본을 교체할 수 있습니다.")) : void load(f)
            : undefined
        }
      >
        {source ? (
          <Frame
            fill
            icon="Layers"
            title={tr("입력 · 컨트롤 맵")}
            meta={`${source.width}×${source.height}`}
          >
            <div
              className="pair pair-fill"
              style={{ "--ratio": source.width / source.height } as CSSProperties}
            >
              <div className="pane">
                <div className="pane-head">{tr("원본")}</div>
                <div className="well">
                  {/* biome-ignore lint/performance/noImgElement: blob: object URLs can't go through next/image */}
                  <img src={source.url} alt={tr("원본")} />
                </div>
              </div>
              <div className="pane">
                <div className="pane-head">
                  <span>
                    {tr("컨트롤 맵")} <span className="badge badge-info">{mapLabel}</span>
                  </span>
                  {map && control !== "sketch" && (
                    <button
                      type="button"
                      className="btn-ghost btn-xs"
                      onClick={async () => {
                        try {
                          const blob = depthFile ?? (await encodeSource(map, "image/png"));
                          await save(blob, `archimaker-${control}.${extensionFor(blob.type)}`);
                        } catch (err) {
                          console.error("map export failed", err);
                          toast.error(tr("맵을 파일로 저장하지 못했습니다."));
                        }
                      }}
                    >
                      <Icons.Download size={13} /> {tr("맵 저장")}
                    </button>
                  )}
                </div>
                <div className="well">
                  {control === "sketch" ? (
                    // biome-ignore lint/performance/noImgElement: blob: object URLs can't go through next/image
                    <img src={source.url} alt={tr("스케치 가이드")} />
                  ) : map && !(mapBusy && control !== "depth") ? (
                    // biome-ignore lint/performance/noImgElement: blob: object URLs can't go through next/image
                    <img src={map.url} alt={tr("{0} 맵", mapLabel)} />
                  ) : failedMap === requestedMap ? (
                    <div className="well-empty">
                      {tr("컨트롤 맵을 만들지 못했습니다.")}
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        onClick={() => setAttempt((n) => n + 1)}
                      >
                        {tr("다시 계산")}
                      </button>
                    </div>
                  ) : depthTask.busy || mapBusy ? (
                    <div className="well-empty">
                      <span className="spinner lg" />
                      {depthTask.busy ? tr("AI가 뎁스를 추정하는 중…") : tr("컨트롤 맵 계산 중…")}
                    </div>
                  ) : (
                    <div className="well-empty">
                      <Icons.Layers size={22} />
                      {control === "depth"
                        ? tr("AI 뎁스 추출이 필요합니다")
                        : tr("컨트롤 맵 준비 중")}
                    </div>
                  )}
                </div>
              </div>
            </div>
            {map && depthFile && <UnsavedResults blobs={[depthFile]} />}
          </Frame>
        ) : (
          !loading && (
            <ImageDropzone
              onFile={(f) => void load(f)}
              title={tr("형태를 가져올 이미지를 올리세요")}
            />
          )
        )}
        {source && (
          <ResultsView
            tool="/control"
            items={results.items}
            meta={results.meta}
            busy={task.busy}
            startedAt={task.startedAt}
            expected={expected}
            aspectRatio={aspectRatio}
            onCancel={task.cancel}
            beforeUrl={source.url}
            emptyTitle=""
            emptyText=""
          />
        )}
      </Canvas>
    </Workspace>
  );
}
