"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { z } from "zod";
import { Icons } from "@/components/Icon";
import { useToolReferences } from "@/components/shell/AppShell";
import { useTranslate } from "@/components/shell/language";
import { useProvider } from "@/components/shell/ProviderContext";
import { useToast } from "@/components/shell/Toast";
import { CameraPanel } from "@/components/ui/CameraPanel";
import {
  AspectPicker,
  ChipGroup,
  COUNT_OPTIONS,
  type Count,
  EmptyState,
  Field,
  labelOf,
  PanelSection,
  PromptInput,
  Segmented,
  Switch,
  TileGroup,
} from "@/components/ui/controls";
import { lightingGlyph, viewGlyph } from "@/components/ui/Glyphs";
import { ArtCompose } from "@/components/ui/Illustrations";
import { ReferenceImages } from "@/components/ui/ReferenceImages";
import { ResultsView } from "@/components/ui/ResultsView";
import { RunFooter } from "@/components/ui/RunFooter";
import { Canvas, Inspector, Workspace } from "@/components/ui/workspace";
import { useAiTask } from "@/hooks/useAiTask";
import { useCameraExtract } from "@/hooks/useCameraExtract";
import { useGuidedCamera } from "@/hooks/useGuidedCamera";
import { useResults } from "@/hooks/useResults";
import { useSessionDraft } from "@/hooks/useSessionDraft";
import { useUrlPrefill } from "@/hooks/useUrlPrefill";
import { enhance as enhancePrompt, generate, guardLayerConnection } from "@/lib/ai";
import { compositionGuideBlob } from "@/lib/camera/guide";
import {
  applyViewCameraDefaults,
  type GuideSource,
  isCameraEmpty,
  normalizeCamera,
  summarizeCamera,
} from "@/lib/camera/spec";
import type { GenerateRecipe } from "@/lib/client/history";
import { getToolDraft, useSessionPhotoGuide, useToolState } from "@/lib/client/toolSession";
import {
  ASPECT_RATIOS,
  type AspectRatio,
  BUILDING_TYPES,
  LIGHTINGS,
  QUALITIES,
  type Quality,
  STYLES,
  VIEWS,
} from "@/lib/presets";
import { type GenerateParams, GenerateParamsSchema } from "@/lib/schemas";

const DraftSchema = GenerateParamsSchema.omit({ provider: true }).extend({
  prompt: z.string().max(4000),
  count: z.union([z.literal(1), z.literal(2), z.literal(4)]),
  hasAttachments: z.boolean(),
  userPickedGuide: z.boolean().default(false),
});

const EXAMPLES = [
  "경사지에 자리한 2층 단독주택. 노출콘크리트와 목재 루버, 남향 대형 창, 거실 앞 데크와 얕은 수공간.",
  "한강변 복합문화공간. 계단식 매스와 옥상정원, 유리 파사드 너머로 보이는 전시홀.",
  "제주 바닷가 카페. 현무암 벽과 둥근 지붕, 바다를 향해 열린 대형 개구부.",
];

