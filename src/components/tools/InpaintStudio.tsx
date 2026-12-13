"use client";

import { useEffect, useRef, useState } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { useProvider } from "@/components/shell/ProviderContext";
import { useToast } from "@/components/shell/Toast";
import { MaskEditor, type MaskEditorHandle } from "@/components/tools/MaskEditor";
import { CameraPanel } from "@/components/ui/CameraPanel";
import {
  COUNT_OPTIONS,
  type Count,
  Field,
  PanelSection,
  PromptInput,
  Segmented,
  Switch,
} from "@/components/ui/controls";
import { ImageDropzone } from "@/components/ui/ImageDropzone";
import { RegionFinder, useRegionFinder } from "@/components/ui/RegionFinder";
import { RegionOverlay } from "@/components/ui/RegionOverlay";
import { ResultsView } from "@/components/ui/ResultsView";
import { RunFooter } from "@/components/ui/RunFooter";
import { SourcePicker } from "@/components/ui/SourcePicker";
import { Canvas, Frame, Inspector, Workspace } from "@/components/ui/workspace";
import { useAiTask } from "@/hooks/useAiTask";
import { useCameraExtract } from "@/hooks/useCameraExtract";
import { useResults } from "@/hooks/useResults";
import { useSource } from "@/hooks/useSource";
import { useUrlPrefill } from "@/hooks/useUrlPrefill";
import { edit, guardLayerConnection } from "@/lib/ai";
import { compositionGuideBlob } from "@/lib/camera/guide";
import {
  type CameraSpec,
  closestAspectRatio,
  type GuideMode,
  type GuideSource,
  isCameraEmpty,
  normalizeCamera,
} from "@/lib/camera/spec";
import type { GenerateRecipe } from "@/lib/client/history";
import { ctx2d, encodeSource, makeCanvas } from "@/lib/client/image";
import { buildBinaryMask, buildGuide, compositeOverSource, expandMask } from "@/lib/client/mask";
import {
  getToolDraft,
  setToolDraft,
  useSessionPhotoGuide,
  useToolState,
} from "@/lib/client/toolSession";
import { type MaskMargin, marginPixels } from "@/lib/image/mask-ops";
import { INPAINT_QUICK, QUALITIES, type Quality } from "@/lib/presets";

const MARGINS: readonly { id: MaskMargin; label: string }[] = [
  { id: "none", label: "칠한 그대로" },
  { id: "tight", label: "조금 넓게" },
  { id: "wide", label: "넉넉히" },
];

