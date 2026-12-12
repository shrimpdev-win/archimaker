"use client";

import { useEffect, useState } from "react";
import { Icons } from "@/components/Icon";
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
  Segmented,
} from "@/components/ui/controls";
import { ImageDropzone } from "@/components/ui/ImageDropzone";
import { ResultsView } from "@/components/ui/ResultsView";
import { RunFooter } from "@/components/ui/RunFooter";
import { SourcePicker } from "@/components/ui/SourcePicker";
import { Canvas, Frame, Inspector, Workspace } from "@/components/ui/workspace";
import { useAiTask } from "@/hooks/useAiTask";
import { useCameraExtract } from "@/hooks/useCameraExtract";
import { useGuidedCamera } from "@/hooks/useGuidedCamera";
import { useResults } from "@/hooks/useResults";
import { useSource } from "@/hooks/useSource";
import { useUrlPrefill } from "@/hooks/useUrlPrefill";
import { edit } from "@/lib/ai";
import { compositionGuideBlob } from "@/lib/camera/guide";
import {
  type CameraSpec,
  closestAspectRatio,
  type GuideSource,
  isCameraEmpty,
  normalizeCamera,
  summarizeCamera,
} from "@/lib/camera/spec";
import type { GenerateRecipe } from "@/lib/client/history";
import { encodeSource } from "@/lib/client/image";
import {
  getToolDraft,
  setToolDraft,
  useSessionPhotoGuide,
  useToolState,
} from "@/lib/client/toolSession";
import { translate } from "@/lib/i18n";
import { QUALITIES, type Quality, TRANSFORM_GROUPS } from "@/lib/presets";

type Selections = Partial<Record<string, string>>;

function summarize(sel: Selections, cam: CameraSpec | undefined, extra: string): string {
  const parts = TRANSFORM_GROUPS.flatMap((g) => {
    const p = g.presets.find((x) => x.id === sel[g.id]);
    return p ? [`${translate(g.label)}: ${translate(p.label)}`] : [];
  });
  const camSummary = summarizeCamera(cam);
  if (camSummary) parts.push(translate("카메라: {0}", camSummary));
  if (extra.trim()) parts.push(extra.trim());
  return parts.join(" · ") || translate("카메라·구도 변환");
}

