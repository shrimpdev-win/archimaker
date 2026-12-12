"use client";

import { useEffect, useLayoutEffect } from "react";
import { Icons } from "@/components/Icon";
import { useConfirm } from "@/components/shell/Confirm";
import { useTranslate } from "@/components/shell/language";
import { useProvider } from "@/components/shell/ProviderContext";
import { useToast } from "@/components/shell/Toast";
import {
  COUNT_OPTIONS,
  type Count,
  Field,
  InfoTip,
  PanelSection,
  RangeField,
  Segmented,
} from "@/components/ui/controls";
import { EntourageList, EntouragePalette } from "@/components/ui/EntourageList";
import { EntourageStage, HORIZON_MAX, HORIZON_MIN } from "@/components/ui/EntourageStage";
import { ImageDropzone } from "@/components/ui/ImageDropzone";
import { ResultsView } from "@/components/ui/ResultsView";
import { RunFooter } from "@/components/ui/RunFooter";
import { SourcePicker } from "@/components/ui/SourcePicker";
import { Canvas, Frame, Inspector, Workspace } from "@/components/ui/workspace";
import { useAiTask } from "@/hooks/useAiTask";
import { useResults } from "@/hooks/useResults";
import { useSource } from "@/hooks/useSource";
import { analyzeScene, edit } from "@/lib/ai";
import { closestAspectRatio } from "@/lib/camera/spec";
import type { GenerateRecipe } from "@/lib/client/history";
import { ctx2d, encodeSource, makeCanvas, type SourceImage } from "@/lib/client/image";
import { buildBinaryMask, buildGuide, compositeOverSource } from "@/lib/client/mask";
import { getToolDraft, setToolDraft, useToolState } from "@/lib/client/toolSession";
import {
  buildEntouragePrompt,
  clampFoot,
  DEFAULT_HORIZON,
  ENTOURAGE_KINDS,
  ENTOURAGE_STYLES,
  type EntourageStyleId,
  EYE_PRESETS,
  eyeToSlider,
  formatHorizon,
  formatMeters,
  kindOf,
  MAX_PLACEMENTS,
  MIN_BOX_PX,
  maskRect,
  type Placement,
  placementBox,
  placementSummary,
  sliderToEye,
} from "@/lib/entourage";
import { QUALITIES, type Quality } from "@/lib/presets";
import { DEFAULT_EYE_HEIGHT_M, type NormPoint, type SceneGeometry } from "@/lib/spatial";

type SceneInfo = Pick<SceneGeometry, "notes" | "confidence" | "heightSource"> & { model: string };
type KeptScene = {
  horizonY: number;
  eyeHeightM: number;
  ground: SceneGeometry["ground"];
  info: SceneInfo | null;
};

const STYLE_OPTIONS = ENTOURAGE_STYLES.map(({ id, label }) => ({ id, label }));