export function InpaintStudio() {
  const tr = useTranslate();
  const { provider, current } = useProvider();
  const [photoBusy, setPhotoBusy] = useState(false);
  const toast = useToast();
  const task = useAiTask({ tool: "/inpaint", slot: "main", title: tr("마스킹 편집") });
  const results = useResults("inpaint", "/inpaint");
  const { source, load, loading, bindSource } = useSource("/inpaint");
  const maskRef = useRef<HTMLCanvasElement | null>(null);
  const editorRef = useRef<MaskEditorHandle | null>(null);
  const [hasMask, setHasMask] = useState(false);
  // Copy pixels rather than retaining the editor's detached DOM tree.
  useEffect(() => {
    const canvas = maskRef.current;
    if (!source || !canvas) return;
    const saved = getToolDraft<{ url: string; mask: HTMLCanvasElement }>("/inpaint:mask");
    if (saved?.url === source.url) {
      ctx2d(canvas).drawImage(saved.mask, 0, 0);
      // The editor recalculates coverage and enables Clear when a stroke
      // ends. Its cancel path reads the canvas without drawing or adding undo.
      canvas.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, isPrimary: true }));
    }
    setToolDraft("/inpaint:mask", null);
    return () => {
      const mask = makeCanvas(canvas.width, canvas.height);
      ctx2d(mask).drawImage(canvas, 0, 0);
      setToolDraft("/inpaint:mask", { url: source.url, mask });
    };
  }, [source]);
  const [prompt, setPrompt] = useToolState("/inpaint:prompt", "");
  const [camera, setCamera] = useToolState<CameraSpec>("/inpaint:camera", {});
  const [guideMode, setGuideMode] = useToolState<GuideMode>("/inpaint:guideMode", "off");
  const { photoGuide, setPhotoGuide, restoringPhoto } = useSessionPhotoGuide("/inpaint");
  const [composite, setComposite] = useToolState("/inpaint:composite", true);
  const [margin, setMargin] = useToolState<MaskMargin>("/inpaint:margin", "none");
  const [quality, setQuality] = useToolState<Quality>("/inpaint:quality", "standard");
  const [count, setCount] = useToolState<Count>("/inpaint:count", 1);
  const { expected, setExpected } = results;

  useUrlPrefill({
    onCamera: setCamera,
    onHistory: (_item, recipe, { cameraFromUrl }) => {
      if (!recipe) return;
      if (!cameraFromUrl && recipe.camera) setCamera(recipe.camera);
      if (recipe.quality) setQuality(recipe.quality);
    },
  });

  const extraction = useCameraExtract({ provider, camera, bindSource, onCamera: setCamera });
  const finder = useRegionFinder({ source, bindSource });

  const aspectRatio = closestAspectRatio(source?.width, source?.height);
  const normalizedCam = normalizeCamera(camera);
  const cameraPayload =
    !isCameraEmpty(normalizedCam) || normalizedCam.orbit ? normalizedCam : undefined;
  const busy =
    loading || restoringPhoto || photoBusy || task.busy || extraction.busy || finder.busy;

  const run = () => {
    if (editorRef.current?.isRestoring()) {
      toast.info(tr("실행 취소 복원 중입니다. 잠시 후 다시 시도하세요."));
      return;
    }
    const mask = maskRef.current;
    if (!source || !mask || loading || photoBusy || finder.busy) return;
    if (!hasMask) {
      toast.info(tr("먼저 이미지에서 바꿀 영역을 칠하세요."));
      return;
    }
    void task.run(
      async (taskSignal, { success }) => {
        const checkConnection = guardLayerConnection(provider);
        const signal = bindSource(taskSignal);
        setExpected(count);
        // Snapshot the mask: the user may keep painting while the model works,
        // but the composite must use the mask that was actually sent. The
        // margin grows it once, for the model inputs and the composite alike.
        const maskSnap = expandMask(mask, marginPixels(margin, mask.width, mask.height));
        const sourceCanvas = source.canvas;

        const useCompGuide = guideMode !== "off";
        const guideSource: GuideSource = photoGuide ? photoGuide.mode : "generated";
        const compGuideBlob = useCompGuide
          ? await compositionGuideBlob(photoGuide, { camera: normalizedCam, aspectRatio })
          : undefined;

        const [image, guide, binaryMask] = await Promise.all([
          encodeSource(source, "image/jpeg"),
          buildGuide(sourceCanvas, maskSnap),
          buildBinaryMask(maskSnap),
        ]);
        signal.throwIfAborted();
        checkConnection();
        const res = await edit(
          {
            mode: "inpaint",
            provider,
            prompt,
            camera: cameraPayload,
            guide: guideMode,
            ...(useCompGuide ? { guideSource } : {}),
            quality,
            count,
          },
          {
            image,
            guide,
            mask: binaryMask,
            references: compGuideBlob ? [compGuideBlob] : undefined,
          },
          signal,
        );
        const recipe: GenerateRecipe = {
          v: 1,
          prompt,
          promptMode: "compose",
          ...(cameraPayload ? { camera: cameraPayload } : {}),
          aspectRatio,
          quality,
          ...(useCompGuide ? { guide: guideMode, guideSource } : {}),
        };
        signal.throwIfAborted();
        let reframed = false;
        const items = await results.ingest(
          res,
          prompt,
          composite
            ? (raw) =>
                compositeOverSource(sourceCanvas, maskSnap, raw, () => {
                  reframed = true;
                })
            : undefined,
          recipe,
          signal,
        );
        success(tr("편집을 완료했습니다."), items);
        if (reframed) {
          toast.info(
            tr(
              "AI 결과의 화면 비율이 원본과 달라 원본 크기에 맞춰 합성했습니다. 경계가 어긋나 보이면 '마스크 밖 원본 유지'를 끄고 다시 실행해 보세요.",
            ),
          );
        }
      },
      { detail: prompt, expected: count, aspectRatio: aspectRatio },
    );
  };

  const runHint = !source
    ? tr("편집할 이미지를 올리세요")
    : !hasMask
      ? tr("바꿀 영역을 칠하세요")
      : !prompt.trim()
        ? tr("편집 지시를 입력하세요")
        : undefined;

  return (
    <Workspace>
      <Inspector
        icon="Brush"
        eyebrow="INPAINT · MASK"
        title={tr("마스킹 편집")}
        help={tr(
          "바꾸고 싶은 부분만 브러시로 칠하고 지시하면 그 영역만 다시 그립니다. 제거·교체·추가 모두 가능합니다.",
        )}
        footer={
          <RunFooter
            label={tr("칠한 영역 다시 그리기")}
            icon="Brush"
            busy={task.busy}
            disabled={
              !source ||
              !hasMask ||
              !prompt.trim() ||
              loading ||
              restoringPhoto ||
              photoBusy ||
              extraction.busy ||
              finder.busy
            }
            requestCount={count}
            onRun={run}
            hint={runHint}
          />
        }
      >
        {(source || loading) && (
          <PanelSection label={tr("원본 이미지")}>
            <SourcePicker
              source={source}
              loading={loading}
              onFile={(f) => void load(f)}
              disabled={busy}
            />
          </PanelSection>
        )}
        <RegionFinder
          finder={finder}
          hasSource={Boolean(source)}
          disabled={loading || photoBusy || task.busy || extraction.busy}
          onApply={(polys, op) => {
            if (!editorRef.current?.fillPolygons(polys, op)) return;
            toast.success(
              op === "add"
                ? tr("찾은 영역 {0}개를 마스크에 추가했습니다.", polys.length)
                : tr("찾은 영역 {0}개를 마스크에서 뺐습니다.", polys.length),
            );
          }}
        />
        <PanelSection
          label={tr("편집 지시")}
          hint={tr(
            "칠한 영역에 무엇을 할지 구체적으로 적으세요. 예) '이 창을 아치형 목재 창호로 바꿔줘'",
          )}
        >
          <div className="chips">
            {INPAINT_QUICK.map((q) => (
              <button
                key={q.id}
                type="button"
                className={`chip sm ${prompt === tr(q.prompt) ? "active" : ""}`}
                aria-pressed={prompt === tr(q.prompt)}
                disabled={busy}
                onClick={() => setPrompt(tr(q.prompt))}
              >
                {tr(q.label)}
              </button>
            ))}
          </div>
          <PromptInput
            label={tr("편집 지시")}
            rows={4}
            value={prompt}
            onChange={setPrompt}
            placeholder={tr("예) 칠한 부분의 벽을 붉은 벽돌로 바꾸고 덩굴식물을 더해줘")}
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
        <PanelSection
          label={tr("편집 영역")}
          hint={tr(
            "물체를 지우거나 바꿀 때는 그림자·반사까지 다시 그리도록 영역 여유를 넓히세요. Gemini API의 Nano Banana 3와 OpenAI API의 GPT Image에는 칠한 영역을 정밀 마스크로 함께 보냅니다(Nano Banana 3는 짧은 변 512px 이상). 그 밖에는 빨간 표시 이미지로 전달합니다.",
          )}
        >
          <Field label={tr("영역 여유")}>
            <Segmented
              options={MARGINS}
              value={margin}
              onChange={setMargin}
              block
              disabled={busy}
              label={tr("영역 여유")}
            />
          </Field>
          <Switch
            checked={composite}
            onChange={setComposite}
            label={tr("마스크 밖 원본 유지")}
            desc={tr("켜면 칠하지 않은 픽셀은 원본 그대로 두고 칠한 영역만 결과로 교체합니다.")}
          />
        </PanelSection>
        <PanelSection label={tr("출력")}>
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
        label={tr("마스크 편집과 결과")}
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
            icon="Brush"
            title={tr("마스크")}
            meta={`${source.width}×${source.height}`}
            flush
          >
            <MaskEditor
              ref={editorRef}
              source={source}
              maskRef={maskRef}
              onChange={setHasMask}
              disabled={busy}
              overlay={
                <RegionOverlay
                  regions={finder.regions}
                  selected={finder.selected}
                  highlight={finder.highlight}
                  width={source.width}
                  height={source.height}
                />
              }
            />
          </Frame>
        ) : (
          !loading && (
            <ImageDropzone onFile={(f) => void load(f)} title={tr("편집할 이미지를 올리세요")} />
          )
        )}
        {(source || results.items.length > 0) && (
          <ResultsView
            tool="/inpaint"
            items={results.items}
            meta={results.meta}
            busy={task.busy}
            startedAt={task.startedAt}
            expected={expected}
            aspectRatio={aspectRatio}
            onCancel={task.cancel}
            beforeUrl={source?.url}
            emptyTitle=""
            emptyText=""
            extraActions={(item, cls) => (
              <button
                type="button"
                className={cls}
                data-tip={tr("이 결과를 원본으로 삼아 계속 편집")}
                onClick={() => void load(item.blob)}
              >
                <Icons.Pencil size={14} /> {tr("이어서 편집")}
              </button>
            )}
          />
        )}
      </Canvas>
    </Workspace>
  );
}
