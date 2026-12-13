"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  type CSSProperties,
  type RefObject,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Icons } from "@/components/Icon";
import { useConfirm } from "@/components/shell/Confirm";
import { useTranslate } from "@/components/shell/language";
import { useProvider } from "@/components/shell/ProviderContext";
import { registerLayerCloseGuard } from "@/components/shell/Titlebar";
import { emitToast, useToast } from "@/components/shell/Toast";
import { CompareSlider } from "@/components/ui/CompareSlider";
import { Elapsed, PanelSection, RangeField, Segmented, Switch } from "@/components/ui/controls";
import { ImageDropzone } from "@/components/ui/ImageDropzone";
import { LayerList } from "@/components/ui/LayerList";
import { LayerTransformBox } from "@/components/ui/LayerTransformBox";
import { RunFooter } from "@/components/ui/RunFooter";
import { newLight, type RelightSettings, SceneEnvPanel } from "@/components/ui/SceneEnvPanel";
import { SceneTimelineBar, withTime } from "@/components/ui/SceneTimelineBar";
import { SourcePicker } from "@/components/ui/SourcePicker";
import { Canvas, Frame, Inspector, Workspace } from "@/components/ui/workspace";
import { useAiTask } from "@/hooks/useAiTask";
import { useHistoryImage } from "@/hooks/useHistoryList";
import { useResults } from "@/hooks/useResults";
import { useSaveImage } from "@/hooks/useSaveImage";
import {
  DecomposePartialError,
  decomposeLayers,
  edit,
  extractPropLayer,
  guardLayerConnection,
  isNanoBanana3,
  type LayerImage,
  planLayers,
  relightScene,
  segment,
  transformSingleLayer,
} from "@/lib/ai";
import {
  addHistory,
  getHistory,
  type HistoryPageCursor,
  listHistoryPage,
} from "@/lib/client/history";
import {
  base64ToBlob,
  blobSize,
  canvasToBlob,
  ctx2d,
  downloadBlob,
  encodeSource,
  extensionFor,
  loadSource,
  makeCanvas,
  releaseSource,
  type SourceImage,
  withImageBitmap,
} from "@/lib/client/image";
import {
  makeArchivePreview,
  parseLayerProjectArchive,
  serializeLayerProjectArchive,
  suggestedArchiveName,
} from "@/lib/client/layerArchive";
import {
  getLayerProject,
  type LayerProject,
  LayerProjectConflictError,
  type LayerProjectPreview,
  layerEditCheckpoint,
  queueLayerProjectSave,
  type SaveLayerProjectInput,
  type StoredLayer,
  saveLayerProject,
  useLayerProjects,
} from "@/lib/client/layerProjects";
import {
  ASPECT_TOLERANCE,
  aspectDrift,
  buildBinaryMask,
  buildGuide,
  compositeOverSource,
} from "@/lib/client/mask";
import { encodePsd } from "@/lib/client/psd";
import { translate } from "@/lib/i18n";
import { ensureTransparentProp } from "@/lib/image/alpha-matte";
import {
  countSet,
  dilateBinary,
  marginPixels,
  outlineBinary,
  paintBinary,
} from "@/lib/image/mask-ops";
import {
  assignLayers,
  composeRgbaLayers,
  computeRgbaCoverage,
  coverageLabel,
  extractPart,
  LAYER_IDS,
  type LayerPlanItem,
  type LayerSplit,
  PARTS,
  partsMask,
  RESTORED,
  type RgbaLayer,
  reorderLayer,
  shiftLayerRgba,
} from "@/lib/layers";
import {
  DEFAULT_SCENE_ENV,
  type LightKind,
  MAX_ENV_LIGHTS,
  MAX_ENV_WEATHER,
  type SceneEnvironment,
  type SceneLight,
} from "@/lib/scene-env";
import { renderSceneEnvironment, renderSceneEnvironmentToRgba } from "@/lib/scene-env-render";
import type { ProviderId } from "@/lib/schemas";

type Mode = "ai" | "quick";
type Layer = RgbaLayer & { thumbUrl: string; provider: ProviderId; model: string };
type DocumentState = {
  projectId: string | null;
  projectTitle: string;
  saveStatus: "pending" | "saving" | "saved" | "failed";
  env: SceneEnvironment;
  relightResult: {
    url: string;
    before: string;
    blob: Blob;
    model: string;
    provider: ProviderId;
    historyId: string | null;
    fileSaved: boolean;
  } | null;
  undoLayer?: Pick<
    Layer,
    "id" | "rgba" | "thumbUrl" | "coverage" | "provider" | "model" | "usedMatting"
  >;
  source: SourceImage;
  plan: LayerPlanItem[];
  layers: Layer[];
  selected: string | null;
  solo: string | null;
  split?: LayerSplit;
  warnings: string[];
};

// A single document shared across route changes, including jobs that finish
// while the editor is unmounted. Keep the old source alive until a replacement
// has been approved and decoded, including for gallery URL handoffs.
let sourceLifetime = new AbortController();
let cachedDoc: DocumentState | null = null;
const listeners = new Set<() => void>();
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}
function publish(next: DocumentState | null) {
  if (cachedDoc?.source !== next?.source) {
    flushEdits();
    if (cachedDoc?.source.url !== next?.source.url) {
      sourceLifetime.abort();
      sourceLifetime = new AbortController();
      releaseSource(cachedDoc?.source);
    }
  }
  const previous = cachedDoc?.relightResult;
  if (previous && previous.url !== next?.relightResult?.url) {
    URL.revokeObjectURL(previous.url);
    URL.revokeObjectURL(previous.before);
  }
  cachedDoc = next;
  for (const notify of listeners) notify();
}
const snapshot = () => cachedDoc;
function emptyDocument(source: SourceImage): DocumentState {
  return {
    source,
    plan: [],
    layers: [],
    selected: null,
    solo: null,
    warnings: [],
    projectId: null,
    projectTitle: "",
    saveStatus: "saved",
    env: DEFAULT_SCENE_ENV,
    relightResult: null,
  };
}

const TABS = [
  { id: "layers", label: "레이어" },
  { id: "environment", label: "환경·조명" },
  { id: "export", label: "내보내기" },
] as const;
type Tab = (typeof TABS)[number]["id"];

const MODES = [
  { id: "ai", label: "AI 정밀 분해" },
  { id: "quick", label: "빠른 윤곽" },
] as const;
const MAX_LAYERS = 12;
const RESTORE_PROMPT =
  "표시한 사람·차량과 조경을 지우고 그 뒤에 가려진 건물·지면을 주변과 자연스럽게 이어지게 복원해 줘. 새 사람이나 차량은 넣지 마.";

function rgbaCanvas(rgba: Layer["rgba"], width: number, height: number) {
  const canvas = makeCanvas(width, height);
  ctx2d(canvas).putImageData(new ImageData(rgba, width, height), 0, 0);
  return canvas;
}
function makeLayer(
  source: SourceImage,
  info: Pick<Layer, "id" | "name" | "role" | "provider" | "model">,
  rgba: Layer["rgba"],
  usedMatting = false,
): Layer {
  const { width, height } = source;
  const thumb = makeCanvas(72, 56);
  const scale = Math.min(72 / width, 56 / height);
  const full = rgbaCanvas(rgba, width, height);
  ctx2d(thumb).drawImage(
    full,
    (72 - width * scale) / 2,
    (56 - height * scale) / 2,
    width * scale,
    height * scale,
  );
  full.width = 0;
  return {
    id: info.id,
    name: info.name,
    role: info.role,
    model: info.model,
    provider: info.provider,
    width,
    height,
    rgba,
    visible: true,
    opacity: 1,
    offsetX: 0,
    offsetY: 0,
    coverage: computeRgbaCoverage(rgba),
    usedMatting,
    thumbUrl: thumb.toDataURL(),
  };
}
async function pixelsFor(
  blob: Blob,
  source: SourceImage,
  signal: AbortSignal,
  onDrift?: () => void,
) {
  return withImageBitmap(blob, (bmp) => {
    signal.throwIfAborted();
    const { width, height } = source;
    if (aspectDrift(width, height, bmp.width, bmp.height) > ASPECT_TOLERANCE) onDrift?.();
    const ctx = ctx2d(makeCanvas(width, height));
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bmp, 0, 0, width, height);
    return ctx.getImageData(0, 0, width, height).data;
  });
}

async function decodeLayer(
  item: Pick<LayerImage, "id" | "name" | "image" | "model"> & { role: Layer["role"] },
  source: SourceImage,
  provider: ProviderId,
  signal: AbortSignal,
  warnings: string[],
) {
  const raw = await pixelsFor(
    base64ToBlob(item.image.data, item.image.mimeType),
    source,
    signal,
    () => {
      warnings.push(
        translate("{0} · 원본 비율에 맞춰 조정했습니다. 위치를 확인하세요.", item.name),
      );
    },
  );
  const info = { ...item, provider };
  if (item.role === "background") {
    for (let i = 3; i < raw.length; i += 4)
      if (raw[i] !== 255)
        throw new Error(translate("복원 배경에 투명 영역이 있습니다. 다시 분해하세요."));
    return makeLayer(source, info, raw);
  }
  const { rgba, usedMatting } = ensureTransparentProp(
    raw,
    source.width,
    source.height,
    [255, 0, 255],
  );
  const layer = makeLayer(source, info, rgba, usedMatting);
  if (!layer.coverage || (usedMatting && layer.coverage === 1))
    throw new Error(
      translate("투명한 프랍을 찾지 못했습니다. 이름을 구체적으로 입력해 다시 분리하세요."),
    );
  return layer;
}

function shownLayers(doc: Pick<DocumentState, "solo" | "layers">) {
  return doc.solo ? doc.layers.map((l) => ({ ...l, visible: l.id === doc.solo })) : doc.layers;
}

function scenePixels(doc: DocumentState, timeMs: number, skipEnv = false) {
  const { width, height } = doc.source;
  return renderSceneEnvironmentToRgba({
    layers: shownLayers(doc),
    env: doc.env,
    width,
    height,
    timeMs,
    skipEnv,
  });
}
function scenePng(doc: DocumentState, timeMs: number, skipEnv = false) {
  return canvasToBlob(
    rgbaCanvas(scenePixels(doc, timeMs, skipEnv), doc.source.width, doc.source.height),
  );
}