export function GenerateStudio() {
  const tr = useTranslate();
  const params = useSearchParams();
  const { provider, current } = useProvider();
  const toast = useToast();
  const task = useAiTask({ tool: "/generate", slot: "main", title: tr("텍스트 → 이미지") });
  const enhanceTask = useAiTask({ tool: "/generate", slot: "enhance", title: tr("프롬프트 강화") });
  const results = useResults("generate", "/generate");
  const [prompt, setPrompt] = useToolState("/generate:prompt", "");
  const [raw, setRaw] = useToolState("/generate:raw", false);
  const [buildingType, setBuildingType] = useToolState<string | undefined>(
    "/generate:buildingType",
    undefined,
  );
  const [view, setView] = useToolState<string | undefined>("/generate:view", "exterior");
  const [style, setStyle] = useToolState<string | undefined>("/generate:style", undefined);
  const [lighting, setLighting] = useToolState<string | undefined>("/generate:lighting", "golden");
  const { camera, setCamera, guideMode, userPickedGuide, changeCamera, changeGuideMode, restore } =
    useGuidedCamera();
  const { photoGuide, setPhotoGuide, restoringPhoto } = useSessionPhotoGuide("/generate");
  const [photoBusy, setPhotoBusy] = useState(false);
  const [attachmentNote, setAttachmentNote] = useState("");
  const hasPrefill = ["prompt", "recipe", "camera", "from"].some((key) => params.has(key));
  const refs = useToolReferences(
    "generate",
    guideMode === "off" ? 4 : 3,
    hasPrefill ? params.get("from") : undefined,
    params.has("recipe") || params.has("from")
      ? JSON.stringify([params.get("recipe"), params.get("from")])
      : undefined,
  );
  const [aspect, setAspect] = useToolState<AspectRatio>("/generate:aspect", "16:9");
  const [quality, setQuality] = useToolState<Quality>("/generate:quality", "standard");
  const [count, setCount] = useToolState<Count>("/generate:count", 1);
  const { expected, setExpected } = results;

  const restoreFields = (recipe: Omit<GenerateRecipe, "v">) => {
    setPrompt(recipe.prompt);
    setRaw(recipe.promptMode === "raw");
    setBuildingType(recipe.buildingType);
    setView(recipe.view);
    setStyle(recipe.style);
    setLighting(recipe.lighting);
    setAspect(recipe.aspectRatio);
    setQuality(recipe.quality);
  };
  const draft = {
    prompt,
    promptMode: raw ? "raw" : "compose",
    buildingType,
    view,
    style,
    lighting,
    aspectRatio: aspect,
    quality,
    count,
    camera,
    guide: guideMode,
    guideSource: photoGuide?.mode ?? "generated",
    hasAttachments: Boolean(photoGuide || refs.refs.length),
    userPickedGuide,
  };
  useSessionDraft(
    "archimaker:generate-draft:v1",
    draft,
    (saved) => {
      const parsed = DraftSchema.safeParse(saved);
      if (!parsed.success) return;
      const previous = parsed.data;
      // An enhancement may have finished after the sessionStorage snapshot.
      restoreFields({
        ...previous,
        prompt: getToolDraft<string>("/generate:prompt") ?? previous.prompt,
        promptMode:
          (getToolDraft<boolean>("/generate:raw") ?? previous.promptMode === "raw")
            ? "raw"
            : "compose",
      });
      const restorePhoto = previous.guideSource && previous.guideSource !== "generated";
      restore(
        previous.camera ?? {},
        restorePhoto && !restoringPhoto ? "off" : previous.guide,
        previous.userPickedGuide,
      );
      setCount(previous.count);
      if (previous.hasAttachments && !restoringPhoto && !refs.refs.length)
        setAttachmentNote(
          tr(
            "초안의 설계 의도와 설정을 복원했습니다. 사용했던 참조 사진과 사진 가이드는 다시 첨부하세요.",
          ),
        );
    },
    hasPrefill,
  );

  const prefillBusy = useUrlPrefill({
    onPrompt: (value) => {
      setPrompt(value);
      setRaw(true);
    },
    onCamera: (cam) => {
      restore(cam, "balanced", false);
      setRaw(false);
    },
    onHistory: (item, recipe, { cameraFromUrl }) => {
      if (recipe) {
        restoreFields(recipe);
        if (params.has("prompt")) {
          setPrompt(params.get("prompt") ?? "");
          setRaw(true);
        }
        setPhotoGuide(null);
        const missingPhoto = recipe.guideSource === "photo" || recipe.guideSource === "photo-edges";
        setAttachmentNote(
          missingPhoto
            ? tr(
                "이 작업에 사용한 사진 가이드는 레시피에 보관되지 않습니다. 같은 구도로 생성하려면 사진을 다시 첨부하세요.",
              )
            : "",
        );
        // A camera handed over in the URL wins over the stored one.
        if (cameraFromUrl) return;
        restore(
          recipe.camera ?? {},
          missingPhoto
            ? "off"
            : (recipe.guide ??
                (recipe.camera && (!isCameraEmpty(recipe.camera) || recipe.camera.orbit)
                  ? "balanced"
                  : "off")),
          Boolean(recipe.guide),
        );
        return;
      }
      if (item?.prompt && !params.has("prompt")) setPrompt(item.prompt);
      else if (!item && params.has("recipe"))
        toast.error(tr("저장된 생성 설정을 찾지 못했습니다."));
    },
  });

  const handleViewChange = (nextView: string | undefined) => {
    setView(nextView);
    if (nextView) {
      setCamera((prev) => applyViewCameraDefaults(prev, nextView));
    }
  };

  const extraction = useCameraExtract({
    provider,
    camera,
    onCamera: changeCamera,
    // Generate also names the axes the photo could not settle.
    announce: (result, merged) => {
      const unknownAxes = [
        result.projection === "unknown" ? tr("투시") : null,
        result.height === "unknown" ? tr("높이") : null,
        result.azimuth === "unknown" ? tr("방위") : null,
        result.lens === "unknown" ? tr("렌즈") : null,
        result.distance === "unknown" ? tr("거리") : null,
        result.composition === "unknown" ? tr("구도") : null,
        result.verticals === "unknown" ? tr("수직선") : null,
      ].filter(Boolean);

      const summary = summarizeCamera(merged);
      if (unknownAxes.length > 0) {
        const detail =
          unknownAxes.length > 0 ? ` ${tr("(미확정 축 제외: {0})", unknownAxes.join(", "))}` : "";
        toast.info(
          tr(
            "참고 사진에서 구도를 일부 가져왔습니다{0}{1}",
            detail,
            summary ? ` — ${summary}` : "",
          ),
        );
      } else {
        toast.success(tr("참고 사진에서 구도를 가져왔습니다: {0}", summary));
      }
    },
  });

  const normalizedCam = normalizeCamera(camera);
  const cameraPayload =
    !isCameraEmpty(normalizedCam) || normalizedCam.orbit ? normalizedCam : undefined;
  const design = { buildingType, view, style, lighting, camera: cameraPayload };
  const preparing = Boolean(refs.pending || photoBusy || restoringPhoto || prefillBusy);
  const busy = task.busy || enhanceTask.busy || extraction.busy || prefillBusy;

  const run = () =>
    task.run(
      async (signal, { success }) => {
        const checkConnection = guardLayerConnection(provider);
        setExpected(count);
        const useGuide = guideMode !== "off";
        const guideSource: GuideSource = photoGuide ? photoGuide.mode : "generated";

        const guideBlob = useGuide
          ? await compositionGuideBlob(photoGuide, {
              camera: normalizedCam,
              buildingType,
              aspectRatio: aspect,
            })
          : undefined;

        const refBlobs = await refs.blobs();

        const body = {
          provider,
          prompt,
          ...design,
          guide: guideMode,
          ...(useGuide ? { guideSource } : {}),
          aspectRatio: aspect,
          quality,
          count,
          promptMode: raw ? "raw" : "compose",
        } satisfies Partial<GenerateParams>;

        signal.throwIfAborted();
        checkConnection();
        const res = await generate(
          body,
          useGuide ? { references: refBlobs, guide: guideBlob } : refBlobs,
          signal,
        );

        const recipe: GenerateRecipe = {
          v: 1,
          prompt,
          promptMode: raw ? "raw" : "compose",
          ...(buildingType ? { buildingType } : {}),
          ...(view ? { view } : {}),
          ...(style ? { style } : {}),
          ...(lighting ? { lighting } : {}),
          ...(cameraPayload ? { camera: cameraPayload } : {}),
          aspectRatio: aspect,
          quality,
          ...(useGuide ? { guide: guideMode, guideSource } : {}),
        };

        const items = await results.ingest(res, prompt, undefined, recipe, signal);
        success(tr("{0}장 생성했습니다.", res.images.length), items);
      },
      { detail: prompt, expected: count, aspectRatio: aspect },
    );

  const enhance = () =>
    enhanceTask.run(
      async (signal, { success }) => {
        const res = await enhancePrompt({ provider, prompt, ...design }, signal);
        signal.throwIfAborted();
        if ((getToolDraft<string>("/generate:prompt") ?? "") !== prompt) {
          throw new DOMException("Draft changed", "AbortError");
        }
        setPrompt(res.prompt);
        setRaw(true);
        success(tr("프롬프트를 강화했습니다. 그대로 생성하거나 다듬어 보세요."));
      },
      { detail: prompt },
    );

  const presetsOff = busy || raw;

  return (
    <Workspace>
      <Inspector
        icon="Sparkles"
        eyebrow="TEXT → IMAGE"
        title={tr("텍스트로 건축 이미지 생성")}
        help={tr(
          "설계 의도를 적고 뷰·카메라·양식·조명을 고르면 투시도, 조감도, 스케치로 시각화합니다.",
        )}
        footer={
          <RunFooter
            label={tr("이미지 생성")}
            busy={task.busy}
            disabled={!prompt.trim() || enhanceTask.busy || extraction.busy || preparing}
            requestCount={count}
            onRun={run}
            hint={
              preparing
                ? tr("이미지와 설정을 불러오는 중…")
                : !prompt.trim()
                  ? tr("설계 의도를 입력하세요")
                  : undefined
            }
          />
        }
      >
        {attachmentNote && (
          <div className="notice">
            <Icons.Info size={16} />
            <span>{attachmentNote}</span>
            <button
              type="button"
              className="btn-ghost btn-xs"
              onClick={() => setAttachmentNote("")}
            >
              {tr("닫기")}
            </button>
          </div>
        )}
        <PanelSection
          label={tr("설계 의도")}
          aside={
            enhanceTask.busy ? (
              <button type="button" className="btn-secondary btn-xs" onClick={enhanceTask.cancel}>
                {tr("강화 취소")}
              </button>
            ) : (
              <button
                type="button"
                className="btn-tonal btn-xs"
                disabled={busy || !prompt.trim() || !current?.textReady}
                onClick={enhance}
                data-tip={
                  current?.textReady
                    ? tr("AI가 상세한 영문 프롬프트로 다시 씁니다")
                    : tr("프롬프트 강화에는 텍스트 AI 연결이 필요합니다")
                }
              >
                <Icons.Sparkles size={13} />
                {tr("프롬프트 강화")}
              </button>
            )
          }
        >
          <PromptInput
            label={tr("설계 의도")}
            value={prompt}
            onChange={setPrompt}
            placeholder={tr(
              "예) 경사지에 자리한 2층 단독주택. 노출콘크리트와 목재 루버, 남향 대형 창…",
            )}
            disabled={busy}
            footer={EXAMPLES.map((ex, i) => (
              <button
                key={ex}
                type="button"
                className="chip sm ghost"
                disabled={busy}
                data-tip={tr(ex)}
                onClick={() => {
                  setPrompt(tr(ex));
                  setRaw(false);
                }}
              >
                {tr("예시")} {i + 1}
              </button>
            ))}
          />
          <Switch
            disabled={busy}
            checked={raw}
            onChange={setRaw}
            label={tr("프롬프트만 사용")}
            desc={tr("켜면 아래 뷰·건물 유형·양식·조명 프리셋을 무시합니다.")}
          />
        </PanelSection>

        <PanelSection label={tr("뷰")} optional collapsible summary={labelOf(VIEWS, view)}>
          <TileGroup
            label={tr("뷰")}
            options={VIEWS}
            value={view}
            onChange={handleViewChange}
            glyph={viewGlyph}
            allowNone
            disabled={presetsOff}
          />
        </PanelSection>

        <CameraPanel
          camera={camera}
          onChange={changeCamera}
          buildingType={buildingType}
          aspectRatio={aspect}
          guideMode={guideMode}
          onGuideModeChange={changeGuideMode}
          photoGuide={photoGuide}
          onPhotoGuideChange={setPhotoGuide}
          onExtractFromPhoto={extraction.extract}
          visionReady={Boolean(current?.visionReady)}
          onCancelExtract={extraction.cancel}
          onPhotoBusyChange={setPhotoBusy}
          extractBusy={extraction.busy}
          disabled={busy}
        />

        <PanelSection
          label={tr("건물 유형")}
          optional
          collapsible
          summary={labelOf(BUILDING_TYPES, buildingType)}
        >
          <ChipGroup
            options={BUILDING_TYPES}
            value={buildingType}
            onChange={setBuildingType}
            allowNone
            disabled={presetsOff}
          />
        </PanelSection>
        <PanelSection label={tr("양식")} optional collapsible summary={labelOf(STYLES, style)}>
          <ChipGroup
            options={STYLES}
            value={style}
            onChange={setStyle}
            allowNone
            disabled={presetsOff}
          />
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
            disabled={presetsOff}
          />
        </PanelSection>

        <PanelSection label={tr("출력")}>
          <Field label={tr("화면 비율")}>
            <AspectPicker
              options={ASPECT_RATIOS}
              value={aspect}
              onChange={setAspect}
              disabled={busy}
            />
          </Field>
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

        <PanelSection
          label={tr("스타일 참조 이미지")}
          optional
          collapsible
          summary={refs.refs.length > 0 ? tr("{0}장", refs.refs.length) : undefined}
          hint={
            guideMode !== "off"
              ? tr(
                  "재료·색감·분위기만 참고합니다. 구도 가이드 사용 중에는 최대 3장까지 전달됩니다.",
                )
              : tr("재료·색감·분위기만 참고하고 형태는 따르지 않습니다. 최대 4장.")
          }
        >
          <ReferenceImages state={refs} disabled={busy} />
        </PanelSection>
      </Inspector>

      <Canvas label={tr("생성 결과")}>
        {results.items.length === 0 && !task.busy ? (
          <EmptyState fill art={<ArtCompose />} title={tr("설계 의도를 적고 생성하세요")} />
        ) : (
          <ResultsView
            tool="/generate"
            items={results.items}
            meta={results.meta}
            busy={task.busy}
            startedAt={task.startedAt}
            expected={expected}
            aspectRatio={aspect}
            onCancel={task.cancel}
            emptyTitle=""
            emptyText=""
          />
        )}
      </Canvas>
    </Workspace>
  );
}