export function TransformStudio() {
  const tr = useTranslate();
  const { provider, current } = useProvider();
  const [photoBusy, setPhotoBusy] = useState(false);
  const toast = useToast();
  const task = useAiTask({ tool: "/transform", slot: "main", title: tr("이미지 변환") });
  const results = useResults("transform", "/transform");
  const { source, load, loading, bindSource } = useSource("/transform");
  const [selections, setSelections] = useToolState<Selections>("/transform:selections", {});
  const { camera, guideMode, userPickedGuide, changeCamera, changeGuideMode, restore } =
    useGuidedCamera();
  const [saved] = useState(() =>
    getToolDraft<[CameraSpec, typeof guideMode, boolean]>("/transform:camera"),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: restore before URL prefill, once per mount
  useEffect(() => {
    if (saved) restore(...saved);
  }, []);
  useEffect(() => {
    setToolDraft("/transform:camera", [camera, guideMode, userPickedGuide]);
  }, [camera, guideMode, userPickedGuide]);
  const { photoGuide, setPhotoGuide, restoringPhoto } = useSessionPhotoGuide("/transform");
  const [prompt, setPrompt] = useToolState("/transform:prompt", "");
  const [quality, setQuality] = useToolState<Quality>("/transform:quality", "standard");
  const [count, setCount] = useToolState<Count>("/transform:count", 1);
  const { expected, setExpected } = results;

  useUrlPrefill({
    onCamera: (cam) => restore(cam, "balanced"),
    // Here a camera means "move the viewpoint" (buildEditPrompt switches to
    // its viewpoint-movement wording). The recipe camera only records how the
    // handed-over image was made, so re-sending it would ask to re-frame an
    // image that should keep its composition (e.g. a lighting-only change).
    // An explicit ?camera= is still applied above.
    inheritRecipeCamera: false,
    onHistory: (_item, recipe) => {
      if (recipe?.quality) setQuality(recipe.quality);
    },
  });

  const extraction = useCameraExtract({ provider, camera, bindSource, onCamera: changeCamera });

  const selected = Object.fromEntries(
    Object.entries(selections).filter((e): e is [string, string] => Boolean(e[1])),
  );
  const aspectRatio = closestAspectRatio(source?.width, source?.height);
  const normalizedCam = normalizeCamera(camera);
  const cameraPayload =
    !isCameraEmpty(normalizedCam) || normalizedCam.orbit ? normalizedCam : undefined;
  const useGuide = guideMode !== "off";
  const localOnly =
    selected.camera === "straighten" &&
    Object.keys(selected).length === 1 &&
    !prompt.trim() &&
    !cameraPayload &&
    !useGuide;
  const nothingChosen =
    Object.keys(selected).length === 0 && !prompt.trim() && !cameraPayload && !useGuide;
  const busy = loading || restoringPhoto || photoBusy || task.busy || extraction.busy;

  const run = () =>
    task.run(
      async (taskSignal, { success }) => {
        const signal = bindSource(taskSignal);
        if (!source || loading || photoBusy) return;
        setExpected(localOnly ? 1 : count);
        const guideSource: GuideSource = photoGuide ? photoGuide.mode : "generated";
        const compGuideBlob = useGuide
          ? await compositionGuideBlob(photoGuide, { camera: normalizedCam, aspectRatio })
          : undefined;

        const image = await encodeSource(source, localOnly ? "image/png" : "image/jpeg");
        signal.throwIfAborted();
        const res = await edit(
          {
            mode: "transform",
            provider,
            prompt,
            selections: selected,
            camera: cameraPayload,
            guide: guideMode,
            ...(useGuide ? { guideSource } : {}),
            quality,
            count: localOnly ? 1 : count,
          },
          {
            image,
            references: compGuideBlob ? [compGuideBlob] : undefined,
          },
          signal,
        );
        signal.throwIfAborted();
        const historySummary = summarize(selected, cameraPayload, prompt);
        const recipe: GenerateRecipe = {
          v: 1,
          prompt: historySummary,
          promptMode: "compose",
          ...(cameraPayload ? { camera: cameraPayload } : {}),
          aspectRatio,
          quality,
          ...(useGuide ? { guide: guideMode, guideSource } : {}),
        };
        const items = await results.ingest(res, historySummary, undefined, recipe, signal);
        success(tr("변환을 완료했습니다."), items);
      },
      {
        detail: summarize(selected, cameraPayload, prompt),
        expected: localOnly ? 1 : count,
        aspectRatio: aspectRatio,
      },
    );

  const chosen = summarize(selected, cameraPayload, "");
  const chosenCount = Object.keys(selected).length;

  return (
    <Workspace>
      <Inspector
        icon="Swatch"
        eyebrow="IMAGE → IMAGE"
        title={tr("이미지 변환")}
        help={tr(
          "구도와 형태는 그대로 두고 시간대·계절·재질·표현 방식을 바꾸거나, 카메라·구도를 지정해 시점을 이동합니다.",
        )}
        footer={
          <RunFooter
            label={tr("변환하기")}
            localOnly={localOnly}
            icon="Swatch"
            busy={task.busy}
            disabled={!source || nothingChosen || busy}
            requestCount={localOnly ? 1 : count}
            onRun={run}
            hint={
              !source
                ? tr("변환할 이미지를 올리세요")
                : nothingChosen
                  ? tr("옵션이나 카메라·구도를 선택하세요")
                  : undefined
            }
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
        {TRANSFORM_GROUPS.map((g) => (
          <PanelSection
            key={g.id}
            label={tr(g.label)}
            optional
            collapsible
            defaultOpen={g.id !== "camera"}
            summary={labelOf(g.presets, selections[g.id])}
            hint={g.id === "camera" ? tr("시점 이동은 단독 사용이 더 안정적입니다.") : undefined}
          >
            <ChipGroup
              options={g.presets}
              value={selections[g.id]}
              onChange={(v) => setSelections((prev) => ({ ...prev, [g.id]: v }))}
              allowNone
              disabled={busy}
            />
          </PanelSection>
        ))}
        <CameraPanel
          camera={camera}
          onChange={changeCamera}
          aspectRatio={aspectRatio}
          guideMode={guideMode}
          onGuideModeChange={changeGuideMode}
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
        <PanelSection label={tr("추가 지시")} optional>
          <PromptInput
            label={tr("추가 지시")}
            rows={3}
            value={prompt}
            onChange={setPrompt}
            placeholder={tr("예) 1층 상가에 따뜻한 조명과 간판 없는 쇼윈도를 더해줘")}
            disabled={busy}
          />
        </PanelSection>
        <PanelSection
          label={tr("출력")}
          hint={
            localOnly
              ? tr(
                  "수직 보정만 선택하면 AI 호출 없이 1장을 보정합니다. 가장자리가 일부 잘릴 수 있습니다.",
                )
              : undefined
          }
        >
          <div className="field-row">
            <Field label={tr("품질")}>
              <Segmented
                options={QUALITIES}
                value={quality}
                onChange={setQuality}
                block
                disabled={busy || localOnly}
                label={tr("품질")}
              />
            </Field>
            <Field label={tr("개수")}>
              <Segmented
                options={COUNT_OPTIONS}
                value={localOnly ? 1 : count}
                onChange={setCount}
                block
                disabled={busy || localOnly}
                label={tr("개수")}
              />
            </Field>
          </div>
        </PanelSection>
      </Inspector>

      <Canvas
        label={tr("원본과 변환 결과")}
        onFileDrop={
          source
            ? (f) =>
                busy ? toast.info(tr("작업이 끝난 뒤에 원본을 교체할 수 있습니다.")) : void load(f)
            : undefined
        }
      >
        {!source && !loading && (
          <ImageDropzone onFile={(f) => void load(f)} title={tr("변환할 이미지를 올리세요")} />
        )}
        {source && results.items.length === 0 && !task.busy && (
          <Frame
            fill
            icon="Photo"
            title={tr("원본")}
            meta={`${source.width}×${source.height}`}
            actions={
              chosenCount > 0 || cameraPayload ? (
                <span className="badge badge-info" data-tip={chosen}>
                  <Icons.Swatch size={12} /> {tr("변환")} {chosenCount + (cameraPayload ? 1 : 0)}
                  {tr("개 선택")}
                </span>
              ) : (
                <span className="badge badge-mute">{tr("옵션 미선택")}</span>
              )
            }
          >
            <div className="well fit">
              {/* biome-ignore lint/performance/noImgElement: blob: object URLs can't go through next/image */}
              <img src={source.url} alt={tr("원본")} />
            </div>
          </Frame>
        )}
        {source && (results.items.length > 0 || task.busy) && (
          <ResultsView
            tool="/transform"
            items={results.items}
            meta={results.meta}
            busy={task.busy}
            startedAt={task.startedAt}
            expected={expected}
            localProcessing={localOnly}
            aspectRatio={aspectRatio}
            onCancel={task.cancel}
            beforeUrl={source.url}
            extraActions={(item, cls) => (
              <button
                type="button"
                className={cls}
                onClick={async () => {
                  // load() reports its own failure; confirm only real success.
                  if (await load(item.blob)) toast.info(tr("결과를 새 원본으로 설정했습니다."));
                }}
              >
                <Icons.Refresh size={14} /> {tr("이 결과를 원본으로")}
              </button>
            )}
            emptyTitle=""
            emptyText=""
          />
        )}
      </Canvas>
    </Workspace>
  );
}