// Quick splits are stored as exclusive alpha planes, without a second copy of the label map.
function restoreSplit(layers: Layer[], { width, height }: SourceImage): LayerSplit | undefined {
  if (!layers.some((l) => l.role === "polygon")) return;
  const labels = new Uint8Array(width * height);
  for (const layer of layers) {
    if (layer.role !== "polygon") continue;
    const index = PARTS.findIndex((p) => p.id === layer.id);
    if (index < 1) continue;
    for (let i = 0; i < labels.length; i++) if (layer.rgba[i * 4 + 3]) labels[i] = index;
  }
  const pixels = new Array<number>(PARTS.length).fill(0);
  for (const label of labels) pixels[label]++;
  return { width, height, labels, pixels };
}

async function restoreProject(id: string, signal: AbortSignal): Promise<DocumentState> {
  flushEdits();
  signal.throwIfAborted();
  const saved = await getLayerProject(id);
  signal.throwIfAborted();
  if (!saved) throw new Error(translate("레이어 프로젝트를 찾을 수 없습니다."));
  const recovery = recoverEdits(saved);
  const project = recovery?.project ?? saved;
  const source = await loadSource(project.sourceBlob);
  try {
    if (source.width !== project.width || source.height !== project.height)
      throw new Error(translate("프로젝트 원본 크기가 맞지 않습니다."));
    const layers: Layer[] = [];
    sourceBlobs.set(source, project.sourceBlob);
    lastCommit.set(source, saved);
    if (recovery) checkpoints.set(source, recovery.checkpoint);
    for (const { blob, ...info } of project.layers) {
      signal.throwIfAborted();
      const rgba = await pixelsFor(blob, source, signal);
      layerBlobs.set(rgba, blob);
      layers.push({ ...makeLayer(source, info, rgba), ...info });
    }
    signal.throwIfAborted();
    return {
      ...emptyDocument(source),
      projectId: id,
      saveStatus: project === saved ? "saved" : "saving",
      projectTitle: project.title,
      plan: project.plan,
      env: project.env,
      layers,
      selected: layers.at(-1)?.id ?? null,
      split: restoreSplit(layers, source),
    };
  } catch (err) {
    releaseSource(source);
    throw err;
  }
}

async function hasGallerySnapshot(id: string) {
  let cursor: HistoryPageCursor | null = null;
  do {
    const page = await listHistoryPage(64, cursor ?? undefined);
    if (page.entries.some((entry) => entry.projectId === id)) return true;
    cursor = page.nextCursor;
  } while (cursor);
  return false;
}

// A layer edit replaces the pixels instead of mutating them. Reuse the original
// PNGs for metadata-only edits and preserve imported source bytes on export.
const sourceBlobs = new WeakMap<SourceImage, Blob>();
const layerBlobs = new WeakMap<Layer["rgba"], Blob>();
const lastCommit = new WeakMap<SourceImage, LayerProject>();

// A hard reload can interrupt canvas.toBlob or IndexedDB even after pagehide.
// Journal only metadata for existing planes, bound to this tab and DB revision.
const CHECKPOINT = "archimaker:layer-edit";
type Checkpoint = { key: string; raw: string; id: string; updatedAt: number };
const checkpoints = new WeakMap<SourceImage, Checkpoint>();
const conflicts = new WeakSet<SourceImage>();

function clearCommittedCheckpoint(source: SourceImage, base: LayerProject, record?: Checkpoint) {
  if (record !== checkpoints.get(source)) return;
  if (!record || record.id !== base.id || record.updatedAt !== base.updatedAt) return;
  try {
    // Even the same DB revision may have acquired newer edits during encoding.
    if (sessionStorage.getItem(record.key) === record.raw) sessionStorage.removeItem(record.key);
    checkpoints.delete(source);
  } catch {
    console.warn("레이어 편집 임시 복구 정보를 지우지 못했습니다.");
  }
}
function onPageHide() {
  flushEdits();
  const state = cachedDoc;
  if (state && (state.saveStatus === "saving" || state.saveStatus === "failed"))
    rememberEdits(state);
}

function rememberEdits(state: DocumentState) {
  const base = lastCommit.get(state.source);
  if (
    !base ||
    conflicts.has(state.source) ||
    state.layers.some(
      (layer) =>
        !base.layers.some((old) => old.id === layer.id && old.blob === layerBlobs.get(layer.rgba)),
    )
  )
    return;
  try {
    const edits = editCheckpoint(state, base);
    const key = `${CHECKPOINT}:${base.id}`;
    const raw = JSON.stringify(edits);
    sessionStorage.setItem(key, raw);
    checkpoints.set(state.source, { key, raw, id: base.id, updatedAt: base.updatedAt });
  } catch {
    console.warn("레이어 편집 임시 복구 정보를 남기지 못했습니다.");
  }
}

function editCheckpoint(state: DocumentState, base: LayerProject) {
  return layerEditCheckpoint.parse({
    id: base.id,
    updatedAt: base.updatedAt,
    title: projectName(state),
    plan: state.plan,
    env: state.env,
    layers: state.layers,
  });
}

function matchesSavedProject(state: DocumentState, base: LayerProject) {
  // An eye toggle or a slider drag can be reverted before the next save.
  // Pixel replacements must still be written even when metadata is identical.
  return (
    state.layers.length === base.layers.length &&
    state.layers.every((layer, index) => layerBlobs.get(layer.rgba) === base.layers[index].blob) &&
    JSON.stringify(editCheckpoint(state, base)) === JSON.stringify(layerEditCheckpoint.parse(base))
  );
}

function recoverEdits(saved: LayerProject) {
  try {
    const projectKey = `${CHECKPOINT}:${saved.id}`;
    const current = sessionStorage.getItem(projectKey);
    const key = current === null ? CHECKPOINT : projectKey;
    const raw = current ?? sessionStorage.getItem(key);
    if (!raw) return null;
    const edits = layerEditCheckpoint.parse(JSON.parse(raw));
    if (edits.id !== saved.id || edits.updatedAt !== saved.updatedAt) return null;
    const layers = edits.layers.map((edit) => {
      const original = saved.layers.find((layer) => layer.id === edit.id);
      if (!original) throw new Error(translate("레이어 정보가 변경되었습니다."));
      return { ...original, ...edit };
    });
    return {
      project: { ...saved, ...edits, layers },
      checkpoint: { key, raw, id: edits.id, updatedAt: edits.updatedAt },
    };
  } catch {
    console.warn("레이어 편집 임시 복구 정보를 읽지 못했습니다.");
    return null;
  }
}

function projectName(state: DocumentState) {
  const title = state.projectTitle.trim();
  if (title) return title;
  const names = state.layers
    .filter((l) => l.role === "prop" && l.name.trim())
    .slice(0, 2)
    .map((l) => l.name.trim().slice(0, 32))
    .join(" · ");
  return names
    ? translate("{0} 분해 ({1}레이어)", names, state.layers.length)
    : translate("레이어 분해 ({0}개)", state.layers.length);
}

async function projectInput(state: DocumentState, time: number): Promise<SaveLayerProjectInput> {
  const { source, plan, env } = state;
  const { width, height } = source;
  const sourceBlob = sourceBlobs.get(source) ?? (await encodeSource(source, "image/png"));
  sourceBlobs.set(source, sourceBlob);
  const layers: StoredLayer[] = [];
  for (const layer of state.layers) {
    const {
      id,
      name,
      role,
      visible,
      opacity,
      offsetX,
      offsetY,
      coverage,
      usedMatting,
      provider,
      model,
      rgba,
    } = layer;
    const blob = layerBlobs.get(rgba) ?? (await canvasToBlob(rgbaCanvas(rgba, width, height)));
    layerBlobs.set(rgba, blob);
    layers.push({
      id,
      name,
      role,
      visible,
      opacity,
      offsetX,
      offsetY,
      coverage,
      usedMatting,
      provider,
      model,
      blob,
    });
  }
  return {
    title: projectName(state),
    width,
    height,
    sourceBlob,
    previewBlob: layers.length ? await scenePng(state, time) : sourceBlob,
    plan,
    layers,
    env,
  };
}

// Keep one writer across route changes. A superseded commit may assign an ID,
// but must never replace a newer title, layer stack, or dirty indicator.
let revision = 0;
const EDIT_BATCH_MS = 60_000;
let pending: { timer?: number; state: DocumentState; clock: RefObject<number> } | null = null;

function flushEdits() {
  if (!pending) return;
  const { timer, state, clock } = pending;
  window.clearTimeout(timer);
  pending = null;
  const latest = cachedDoc?.source === state.source ? cachedDoc : state;
  void saveProject(latest, clock.current, "edit");
}

function hasPendingLayerWork() {
  const result = cachedDoc?.relightResult;
  return !!(
    pending ||
    (cachedDoc && (conflicts.has(cachedDoc.source) || cachedDoc.saveStatus !== "saved")) ||
    (cachedDoc && !cachedDoc.projectId && cachedDoc.plan.length) ||
    (result && !result.historyId && !result.fileSaved)
  );
}

async function flushLayerWork() {
  flushEdits();
  await queueLayerProjectSave(async () => {});
  return !hasPendingLayerWork();
}

registerLayerCloseGuard(flushLayerWork);

function editDocument(state: DocumentState, clock: RefObject<number>, playbackTick = false) {
  const previous = cachedDoc;
  if (conflicts.has(state.source)) {
    publish({ ...state, saveStatus: "failed" });
    return;
  }
  if (
    !previous ||
    (!state.projectId && !state.layers.length && !previous.layers.length) ||
    (state.layers === previous.layers &&
      state.env === previous.env &&
      state.plan === previous.plan &&
      state.projectTitle === previous.projectTitle)
  ) {
    if (pending?.state.source === state.source) pending.state = state;
    publish(state);
    return;
  }
  // Playback is a preview. Retain the last frame for pause/navigation without
  // scheduling disk writes or delaying an actual edit already in flight.
  if (playbackTick) {
    if (pending) pending.state = state;
    else pending = { state, clock };
    publish(state);
    return;
  }
  queueEdit(state, clock);
}