export function EntourageStudio() {
  const tr = useTranslate();
  const { provider, current } = useProvider();
  const toast = useToast();
  const confirm = useConfirm();
  const task = useAiTask({ tool: "/entourage", slot: "main", title: tr("엔투라지 배치") });
  const sceneTask = useAiTask({ tool: "/entourage", slot: "scene", title: tr("장면 원근 분석") });
  const results = useResults("inpaint", "/entourage");
  const { source, load, loading, bindSource } = useSource("/entourage");

  const [horizonY, setHorizonY] = useToolState("/entourage:horizonY", DEFAULT_HORIZON);
  const [eyeHeightM, setEyeHeightM] = useToolState("/entourage:eyeHeightM", DEFAULT_EYE_HEIGHT_M);
  const [ground, setGround] = useToolState<{ label: string; polygon: NormPoint[] }[]>(
    "/entourage:ground",
    [],
  );
  const [sceneInfo, setSceneInfo] = useToolState<SceneInfo | null>("/entourage:sceneInfo", null);
  const [kind, setKind] = useToolState<string>("/entourage:kind", ENTOURAGE_KINDS[0].id);
  const [placements, setPlacements] = useToolState<Placement[]>("/entourage:placements", []);
  const [selectedId, setSelectedId] = useToolState<string | null>("/entourage:selectedId", null);
  const [style, setStyle] = useToolState<EntourageStyleId>("/entourage:style", "realistic");
  const [quality, setQuality] = useToolState<Quality>("/entourage:quality", "standard");
  const [count, setCount] = useToolState<Count>("/entourage:count", 1);
  const { expected, setExpected } = results;

  // "Continue placing" on a result keeps the scene's perspective: it is the
  // same view with objects added. Matched by the loaded SourceImage itself,
  // so another image loaded in between (a drop, a handoff) still resets.

  const scene = { horizonY, eyeHeightM };
  const size = source ? { width: source.width, height: source.height } : null;
  const busy = loading || task.busy || sceneTask.busy;

  // A new source (upload, handoff or "continue placing") starts a clean slate.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the source changes
  useLayoutEffect(() => {
    if (getToolDraft("/entourage:source") === source?.url) return;
    setToolDraft("/entourage:source", source?.url);
    setPlacements([]);
    setSelectedId(null);
    const keep = getToolDraft<{ source: SourceImage; scene: KeptScene }>("/entourage:keep");
    setToolDraft("/entourage:keep", null);
    applyScene(
      keep && keep.source === source
        ? keep.scene
        : {
            horizonY: DEFAULT_HORIZON,
            eyeHeightM: DEFAULT_EYE_HEIGHT_M,
            ground: [],
            info: null,
          },
    );
  }, [source]);

  function applyScene(s: KeptScene) {
    setHorizonY(s.horizonY);
    setEyeHeightM(s.eyeHeightM);
    setGround(s.ground);
    setSceneInfo(s.info);
  }

  const continueFrom = (blob: Blob) => {
    const kept: KeptScene = { horizonY, eyeHeightM, ground, info: sceneInfo };
    void load(blob).then((s) => {
      // null: superseded by a later load, which keeps its own reset.
      if (!s) return;
      // The reset effect may run before or after this resolves.
      if (getToolDraft("/entourage:source") === s.url) applyScene(kept);
      else setToolDraft("/entourage:keep", { source: s, scene: kept });
    });
  };

  const remove = (id: string) => {
    setPlacements((list) => list.filter((p) => p.id !== id));
    setSelectedId((s) => (s === id ? null : s));
  };

  // Delete/Backspace removes the selected object (codes, not keys: Korean IME)
  // — only when nothing else has focus (e.g. right after clicking the canvas).
  // Any other control keeps its keys; a focused box handles them itself.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!selectedId || busy) return;
      const active = document.activeElement;
      if (active && active !== document.body) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      if (e.code === "Delete" || e.code === "Backspace") {
        e.preventDefault();
        remove(selectedId);
      } else if (e.code === "Escape") {
        setSelectedId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const place = (x: number, y: number) => {
    if (!source || busy) return;
    if (y <= horizonY) {
      toast.info(tr("눈높이 선(지평선) 아래 바닥을 클릭하세요. 그 위는 땅이 아닙니다."));
      return;
    }
    if (placements.length >= MAX_PLACEMENTS) {
      toast.info(tr("한 번에 {0}개까지 배치할 수 있습니다.", MAX_PLACEMENTS));
      return;
    }
    const foot = clampFoot(x, y, horizonY);
    if (!foot) return;
    const p: Placement = { id: crypto.randomUUID(), kind, ...foot, note: "" };
    const placed = placementBox(p, scene, { width: source.width, height: source.height });
    if (placed.tooSmall) {
      toast.info(
        tr(
          "이 자리에서는 {0}px로 너무 작아 AI가 알아보게 그리기 어렵습니다. 더 아래(가까이)에 두세요.",
          Math.round(placed.box.h),
        ),
      );
    }
    setPlacements((list) => [...list, p]);
    setSelectedId(p.id);
  };

  const move = (id: string, footX: number, footY: number) =>
    setPlacements((list) => list.map((p) => (p.id === id ? { ...p, footX, footY } : p)));

  const patch = (id: string, change: Partial<Pick<Placement, "kind" | "note">>) =>
    setPlacements((list) => list.map((p) => (p.id === id ? { ...p, ...change } : p)));

  const clearAll = async () => {
    if (placements.length > 2) {
      const ok = await confirm({
        title: tr("배치 {0}개를 모두 지울까요?", placements.length),
        message: tr("메모도 함께 지워집니다."),
        confirmLabel: tr("모두 지우기"),
        tone: "danger",
      });
      if (!ok) return;
    }
    setPlacements([]);
    setSelectedId(null);
  };

  const findScene = () => {
    if (!source || !current?.visionReady || busy) return;
    void sceneTask.run(
      async (taskSignal, { success }) => {
        const signal = bindSource(taskSignal);
        const image = await encodeSource(source, "image/jpeg");
        const res = await analyzeScene({ provider }, image, signal);
        signal.throwIfAborted();
        const s = res.scene;
        setHorizonY(
          Math.min(HORIZON_MAX, Math.max(HORIZON_MIN, Math.round(s.horizonY * 1000) / 1000)),
        );
        setEyeHeightM(sliderToEye(eyeToSlider(s.cameraHeightM)));
        setGround(s.ground);
        setSceneInfo({
          notes: s.notes,
          confidence: s.confidence,
          heightSource: s.heightSource,
          model: res.model,
        });
        success(tr("지평선과 눈높이를 찾았습니다. 배치 크기에 바로 반영됩니다."));
      },
      { detail: tr("지평선과 눈높이 분석") },
    );
  };

  const run = () => {
    if (!source || !placements.length || busy) return;
    const sz = { width: source.width, height: source.height };
    const sceneSnap = { horizonY, eyeHeightM };
    // Objects left above a moved horizon have no size; draw the rest.
    const usable = placements.filter((p) => {
      const c = placementBox(p, sceneSnap, sz).clipped;
      return c.w >= 1 && c.h >= 1;
    });
    if (!usable.length) {
      toast.info(tr("그릴 수 있는 배치가 없습니다. 눈높이 선 아래로 옮기세요."));
      return;
    }
    if (usable.length < placements.length) {
      toast.info(
        tr("눈높이 선 위에 있는 {0}개는 빼고 그립니다.", placements.length - usable.length),
      );
    }
    void task.run(
      async (taskSignal, { success }) => {
        const signal = bindSource(taskSignal);
        setExpected(count);
        // One mask for all objects; it is also the composite mask, so every
        // pixel outside the boxes stays original.
        const mask = makeCanvas(sz.width, sz.height);
        const ctx = ctx2d(mask);
        ctx.fillStyle = "rgb(255, 0, 0)";
        for (const p of usable) {
          const r = maskRect(placementBox(p, sceneSnap, sz).clipped, sz);
          ctx.fillRect(r.x, r.y, r.w, r.h);
        }
        const sourceCanvas = source.canvas;
        const prompt = buildEntouragePrompt(usable, sceneSnap, sz, style);
        const [image, guide, binaryMask] = await Promise.all([
          encodeSource(source, "image/jpeg"),
          buildGuide(sourceCanvas, mask),
          buildBinaryMask(mask),
        ]);
        signal.throwIfAborted();
        const res = await edit(
          { mode: "inpaint", provider, prompt, quality, count },
          { image, guide, mask: binaryMask },
          signal,
        );
        const recipe: GenerateRecipe = {
          v: 1,
          prompt,
          promptMode: "compose",
          aspectRatio: closestAspectRatio(sz.width, sz.height),
          quality,
        };
        signal.throwIfAborted();
        let reframed = false;
        const items = await results.ingest(
          res,
          placementSummary(usable),
          (raw) =>
            compositeOverSource(sourceCanvas, mask, raw, () => {
              reframed = true;
            }),
          recipe,
          signal,
        );
        success(tr("엔투라지를 그려 넣었습니다."), items);
        if (reframed) {
          toast.info(
            tr(
              "AI 결과의 화면 비율이 원본과 달라 원본 크기에 맞춰 합성했습니다. 경계가 어긋나 보이면 다시 실행해 보세요.",
            ),
          );
        }
      },
      {
        detail: placementSummary(usable),
        expected: count,
        aspectRatio: closestAspectRatio(source.width, source.height),
      },
    );
  };

  const smallCount = size
    ? placements.filter((p) => placementBox(p, scene, size).tooSmall).length
    : 0;
  const runHint = !source
    ? tr("배치할 이미지를 올리세요")
    : !placements.length
      ? tr("눈높이 선 아래 바닥을 클릭해 배치하세요")
      : smallCount
        ? tr("너무 작은 배치 {0}개는 알아보기 어려울 수 있습니다", smallCount)
        : undefined;
  const eyePreset = EYE_PRESETS.find((p) => Math.abs(p.meters - eyeHeightM) < 0.05);
  const visionReady = Boolean(current?.visionReady);

  return (
    <Workspace>
      <Inspector
        icon="Users"
        eyebrow="ENTOURAGE"
        title={tr("엔투라지 배치")}
        help={tr(
          "바닥을 클릭하면 그 자리의 원근에 맞는 크기로 사람·나무·차가 놓입니다. 위치를 맞춘 뒤 한 번에 AI가 그려 넣고, 상자 밖은 원본 그대로 둡니다.",
        )}
        footer={
          <RunFooter
            label={tr("엔투라지 그려 넣기")}
            icon="Users"
            busy={task.busy}
            disabled={!source || !placements.length || loading || sceneTask.busy}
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

        <PanelSection
          label={tr("장면 원근")}
          hint={tr(
            "AI 없이도 기본값(눈높이 선 가운데, 1.6 m)으로 바로 배치할 수 있습니다. 캔버스의 눈높이 선을 끌어 건물의 수평선이 모이는 높이에 맞추세요.",
          )}
        >
          <div className="ent-scene-actions">
            {sceneTask.busy ? (
              <button type="button" className="btn-secondary btn-block" onClick={sceneTask.cancel}>
                <span className="spinner sm" aria-hidden="true" /> {tr("찾는 중… 취소")}
              </button>
            ) : (
              <button
                type="button"
                className="btn-secondary btn-block"
                disabled={!source || !visionReady || busy}
                data-tip={
                  visionReady
                    ? tr("AI가 사진의 소실점과 사람·문 크기로 눈높이를 읽습니다")
                    : tr("설정에서 AI 연결을 마치면 쓸 수 있습니다")
                }
                onClick={findScene}
              >
                <Icons.Sparkles size={14} /> {tr("AI로 지평선·눈높이 찾기")}
              </button>
            )}
          </div>
          {sceneInfo && (
            <div className="ent-scene-info" aria-live="polite">
              {sceneInfo.notes && <p className="ent-scene-notes">{sceneInfo.notes}</p>}
              <p className="ent-scene-meta">
                {/* The subscription CLI on its account default reports no model name. */}
                {[
                  tr("확신도 {0}%", Math.round(sceneInfo.confidence * 100)),
                  sceneInfo.model,
                  ground.length > 0 && tr("바닥 {0}곳 표시", ground.length),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {sceneInfo.heightSource === "references" && (
                <p className="ent-scene-meta">
                  {tr("사진 속 사람·문·차 크기로 눈높이를 보정했습니다.")}
                </p>
              )}
              {sceneInfo.confidence < 0.5 && (
                <p className="ent-scene-meta warn">
                  {tr("확신이 낮습니다. 눈높이 선과 높이를 직접 확인하세요.")}
                </p>
              )}
            </div>
          )}
          <RangeField
            label={tr("눈높이 선 위치")}
            value={Math.round(horizonY * 100)}
            min={Math.round(HORIZON_MIN * 100)}
            max={Math.round(HORIZON_MAX * 100)}
            onChange={(v) => setHorizonY(v / 100)}
            format={formatHorizon}
            disabled={busy}
          />
          <Field label={tr("카메라 눈높이")}>
            <div className="chips">
              {EYE_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`chip sm ${eyePreset?.id === p.id ? "active" : ""}`}
                  aria-pressed={eyePreset?.id === p.id}
                  disabled={busy}
                  onClick={() => setEyeHeightM(p.meters)}
                >
                  {tr(p.label)} {formatMeters(p.meters)}
                </button>
              ))}
            </div>
          </Field>
          <RangeField
            label={tr("눈높이 미세 조절")}
            value={eyeToSlider(eyeHeightM)}
            min={eyeToSlider(0.5)}
            max={eyeToSlider(300)}
            onChange={(v) => setEyeHeightM(sliderToEye(v))}
            format={() => formatMeters(eyeHeightM)}
            disabled={busy}
          />
        </PanelSection>

        <PanelSection
          label={tr("배치할 것")}
          aside={
            placements.length > 0 && (
              <button
                type="button"
                className="btn-ghost btn-xs"
                disabled={busy}
                onClick={() => void clearAll()}
              >
                {tr("모두 지우기")}
              </button>
            )
          }
          hint={tr(
            "고른 종류가 다음 클릭에 놓입니다. 끌어서 옮기면 크기가 다시 맞춰집니다. 최대 {0}개.",
            MAX_PLACEMENTS,
          )}
        >
          <EntouragePalette value={kind} onChange={setKind} disabled={busy} />
          <div className="ent-list-head">
            <span>
              {tr("배치")} {placements.length} / {MAX_PLACEMENTS}
            </span>
          </div>
          {size && (
            <EntourageList
              placements={placements}
              scene={scene}
              size={size}
              selectedId={selectedId}
              disabled={busy}
              onSelect={setSelectedId}
              onChange={patch}
              onRemove={remove}
            />
          )}
        </PanelSection>

        <PanelSection label={tr("표현")}>
          <Segmented
            options={STYLE_OPTIONS}
            value={style}
            onChange={setStyle}
            block
            disabled={busy}
            label={tr("표현")}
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
        label={tr("엔투라지 배치와 결과")}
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
            icon="Users"
            title={tr("배치")}
            meta={tr("{0}×{1} · {2} 배치 중", source.width, source.height, kindOf(kind).label)}
            actions={
              <InfoTip
                label={tr("배치 방법")}
                text={tr(
                  "눈높이 선 아래 바닥을 클릭해 배치 · 끌어서 이동 · Delete 삭제 · 눈높이 선은 위아래로 끌기. 높이 {0}px보다 작으면 알아보기 어렵습니다.",
                  MIN_BOX_PX,
                )}
              />
            }
            flush
          >
            <EntourageStage
              source={source}
              scene={scene}
              ground={ground}
              placements={placements}
              selectedId={selectedId}
              nextKind={kind}
              disabled={busy}
              onPlace={place}
              onMove={move}
              onSelect={setSelectedId}
              onRemove={remove}
              onHorizon={setHorizonY}
            />
          </Frame>
        ) : (
          !loading && (
            <ImageDropzone
              onFile={(f) => void load(f)}
              title={tr("엔투라지를 넣을 이미지를 올리세요")}
            />
          )
        )}
        {(source || results.items.length > 0) && (
          <ResultsView
            tool="/entourage"
            items={results.items}
            meta={results.meta}
            busy={task.busy}
            startedAt={task.startedAt}
            expected={expected}
            aspectRatio={closestAspectRatio(source?.width, source?.height)}
            onCancel={task.cancel}
            beforeUrl={source?.url}
            emptyTitle=""
            emptyText=""
            extraActions={(item, cls) => (
              <button
                type="button"
                className={cls}
                data-tip={tr("이 결과를 원본으로 삼아 같은 원근으로 더 배치")}
                onClick={() => continueFrom(item.blob)}
              >
                <Icons.Users size={14} /> {tr("이어서 배치")}
              </button>
            )}
          />
        )}
      </Canvas>
    </Workspace>
  );
}
