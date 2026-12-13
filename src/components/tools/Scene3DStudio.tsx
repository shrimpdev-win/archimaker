"use client";

import { type CSSProperties, type DragEvent, useEffect, useId, useRef, useState } from "react";
import { Icons } from "@/components/Icon";
import { useToolReferences } from "@/components/shell/AppShell";
import { useConfirm } from "@/components/shell/Confirm";
import { useTranslate } from "@/components/shell/language";
import { useProvider } from "@/components/shell/ProviderContext";
import { useToast } from "@/components/shell/Toast";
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
  Switch,
  TileGroup,
} from "@/components/ui/controls";
import { lightingGlyph, primitiveGlyph } from "@/components/ui/Glyphs";
import { ReferenceImages } from "@/components/ui/ReferenceImages";
import { ResultsView } from "@/components/ui/ResultsView";
import { RunFooter } from "@/components/ui/RunFooter";
import { Canvas, Inspector, Workspace } from "@/components/ui/workspace";
import { useAiTask } from "@/hooks/useAiTask";
import { useResults } from "@/hooks/useResults";
import { useSaveImage } from "@/hooks/useSaveImage";
import { useUrlPrefill } from "@/hooks/useUrlPrefill";
import { edit, guardLayerConnection } from "@/lib/ai";
import { aspectDimensions } from "@/lib/camera/guide";
import { isCameraEmpty, normalizeCamera } from "@/lib/camera/spec";
import type { GenerateRecipe } from "@/lib/client/history";
import { useToolState } from "@/lib/client/toolSession";
import {
  ADHERENCE,
  ASPECT_RATIOS,
  type AspectRatio,
  type ControlType,
  LIGHTINGS,
  QUALITIES,
  type Quality,
  STYLES,
} from "@/lib/presets";
import {
  CAMERA_PRESET_OPTIONS,
  PRIMITIVE_OPTIONS,
  TRANSFORM_MODE_OPTIONS,
  type TransformMode,
  VIEW_STYLE_OPTIONS,
  type ViewStyle,
} from "@/lib/scene3d/catalog";
import { cameraSpecFromView } from "@/lib/scene3d/math";
import type {
  CameraInfo,
  Scene3DViewerOptions,
  SceneObjectInfo,
  SceneViewer,
} from "@/lib/scene3d/viewer";

// What the AI is told the guide image is. Clay and original-material renders
// read as a massing model; line and depth map to their own control prompts.
const CONTROL_FOR_STYLE: Record<ViewStyle, ControlType> = {
  clay: "sketch",
  material: "sketch",
  line: "lineart",
  depth: "depth",
};

const MODEL_ACCEPT = ".glb,.gltf,.obj,.mtl,.bin,.png,.jpg,.jpeg,.webp,.ktx2";
const DEFAULT_PROMPT =
  "노출콘크리트와 따뜻한 목재 루버로 마감한 현대적인 주택, 잔디 마당과 낮은 조경, 늦은 오후 햇살";

// Camera height slider works in log10(m) so 0.3 m and 300 m are both reachable.
const LOG_MIN_H = Math.log10(0.2);
const LOG_MAX_H = Math.log10(400);

function formatMeters(m: number): string {
  return m < 10 ? `${m.toFixed(1)} m` : `${Math.round(m)} m`;
}

// Keep one live scene per webview. The viewer owns the meshes, imported assets,
// transforms and orbit target. Its renderer is demand-driven while detached.
function createSceneSession(Viewer: typeof SceneViewer) {
  const host = document.createElement("div");
  host.className = "scene3d-mount";
  let objects: SceneObjectInfo[] = [];
  let selected: string | null = null;
  let callbacks: Scene3DViewerOptions | undefined;
  const viewer = new Viewer(host, {
    onObjectsChange: (next) => {
      objects = next;
      callbacks?.onObjectsChange(next);
    },
    onSelect: (id) => {
      selected = id;
      callbacks?.onSelect(id);
    },
    onCameraChange: (info) => callbacks?.onCameraChange(info),
    onModeChange: (mode) => callbacks?.onModeChange(mode),
    onContextChange: (lost) => callbacks?.onContextChange?.(lost),
  });
  try {
    viewer.loadStarterScene();
  } catch (error) {
    viewer.dispose();
    throw error;
  }
  return {
    viewer,
    attach(container: HTMLElement, next: Scene3DViewerOptions) {
      container.append(host);
      callbacks = next;
      next.onObjectsChange(objects);
      next.onSelect(selected);
      next.onCameraChange(viewer.getCameraInfo());
      next.onContextChange?.(viewer.isContextLost());
    },
    detach(container: HTMLElement) {
      if (host.parentElement !== container) return;
      callbacks = undefined;
      host.remove();
    },
  };
}