function queueEdit(state: DocumentState, clock: RefObject<number>) {
  revision++;
  const next: DocumentState = {
    ...state,
    saveStatus: state.saveStatus === "failed" ? "failed" : "pending",
  };
  // Keep a fixed deadline from the first edit, even during a continuous drag.
  const timer = pending?.timer ?? window.setTimeout(flushEdits, EDIT_BATCH_MS);
  pending = { timer, state: next, clock };
  publish(next);
}

function saveProject(
  state: DocumentState,
  time: number,
  reason: "edit" | "task" | "manual",
  copy?: string,
) {
  if (pending) {
    if (copy !== undefined || pending.state.source !== state.source) flushEdits();
    else {
      window.clearTimeout(pending.timer);
      pending = null;
    }
  }
  const mine = ++revision;
  const current = () => (cachedDoc?.source === state.source ? cachedDoc : null);
  const active = current();
  if (active) {
    publish({
      ...(reason === "task" ? state : active),
      projectId: active.projectId,
      saveStatus: "saving",
    });
  }
  const write = async () => {
    // Compare inside the writer queue so an earlier commit has finished.
    const base = lastCommit.get(state.source);
    const checkpoint = checkpoints.get(state.source);
    if (copy === undefined && conflicts.has(state.source)) {
      throw new Error(
        translate(
          "다른 창에서 이 레이어 프로젝트가 먼저 수정되었습니다. 새 사본으로 저장하거나 다시 불러오세요.",
        ),
      );
    }
    if (reason === "edit" && base && !checkpoint && matchesSavedProject(state, base)) {
      const latest = current();
      if (latest && mine === revision) {
        publish({ ...latest, projectTitle: base.title, saveStatus: "saved" });
      }
      return true;
    }
    const input = await projectInput(state, time);
    const prior = base?.id ?? state.projectId;
    const saved = await saveLayerProject({
      ...input,
      id: copy === undefined ? (prior ?? undefined) : undefined,
      expectedUpdatedAt: copy === undefined && prior ? base?.updatedAt : undefined,
      title: copy?.trim() || input.title,
    });
    if (base) clearCommittedCheckpoint(state.source, base, checkpoint);
    conflicts.delete(state.source);
    lastCommit.set(state.source, saved);
    const latest = current();
    if (latest) {
      publish({
        ...latest,
        projectId: saved.id,
        ...(mine === revision ? { projectTitle: saved.title, saveStatus: "saved" as const } : {}),
      });
      const query = new URLSearchParams(location.search);
      const urlId = query.get("project");
      if (
        location.pathname === "/layers" &&
        !query.has("from") &&
        urlId !== saved.id &&
        (!urlId || urlId === prior)
      )
        window.history.replaceState(null, "", `/layers?project=${encodeURIComponent(saved.id)}`);
    }
    if (reason === "manual") emitToast("success", translate("프로젝트를 저장했습니다."));
    // History is optional. Its failure must never invalidate a committed project.
    try {
      const first = saved.layers[0];
      if (first && (saved.id !== prior || !(await hasGallerySnapshot(saved.id)))) {
        await addHistory([
          {
            tool: "layers",
            projectId: saved.id,
            prompt: saved.title,
            blob: saved.previewBlob,
            width: saved.width,
            height: saved.height,
            model: first.model,
            provider: first.provider,
          },
        ]);
      }
    } catch {
      emitToast("error", translate("프로젝트는 저장했지만 갤러리 이미지 등록에 실패했습니다."));
    }
    return true;
  };
  return queueLayerProjectSave(write).catch((error: unknown) => {
    const latest = current();
    const conflict = error instanceof LayerProjectConflictError;
    if (conflict) {
      conflicts.add(state.source);
      if (pending?.state.source === state.source) {
        window.clearTimeout(pending.timer);
        pending = null;
      }
    }
    if (copy === undefined && !conflicts.has(state.source)) rememberEdits(latest ?? state);
    if (latest && (mine === revision || conflict)) publish({ ...latest, saveStatus: "failed" });
    emitToast(
      "error",
      error instanceof Error ? error.message : translate("분해 작업을 저장하지 못했습니다."),
    );
    return false;
  });
}

function RecentProject({ item }: { item: LayerProjectPreview }) {
  const tr = useTranslate();
  const url = useHistoryImage(item.thumbnail);
  return (
    <Link
      className="lyr-recent-card"
      href={`/layers?project=${encodeURIComponent(item.id)}`}
      title={item.title}
    >
      {/* biome-ignore lint/performance/noImgElement: IndexedDB thumbnail */}
      {url ? <img src={url} alt="" /> : <Icons.Stack size={22} />}
      <strong>{item.title}</strong>
      <span>
        {tr("레이어")} {item.layerCount}
        {tr("개")}
      </span>
    </Link>
  );
}

function RecentProjects() {
  const tr = useTranslate();
  const { projects, error, retry } = useLayerProjects();
  if (error)
    return (
      <button type="button" className="btn-secondary" onClick={retry}>
        {error} {tr("다시 시도")}
      </button>
    );
  if (!projects.length) return null;
  return (
    <div className="lyr-recent">
      <h2>{tr("최근 분해 프로젝트 바로 열기")}</h2>
      <div>
        {projects.slice(0, 4).map((item) => (
          <RecentProject key={item.id} item={item} />
        ))}
      </div>
    </div>
  );
}

function lightPosition(canvas: HTMLCanvasElement, x: number, y: number) {
  const rect = canvas.getBoundingClientRect();
  return { x: clamp((x - rect.left) / rect.width), y: clamp((y - rect.top) / rect.height) };
}
function clamp(v: number) {
  return Math.min(1, Math.max(0, v));
}

