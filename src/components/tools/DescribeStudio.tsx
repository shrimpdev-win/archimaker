"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { navItem } from "@/components/shell/nav";
import { useProvider } from "@/components/shell/ProviderContext";
import { useToast } from "@/components/shell/Toast";
import { Elapsed, PanelSection, Segmented } from "@/components/ui/controls";
import { ImageDropzone } from "@/components/ui/ImageDropzone";
import { RunFooter } from "@/components/ui/RunFooter";
import { SourcePicker } from "@/components/ui/SourcePicker";
import { Canvas, Frame, Inspector, Workspace } from "@/components/ui/workspace";
import { useAiTask } from "@/hooks/useAiTask";
import { useHistoryImage } from "@/hooks/useHistoryList";
import { useSource } from "@/hooks/useSource";
import { describe } from "@/lib/ai";
import { extractedToCameraSpec } from "@/lib/camera/extract";
import { encodeCamera, isCameraEmpty, summarizeCamera } from "@/lib/camera/spec";
import {
  type AnalysisPreview,
  getAnalysisRecord,
  saveAnalysisRecord,
  useAnalysisRecords,
} from "@/lib/client/analysisRecords";
import { encodeSource, loadSource, releaseSource } from "@/lib/client/image";
import { useToolState } from "@/lib/client/toolSession";
import { localeTag, translate } from "@/lib/i18n";
import type { DescribeResponse, DescribeResult } from "@/lib/schemas";

const FIELDS: { key: keyof DescribeResult; label: string }[] = [
  { key: "imageKind", label: "이미지 유형" },
  { key: "buildingType", label: "용도" },
  { key: "style", label: "양식" },
  { key: "massing", label: "매스·형태" },
  { key: "facade", label: "입면·파사드" },
  { key: "lighting", label: "조명·분위기" },
  { key: "camera", label: "시점·구도" },
  { key: "context", label: "대지·주변" },
];

const LISTS: { key: "materials" | "colorPalette" | "notableFeatures"; label: string }[] = [
  { key: "materials", label: "재료" },
  { key: "colorPalette", label: "색채" },
  { key: "notableFeatures", label: "특징 요소" },
];

// Tools that accept a camera spec via ?camera=, labelled as in the rail.
const CAMERA_TARGETS = ["/generate", "/control", "/transform", "/inpaint"].flatMap((href) => {
  const it = navItem(href);
  return it ? [{ href, label: it.label, icon: it.icon }] : [];
});

function PromptBox({
  title,
  badge,
  text,
  onUse,
}: {
  title: string;
  badge?: string;
  text: string;
  onUse: () => void;
}) {
  const tr = useTranslate();
  const toast = useToast();
  return (
    <div className="prompt-box">
      <div className="prompt-box-head">
        <Icons.DocText size={15} />
        <span>{title}</span>
        {badge && <span className="badge badge-info">{badge}</span>}
        <span className="actions">
          <button
            type="button"
            className="btn-ghost btn-xs"
            onClick={() =>
              navigator.clipboard.writeText(text).then(
                () => toast.success(tr("복사했습니다.")),
                () => toast.error(tr("클립보드에 복사하지 못했습니다.")),
              )
            }
          >
            <Icons.Copy size={13} /> {tr("복사")}
          </button>
          <button type="button" className="btn-secondary btn-xs" onClick={onUse}>
            <Icons.Sparkles size={13} /> {tr("이 프롬프트로 생성")}
          </button>
        </span>
      </div>
      <div className="prompt-box-body">{text}</div>
    </div>
  );
}