let sceneSession: ReturnType<typeof createSceneSession> | undefined;
const sceneOperation: { current: "import" | "capture" | null } = { current: null };

function disposeScene(event: PageTransitionEvent) {
  if (event.persisted) return;
  sceneSession?.viewer.dispose();
  sceneSession = undefined;
  window.removeEventListener("pagehide", disposeScene);
}

export function Scene3DStudio() {
  const tr = useTranslate();
  const { provider } = useProvider();
  const toast = useToast();
  const confirm = useConfirm();
  const task = useAiTask({ tool: "/scene3d", slot: "main", title: tr("3D 모델 → 이미지") });
  const results = useResults("scene3d", "/scene3d");
  const refs = useToolReferences("scene3d", 3);
  const save = useSaveImage();

  const mountRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<SceneViewer | null>(null);

  const fileRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  const deletePending = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const controlsId = useId();

  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [contextLost, setContextLost] = useState(false);
  const [saving, setSaving] = useToolState("/scene3d:saving", false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [importing, setImporting] = useToolState("/scene3d:importing", false);
  const [dragOver, setDragOver] = useState(false);
  const [objects, setObjects] = useState<SceneObjectInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [heightDraft, setHeightDraft] = useState("");
  const [camInfo, setCamInfo] = useState<CameraInfo | null>(null);
  const [mode, setMode] = useToolState<TransformMode>("/scene3d:mode", "translate");
  const [viewStyle, setViewStyle] = useToolState<ViewStyle>("/scene3d:viewStyle", "clay");
  const [focal, setFocal] = useToolState("/scene3d:focal", 35);
  const [corrected, setCorrected] = useToolState("/scene3d:corrected", true);
  const [aspect, setAspect] = useToolState<AspectRatio>("/scene3d:aspect", "16:9");

  const [promptDraft, setPrompt] = useToolState<string | null>("/scene3d:prompt", null);
  const prompt = promptDraft ?? tr(DEFAULT_PROMPT);
  const [style, setStyle] = useToolState<string | undefined>("/scene3d:style", "modern");
  const [lighting, setLighting] = useToolState<string | undefined>("/scene3d:lighting", "golden");
  const [adherence, setAdherence] = useToolState<(typeof ADHERENCE)[number]["id"]>(
    "/scene3d:adherence",
    "balanced",
  );
  const [quality, setQuality] = useToolState<Quality>("/scene3d:quality", "standard");
  const [count, setCount] = useToolState<Count>("/scene3d:count", 1);
  const { expected, setExpected } = results;
  const [beforeUrl, setBeforeUrl] = useToolState<string | undefined>(
    "/scene3d:beforeUrl",
    undefined,
  );

  // three.js is loaded only on this screen, after mount (static export).
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry explicitly creates a new renderer
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    let disposed = false;

    import("@/lib/scene3d/viewer")
      .then(({ SceneViewer }) => {
        if (disposed) return;
        try {
          if (!sceneSession) {
            sceneSession = createSceneSession(SceneViewer);
            window.addEventListener("pagehide", disposeScene);
          }
          sceneSession.attach(mount, {
            onObjectsChange: setObjects,
            onSelect: setSelectedId,
            onCameraChange: setCamInfo,
            onModeChange: setMode,
            onContextChange: (lost) => {
              if (!disposed) setContextLost(lost);
            },
          });
        } catch (err) {
          console.error("3D viewer init failed", err);
          setLoadError(tr("3D 화면을 시작하지 못했습니다. 이 PC에서 WebGL을 쓸 수 없습니다."));
          return;
        }
        viewerRef.current = sceneSession.viewer;
        const canvas = mount.querySelector("canvas");
        canvas?.setAttribute("role", "application");
        canvas?.setAttribute("aria-label", tr("3D 장면 뷰포트"));
        canvas?.setAttribute("aria-describedby", controlsId);

        setReady(true);
      })
      .catch((err: unknown) => {
        console.error("3D engine load failed", err);
        if (!disposed) setLoadError(tr("3D 엔진을 불러오지 못했습니다."));
      });
    return () => {
      disposed = true;
      sceneSession?.detach(mount);
      viewerRef.current = null;
    };
  }, [attempt, controlsId]);

  useEffect(() => {
    if (ready) viewerRef.current?.setStyle(viewStyle);
  }, [ready, viewStyle]);
  useEffect(() => {
    if (ready) viewerRef.current?.setFocal(focal);
  }, [ready, focal]);
  useEffect(() => {
    if (ready) viewerRef.current?.setVerticalCorrection(corrected);
  }, [ready, corrected]);
  useEffect(() => {
    if (ready) viewerRef.current?.setTransformMode(mode);
  }, [ready, mode]);

  const selected = objects.find((o) => o.id === selectedId) ?? null;
  // Keyed on id + height, not the object: the viewer re-emits the list on
  // every gizmo move, which would otherwise wipe a half-typed height.
  const selectedHeight = selected ? selected.heightM.toFixed(1) : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: a different object with the same height must still reset the draft
  useEffect(() => {
    setHeightDraft(selectedHeight);
  }, [selectedId, selectedHeight]);

  // Gallery "이 설정으로 다시": restores the text settings (the 3D scene
  // itself isn't stored in history).
  useUrlPrefill({
    onHistory: (_item, recipe) => {
      if (!recipe) return;
      if (recipe.prompt) setPrompt(recipe.prompt);
      setStyle(recipe.style);
      setLighting(recipe.lighting);
      setAspect(recipe.aspectRatio);
      setQuality(recipe.quality);
    },
  });

  const importFiles = async (list: FileList | null) => {
    const viewer = viewerRef.current;
    const files = list ? Array.from(list) : [];
    if (
      !viewer ||
      viewer.isContextLost() ||
      sceneOperation.current ||
      task.busy ||
      files.length === 0
    )
      return;
    sceneOperation.current = "import";
    setImporting(true);
    try {
      const res = await viewer.importFiles(files);
      if (viewerRef.current !== viewer) return;
      toast.success(tr("'{0}' 모델을 불러왔습니다.", res.label));
      if (res.scaleNote) toast.info(res.scaleNote);
      if (res.missing.length > 0) {
        toast.info(
          tr(
            "텍스처 {0}개({1})를 찾지 못해 흰색으로 표시합니다. 모델과 함께 선택하면 반영됩니다.",
            res.missing.length,
            res.missing.slice(0, 3).join(", "),
          ),
        );
      }
    } catch (err) {
      if (viewerRef.current === viewer)
        toast.error(err instanceof Error ? err.message : tr("모델을 불러오지 못했습니다."));
    } finally {
      sceneOperation.current = null;
      setImporting(false);
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    if (!ready || contextLost || task.busy || sceneOperation.current) {
      toast.info(
        tr("지금은 모델을 불러올 수 없습니다. 진행 중인 작업이 끝난 뒤 다시 놓아 주세요."),
      );
      return;
    }
    void importFiles(e.dataTransfer.files);
  };

  const applyHeight = () => {
    const v = Number(heightDraft);
    if (!selected || !(v > 0)) return;
    viewerRef.current?.setObjectHeight(selected.id, v);
  };

  const removeSelected = async () => {
    const viewer = viewerRef.current;
    if (
      !selected ||
      !viewer ||
      !ready ||
      viewer.isContextLost() ||
      task.busy ||
      sceneOperation.current ||
      deletePending.current
    )
      return;
    deletePending.current = true;
    try {
      const accepted = await confirm({
        title: tr("선택한 객체를 삭제할까요?"),
        message: tr("‘{0}’ 객체와 장면 안에서 조정한 위치·크기가 삭제됩니다.", selected.label),
        confirmLabel: tr("삭제"),
        tone: "danger",
      });
      if (accepted && viewerRef.current === viewer && !viewer.isContextLost()) {
        viewer.remove(selected.id);
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) {
            (
              listRef.current?.querySelector<HTMLButtonElement>("button") ??
              mountRef.current?.querySelector("canvas")
            )?.focus();
          }
        });
      }
    } finally {
      deletePending.current = false;
    }
  };

  const saveRender = async () => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isContextLost() || sceneOperation.current || task.busy) return;
    sceneOperation.current = "capture";
    setSaving(true);
    try {
      const { blob } = await viewer.renderImageWithCamera({
        style: viewStyle,
        ...aspectDimensions(aspect, 1536),
      });
      if (viewerRef.current === viewer && !viewer.isContextLost())
        await save(blob, `archimaker-3d-${viewStyle}.png`);
    } catch (err) {
      console.error("3D render save failed", err);
      if (viewerRef.current === viewer) toast.error(tr("현재 화면을 이미지로 만들지 못했습니다."));
    } finally {
      sceneOperation.current = null;
      setSaving(false);
    }
  };

  const run = () =>
    task.run(
      async (signal, { success }) => {
        const viewer = viewerRef.current;
        if (!viewer || viewer.isContextLost() || sceneOperation.current || refs.pending > 0) return;
        setExpected(count);
        const checkConnection = guardLayerConnection(provider);
        const capture = viewer.renderImageWithCamera({
          style: viewStyle,
          ...aspectDimensions(aspect, 1536),
        });
        const { blob: guide, camera: capturedCamera } = await capture;
        signal.throwIfAborted();
        // The captured pixels and camera no longer depend on the WebGL viewer.
        const camera = normalizeCamera(
          cameraSpecFromView({
            heightM: capturedCamera.heightM,
            focalMm: capturedCamera.focalMm,
            pitchDeg: capturedCamera.pitchDeg,
            verticalsCorrected: capturedCamera.corrected,
          }),
        );
        const cameraField = isCameraEmpty(camera) ? {} : { camera };
        const references = await refs.blobs();
        signal.throwIfAborted();
        checkConnection();
        const res = await edit(
          {
            mode: "control",
            provider,
            prompt,
            control: CONTROL_FOR_STYLE[viewStyle],
            adherence,
            style,
            lighting,
            ...cameraField,
            quality,
            count,
          },
          { image: guide, references },
          signal,
        );
        const recipe: GenerateRecipe = {
          v: 1,
          prompt: prompt.trim(),
          promptMode: "compose",
          ...(style ? { style } : {}),
          ...(lighting ? { lighting } : {}),
          ...cameraField,
          aspectRatio: aspect,
          quality,
        };
        const items = await results.ingest(res, prompt.trim(), undefined, recipe, signal);
        signal.throwIfAborted();
        // The compare "before" is this run's guide — swap it in only once the
        // results landed, so a failed or cancelled run keeps the previous pair.
        setBeforeUrl((previous) => {
          if (previous) URL.revokeObjectURL(previous);
          return URL.createObjectURL(guide);
        });
        success(tr("{0}장 만들었습니다.", res.images.length), items);
        resultsRef.current?.scrollIntoView({
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "auto"
            : "smooth",
          block: "start",
        });
      },
      { detail: prompt, expected: count, aspectRatio: aspect },
    );

  const addObject = (action: (viewer: SceneViewer) => void) => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    try {
      action(viewer);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : tr("모델의 인스턴스·반복 정점 수가 허용 한도를 초과했습니다."),
      );
    }
  };

  const busy = task.busy;
  const sceneLocked = !ready || contextLost || importing || saving || busy;
  const [rw, rh] = aspect.split(":").map(Number);
  const ratio = rw / rh;
  const logH = camInfo ? Math.log10(Math.max(0.2, camInfo.heightM)) : Math.log10(1.6);

  const viewStyleLabel = tr(VIEW_STYLE_OPTIONS.find((o) => o.id === viewStyle)?.label ?? "");

  return (
    <Workspace>
      <Inspector
        icon="CubeOpen"
        eyebrow="3D → IMAGE"
        title={tr("3D 모델로 사진 만들기")}
        help={tr(
          "3D 모델(GLB·glTF·OBJ)을 불러오거나 기본 매스를 놓고 원하는 앵글을 잡으면, 그 구도 그대로 실사 이미지를 만듭니다.",
        )}
        footer={
          <RunFooter
            label={tr("이 구도로 사진 만들기")}
            icon="Camera"
            busy={busy}
            disabled={sceneLocked || refs.pending > 0 || objects.length === 0 || !prompt.trim()}
            requestCount={count}
            onRun={run}
            hint={
              refs.pending > 0
                ? tr("참조 이미지를 준비하는 중입니다")
                : objects.length === 0
                  ? tr("장면에 객체를 추가하세요")
                  : !prompt.trim()
                    ? tr("렌더 지시를 입력하세요")
                    : undefined
            }
          />
        }
      >
        <PanelSection
          label={tr("모델")}
          hint={tr(
            "텍스처·.bin·.mtl 파일이 따로 있으면 모델과 함께 선택하세요. 뷰포트에 끌어다 놓아도 됩니다.",
          )}
        >
          <input
            ref={fileRef}
            type="file"
            multiple
            accept={MODEL_ACCEPT}
            hidden
            onChange={(e) => {
              void importFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            className="btn-secondary btn-block"
            disabled={sceneLocked}
            onClick={() => fileRef.current?.click()}
          >
            {importing ? <span className="spinner sm" /> : <Icons.Upload size={16} />}
            {tr("3D 모델 불러오기")}
            <span className="badge badge-mute">GLB · glTF · OBJ</span>
          </button>
          <Field label={tr("기본 매스 추가")}>
            <div className="tiles compact" style={{ "--cols": 3 } as CSSProperties}>
              {PRIMITIVE_OPTIONS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="tile"
                  disabled={sceneLocked}
                  onClick={() => addObject((viewer) => viewer.addPrimitive(p.id))}
                >
                  {primitiveGlyph(p.id)}
                  <span className="tile-label">{tr(p.label)}</span>
                </button>
              ))}
            </div>
          </Field>
        </PanelSection>

        <PanelSection
          label={tr("장면")}
          aside={
            <span className="badge badge-mute">
              {objects.length}
              {tr("개")}
            </span>
          }
        >
          {objects.length === 0 ? (
            <div className="muted-line">{tr("객체 없음")}</div>
          ) : (
            <div ref={listRef} className="object-list" role="listbox" aria-label={tr("장면 객체")}>
              {objects.map((o, index) => (
                <button
                  key={o.id}
                  type="button"
                  role="option"
                  aria-selected={o.id === selectedId}
                  disabled={sceneLocked}
                  tabIndex={(selectedId ? o.id === selectedId : index === 0) ? 0 : -1}
                  onKeyDown={(event) => {
                    const positions: Record<string, number> = {
                      ArrowDown: Math.min(index + 1, objects.length - 1),
                      ArrowUp: Math.max(index - 1, 0),
                      Home: 0,
                      End: objects.length - 1,
                    };
                    const next = positions[event.code];
                    if (next === undefined || event.ctrlKey || event.metaKey || event.altKey)
                      return;
                    event.preventDefault();
                    viewerRef.current?.select(objects[next].id);
                    listRef.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
                  }}
                  className={`object-row ${o.id === selectedId ? "active" : ""}`}
                  onClick={() => viewerRef.current?.select(o.id)}
                >
                  <Icons.Cube size={14} />
                  <span className="object-name">{o.label}</span>
                  <span className="mono">{formatMeters(o.heightM)}</span>
                </button>
              ))}
            </div>
          )}
          {selected && (
            <div className="object-inspector">
              <label className="inline-field">
                <span>{tr("실제 높이")}</span>
                <input
                  className="input"
                  type="number"
                  min={0.1}
                  step={0.1}
                  value={heightDraft}
                  disabled={sceneLocked}
                  onChange={(e) => setHeightDraft(e.target.value)}
                  onBlur={applyHeight}
                  onKeyDown={(e) => e.key === "Enter" && applyHeight()}
                />
                <span>m</span>
              </label>
              <div className="object-actions">
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  disabled={sceneLocked}
                  onClick={() => viewerRef.current?.dropToGround(selected.id)}
                >
                  <Icons.Ground size={13} /> {tr("바닥에 놓기")}
                </button>
                <button
                  type="button"
                  className="btn-secondary btn-xs"
                  disabled={sceneLocked}
                  onClick={() => addObject((viewer) => viewer.duplicate(selected.id))}
                >
                  <Icons.Duplicate size={13} /> {tr("복제")}
                </button>
                <button
                  type="button"
                  className="btn-danger btn-xs"
                  disabled={sceneLocked}
                  onClick={() => void removeSelected()}
                >
                  <Icons.Trash size={13} /> {tr("삭제")}
                </button>
              </div>
            </div>
          )}
        </PanelSection>

        <PanelSection label={tr("렌더 지시")}>
          <PromptInput
            label={tr("렌더 지시")}
            rows={3}
            value={prompt}
            onChange={setPrompt}
            placeholder={tr("예) 노출콘크리트와 목재 루버의 주택, 잔디 마당, 늦은 오후 햇살")}
            disabled={busy}
          />
        </PanelSection>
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
          label={tr("형태 고정 강도")}
          hint={tr("엄격: 3D 형태·창 위치까지 그대로 / 자유: 구도만 따르고 디자인은 AI가 다듬음")}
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
        <PanelSection
          label={tr("스타일 참조 이미지")}
          optional
          collapsible
          summary={refs.refs.length > 0 ? tr("{0}장", refs.refs.length) : undefined}
          hint={tr("재료·색감만 참고합니다. 최대 3장.")}
        >
          <ReferenceImages state={refs} disabled={busy} />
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

      <Canvas label={tr("3D 뷰포트와 결과")}>
        <div className="frame fill scene3d-frame">
          <div className="v-toolbar" role="toolbar" aria-label={tr("뷰포트 도구")}>
            <Segmented
              options={TRANSFORM_MODE_OPTIONS}
              value={mode}
              onChange={setMode}
              disabled={sceneLocked}
              label={tr("선택 객체 조작")}
            />
            <span className="tool-sep" />
            <span className="v-toolbar-label">{tr("보기")}</span>
            <Segmented
              options={VIEW_STYLE_OPTIONS}
              value={viewStyle}
              onChange={setViewStyle}
              disabled={sceneLocked}
              label={tr("보기 방식 (AI 입력과 동일)")}
            />
            <span className="v-toolbar-spacer" />
            <label className="v-select">
              <span>{tr("비율")}</span>
              <select
                className="input"
                value={aspect}
                disabled={sceneLocked}
                onChange={(e) => setAspect(e.target.value as AspectRatio)}
              >
                {ASPECT_RATIOS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={sceneLocked}
              onClick={() => void saveRender()}
              data-tip={tr("지금 보이는 구도를 1536px PNG로 저장")}
            >
              <Icons.Download size={14} /> PNG
            </button>
          </div>

          <div className="scene3d-stage">
            {/* biome-ignore lint/a11y/noStaticElementInteractions: drop target for model files; the canvas inside handles keyboard */}
            <div
              className={`scene3d-viewport ${dragOver ? "drag-over" : ""}`}
              style={{ "--ar": `${rw} / ${rh}`, "--ratio": ratio } as CSSProperties}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(!sceneLocked && e.dataTransfer.types.includes("Files"));
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={onDrop}
              onKeyDownCapture={(event) => {
                if (
                  !(event.target instanceof HTMLCanvasElement) ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.altKey
                )
                  return;
                if (
                  event.code !== "Delete" &&
                  event.code !== "Backspace" &&
                  event.key !== "Delete" &&
                  event.key !== "Backspace"
                )
                  return;
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) void removeSelected();
              }}
            >
              <div ref={mountRef} className="scene3d-mount" inert={sceneLocked} />
              {(!ready || contextLost || importing) && (
                <div className="scene3d-overlay">
                  {loadError ? (
                    <div className="scene3d-message">
                      <span role="alert">{loadError}</span>
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        onClick={() => {
                          setLoadError(null);
                          setContextLost(false);
                          setAttempt((n) => n + 1);
                        }}
                      >
                        {tr("다시 시도")}
                      </button>
                    </div>
                  ) : (
                    <output className="scene3d-message">
                      <span className="spinner lg" />
                      {contextLost
                        ? tr("그래픽 연결이 끊겼습니다. 복구되면 장면을 다시 표시합니다.")
                        : importing
                          ? tr("모델을 장면에 추가하는 중…")
                          : tr("3D 엔진을 불러오는 중…")}
                    </output>
                  )}
                </div>
              )}
              {dragOver && !sceneLocked && (
                <div className="scene3d-overlay drop">
                  <span style={{ display: "grid", justifyItems: "center", gap: 8 }}>
                    <Icons.Upload size={28} />
                    {tr("여기에 놓으면 모델을 불러옵니다")}
                  </span>
                </div>
              )}
              {ready && !contextLost && !importing && (
                <span className="badge badge-glass scene3d-badge">
                  {tr("AI 입력 ·")} {viewStyleLabel} · {aspect}
                </span>
              )}
              <div className="scene3d-hint" id={controlsId}>
                <span>{tr("좌드래그 회전")}</span>
                <span>{tr("우드래그 이동")}</span>
                <span>{tr("휠 확대")}</span>
                <span>
                  <span className="kbd">W</span>
                  <span className="kbd">E</span>
                  <span className="kbd">R</span> {tr("이동·회전·크기")}
                </span>
                <span>
                  <span className="kbd">F</span> {tr("맞춤")}
                </span>
                <span>
                  <span className="kbd">Del</span> {tr("삭제")}
                </span>
              </div>
            </div>
          </div>

          <div className="camera-bar">
            <div className="preset-row">
              {CAMERA_PRESET_OPTIONS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="preset-btn"
                  disabled={sceneLocked}
                  onClick={() => viewerRef.current?.applyPreset(p.id)}
                  data-tip={tr(p.title)}
                >
                  {tr(p.label)}
                </button>
              ))}
              <button
                type="button"
                className="preset-btn icon"
                disabled={sceneLocked}
                onClick={() => viewerRef.current?.frameSelection()}
                aria-label={tr("맞춤")}
                data-tip={tr("선택한 객체(없으면 전체)를 화면에 맞춤 (F)")}
              >
                <Icons.Viewfinder size={14} />
              </button>
            </div>
            <span className="tool-sep" />
            <RangeField
              className="camera-range"
              label={tr("렌즈")}
              value={focal}
              min={14}
              max={135}
              step={1}
              disabled={sceneLocked}
              onChange={setFocal}
              format={(v) => `${v} mm`}
            />
            <RangeField
              className="camera-range"
              label={tr("높이")}
              value={logH}
              min={LOG_MIN_H}
              max={LOG_MAX_H}
              step={0.01}
              disabled={sceneLocked}
              onChange={(v) => viewerRef.current?.setCameraHeight(10 ** v)}
              format={(v) => formatMeters(10 ** v)}
            />
            <span className="tool-sep" />
            <div className="camera-readout">
              <Switch
                disabled={sceneLocked}
                checked={corrected}
                onChange={setCorrected}
                label={tr("수직 보정")}
                desc={
                  camInfo?.correctionBlocked
                    ? tr("2점 투시. 시점이 가팔라 지금은 보정을 적용하지 않습니다.")
                    : tr(
                        "2점 투시: 세로선을 평행하게 맞춥니다.{0}",
                        camInfo
                          ? " " +
                              tr(
                                "카메라 거리 {0} · 기울기 {1}°",
                                formatMeters(camInfo.distanceM),
                                Math.round(camInfo.pitchDeg),
                              )
                          : "",
                      )
                }
              />
            </div>
          </div>
        </div>

        <div ref={resultsRef} style={{ scrollMarginTop: 16 }}>
          <ResultsView
            tool="/scene3d"
            items={results.items}
            meta={results.meta}
            busy={task.busy}
            startedAt={task.startedAt}
            expected={expected}
            aspectRatio={aspect}
            onCancel={task.cancel}
            beforeUrl={beforeUrl}
            emptyTitle=""
            emptyText=""
          />
        </div>
      </Canvas>
    </Workspace>
  );
}