function Composite({
  doc,
  selected,
  disabled,
  move,
  playing,
  compare,
  clock,
  editingEnv,
  placing,
  activeLight,
  onLight,
}: {
  doc: DocumentState;
  selected?: Layer;
  disabled: boolean;
  move: (offsetX: number, offsetY: number) => void;
  playing: boolean;
  compare: boolean;
  clock: RefObject<number>;
  editingEnv: boolean;
  placing: boolean;
  activeLight: string | null;
  onLight: (id: string | null, x: number, y: number) => void;
}) {
  const tr = useTranslate();
  const view = useRef<HTMLCanvasElement>(null);
  const outline = useRef<HTMLCanvasElement>(null);
  const [draggingLight, setDraggingLight] = useState(false);
  const drag = useRef<{
    id: string;
    pointer: number;
    x: number;
    y: number;
    dx: number;
    dy: number;
  } | null>(null);
  const { width, height } = doc.source;
  const draggable =
    !disabled &&
    !editingEnv &&
    selected?.role === "prop" &&
    selected.opacity > 0 &&
    (doc.solo ? doc.solo === selected.id : selected.visible);
  const { layers: stack, solo, env } = doc;
  useEffect(() => {
    const canvas = view.current;
    if (!canvas) return;
    const layers = shownLayers({ layers: stack, solo });
    const animate = playing && !compare && env.weather.some((w) => w.enabled && w.intensity > 0);
    let previous = 0;
    let frame: number;
    const draw = (now: number) => {
      if (animate && previous) clock.current += Math.min(100, now - previous);
      previous = now;
      renderSceneEnvironment(canvas, {
        layers,
        env,
        width,
        height,
        timeMs: clock.current,
        skipEnv: compare,
        previewScale: animate || draggingLight ? Math.min(1, 640 / Math.max(width, height)) : 1,
      });
      if (animate) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [stack, solo, env, width, height, playing, compare, clock, draggingLight]);

  const showOutline =
    !editingEnv &&
    !compare &&
    selected?.role === "polygon" &&
    (solo ? solo === selected.id : selected.visible);
  useEffect(() => {
    const canvas = outline.current;
    if (!showOutline || !canvas || !doc.split || selected?.role !== "polygon") return;
    const part = PARTS.find((p) => p.id === selected.id);
    if (!part) return;
    const ctx = ctx2d(canvas);
    const edge = outlineBinary(
      partsMask(doc.split, [part.id]),
      width,
      height,
      Math.max(2, Math.round(Math.max(width, height) * 0.003)),
    );
    const img = ctx.createImageData(width, height);
    paintBinary(edge, img.data, [255, 255, 255, 255], [0, 0, 0, 0]);
    ctx.putImageData(img, 0, 0);
    ctx.globalCompositeOperation = "source-in";
    ctx.fillStyle = getComputedStyle(canvas).getPropertyValue("--accent").trim();
    ctx.fillRect(0, 0, width, height);
  }, [doc.split, selected, width, height, showOutline]);

  return (
    <div className="lyr-stack">
      <canvas
        ref={view}
        className="lyr-view"
        role="img"
        aria-label={tr("보이는 레이어 합성")}
        width={width}
        height={height}
        data-movable={!!draggable}
        data-placing={placing}
        onPointerDown={(e) => {
          if (placing && !disabled && e.button === 0 && e.isPrimary) {
            const { x, y } = lightPosition(e.currentTarget, e.clientX, e.clientY);
            onLight(null, x, y);
            return;
          }
          if (!draggable || !selected || e.button !== 0 || !e.isPrimary) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = {
            id: selected.id,
            pointer: e.pointerId,
            x: e.clientX,
            y: e.clientY,
            dx: selected.offsetX,
            dy: selected.offsetY,
          };
        }}
        onPointerMove={(e) => {
          const start = drag.current;
          if (!draggable || !start || start.pointer !== e.pointerId || selected?.id !== start.id)
            return;
          const rect = e.currentTarget.getBoundingClientRect();
          move(
            start.dx + Math.round(((e.clientX - start.x) * width) / rect.width),
            start.dy + Math.round(((e.clientY - start.y) * height) / rect.height),
          );
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      />
      {editingEnv &&
        !compare &&
        doc.env.lights.map((l) => (
          <button
            key={l.id}
            type="button"
            className="lyr-marker"
            aria-label={tr("{0} 이동", l.name)}
            data-tip={l.name}
            aria-pressed={activeLight === l.id}
            data-enabled={l.enabled}
            disabled={disabled}
            style={
              { left: `${l.x * 100}%`, top: `${l.y * 100}%`, "--lamp": l.color } as CSSProperties
            }
            onPointerDown={(e) => {
              if (!e.isPrimary || e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              setDraggingLight(true);
              onLight(l.id, l.x, l.y);
            }}
            onLostPointerCapture={() => setDraggingLight(false)}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId) || !view.current) return;
              const { x, y } = lightPosition(view.current, e.clientX, e.clientY);
              onLight(l.id, x, y);
            }}
            onKeyDown={(e) => {
              const dx = Number(e.code === "ArrowRight") - Number(e.code === "ArrowLeft");
              const dy = Number(e.code === "ArrowDown") - Number(e.code === "ArrowUp");
              if (!dx && !dy && e.code !== "Space" && e.code !== "Enter") return;
              e.preventDefault();
              onLight(l.id, clamp(l.x + dx / 100), clamp(l.y + dy / 100));
            }}
          >
            <Icons.Bulb size={15} />
          </button>
        ))}
      {showOutline && (
        <canvas
          ref={outline}
          className="lyr-outline"
          aria-label={tr("선택 영역 윤곽")}
          width={width}
          height={height}
        />
      )}
    </div>
  );
}

function PropInput({
  disabled,
  onAdd,
  extract = false,
}: {
  disabled: boolean;
  onAdd: (name: string) => void;
  extract?: boolean;
}) {
  const tr = useTranslate();
  const [value, setValue] = useState("");
  return (
    <form
      className="lyr-input"
      onSubmit={(e) => {
        e.preventDefault();
        if (!disabled && value.trim()) {
          onAdd(value.trim());
          setValue("");
        }
      }}
    >
      <input
        className="input"
        value={value}
        maxLength={80}
        disabled={disabled}
        aria-label={extract ? tr("추가 분리할 프랍") : tr("새 프랍 이름")}
        placeholder={tr("예) 오른쪽 벤치")}
        onChange={(e) => setValue(e.target.value)}
      />
      <button type="submit" className="btn-secondary btn-sm" disabled={disabled || !value.trim()}>
        <Icons.Plus size={14} />
        {extract ? tr("추가 분리") : tr("추가")}
      </button>
    </form>
  );
}

async function saveTaskResult(state: DocumentState, time: number) {
  if (!(await saveProject(state, time, "task"))) {
    throw new Error(
      translate("저장 실패로 후속 AI 작업을 중단했습니다. 먼저 프로젝트를 저장하세요."),
    );
  }
}

export function LayersStudio() {
  const tr = useTranslate();
  const replacing = useRef<AbortController | null>(null);
  const archiveInput = useRef<HTMLInputElement>(null);
  const warningDialog = useRef<HTMLDialogElement>(null);
  const { provider, current } = useProvider();
  const toast = useToast();
  const confirm = useConfirm();
  const task = useAiTask({ tool: "/layers", title: tr("레이어 분해") });
  const results = useResults("inpaint", "/layers");
  const save = useSaveImage({ reportCompletion: true });
  const params = useSearchParams();
  const project = params.get("project");
  const from = params.get("from");
  const doc = useSyncExternalStore(subscribe, snapshot, () => null);
  const source = doc?.source ?? null;
  const bindSource = (signal: AbortSignal) => {
    if (!source || source !== cachedDoc?.source)
      throw new DOMException("Source changed", "AbortError");
    return AbortSignal.any([signal, sourceLifetime.signal]);
  };
  const layers = doc?.layers ?? [];
  const plan = doc?.plan ?? [];
  const selectedIndex = layers.findIndex((l) => l.id === doc?.selected);
  const selected = layers[selectedIndex];
  const [choice, setChoice] = useState<Mode | null>(null);
  const mode =
    choice ?? (doc?.split || (!current.imageReady && current.visionReady) ? "quick" : "ai");
  const [restore, setRestore] = useState(false);
  const [restoreLandscape, setRestoreLandscape] = useState(false);
  const [saving, setSaving] = useState(false);
  const [opening, setOpening] = useState(false);
  const [tab, setTab] = useState<Tab>("layers");
  const [copyTitle, setCopyTitle] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [compare, setCompare] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [kind, setKind] = useState<LightKind>("point");
  const [lightId, setLightId] = useState<string | null>(null);
  const [hiddenResult, setHiddenResult] = useState<string | null>(null);
  const clock = useRef(0);
  const busy = saving || task.busy || opening;
  const editingEnv = tab === "environment";
  const result = doc?.relightResult;
  const showingResult = result && hiddenResult !== result.url;
  const activeLight = doc?.env.lights.find((l) => l.id === lightId) ?? doc?.env.lights[0];
  const running = playing && !busy && !compare && !showingResult;

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) flushEdits();
    };
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibility);
      replacing.current?.abort();
      flushEdits();
    };
  }, []);

  const documentUrl = (id?: string | null) =>
    id ? `/layers?project=${encodeURIComponent(id)}` : "/layers";

  // Every entry point waits for the writer queue before deciding whether to
  // discard a draft. A rejected handoff must keep the previous source runnable.
  const openDocument = async (
    read: (signal: AbortSignal) => Promise<DocumentState>,
    kind: "source" | "archive" | "navigation",
    requireConfirmation = false,
  ) => {
    const restoreUrl = () => {
      if (kind === "navigation" && location.pathname === "/layers") {
        window.history.replaceState(null, "", documentUrl(cachedDoc?.projectId));
      }
    };
    if (saving || task.busy || (kind !== "navigation" && replacing.current)) {
      toast.info(tr("작업이 끝난 뒤에 파일을 열 수 있습니다."));
      restoreUrl();
      return;
    }
    replacing.current?.abort();
    const controller = new AbortController();
    replacing.current = controller;
    const { signal } = controller;
    setOpening(true);
    setPlaying(false);
    try {
      const saved = await flushLayerWork();
      if (signal.aborted) return;
      const previous = cachedDoc;
      if (
        (!saved || requireConfirmation) &&
        !(await confirm({
          title: tr("새 레이어 원본으로 열까요?"),
          message: saved
            ? tr("저장하지 않은 레이어와 환경 설정은 사라집니다.")
            : tr(
                "저장되지 않은 변경 사항이나 작업 결과가 있습니다. 지금 닫으면 유실될 수 있습니다.",
              ),
          confirmLabel: tr("열기"),
          tone: "danger",
        }))
      ) {
        if (!signal.aborted) restoreUrl();
        return;
      }
      if (signal.aborted || previous !== cachedDoc) {
        if (!signal.aborted) restoreUrl();
        return;
      }
      const next = await read(signal);
      if (signal.aborted || previous !== cachedDoc) {
        releaseSource(next.source);
        if (!signal.aborted) restoreUrl();
        return;
      }
      results.clear();
      publish(next);
      setChoice(null);
      if (kind === "archive") {
        window.history.pushState(null, "", documentUrl(next.projectId));
        toast.success(tr("작업 파일을 새 프로젝트로 불러왔습니다."));
      } else if (from || kind === "source") {
        window.history.replaceState(null, "", documentUrl(next.projectId));
      }
      if (next.saveStatus === "saving") void saveProject(next, 0, "edit");
    } catch (error) {
      if (!signal.aborted) {
        restoreUrl();
        toast.error(error instanceof Error ? error.message : tr("프로젝트를 열지 못했습니다."));
      }
    } finally {
      if (replacing.current === controller) {
        replacing.current = null;
        setOpening(false);
      }
    }
  };

  const importArchive = (file: File) =>
    openDocument(async (signal) => {
      const input = await parseLayerProjectArchive(file, makeArchivePreview);
      signal.throwIfAborted();
      const saved = await queueLayerProjectSave(() => saveLayerProject(input));
      return restoreProject(saved.id, signal);
    }, "archive");

  // biome-ignore lint/correctness/useExhaustiveDependencies: only navigation starts a handoff
  useEffect(() => {
    if (project && project !== cachedDoc?.projectId) {
      void openDocument((signal) => restoreProject(project, signal), "navigation");
    } else if (!project && from) {
      void openDocument(async (signal) => {
        const item = await getHistory(from);
        signal.throwIfAborted();
        if (!item) throw new Error(tr("갤러리에서 해당 이미지를 찾을 수 없습니다."));
        return emptyDocument(await loadSource(item.blob));
      }, "navigation");
    }
    const handoff = replacing.current;
    return () => handoff?.abort();
  }, [project, from]);

  const load = (blob: Blob, requireConfirmation = false) =>
    openDocument(async () => emptyDocument(await loadSource(blob)), "source", requireConfirmation);

  useEffect(() => {
    if (!source) return;
    setTab("layers");
    setPlaying(false);
    setCompare(false);
    setPlacing(false);
    setLightId(null);
    setCopyTitle(null);
    clock.current = 0;
  }, [source]);

  useEffect(() => {
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const stop = () => {
      if (motion.matches) setPlaying(false);
    };
    motion.addEventListener("change", stop);
    return () => motion.removeEventListener("change", stop);
  }, []);

  const realtime = doc?.env.lighting.mode === "realtime";
  useEffect(() => {
    if (
      !playing &&
      pending &&
      pending.timer === undefined &&
      cachedDoc?.source === pending.state.source
    )
      queueEdit(cachedDoc, pending.clock);
  }, [playing]);
  useEffect(() => {
    if (!running || !realtime) return;
    const timer = window.setInterval(() => {
      const state = cachedDoc;
      if (!state || state.source !== source || state.env.lighting.mode !== "realtime") return;
      const { lighting } = state.env;
      editDocument(
        {
          ...state,
          env: { ...state.env, lighting: withTime(lighting, (lighting.timeMinutes + 1) % 1440) },
        },
        clock,
        true,
      );
    }, 1000);
    return () => window.clearInterval(timer);
  }, [running, realtime, source]);

  const patch = (changes: Partial<DocumentState>) => {
    if (doc && doc.source === cachedDoc?.source) editDocument({ ...cachedDoc, ...changes }, clock);
  };
  const changeEnv = (env: SceneEnvironment) => {
    if (env.lights.length > MAX_ENV_LIGHTS || env.weather.length > MAX_ENV_WEATHER) {
      toast.error(tr("환경 효과 개수가 허용 한도를 초과했습니다."));
      return;
    }
    setCompare(false);
    if (result) setHiddenResult(result.url);
    if (env.lights.length === MAX_ENV_LIGHTS) setPlacing(false);
    patch({ env });
  };
  const positionLight = (id: string | null, x: number, y: number) => {
    if (!doc || busy) return;
    const { lights } = doc.env;
    if (!id && lights.length >= MAX_ENV_LIGHTS) {
      setPlacing(false);
      toast.error(tr("환경 효과 개수가 허용 한도를 초과했습니다."));
      return;
    }
    const light = id ? lights.find((l) => l.id === id) : newLight(kind, lights.length + 1, x, y);
    if (!light) return;
    setLightId(light.id);
    if (id && light.x === x && light.y === y) return;
    const moved: SceneLight[] = id
      ? lights.map((l) => (l === light ? { ...light, x, y } : l))
      : [...lights, light];
    changeEnv({ ...doc.env, lights: moved, presetId: undefined });
  };
  const updateLayer = (id: string, changes: Partial<Layer>) => {
    if (!cachedDoc || cachedDoc.source !== source) return;
    const layer = cachedDoc.layers.find((item) => item.id === id);
    if (
      !layer ||
      Object.entries(changes).every(([key, value]) => layer[key as keyof Layer] === value)
    )
      return;
    editDocument(
      {
        ...cachedDoc,
        layers: cachedDoc.layers.map((l) => (l.id === id ? { ...l, ...changes } : l)),
      },
      clock,
    );
  };

  const restoreBackdrop = async (
    state: DocumentState,
    signal: AbortSignal,
    checkConnection: () => void,
  ) => {
    const { source: src, split } = state;
    if (!split) return;
    const { width: w, height: h } = src;
    const hit = partsMask(
      split,
      restoreLandscape ? ["people", "vehicles", "landscape"] : ["people", "vehicles"],
    );
    if (!countSet(hit)) {
      toast.info(tr("지울 영역이 없어 배경 복원을 건너뛰었습니다."));
      return;
    }
    const mask = makeCanvas(w, h);
    const ctx = ctx2d(mask);
    const img = ctx.createImageData(w, h);
    paintBinary(
      dilateBinary(hit, w, h, marginPixels("tight", w, h)),
      img.data,
      [255, 0, 0, 255],
      [0, 0, 0, 0],
    );
    ctx.putImageData(img, 0, 0);
    const [image, guide, binary] = await Promise.all([
      encodeSource(src),
      buildGuide(src.canvas, mask),
      buildBinaryMask(mask),
    ]);
    checkConnection();
    const res = await edit(
      { mode: "inpaint", provider, prompt: RESTORE_PROMPT, quality: "standard", count: 1 },
      { image, guide, mask: binary },
      signal,
    );
    const items = await results.ingest(
      res,
      RESTORE_PROMPT,
      (raw) =>
        compositeOverSource(src.canvas, mask, raw, () =>
          toast.info(tr("복원 이미지를 원본 비율에 맞췄습니다.")),
        ),
      undefined,
      signal,
    );
    if (!items[0]) throw new Error(tr("배경 복원 결과를 받지 못했습니다."));
    const rgba = await pixelsFor(items[0].blob, src, signal);
    signal.throwIfAborted();
    const restored = makeLayer(
      src,
      { ...RESTORED, name: tr(RESTORED.name), role: "background", model: res.model, provider },
      rgba,
    );
    await saveTaskResult(
      {
        ...state,
        solo: null,
        layers: [restored, ...state.layers.filter((l) => l.id !== RESTORED.id)],
      },
      clock.current,
    );
  };

  const run = (action: "plan" | "split" | "restore" | "extra", propName?: string) => {
    if (!doc || busy) return;
    const src = doc.source;
    const checkConnection = guardLayerConnection(provider);
    void task.run(async (taskSignal, { setDetail }) => {
      const signal = bindSource(taskSignal);
      if (action === "restore") {
        setDetail(tr("배경 복원 중"));
        await restoreBackdrop(doc, signal, checkConnection);
        return;
      }
      if (action === "split" && mode === "quick") {
        setDetail(tr("윤곽 분석 중"));
        const image = await encodeSource(src);
        signal.throwIfAborted();
        checkConnection();
        const res = await segment(
          { provider, query: tr("건축 이미지 레이어 분해"), groups: LAYER_IDS, maxRegions: 24 },
          image,
          signal,
        );
        signal.throwIfAborted();
        if (!res.regions.length) throw new Error(tr("레이어를 찾지 못했습니다. 다시 시도하세요."));
        const split = assignLayers(res.regions, src.width, src.height);
        const pixels = ctx2d(src.canvas).getImageData(0, 0, src.width, src.height).data;
        const parts = PARTS.flatMap((part, i) =>
          split.pixels[i]
            ? [
                makeLayer(
                  src,
                  { ...part, name: tr(part.name), role: "polygon", provider, model: res.model },
                  extractPart(split, pixels, i),
                ),
              ]
            : [],
        );
        const next = {
          ...emptyDocument(src),
          projectId: doc.projectId,
          projectTitle: doc.projectTitle,
          env: doc.env,
          plan,
          split,
          layers: parts,
        };
        await saveTaskResult(next, clock.current);
        if (restore) {
          signal.throwIfAborted();
          setDetail(tr("배경 복원 중"));
          await restoreBackdrop(
            cachedDoc?.source === src ? cachedDoc : next,
            signal,
            checkConnection,
          );
        }
        return;
      }
      const image = await encodeSource(src, "image/png");
      checkConnection();
      if (action === "extra" && propName) {
        setDetail(tr("개별 프랍 분리 중"));
        const result = await extractPropLayer({ provider, propName }, image, signal);
        const warnings = [...doc.warnings];
        const extra = await decodeLayer(result, src, provider, signal, warnings);
        signal.throwIfAborted();
        await saveTaskResult(
          { ...doc, warnings, layers: [...layers, extra], selected: extra.id, solo: null },
          clock.current,
        );
        return;
      }
      let items = plan;
      if (action === "plan" || !items.length) {
        setDetail(tr("프랍 분석 중"));
        items = (await planLayers({ provider }, image, signal)).layers;
        signal.throwIfAborted();
        editDocument({ ...(cachedDoc?.source === src ? cachedDoc : doc), plan: items }, clock);
        if (action === "plan") return;
      }
      checkConnection();
      const result = await decomposeLayers(
        { provider, layers: items },
        image,
        ({ stage, done, total }) => setDetail(`${stage} (${done}/${total})`),
        signal,
        {
          onConfirmIndividual: (needed) =>
            confirm({
              title: tr("레이어 분해"),
              message: tr(
                "단일 이미지가 반환되어 개별 분리에 {0}회 추가 요청이 필요합니다. 계속할까요?",
                needed,
              ),
            }),
        },
      ).catch((error: unknown) => {
        if (error instanceof DecomposePartialError) return error;
        throw error;
      });
      const partial = result instanceof DecomposePartialError;
      const images = partial ? result.partialLayers : result.layers;
      const decoded: Layer[] = [];
      const warnings = [...result.partialWarnings];
      for (const item of images) {
        signal.throwIfAborted();
        setDetail(tr("투명도 처리 중 ({0}/{1})", decoded.length, images.length));
        try {
          decoded.push(await decodeLayer(item, src, provider, signal, warnings));
        } catch (err) {
          signal.throwIfAborted();
          if (
            (err && typeof err === "object" && "name" in err && err.name === "AbortError") ||
            (!partial && item.role === "background")
          )
            throw err;
          warnings.push(
            `${item.name} · ${err instanceof Error ? err.message : tr("이미지 처리 실패")}`,
          );
        }
      }
      signal.throwIfAborted();
      if (!partial && decoded.length === 1 && layers.length) {
        if (cachedDoc?.source === src) publish({ ...cachedDoc, plan: items, warnings });
        throw new Error(tr("프랍을 분리하지 못해 기존 레이어를 유지했습니다."));
      }
      if (partial) {
        if (!decoded.length) {
          if (cachedDoc?.source === src) publish({ ...cachedDoc, warnings });
          throw result;
        }
        const note = tr(
          "일부 레이어({0}개)를 보존했습니다. 오류를 확인한 뒤 이어서 작업할 수 있습니다.",
          decoded.length,
        );
        warnings.push(note, result.message);
        if (!decoded.some((layer) => layer.role === "background")) {
          const pixels = ctx2d(src.canvas).getImageData(0, 0, src.width, src.height).data;
          decoded.unshift(
            makeLayer(
              src,
              {
                id: items[0].id,
                name: tr("원본 이미지"),
                role: "background",
                provider,
                model: "original",
              },
              pixels,
            ),
          );
        }
        toast.info(note);
      }
      const next: DocumentState = {
        ...emptyDocument(src),
        projectId: doc.projectId,
        projectTitle: doc.projectTitle,
        env: doc.env,
        plan: items,
        layers: decoded,
        warnings,
        selected: decoded.at(-1)?.id ?? null,
      };
      if (partial && (layers.length || doc.projectId || lastCommit.has(src))) {
        // A fresh source identity isolates all queued writes, checkpoints and
        // retries from the original, while sharing the same canvas and URL.
        next.source = { ...src };
        const original = sourceBlobs.get(src);
        if (original) sourceBlobs.set(next.source, original);
        next.projectId = null;
        next.projectTitle = tr("{0} 사본", projectName(doc));
        next.saveStatus = "pending";
        publish(next);
        if (
          location.pathname === "/layers" &&
          new URLSearchParams(location.search).get("project") === doc.projectId
        )
          window.history.replaceState(null, "", "/layers");
      }
      await saveTaskResult(next, clock.current);
      if (partial) throw result;
    });
  };

  const transform = (instruction: string) => {
    if (!doc || !selected || busy) return;
    const check = guardLayerConnection(provider);
    void task.run(async (taskSignal, { setDetail }) => {
      const signal = bindSource(taskSignal);
      setDetail(tr("선택 레이어 변환 중"));
      const { id, name, role, rgba, thumbUrl, coverage, model, usedMatting } = selected;
      const layerImage = await canvasToBlob(rgbaCanvas(rgba, selected.width, selected.height));
      check();
      const out = await transformSingleLayer(
        { provider, layerName: name, role, instruction },
        { layerImage },
        signal,
      );
      const warnings = [...doc.warnings];
      const replacement = await decodeLayer(
        { id, name, role, ...out },
        doc.source,
        provider,
        signal,
        warnings,
      );
      signal.throwIfAborted();
      const next = layers.map((l) =>
        l !== selected
          ? l
          : {
              ...replacement,
              opacity: l.opacity,
              visible: l.visible,
              offsetX: l.offsetX,
              offsetY: l.offsetY,
            },
      );
      await saveTaskResult(
        {
          ...doc,
          layers: next,
          warnings,
          undoLayer: {
            id,
            rgba,
            thumbUrl,
            coverage,
            model,
            usedMatting,
            provider: selected.provider,
          },
        },
        clock.current,
      );
    });
  };
  const undo = () => {
    const backup = doc?.undoLayer;
    if (!backup || busy) return;
    patch({
      undoLayer: undefined,
      layers: layers.map((l) => (l.id === backup.id ? { ...l, ...backup } : l)),
    });
  };
  const relight = (settings: RelightSettings) => {
    if (!doc || busy) return;
    const check = guardLayerConnection(provider);
    const time = clock.current;
    setPlaying(false);
    setCompare(false);
    setPlacing(false);
    void task.run(async (taskSignal, { setDetail }) => {
      const signal = bindSource(taskSignal);
      setDetail(tr("AI 실사 리라이팅 중"));
      const originalComposite = await scenePng(doc, time, true);
      signal.throwIfAborted();
      const gradedPreview = await scenePng(doc, time);
      check();
      const out = await relightScene(
        { provider, env: doc.env, ...settings },
        { originalComposite, gradedPreview },
        signal,
      );
      const image = out.images[0];
      if (!image) throw new Error(tr("AI 실사 이미지를 받지 못했습니다."));
      const blob = base64ToBlob(image.data, image.mimeType);
      await blobSize(blob);
      signal.throwIfAborted();
      publish({
        ...(cachedDoc?.source === doc.source ? cachedDoc : doc),
        relightResult: {
          url: URL.createObjectURL(blob),
          before: URL.createObjectURL(gradedPreview),
          blob,
          model: out.model,
          provider: out.provider,
          historyId: null,
          fileSaved: false,
        },
      });
    });
  };
  const exportFile = async (
    kind:
      | "psd"
      | "png"
      | "gallery"
      | "composite"
      | "project"
      | "archive"
      | "relight"
      | "relightFile",
    copy?: string,
  ) => {
    if (!doc || busy) return;
    const { width, height } = doc.source;
    setSaving(true);
    try {
      await new Promise(requestAnimationFrame);
      if (kind === "project") {
        if (await saveProject(doc, clock.current, "manual", copy)) setCopyTitle(null);
      } else if (kind === "archive") {
        const input = await projectInput(doc, clock.current);
        const now = Date.now();
        const blob = await serializeLayerProjectArchive({
          ...input,
          id: doc.projectId ?? crypto.randomUUID(),
          thumbnail: null,
          createdAt: lastCommit.get(doc.source)?.createdAt ?? now,
          updatedAt: now,
        });
        downloadBlob(blob, suggestedArchiveName(input.title));
      } else if (kind === "composite") {
        await save(await scenePng(doc, clock.current), "archimaker-합성.png");
      } else if (kind === "relight" && result && !result.historyId) {
        const [entry] = await addHistory([
          {
            tool: "layers",
            prompt: tr("AI 실사 리라이팅 · {0}", doc.projectTitle),
            model: result.model,
            provider: result.provider,
            blob: result.blob,
            ...(await blobSize(result.blob)),
          },
        ]);
        if (cachedDoc?.relightResult?.url === result.url)
          publish({
            ...cachedDoc,
            relightResult: { ...cachedDoc.relightResult, historyId: entry.id },
          });
        toast.success(tr("AI 실사 결과를 갤러리에 보관했습니다."));
      } else if (kind === "relightFile" && result) {
        const saved = await save(
          result.blob,
          `archimaker-리라이팅.${extensionFor(result.blob.type)}`,
        );
        if (saved && cachedDoc?.relightResult?.url === result.url)
          publish({ ...cachedDoc, relightResult: { ...cachedDoc.relightResult, fileSaved: true } });
      } else if (kind === "psd") {
        const stack = shownLayers(doc);
        const chunks = encodePsd({
          width,
          height,
          layers: stack.map((l) => ({
            name: l.name,
            rgba: l.rgba,
            hidden: !l.visible,
            opacity: l.opacity * 255,
            offsetX: l.offsetX,
            offsetY: l.offsetY,
          })),
          merged: scenePixels(doc, clock.current),
        });
        await save(
          new Blob(chunks, { type: "image/vnd.adobe.photoshop" }),
          "archimaker-레이어.psd",
        );
      } else if ((kind === "png" || kind === "gallery") && selected) {
        const rgba =
          selected.opacity === 1
            ? shiftLayerRgba(selected)
            : composeRgbaLayers([{ ...selected, visible: true }], width, height);
        const blob = await canvasToBlob(rgbaCanvas(rgba, width, height));
        if (kind === "png")
          await save(blob, `archimaker-레이어-${selected.name.replace(/[<>:"/\\|?*]/g, "_")}.png`);
        else {
          await addHistory([
            {
              tool: "inpaint",
              prompt: tr("레이어 분해 · {0}", selected.name),
              model: selected.model,
              provider: selected.provider,
              blob,
              width,
              height,
            },
          ]);
          toast.success(tr("선택 레이어를 갤러리에 보관했습니다."));
        }
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tr("레이어를 저장하지 못했습니다."));
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!doc || !selected) return;
    if (
      !(await confirm({
        title: tr("레이어를 삭제할까요?"),
        message: selected.name,
        confirmLabel: tr("삭제"),
        tone: "danger",
      }))
    )
      return;
    const remaining = layers.filter((l) => l !== selected);
    patch({
      layers: remaining,
      selected: remaining.at(-1)?.id ?? null,
      solo: null,
      undoLayer: doc.undoLayer?.id === selected.id ? undefined : doc.undoLayer,
    });
  };
  const invalidPlan = mode === "ai" && (plan.length === 1 || plan.some((l) => !l.name.trim()));
  const needsImage = mode === "ai" || restore;
  const canBatch =
    provider === "gemini" && current.activeMode === "api_key" && isNanoBanana3(current.imageModel);
  const maxRequests =
    mode === "quick" ? (restore ? 2 : 1) : plan.length ? plan.length + Number(canBatch) : 8;
  const hint = !source
    ? tr("나눌 이미지를 올리세요")
    : invalidPlan
      ? tr("배경과 프랍의 이름을 입력하세요")
      : undefined;
  const rows = doc ? shownLayers(doc).slice().reverse() : [];
  const warnings = Array.from(new Set(doc?.warnings));
  const full = layers.length >= MAX_LAYERS;
  const hasLayers = !!layers.length;
  const hasRestored = layers.some((l) => l.id === RESTORED.id);
  const changeOrder = (delta: number) =>
    patch({ layers: reorderLayer(layers, selectedIndex, selectedIndex + delta) });
  const saveError =
    doc?.saveStatus === "failed" ? (
      <button
        type="button"
        className="btn-ghost btn-xs lyr-save-error"
        disabled={busy}
        onClick={() =>
          conflicts.has(doc.source)
            ? setCopyTitle(tr("{0} 사본", projectName(doc)))
            : void exportFile("project")
        }
      >
        {conflicts.has(doc.source) ? tr("사본 저장") : tr("저장 실패 · 다시 저장")}
      </button>
    ) : null;
  const openFileButton = (
    <button
      type="button"
      className="btn-secondary btn-sm"
      disabled={busy}
      onClick={() => archiveInput.current?.click()}
    >
      <Icons.Folder size={14} />{" "}
      {hasLayers ? tr("작업 파일 불러오기") : tr("분해 작업 파일 (.archilayer) 불러오기")}
    </button>
  );
  const projectActions = (header: boolean) => (
    <>
      {header && saveError}
      <button
        type="button"
        className="btn-secondary btn-sm"
        data-save-state={doc?.saveStatus}
        disabled={busy}
        onClick={() => void exportFile("project")}
      >
        <Icons.Save size={14} />
        {header ? tr("프로젝트 저장") : tr("갤러리 프로젝트 저장")}
      </button>
      <button
        type="button"
        className={header ? "btn-icon btn-sm" : "btn-secondary btn-sm"}
        disabled={busy}
        aria-label={header ? tr("다른 이름으로 저장") : undefined}
        data-tip={header ? tr("사본 저장") : undefined}
        onClick={() => setCopyTitle(tr("{0} 사본", doc ? projectName(doc) : tr("레이어 프로젝트")))}
      >
        <Icons.Copy size={14} />
        {!header && tr("다른 이름으로 사본 저장")}
      </button>
      <button
        type="button"
        className={header ? "btn-icon btn-sm" : "btn-secondary btn-sm"}
        disabled={busy}
        aria-label={header ? tr("작업 파일 저장 (.archilayer)") : undefined}
        data-tip={header ? tr("작업 파일 저장 (.archilayer)") : undefined}
        onClick={() => void exportFile("archive")}
      >
        <Icons.Stack size={15} />
        {!header && tr("작업 파일 저장 (.archilayer)")}
      </button>
      {!header && openFileButton}
    </>
  );
  return (
    <Workspace>
      <Inspector
        title={tr("레이어 분해")}
        icon="Stack"
        eyebrow="LAYERS · PSD"
        help={tr(
          "사진 속 건물과 소품을 투명 레이어로 분리해 편집하고, 한글 이름과 위치를 담은 PSD로 저장합니다.",
        )}
        footer={
          (!hasLayers || tab === "layers") && (
            <RunFooter
              label={hasLayers ? tr("레이어 다시 나누기") : tr("레이어 나누기")}
              icon="Stack"
              capability={needsImage ? "image" : "vision"}
              requestCount={1}
              maxRequestCount={maxRequests}
              busy={task.busy}
              disabled={
                !doc ||
                busy ||
                invalidPlan ||
                (!current.visionReady && (mode === "quick" || !plan.length))
              }
              hint={hint}
              onRun={async () => {
                if (
                  hasLayers &&
                  !(await confirm({
                    title: tr("레이어를 다시 나눌까요?"),
                    message: tr("새 결과가 나오면 현재 레이어와 편집 내용이 교체됩니다."),
                    confirmLabel: tr("다시 나누기"),
                  }))
                )
                  return;
                if (doc?.source === cachedDoc?.source) run("split");
              }}
            />
          )
        }
      >
        {hasLayers && (
          <div className="lyr-tabs">
            <Segmented
              block
              label={tr("작업 탭")}
              options={TABS}
              value={tab}
              onChange={(next) => {
                setTab(next);
                setPlacing(false);
                if (result) setHiddenResult(result.url);
              }}
            />
          </div>
        )}
        {doc && hasLayers && editingEnv && (
          <SceneEnvPanel
            env={doc.env}
            onChange={changeEnv}
            disabled={busy}
            ready={current.imageReady}
            kind={kind}
            setKind={setKind}
            placing={placing}
            setPlacing={(v) => {
              setPlacing(v);
              setCompare(false);
              if (result) setHiddenResult(result.url);
            }}
            selected={activeLight?.id ?? null}
            setSelected={setLightId}
            onRelight={relight}
          />
        )}
        {(!hasLayers || tab === "layers") && (
          <>
            {source && (
              <PanelSection label={tr("원본 이미지")}>
                <SourcePicker
                  source={source}
                  loading={opening}
                  disabled={busy}
                  onFile={(f) => void load(f)}
                />
              </PanelSection>
            )}
            <PanelSection label={tr("분해 방식")}>
              <Segmented<Mode>
                block
                options={MODES}
                value={mode}
                onChange={setChoice}
                disabled={busy}
                label={tr("분해 방식")}
              />
              {!hasLayers && (
                <p className="hint">
                  {mode === "ai"
                    ? tr(
                        "가려진 배경을 복원하고 프랍을 투명 레이어로 분리합니다. 레이어마다 이미지 생성이 필요할 수 있습니다.",
                      )
                    : tr("윤곽을 따라 원본 픽셀을 나눕니다. 모든 레이어를 켜면 원본과 같습니다.")}
                </p>
              )}
            </PanelSection>
            {mode === "ai" && (
              <PanelSection
                key={hasLayers ? "edit" : "plan"}
                label={tr("프랍 목록")}
                collapsible={hasLayers}
                defaultOpen={!hasLayers}
                summary={plan.length ? tr("{0}개", plan.length) : tr("자동 탐색")}
              >
                {!plan.length && (
                  <p className="hint">{tr("목록을 비워 두면 나누기 전에 자동으로 탐색합니다.")}</p>
                )}
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={!doc || busy || !current.visionReady}
                  onClick={() => run("plan")}
                >
                  <Icons.Sparkles size={14} />
                  {tr("프랍 자동 탐색")}
                </button>
                {plan.map((item, i) => (
                  <div key={item.id} className="lyr-input">
                    <span className="lyr-note">{i === 0 ? tr("배경") : tr("프랍 {0}", i)}</span>
                    <input
                      className="input input-sm"
                      aria-label={i === 0 ? tr("배경 이름") : tr("프랍 {0} 이름", i)}
                      disabled={busy}
                      value={item.name}
                      maxLength={80}
                      onChange={(e) =>
                        patch({
                          plan: plan.map((l) =>
                            l === item
                              ? { ...l, name: e.target.value, description: e.target.value }
                              : l,
                          ),
                        })
                      }
                    />
                    {i > 0 && (
                      <button
                        type="button"
                        className="btn-icon btn-xs"
                        aria-label={tr("{0} 목록에서 삭제", item.name)}
                        disabled={busy}
                        onClick={() => patch({ plan: plan.filter((l) => l !== item) })}
                      >
                        <Icons.X size={14} />
                      </button>
                    )}
                  </div>
                ))}
                <PropInput
                  disabled={!doc || busy || plan.length >= MAX_LAYERS}
                  onAdd={(name) => {
                    const base: LayerPlanItem = {
                      id: "bg",
                      role: "background",
                      name: tr("배경"),
                      description: "All original scenery except the specified subjects",
                    };
                    patch({
                      plan: [
                        ...(plan.length ? plan : [base]),
                        { id: crypto.randomUUID(), name, role: "prop", description: name },
                      ],
                    });
                  }}
                />
              </PanelSection>
            )}
            {doc && hasLayers && (
              <>
                <PanelSection
                  label={tr("레이어 · {0}", layers.length)}
                  aside={
                    <>
                      {warnings.length > 0 && (
                        <button
                          type="button"
                          className="lyr-warning-button"
                          aria-haspopup="dialog"
                          aria-label={tr("레이어 경고 {0}건", warnings.length)}
                          data-tip={tr("레이어 경고 {0}건", warnings.length)}
                          onClick={() => warningDialog.current?.showModal()}
                        >
                          <Icons.Warning size={16} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-ghost btn-xs"
                        disabled={busy || (!doc.solo && layers.every((l) => l.visible))}
                        onClick={() =>
                          patch({
                            solo: null,
                            layers: layers.map((l) => ({ ...l, visible: true })),
                          })
                        }
                      >
                        {tr("모두 보기")}
                      </button>
                    </>
                  }
                >
                  {warnings.length > 0 && (
                    <dialog
                      ref={warningDialog}
                      className="dialog lyr-warnings"
                      aria-labelledby="layer-warning-title"
                    >
                      <h2 id="layer-warning-title" className="dialog-title">
                        {tr("레이어 경고 {0}건", warnings.length)}
                      </h2>
                      <ul className="dialog-message">
                        {warnings.map((w) => (
                          <li key={w}>{w}</li>
                        ))}
                      </ul>
                      <div className="dialog-actions">
                        <button
                          type="button"
                          className="btn-primary btn-sm"
                          onClick={() => {
                            warningDialog.current?.close();
                            if (cachedDoc?.warnings === doc.warnings)
                              publish({ ...cachedDoc, warnings: [] });
                          }}
                        >
                          {tr("확인")}
                        </button>
                      </div>
                    </dialog>
                  )}
                  <LayerList
                    rows={rows.map((l) => ({
                      key: l.id,
                      name: l.name,
                      coverage: coverageLabel(l.coverage, 1),
                      visible: l.visible,
                      opacity: l.opacity,
                      note:
                        l.role === "background"
                          ? tr("배경")
                          : l.role === "polygon"
                            ? tr("윤곽")
                            : l.usedMatting
                              ? tr("매팅")
                              : tr("프랍"),
                      thumbUrl: l.thumbUrl,
                    }))}
                    disabled={busy}
                    selected={doc.selected}
                    solo={doc.solo}
                    onSelect={(selected) => patch({ selected })}
                    onSolo={(key) => patch({ solo: doc.solo === key ? null : key, selected: key })}
                    onToggle={(key) =>
                      patch({
                        solo: null,
                        layers: doc.layers.map((l) =>
                          l.id === key ? { ...l, visible: !l.visible } : l,
                        ),
                      })
                    }
                  />
                  {selected && (
                    <>
                      <div className="lyr-input">
                        <input
                          className="input"
                          aria-label={tr("선택 레이어 이름")}
                          maxLength={80}
                          value={selected.name}
                          disabled={busy}
                          onChange={(e) => updateLayer(selected.id, { name: e.target.value })}
                          onBlur={() =>
                            updateLayer(selected.id, { name: selected.name.trim() || tr("레이어") })
                          }
                        />
                        <button
                          type="button"
                          className="btn-icon btn-sm"
                          disabled={busy || selectedIndex === layers.length - 1}
                          aria-label={tr("레이어 위로")}
                          data-tip={tr("위로")}
                          onClick={() => changeOrder(1)}
                        >
                          <Icons.ChevronUp size={16} />
                        </button>
                        <button
                          type="button"
                          className="btn-icon btn-sm"
                          disabled={busy || selectedIndex === 0}
                          aria-label={tr("레이어 아래로")}
                          data-tip={tr("아래로")}
                          onClick={() => changeOrder(-1)}
                        >
                          <Icons.ChevronDown size={16} />
                        </button>
                        <button
                          type="button"
                          className="btn-icon btn-sm"
                          disabled={busy}
                          aria-label={tr("레이어 삭제")}
                          data-tip={tr("삭제")}
                          onClick={() => void remove()}
                        >
                          <Icons.Trash size={15} />
                        </button>
                      </div>
                      <RangeField
                        label={tr("불투명도")}
                        min={0}
                        max={100}
                        value={Math.round(selected.opacity * 100)}
                        onChange={(v) => updateLayer(selected.id, { opacity: v / 100 })}
                        format={(v) => `${v}%`}
                        disabled={busy}
                      />
                      {selected.role === "prop" && (
                        <div className="lyr-position">
                          <span>
                            {selected.offsetX || selected.offsetY
                              ? `X ${selected.offsetX} · Y ${selected.offsetY} px`
                              : tr("캔버스에서 끌어 이동")}
                          </span>
                          <button
                            type="button"
                            className="btn-ghost btn-xs"
                            disabled={busy || (!selected.offsetX && !selected.offsetY)}
                            onClick={() => updateLayer(selected.id, { offsetX: 0, offsetY: 0 })}
                          >
                            <Icons.Undo size={13} />
                            {tr("위치 초기화")}
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </PanelSection>
                {selected && (
                  <LayerTransformBox
                    key={selected.id}
                    role={selected.role}
                    busy={busy}
                    ready={current.imageReady}
                    canUndo={doc.undoLayer?.id === selected.id}
                    onUndo={undo}
                    onRun={transform}
                  />
                )}
                <PanelSection
                  label={tr("개별 프랍 추가 분리")}
                  hint={tr(
                    "원본에서 해당 프랍만 추출해 맨 위에 추가합니다. 이미지 생성을 한 번 사용합니다.",
                  )}
                >
                  <PropInput
                    extract
                    disabled={busy || full || !current.imageReady}
                    onAdd={(name) => run("extra", name)}
                  />
                  {full && (
                    <span className="hint">
                      {tr("최대")} {MAX_LAYERS}
                      {tr("개까지 편집할 수 있습니다.")}
                    </span>
                  )}
                </PanelSection>
              </>
            )}
            {mode === "quick" && (
              <PanelSection
                label={tr("배경 복원")}
                optional
                hint={tr("사람과 차량 뒤의 배경을 복원합니다. 이미지 생성을 한 번 사용합니다.")}
              >
                <Switch
                  checked={restore}
                  onChange={setRestore}
                  label={tr("나눌 때 배경도 복원")}
                  disabled={busy || !current.imageReady}
                />
                <Switch
                  checked={restoreLandscape}
                  onChange={setRestoreLandscape}
                  label={tr("조경도 지우기")}
                  disabled={busy || (!restore && !doc?.split)}
                />
                {doc?.split && (
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={busy || !current.imageReady || (full && !hasRestored)}
                    onClick={() => run("restore")}
                  >
                    <Icons.Brush size={14} />
                    {hasRestored ? tr("배경 다시 복원") : tr("지금 배경 복원")}
                  </button>
                )}
              </PanelSection>
            )}
          </>
        )}
        {doc && hasLayers && !editingEnv && (
          <>
            <PanelSection
              label={tr("분해 작업 전체 저장")}
              hint={tr("원본·모든 레이어·날씨/조명 설정을 통째로 저장해 언제든 이어서 편집합니다.")}
            >
              {saveError}
              <input
                className="input input-sm"
                aria-label={tr("프로젝트 이름")}
                placeholder={tr("레이어 프로젝트")}
                value={doc.projectTitle}
                disabled={busy}
                maxLength={100}
                onChange={(e) => patch({ projectTitle: e.target.value })}
              />
              <div className="lyr-actions">{projectActions(false)}</div>
            </PanelSection>
            <PanelSection
              label={tr("이미지 · 포토샵 내보내기")}
              hint={tr(
                "PSD에는 개별 레이어와 환경을 적용한 병합 미리보기를 담습니다. 환경 효과를 그대로 유지하려면 합성 PNG를 저장하세요.",
              )}
            >
              <div className="lyr-actions">
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={busy}
                  onClick={() => void exportFile("psd")}
                >
                  <Icons.Download size={14} />
                  {tr("PSD로 저장")}
                </button>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={busy}
                  onClick={() => void exportFile("composite")}
                >
                  <Icons.Photo size={14} />
                  {tr("합성 이미지 PNG 저장")}
                </button>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={busy || !selected}
                  onClick={() => void exportFile("png")}
                >
                  <Icons.Photo size={14} />
                  {tr("선택 레이어 PNG")}
                </button>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={busy || !selected}
                  onClick={() => void exportFile("gallery")}
                >
                  <Icons.Plus size={14} />
                  {tr("선택 레이어만 갤러리에 보관")}
                </button>
              </div>
            </PanelSection>
          </>
        )}
      </Inspector>
      <input
        ref={archiveInput}
        type="file"
        accept=".archilayer,.json,application/json"
        hidden
        aria-label={tr("분해 작업 파일")}
        disabled={busy}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void importArchive(file);
        }}
      />
      <div
        className="lyr-drop-target"
        onDragEnterCapture={(e) => {
          if (
            Array.from(e.dataTransfer.items).some(
              (i) => i.kind === "file" && !i.type.startsWith("image/"),
            )
          )
            e.stopPropagation();
        }}
        onDragOverCapture={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          if (
            Array.from(e.dataTransfer.items).some(
              (i) => i.kind === "file" && !i.type.startsWith("image/"),
            )
          )
            e.stopPropagation();
        }}
        onDropCapture={(e) => {
          const file = Array.from(e.dataTransfer.files).find(
            (f) => /\.(archilayer|json)$/i.test(f.name) || f.type === "application/json",
          );
          if (!file) return;
          e.preventDefault();
          e.stopPropagation();
          void importArchive(file);
        }}
      >
        <Canvas
          label={tr("레이어 미리보기")}
          onFileDrop={
            source
              ? (f) =>
                  busy
                    ? toast.info(tr("작업이 끝난 뒤에 원본을 교체할 수 있습니다."))
                    : void load(f)
              : undefined
          }
        >
          {opening && !source ? (
            <div role="status">{tr("프로젝트를 여는 중…")}</div>
          ) : source ? (
            <Frame
              fill
              className="lyr-frame"
              icon="Stack"
              title={
                showingResult ? (
                  tr("AI 실사 리라이팅")
                ) : hasLayers ? (
                  <span className="lyr-title">{doc?.projectTitle || tr("보이는 레이어")}</span>
                ) : (
                  tr("원본")
                )
              }
              busy={task.busy}
              meta={
                task.busy ? (
                  <span className="lyr-phase" role="status">
                    {task.detail}… <Elapsed since={task.startedAt} />
                  </span>
                ) : (
                  [
                    `${source.width}×${source.height}`,
                    hasLayers &&
                      tr("{0}/{1}개", rows.filter((l) => l.visible).length, layers.length),
                    selected?.model,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                )
              }
              actions={
                task.busy ? (
                  <button type="button" className="btn-secondary btn-sm" onClick={task.cancel}>
                    {tr("취소")}
                  </button>
                ) : !hasLayers ? (
                  doc?.projectId && saveError
                ) : (
                  <>
                    {result && (
                      <button
                        type="button"
                        className="btn-ghost btn-sm"
                        disabled={busy}
                        onClick={() => setHiddenResult(showingResult ? result.url : null)}
                      >
                        {showingResult ? tr("편집으로") : tr("AI 결과")}
                      </button>
                    )}
                    {projectActions(true)}
                    <button
                      type="button"
                      className="btn-icon btn-sm"
                      disabled={busy}
                      aria-label={tr("PSD 저장")}
                      data-tip={tr("PSD 저장")}
                      onClick={() => void exportFile("psd")}
                    >
                      <Icons.Download size={14} />
                    </button>
                  </>
                )
              }
            >
              {copyTitle !== null && (
                <form
                  className="lyr-input lyr-copy"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (copyTitle.trim()) void exportFile("project", copyTitle);
                  }}
                >
                  <input
                    className="input input-sm"
                    aria-label={tr("새 프로젝트 이름")}
                    maxLength={100}
                    disabled={busy}
                    value={copyTitle}
                    onChange={(e) => setCopyTitle(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="btn-secondary btn-sm"
                    disabled={busy || !copyTitle.trim()}
                  >
                    {tr("사본 저장")}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={busy}
                    onClick={() => setCopyTitle(null)}
                  >
                    {tr("취소")}
                  </button>
                </form>
              )}
              {result && showingResult ? (
                <div className="lyr-result">
                  <CompareSlider
                    before={result.before}
                    after={result.url}
                    beforeLabel={tr("환경 미리보기")}
                    afterLabel={tr("AI 실사")}
                  />
                  <div className="lyr-actions">
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      disabled={busy || !!result.historyId}
                      onClick={() => void exportFile("relight")}
                    >
                      {result.historyId ? tr("갤러리 보관됨") : tr("갤러리에 보관")}
                    </button>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => void exportFile("relightFile")}
                    >
                      {tr("파일 저장")}
                    </button>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => void load(result.blob, true)}
                    >
                      {tr("새 레이어 원본으로 열기")}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div
                    className="well fit lyr-well"
                    style={{ "--ratio": source.width / source.height } as CSSProperties}
                  >
                    {doc && hasLayers ? (
                      <Composite
                        doc={doc}
                        playing={running}
                        compare={compare}
                        clock={clock}
                        editingEnv={editingEnv}
                        placing={placing && editingEnv && !compare}
                        activeLight={activeLight?.id ?? null}
                        onLight={positionLight}
                        selected={selected}
                        disabled={busy}
                        move={(offsetX, offsetY) =>
                          selected && updateLayer(selected.id, { offsetX, offsetY })
                        }
                      />
                    ) : (
                      // biome-ignore lint/performance/noImgElement: blob: object URLs can't go through next/image
                      <img src={source.url} alt={tr("원본")} />
                    )}
                  </div>
                  {doc && hasLayers && (
                    <SceneTimelineBar
                      lighting={doc.env.lighting}
                      disabled={busy}
                      playing={playing}
                      compare={compare}
                      onCompare={() => {
                        setCompare(!compare);
                        setPlacing(false);
                      }}
                      onTime={(time) =>
                        changeEnv({
                          ...doc.env,
                          presetId: undefined,
                          lighting: withTime(doc.env.lighting, time),
                        })
                      }
                      onPlay={() => {
                        if (!playing && matchMedia("(prefers-reduced-motion: reduce)").matches) {
                          toast.info(tr("동작 줄이기 설정이 켜져 있어 재생하지 않습니다."));
                          return;
                        }
                        if (
                          !playing &&
                          !doc.env.weather.some((w) => w.enabled && w.intensity > 0) &&
                          !realtime
                        ) {
                          editDocument(
                            {
                              ...doc,
                              env: {
                                ...doc.env,
                                presetId: undefined,
                                lighting: { ...doc.env.lighting, mode: "realtime" },
                              },
                            },
                            clock,
                            true,
                          );
                        }
                        setPlaying(!playing);
                      }}
                    />
                  )}
                </>
              )}
            </Frame>
          ) : (
            <>
              <ImageDropzone
                onFile={(f) => void load(f)}
                title={tr("레이어로 나눌 이미지를 올리세요")}
                sub={tr(".archilayer 작업 파일도 여기에 놓아 열 수 있습니다.")}
              />
              <div className="lyr-start">
                <RecentProjects />
                {openFileButton}
              </div>
            </>
          )}
        </Canvas>
      </div>
    </Workspace>
  );
}