function RecentAnalysis({
  record,
  current,
  disabled,
  onOpen,
}: {
  record: AnalysisPreview;
  current: boolean;
  disabled: boolean;
  onOpen: () => void;
}) {
  const url = useHistoryImage(record.thumbnail);
  const created = new Date(record.createdAt);
  return (
    <button
      type="button"
      className="analysis-recent"
      aria-current={current || undefined}
      disabled={disabled}
      onClick={onOpen}
      data-tip={record.result.summary}
    >
      <span className="analysis-mini">
        {/* biome-ignore lint/performance/noImgElement: local Blob preview */}
        {url ? <img src={url} alt="" /> : <Icons.DocText size={16} />}
      </span>
      <span className="analysis-recent-text">
        <strong>{record.result.summary || record.result.buildingType}</strong>
        <span>{record.result.style}</span>
        <time dateTime={created.toISOString()}>
          {created.toLocaleString(localeTag(), { dateStyle: "short", timeStyle: "short" })}
        </time>
      </span>
    </button>
  );
}

export function DescribeStudio() {
  const tr = useTranslate();
  const router = useRouter();
  const analysisId = useSearchParams().get("analysis");
  const archive = useAnalysisRecords();
  const [restoring, setRestoring] = useState(false);
  const { provider } = useProvider();
  const toast = useToast();
  const task = useAiTask({ tool: "/describe", slot: "main", title: tr("이미지 분석") });
  const { source, load, loading, bindSource, setSource } = useSource("/describe");
  const [language, setLanguage] = useToolState<"ko" | "en">("/describe:language", "ko");
  const [report, setReport] = useToolState<{
    id?: string;
    language: "ko" | "en";
    sourceUrl: string;
    data: DescribeResponse;
  } | null>("/describe:report", null);
  const result = report?.sourceUrl === source?.url ? report?.data : null;
  const currentId = result ? report?.id : undefined;

  // Wait for a background analysis before replacing its source. Only a new URL
  // or the end of that job can initiate a restore, never a draft update.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the URL is a one-time handoff
  useEffect(() => {
    if (!analysisId || task.busy || currentId === analysisId) {
      if (analysisId && !task.busy && currentId === analysisId && report)
        setLanguage(report.language);
      setRestoring(false);
      return;
    }
    let active = true;
    setRestoring(true);
    async function restore(id: string) {
      try {
        const record = await getAnalysisRecord(id);
        if (!active) return;
        if (!record) {
          toast.error(translate("분석 기록을 찾을 수 없거나 기록이 손상되었습니다."));
          router.replace("/describe", { scroll: false });
          return;
        }
        const image = await loadSource(record.sourceBlob);
        if (!active) {
          releaseSource(image);
          return;
        }
        const { result, provider, model, language } = record;
        setSource(image);
        setLanguage(language);
        setReport({ id, language, sourceUrl: image.url, data: { result, provider, model } });
      } catch {
        if (active) {
          toast.error(translate("분석 리포트와 원본 이미지를 불러오지 못했습니다."));
          router.replace("/describe", { scroll: false });
        }
      } finally {
        if (active) setRestoring(false);
      }
    }
    void restore(analysisId);
    return () => {
      active = false;
    };
  }, [analysisId, task.busy]);

  const onFile = async (file: Blob) => {
    if (analysisId) router.replace("/describe", { scroll: false });
    if (await load(file)) setReport(null);
  };

  const run = () =>
    task.run(
      async (taskSignal) => {
        const signal = bindSource(taskSignal);
        if (!source || loading || restoring) return;
        if (analysisId) router.replace("/describe", { scroll: false });
        const image = await encodeSource(source, "image/jpeg");
        signal.throwIfAborted();
        const res = await describe({ provider, language }, image, signal);
        signal.throwIfAborted();
        setReport({ language, sourceUrl: source.url, data: res });
        try {
          const saved = await saveAnalysisRecord({
            width: source.width,
            height: source.height,
            language,
            provider,
            model: res.model,
            sourceBlob: image,
            result: res.result,
          });
          if (!signal.aborted)
            setReport({ id: saved.id, language, sourceUrl: source.url, data: res });
          toast.success(tr("분석 리포트를 갤러리에 저장했습니다."));
        } catch {
          toast.error(
            tr("분석은 완료했지만 갤러리에 저장하지 못했습니다. 필요한 프롬프트를 복사해 두세요."),
          );
        }
      },
      { detail: language === "ko" ? tr("한국어 분석") : tr("영어 분석") },
    );

  const r = result?.result;
  const extractedCam = r ? extractedToCameraSpec(r.cameraSpec) : {};
  const encodedCamera = !isCameraEmpty(extractedCam) ? encodeCamera(extractedCam) : "";
  const cameraSummary = summarizeCamera(extractedCam);

  const generateFrom = (text: string) => {
    const camQuery = encodedCamera ? `&camera=${encodeURIComponent(encodedCamera)}` : "";
    router.push(`/generate?prompt=${encodeURIComponent(text)}${camQuery}`);
  };

  return (
    <Workspace>
      <Inspector
        icon="DocText"
        eyebrow="IMAGE → TEXT"
        title={tr("이미지 분석 · 프롬프트 추출")}
        help={tr(
          "사진·렌더·스케치·도면을 올리면 양식, 재료, 구도를 분석하고 비슷한 이미지를 만들 프롬프트를 추출합니다.",
        )}
        footer={
          <RunFooter
            label={tr("분석하기")}
            icon="DocText"
            busy={task.busy}
            disabled={!source || loading || restoring}
            capability="vision"
            onRun={run}
            hint={!source ? tr("분석할 이미지를 올리세요") : undefined}
          />
        }
      >
        {(source || loading) && (
          <PanelSection label={tr("분석할 이미지")}>
            <SourcePicker
              source={source}
              loading={loading}
              onFile={onFile}
              disabled={task.busy || restoring}
            />
          </PanelSection>
        )}
        <PanelSection
          label={tr("결과 언어")}
          hint={tr(
            "{0}을 분석합니다. 생성용 프롬프트는 영문·국문 둘 다 만듭니다.",
            [
              ...FIELDS.map((f) => tr(f.label)),
              ...LISTS.map((l) => tr(l.label)),
              tr("카메라 구도"),
            ].join(" · "),
          )}
        >
          <Segmented
            options={[
              { id: "ko", label: tr("한국어") },
              { id: "en", label: "English" },
            ]}
            value={language}
            onChange={setLanguage}
            block
            disabled={task.busy || restoring}
            label={tr("결과 언어")}
          />
        </PanelSection>
        <PanelSection
          label={tr("저장된 분석 기록")}
          collapsible
          summary={tr("{0}건", archive.records.length)}
          aside={
            <Link href="/gallery?filter=analysis" className="btn-ghost btn-xs">
              {tr("전체 보기")} <Icons.Chevron size={12} />
            </Link>
          }
        >
          {archive.error ? (
            <div className="form-error">
              <p role="alert">{archive.error}</p>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={!archive.loaded}
                onClick={archive.retry}
              >
                {tr("다시 불러오기")}
              </button>
            </div>
          ) : archive.records.length === 0 ? (
            <p className="hint">
              {archive.loaded
                ? tr("분석을 마치면 리포트와 원본 이미지가 이 PC에 저장됩니다.")
                : tr("분석 기록을 불러오는 중…")}
            </p>
          ) : (
            <div className="analysis-recents">
              {archive.records.slice(0, 8).map((record) => (
                <RecentAnalysis
                  key={record.id}
                  record={record}
                  current={currentId === record.id}
                  disabled={task.busy || loading}
                  onOpen={() => {
                    if (currentId === record.id && analysisId === record.id) {
                      setLanguage(record.language);
                      return;
                    }
                    router.push(`/describe?analysis=${encodeURIComponent(record.id)}`, {
                      scroll: false,
                    });
                  }}
                />
              ))}
            </div>
          )}
        </PanelSection>
      </Inspector>

      <Canvas
        label={tr("분석 대상과 리포트")}
        onFileDrop={
          source
            ? (f) =>
                task.busy || restoring
                  ? toast.info(tr("작업이 끝난 뒤에 원본을 교체할 수 있습니다."))
                  : void onFile(f)
            : undefined
        }
      >
        {restoring && (
          <p className="hint" role="status">
            {tr("분석 리포트를 불러오는 중…")}
          </p>
        )}
        {!source && !loading && !restoring && (
          <ImageDropzone onFile={onFile} title={tr("분석할 건축 이미지를 올리세요")} />
        )}
        {source && (
          <Frame
            fill
            icon="Photo"
            title={tr("분석 대상")}
            meta={`${source.width}×${source.height}`}
          >
            <div className="well fit">
              {/* biome-ignore lint/performance/noImgElement: blob: object URLs can't go through next/image */}
              <img src={source.url} alt={tr("분석 대상")} />
            </div>
          </Frame>
        )}

        {task.busy && (
          <Frame
            busy
            title={
              <>
                <span className="spinner sm" /> {tr("이미지를 분석하는 중")}{" "}
                <Elapsed since={task.startedAt} />
              </>
            }
            actions={
              <button type="button" className="btn-secondary btn-sm" onClick={task.cancel}>
                <Icons.X size={14} /> {tr("취소")}
              </button>
            }
          >
            <div className="analysis-skeleton" aria-hidden="true">
              <span className="skeleton" style={{ height: 14, width: "92%" }} />
              <span className="skeleton" style={{ height: 14, width: "84%" }} />
              <span className="skeleton" style={{ height: 14, width: "66%" }} />
              <div className="kv-grid" style={{ marginTop: 8 }}>
                {FIELDS.slice(0, 4).map((f) => (
                  <div key={f.key} className="kv">
                    <div className="k">{tr(f.label)}</div>
                    <span
                      className="skeleton"
                      style={{ display: "block", height: 12, width: "70%" }}
                    />
                  </div>
                ))}
              </div>
            </div>
          </Frame>
        )}

        {r && !task.busy && (
          <Frame icon="DocText" title={tr("분석 리포트")} meta={result?.model}>
            <div className="report">
              <p className="report-summary">{r.summary}</p>

              {cameraSummary && (
                <div className="callout">
                  <span className="callout-icon">
                    <Icons.Camera size={17} />
                  </span>
                  <div className="callout-text">
                    <div className="callout-title">{tr("추출된 카메라·구도")}</div>
                    <div className="callout-value">{cameraSummary}</div>
                  </div>
                  {encodedCamera && (
                    <div className="callout-actions">
                      {CAMERA_TARGETS.map((t) => {
                        const I = Icons[t.icon];
                        return (
                          <button
                            key={t.href}
                            type="button"
                            className="btn-secondary btn-xs"
                            onClick={() =>
                              router.push(`${t.href}?camera=${encodeURIComponent(encodedCamera)}`)
                            }
                          >
                            <I size={13} /> {tr(t.label)}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              <div>
                <div className="report-label">{tr("건축적 특징")}</div>
                <div className="kv-grid">
                  {FIELDS.filter((f) => r[f.key]).map((f) => (
                    <div key={f.key} className="kv">
                      <div className="k">{tr(f.label)}</div>
                      <div className="v">{String(r[f.key])}</div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="tag-lists">
                {LISTS.filter((l) => r[l.key].length > 0).map((l) => (
                  <div key={l.key}>
                    <div className="report-label">{tr(l.label)}</div>
                    <div className="tag-row">
                      {[...new Set(r[l.key])].map((v) => (
                        <span key={v} className="badge badge-mute">
                          {v}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              <div>
                <div className="report-label">{tr("재생성용 프롬프트")}</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <PromptBox
                    title={tr("영문 프롬프트")}
                    badge={tr("권장")}
                    text={r.promptEn}
                    onUse={() => generateFrom(r.promptEn)}
                  />
                  <PromptBox
                    title={tr("국문 프롬프트")}
                    text={r.promptKo}
                    onUse={() => generateFrom(r.promptKo)}
                  />
                </div>
              </div>
            </div>
          </Frame>
        )}
      </Canvas>
    </Workspace>
  );
}
