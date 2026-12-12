"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { Icons } from "@/components/Icon";
import { ActiveJobsBanner } from "@/components/shell/ActiveJobs";
import { useConfirm } from "@/components/shell/Confirm";
import { useTranslate } from "@/components/shell/language";
import { useToast } from "@/components/shell/Toast";
import { EmptyState, PageHeader, Segmented } from "@/components/ui/controls";
import { HistoryBackupControls } from "@/components/ui/HistoryBackupControls";
import { ArtGallery } from "@/components/ui/Illustrations";
import { Lightbox } from "@/components/ui/Lightbox";
import { SendToMenu } from "@/components/ui/SendToMenu";
import { UnsavedResults } from "@/components/ui/UnsavedResults";
import {
  GALLERY_PAGE_SIZE,
  useHistoryImage,
  useHistoryList,
  useHistoryOriginal,
} from "@/hooks/useHistoryList";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { useSaveImage } from "@/hooks/useSaveImage";
import { extractedToCameraSpec } from "@/lib/camera/extract";
import { encodeCamera, summarizeCamera } from "@/lib/camera/spec";
import { type AnalysisPreview, useAnalysisRecords } from "@/lib/client/analysisRecords";
import {
  type HistoryPreview,
  type HistoryTool,
  listHistorySafe,
  parseRecipe,
  TOOL_LABEL,
} from "@/lib/client/history";
import { downloadBlob, extensionFor } from "@/lib/client/image";
import {
  makeArchivePreview,
  parseLayerProjectArchive,
  serializeLayerProjectArchive,
  suggestedArchiveName,
} from "@/lib/client/layerArchive";
import {
  getLayerProject,
  type LayerProjectPreview,
  saveLayerProject,
  useLayerProjects,
} from "@/lib/client/layerProjects";
import { localeTag, translate } from "@/lib/i18n";

const TOOLS = Object.keys(TOOL_LABEL) as HistoryTool[];

function Thumbnail({ blob }: { blob: Blob | null }) {
  const tr = useTranslate();
  const src = useHistoryImage(blob);
  if (!blob) return <span className="hint">{tr("미리보기 없음")}</span>;
  // biome-ignore lint/performance/noImgElement: local Blob preview
  return <img src={src} alt="" loading="lazy" />;
}

function searchableText(item: HistoryPreview) {
  const camera = item.recipe?.camera;
  return norm(
    [
      item.prompt,
      item.model,
      translate(TOOL_LABEL[item.tool]),
      item.tool,
      item.provider,
      item.provider === "codex" ? "OpenAI ChatGPT" : "Google Gemini",
      camera ? summarizeCamera(camera) : "",
    ].join(" "),
  );
}

// A full integrity scan also checks legacy records without a preview index entry.
function HistoryIntegrityCheck() {
  const tr = useTranslate();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const check = async () => {
    setBusy(true);
    try {
      const { corruptCount } = await listHistorySafe();
      setMessage(
        corruptCount
          ? tr("읽을 수 없는 기록 {0}개를 목록에서 제외했습니다.", corruptCount)
          : tr("모든 기록을 읽을 수 있습니다."),
      );
    } catch {
      setMessage(tr("기록을 검사하지 못했습니다. 다시 시도하세요."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="history-transfer">
      <button
        type="button"
        className="btn-secondary btn-sm"
        disabled={busy}
        onClick={() => void check()}
      >
        {busy ? tr("검사 중…") : tr("기록 검사")}
      </button>
      <span className="hint" role="status">
        {message}
      </span>
    </div>
  );
}

const SORTS = [
  { id: "new", label: "최신순" },
  { id: "old", label: "오래된순" },
] as const;
const DENSITY = [
  { id: "m", label: "보통", title: "썸네일 보통 크기" },
  { id: "l", label: "크게", title: "썸네일 크게" },
] as const;

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, "");

const DAY_MS = 86_400_000;

// Recent work is grouped finely, older work by month — keeps sparse
// histories from turning into a long list of one-image days.
function periodOf(ts: number, now: number): { key: string; label: string } {
  const n = new Date(now);
  const today = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  if (ts >= today) return { key: "today", label: translate("오늘") };
  if (ts >= today - DAY_MS) return { key: "yesterday", label: translate("어제") };
  if (ts >= today - 6 * DAY_MS) return { key: "week", label: translate("최근 7일") };
  if (ts >= today - 29 * DAY_MS) return { key: "month", label: translate("최근 30일") };
  const d = new Date(ts);
  return {
    key: `${d.getFullYear()}-${d.getMonth()}`,
    label: d.toLocaleDateString(localeTag(), { year: "numeric", month: "long" }),
  };
}

function timeLabel(ts: number) {
  return new Date(ts).toLocaleTimeString(localeTag(), { hour: "2-digit", minute: "2-digit" });
}

function resumeImage(item: HistoryPreview) {
  const id = encodeURIComponent(item.id);
  if (item.tool === "generate" && item.recipe) return `/generate?recipe=${id}`;
  const tool =
    item.tool === "scene3d"
      ? "transform"
      : item.tool === "generate"
        ? "inpaint"
        : item.tool === "depth"
          ? "control"
          : item.tool;
  return `/${tool}?from=${id}`;
}

function projectUrl(id: string) {
  return `/layers?project=${encodeURIComponent(id)}`;
}

function ProjectCard({
  project,
  remove,
}: {
  project: LayerProjectPreview;
  remove: (id: string) => Promise<void>;
}) {
  const tr = useTranslate();
  const router = useRouter();
  const confirm = useConfirm();
  const toast = useToast();
  const names = project.layerNames.join(" · ");
  const updated = new Date(project.updatedAt);
  const [exporting, setExporting] = useState(false);
  const exportProject = async () => {
    setExporting(true);
    try {
      const full = await getLayerProject(project.id);
      if (!full) throw new Error(tr("레이어 프로젝트를 찾을 수 없습니다."));
      downloadBlob(await serializeLayerProjectArchive(full), suggestedArchiveName(full.title));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tr("작업 파일을 저장하지 못했습니다."));
    } finally {
      setExporting(false);
    }
  };
  const deleteProject = async () => {
    if (
      !(await confirm({
        title: tr("레이어 프로젝트를 삭제할까요?"),
        message: tr(
          "원본과 모든 레이어, 환경 설정이 영구히 삭제됩니다. 갤러리에 따로 보관한 이미지는 유지됩니다.",
        ),
        confirmLabel: tr("삭제"),
        tone: "danger",
      }))
    )
      return;
    try {
      await remove(project.id);
      toast.success(tr("레이어 프로젝트를 삭제했습니다."));
    } catch {
      toast.error(tr("레이어 프로젝트를 삭제하지 못했습니다."));
    }
  };
  return (
    <article className="layer-project-card">
      <div className="layer-project-cover">
        <Thumbnail blob={project.thumbnail} />
        <div className="layer-project-badges">
          <span className="badge badge-glass">
            <Icons.Stack size={12} /> {tr("레이어")} {project.layerCount}
            {tr("개")}
          </span>
          {project.hasEnv && (
            <span className="badge badge-glass" title={project.envSummary}>
              {project.envSummary}
            </span>
          )}
        </div>
      </div>
      <div className="layer-project-body">
        <h3 title={project.title}>{project.title}</h3>
        <p title={names}>{names}</p>
        <time dateTime={updated.toISOString()}>
          {updated.toLocaleString(localeTag(), { dateStyle: "medium", timeStyle: "short" })}{" "}
          {tr("수정")}
        </time>
        <div className="layer-project-actions">
          <button
            type="button"
            className="btn-primary btn-sm"
            onClick={() => router.push(projectUrl(project.id))}
          >
            {tr("작업 이어하기")} <Icons.ArrowRight size={14} />
          </button>
          <button
            type="button"
            className="btn-ghost btn-sm"
            aria-label={tr("{0} 작업 파일 저장", project.title)}
            title={
              project.layerCount
                ? tr("작업 파일 저장 (.archilayer)")
                : tr("분해한 레이어가 없습니다.")
            }
            disabled={exporting || !project.layerCount}
            onClick={() => void exportProject()}
          >
            {exporting ? <span className="spinner sm" /> : <Icons.Download size={15} />}
          </button>
          <button
            type="button"
            className="btn-icon btn-sm"
            aria-label={tr("{0} 프로젝트 삭제", project.title)}
            title={tr("프로젝트 삭제")}
            onClick={() => void deleteProject()}
          >
            <Icons.Trash size={15} />
          </button>
        </div>
      </div>
    </article>
  );
}

function AnalysisCard({
  record,
  remove,
}: {
  record: AnalysisPreview;
  remove: (id: string) => Promise<void>;
}) {
  const tr = useTranslate();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const { id, result, thumbnail, cameraSummary } = record;
  const tags = [...new Set([result.style, ...result.materials].filter(Boolean))].slice(0, 3);
  const created = new Date(record.createdAt);
  function generate() {
    const camera = encodeCamera(extractedToCameraSpec(result.cameraSpec));
    const camQuery = camera ? `&camera=${encodeURIComponent(camera)}` : "";
    router.push(`/generate?prompt=${encodeURIComponent(result.promptEn)}${camQuery}`);
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(result.promptEn);
      toast.success(translate("영문 프롬프트를 복사했습니다."));
    } catch {
      toast.error(translate("클립보드에 복사하지 못했습니다."));
    }
  }
  async function deleteReport() {
    if (
      !(await confirm({
        title: translate("분석 리포트를 삭제할까요?"),
        message: translate(
          "이 리포트와 함께 보관한 원본 이미지가 영구히 삭제됩니다. 다른 갤러리 항목은 유지됩니다.",
        ),
        confirmLabel: translate("삭제"),
        tone: "danger",
      }))
    )
      return;
    try {
      await remove(id);
      toast.success(translate("분석 리포트를 삭제했습니다."));
    } catch {
      toast.error(translate("분석 리포트를 삭제하지 못했습니다."));
    }
  }
  return (
    <article className="analysis-card">
      <div className="layer-project-cover">
        <Thumbnail blob={thumbnail} />
        <div className="layer-project-badges">
          <span className="badge badge-glass">
            <Icons.DocText size={12} /> {tr("분석 리포트")}
          </span>
          {cameraSummary && (
            <span className="badge badge-glass" data-tip={cameraSummary}>
              <Icons.Camera size={12} /> {cameraSummary}
            </span>
          )}
        </div>
      </div>
      <div className="analysis-card-body">
        <h3 data-tip={result.summary}>
          {result.summary || result.buildingType || tr("건축 이미지 분석")}
        </h3>
        <div className="analysis-tags">
          {tags.map((tag) => (
            <span key={tag} className="badge badge-mute" data-tip={tag}>
              {tr(tag)}
            </span>
          ))}
        </div>
        <time dateTime={created.toISOString()}>
          {created.toLocaleString(localeTag(), { dateStyle: "medium", timeStyle: "short" })} ·{" "}
          {record.language === "ko" ? tr("한국어") : "English"}
        </time>
        <div className="analysis-actions">
          <button
            type="button"
            className="btn-primary btn-xs"
            onClick={() => router.push(`/describe?analysis=${encodeURIComponent(id)}`)}
          >
            {tr("리포트 열기")}
          </button>
          <button
            type="button"
            className="btn-secondary btn-xs"
            onClick={generate}
            disabled={!result.promptEn}
            data-tip={tr("영문 프롬프트와 추출된 구도로 생성 화면 열기")}
          >
            {tr("프롬프트로 생성")}
          </button>
          <button
            type="button"
            className="btn-icon btn-xs"
            aria-label={tr("프롬프트 복사")}
            data-tip={tr("영문 프롬프트 복사")}
            onClick={() => void copy()}
            disabled={!result.promptEn}
          >
            <Icons.Copy size={14} />
          </button>
          <button
            type="button"
            className="btn-icon btn-xs"
            aria-label={tr("분석 리포트 삭제")}
            data-tip={tr("분석 리포트 삭제")}
            onClick={() => void deleteReport()}
          >
            <Icons.Trash size={14} />
          </button>
        </div>
      </div>
    </article>
  );
}

function matchesAnalysis({ result, model, provider, cameraSummary }: AnalysisPreview, q: string) {
  return (
    !q ||
    norm(
      [
        translate("분석 리포트"),
        result.summary,
        result.style,
        result.buildingType,
        ...result.materials,
        result.promptEn,
        result.promptKo,
        model,
        provider,
        cameraSummary,
      ].join(" "),
    ).includes(q)
  );
}

export function GalleryView() {
  const tr = useTranslate();
  const router = useRouter();
  const toast = useToast();
  const save = useSaveImage();
  // "오늘/어제" groups roll over at midnight even while the gallery stays open.
  const now = useMinuteClock();
  const params = useSearchParams();
  const [tool, setTool] = useState<HistoryTool | undefined>();
  const filter = params.get("filter") === "analysis" ? "analysis" : tool;
  function setFilter(next: HistoryTool | "analysis" | undefined) {
    setTool(next === "analysis" ? undefined : next);
    if (next === "analysis" || filter === "analysis")
      router.replace(next === "analysis" ? "/gallery?filter=analysis" : "/gallery", {
        scroll: false,
      });
  }
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"new" | "old">("new");
  const [density, setDensity] = useState<"m" | "l">("m");
  const [openId, setOpenId] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(GALLERY_PAGE_SIZE);
  const confirm = useConfirm();
  // ?open=<historyId> (from the home screen's recent work) opens that image.
  const openParam = params.get("open");
  useEffect(() => {
    if (openParam) setOpenId(openParam);
  }, [openParam]);

  const q = norm(query);
  const wholeIndex = filter !== "analysis" && Boolean(q || filter || sort === "old");
  const {
    entries,
    total,
    counts,
    loaded,
    error,
    retry,
    remove: removeEntry,
  } = useHistoryList(wholeIndex ? Infinity : visibleCount, openId);
  const projectList = useLayerProjects();
  const archiveInput = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const importProject = async (file: File) => {
    const previousUrl = location.href;
    setImporting(true);
    try {
      const saved = await saveLayerProject(
        await parseLayerProjectArchive(file, makeArchivePreview),
      );
      toast.success(tr("작업 파일을 새 레이어 프로젝트로 불러왔습니다."));
      if (location.href === previousUrl) router.push(projectUrl(saved.id));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tr("작업 파일을 열지 못했습니다."));
    } finally {
      setImporting(false);
    }
  };
  const { projects } = projectList;
  const archive = useAnalysisRecords();
  const { records: analyses } = archive;
  const matchingAnalyses =
    filter && filter !== "analysis" ? [] : analyses.filter((record) => matchesAnalysis(record, q));
  if (sort === "old") matchingAnalyses.reverse();
  // A gallery backup can outlive the project or have come from another PC.
  const projectIds =
    projectList.loaded && !projectList.error ? new Set(projects.map((p) => p.id)) : null;
  const canResume = (id?: string): id is string => !!id && (!projectIds || projectIds.has(id));
  const hasContent = entries.length > 0 || projects.length > 0 || analyses.length > 0;
  const ready =
    loaded &&
    projectList.loaded &&
    archive.loaded &&
    !error &&
    !projectList.error &&
    !archive.error;
  const matchingProjects =
    filter && filter !== "layers"
      ? []
      : projects.filter(
          (p) =>
            !q ||
            norm([p.title, ...p.layerNames, p.envSummary, TOOL_LABEL.layers].join(" ")).includes(q),
        );
  if (sort === "old") matchingProjects.reverse();
  const filterCount = (tool: HistoryTool) =>
    (counts[tool] ?? 0) + (tool === "layers" ? projects.length : 0);
  const filtered = entries.filter(
    (e) => (!filter || e.tool === filter) && (!q || searchableText(e).includes(q)),
  );
  const shown = sort === "new" ? filtered : [...filtered].reverse();
  const shownCount =
    q || filter === "analysis" ? shown.length : filter ? (counts[filter] ?? 0) : total;

  const groups: { key: string; label: string; items: HistoryPreview[] }[] = [];
  for (const e of shown.slice(0, visibleCount)) {
    const { key, label } = periodOf(e.createdAt, now);
    const last = groups.at(-1);
    if (last?.key === key) last.items.push(e);
    else groups.push({ key, label, items: [e] });
  }

  const openIndex = shown.findIndex((e) => e.id === openId);
  const original = useHistoryOriginal(openId);
  const open = shown[openIndex] ?? (!loaded ? original.item : undefined);
  const openUrl = useHistoryImage(original.item?.blob);
  const openRecipe = open ? parseRecipe(open.recipe) : undefined;
  const openCameraSummary = openRecipe?.camera ? summarizeCamera(openRecipe.camera) : "";

  const closeViewer = () => {
    setOpenId(null);
    if (openParam) router.replace("/gallery", { scroll: false });
  };

  const remove = async (id: string) => {
    const ok = await confirm({
      title: tr("이 이미지를 삭제할까요?"),
      message: tr(
        "갤러리에서 영구히 삭제되며 되돌릴 수 없습니다. 필요하면 먼저 파일로 저장하세요.",
      ),
      confirmLabel: tr("삭제"),
      tone: "danger",
    });
    if (!ok) return;
    // Keep the viewer open on the neighbouring image instead of closing it.
    const idx = shown.findIndex((e) => e.id === id);
    const neighbour = shown[idx + 1] ?? shown[idx - 1];
    try {
      await removeEntry(id);
      if (neighbour) setOpenId(neighbour.id);
      else closeViewer();
      toast.success(tr("삭제했습니다."));
    } catch (err) {
      console.error(err);
      toast.error(tr("삭제하지 못했습니다."));
    }
  };

  const filtersActive = Boolean(filter || q);

  return (
    <div className="page">
      <PageHeader
        eyebrow=""
        title={tr("갤러리")}
        desc={
          error
            ? tr("갤러리 보관 수량을 불러오지 못했습니다.")
            : loaded
              ? tr(
                  "{0}장{1}{2} · 이 PC에 보관",
                  total.toLocaleString(),
                  projects.length ? ` ${tr("· 프로젝트 {0}개", projects.length)}` : "",
                  analyses.length ? ` ${tr("· 분석 리포트 {0}건", analyses.length)}` : "",
                )
              : tr("갤러리를 불러오는 중…")
        }
        actions={
          <>
            <HistoryBackupControls />
            <HistoryIntegrityCheck />
            <Link href="/generate" className="btn-primary">
              <Icons.Sparkles size={16} /> {tr("새로 생성")}
            </Link>
          </>
        }
      />

      <ActiveJobsBanner />
      <UnsavedResults />
      {hasContent && (
        <div className="gallery-toolbar">
          <div className="filter-tabs" role="toolbar" aria-label={tr("도구별 필터")}>
            <button
              type="button"
              className="filter-tab"
              aria-pressed={!filter}
              onClick={() => setFilter(undefined)}
            >
              {tr("전체")}{" "}
              <span className="filter-count">{total + projects.length + analyses.length}</span>
            </button>
            {(analyses.length > 0 || filter === "analysis") && (
              <button
                type="button"
                className="filter-tab"
                aria-pressed={filter === "analysis"}
                onClick={() => setFilter(filter === "analysis" ? undefined : "analysis")}
              >
                {tr("분석 리포트")} <span className="filter-count">{analyses.length}</span>
              </button>
            )}
            {TOOLS.filter((t) => filterCount(t) > 0 || filter === t).map((t) => (
              <button
                key={t}
                type="button"
                className="filter-tab"
                aria-pressed={filter === t}
                onClick={() => setFilter(filter === t ? undefined : t)}
              >
                {tr(TOOL_LABEL[t])} <span className="filter-count">{filterCount(t)}</span>
              </button>
            ))}
          </div>
          <span className="toolbar-spacer" />
          <div className="search-field">
            <Icons.Search size={15} />
            <input
              className="input"
              type="search"
              placeholder={tr("프롬프트·모델·프로젝트·분석 검색")}
              aria-label={tr("프롬프트 검색")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <Segmented options={SORTS} value={sort} onChange={setSort} label={tr("정렬")} />
          <Segmented
            options={DENSITY}
            value={density}
            onChange={setDensity}
            label={tr("썸네일 크기")}
          />
        </div>
      )}

      {error && (
        <div className="form-error">
          <p role="alert">{error}</p>
          <button type="button" className="btn-secondary btn-sm" disabled={!loaded} onClick={retry}>
            {tr("다시 불러오기")}
          </button>
        </div>
      )}

      {projectList.error && (
        <div className="form-error">
          <p role="alert">{projectList.error}</p>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={!projectList.loaded}
            onClick={projectList.retry}
          >
            {tr("다시 불러오기")}
          </button>
        </div>
      )}

      {archive.error && (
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
      )}

      {(matchingProjects.length > 0 || (!q && (!filter || filter === "layers"))) && (
        <section className="gallery-group" aria-label={tr("레이어 프로젝트")}>
          <div className="block-head layer-project-head">
            <h2 style={{ marginRight: "auto" }}>
              {tr("레이어 프로젝트 ·")} {matchingProjects.length}
              {tr("개")}
            </h2>
            <input
              type="file"
              aria-label={tr("분해 작업 파일")}
              accept=".archilayer,.json,application/json"
              hidden
              ref={archiveInput}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void importProject(file);
              }}
            />
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={importing}
              onClick={() => archiveInput.current?.click()}
            >
              {importing ? <span className="spinner sm" /> : <Icons.Folder size={14} />}{" "}
              {tr("작업 파일 불러오기")}
            </button>
            <Link href="/layers" className="btn-secondary btn-sm">
              <Icons.Stack size={14} /> {tr("새 레이어 작업")}
            </Link>
          </div>
          <div className="layer-project-grid">
            {matchingProjects.map((p) => (
              <ProjectCard key={p.id} project={p} remove={projectList.remove} />
            ))}
          </div>
        </section>
      )}

      {matchingAnalyses.length > 0 && (
        <section className="gallery-group" aria-label={tr("분석 리포트")}>
          <div className="block-head layer-project-head">
            <h2>
              {tr("분석 리포트 ·")} {matchingAnalyses.length}
              {tr("건")}
            </h2>
            <Link href="/describe" className="btn-secondary btn-sm">
              <Icons.DocText size={14} /> {tr("새 이미지 분석")}
            </Link>
          </div>
          <div
            className="gallery-grid"
            style={{ "--thumb-min": density === "l" ? "380px" : "290px" } as CSSProperties}
          >
            {matchingAnalyses.map((record) => (
              <AnalysisCard key={record.id} record={record} remove={archive.remove} />
            ))}
          </div>
        </section>
      )}

      {ready && !hasContent && (
        <EmptyState
          art={<ArtGallery />}
          title={tr("아직 저장된 이미지가 없습니다")}
          actions={
            <>
              <Link href="/generate" className="btn-secondary btn-sm">
                <Icons.Sparkles size={14} /> {tr("텍스트로 생성")}
              </Link>
              <Link href="/scene3d" className="btn-secondary btn-sm">
                <Icons.CubeOpen size={14} /> {tr("3D 모델로")}
              </Link>
            </>
          }
        >
          {tr("도구에서 만든 결과가 여기에 모입니다.")}
        </EmptyState>
      )}

      {ready &&
        hasContent &&
        shown.length === 0 &&
        matchingProjects.length === 0 &&
        matchingAnalyses.length === 0 && (
          <EmptyState
            compact
            icon="Search"
            title={tr("조건에 맞는 결과가 없습니다")}
            actions={
              filtersActive && (
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => {
                    setFilter(undefined);
                    setQuery("");
                  }}
                >
                  <Icons.X size={14} /> {tr("필터 초기화")}
                </button>
              )
            }
          >
            {tr("다른 도구를 고르거나 검색어를 바꿔 보세요.")}
          </EmptyState>
        )}

      {groups.map((g) => (
        <section key={g.key} className="gallery-group" aria-label={tr(g.label)}>
          <div className="gallery-group-head">
            {tr(g.label)}
            <span className="count">
              {g.items.length}
              {tr("장")}
            </span>
          </div>
          <div
            className="gallery-grid"
            style={{ "--thumb-min": density === "l" ? "320px" : "210px" } as CSSProperties}
          >
            {g.items.map((e) => (
              <article key={e.id} className="gallery-card">
                <button type="button" className="gallery-item" onClick={() => setOpenId(e.id)}>
                  <Thumbnail blob={e.thumbnail} />
                  <span className="badge badge-glass">{tr(TOOL_LABEL[e.tool])}</span>
                  <span className="gallery-item-info">
                    {e.prompt && <span className="gallery-item-prompt">{e.prompt}</span>}
                    <span className="gallery-item-time">
                      {timeLabel(e.createdAt)} · {e.width}×{e.height}
                    </span>
                  </span>
                  <span className="sr-only">{tr("크게 보기")}</span>
                </button>
                <div className="gallery-card-actions">
                  {canResume(e.projectId) ? (
                    <Link prefetch={false} href={projectUrl(e.projectId)}>
                      {tr("레이어 이어하기")}
                    </Link>
                  ) : (
                    <>
                      <Link prefetch={false} href={resumeImage(e)}>
                        {tr("이어서 편집")}
                      </Link>
                      <Link prefetch={false} href={`/layers?from=${encodeURIComponent(e.id)}`}>
                        {tr("레이어 분해")}
                      </Link>
                      <Link prefetch={false} href={`/transform?from=${encodeURIComponent(e.id)}`}>
                        {tr("변환")}
                      </Link>
                    </>
                  )}
                </div>
              </article>
            ))}
          </div>
        </section>
      ))}

      {shownCount > visibleCount && (
        <button
          type="button"
          className="btn-secondary"
          disabled={!loaded}
          onClick={() => setVisibleCount((n) => n + GALLERY_PAGE_SIZE)}
        >
          {tr("이미지 더 보기 (")}
          {Math.min(visibleCount, shown.length)} / {shownCount})
        </button>
      )}

      {openId && !open && original.error && (
        <div className="form-error">
          <p role="alert">{original.error}</p>
          <button type="button" className="btn-secondary btn-sm" onClick={original.retry}>
            {tr("다시 불러오기")}
          </button>
        </div>
      )}
      {open && (
        <Lightbox
          src={openUrl}
          loadError={original.error}
          onRetry={original.retry}
          title={tr(TOOL_LABEL[open.tool])}
          meta={`${open.width}×${open.height} · ${new Date(open.createdAt).toLocaleString(localeTag())}`}
          onClose={closeViewer}
          nav={
            openIndex < 0
              ? undefined
              : {
                  index: openIndex,
                  total: shownCount,
                  nextPending: !shown[openIndex + 1],
                  onPrev: () => setOpenId(shown[Math.max(0, openIndex - 1)].id),
                  onNext: () => {
                    const next = shown[openIndex + 1];
                    if (next) setOpenId(next.id);
                  },
                }
          }
          details={[
            { label: tr("프롬프트 / 설정"), value: open.prompt || "-" },
            ...(openCameraSummary ? [{ label: tr("카메라"), value: openCameraSummary }] : []),
            { label: tr("모델"), value: `${open.provider} · ${open.model}` },
            { label: tr("크기"), value: `${open.width} × ${open.height}px` },
            { label: tr("생성 시각"), value: new Date(open.createdAt).toLocaleString(localeTag()) },
          ]}
          actions={
            <>
              <button
                type="button"
                className="glass-btn"
                onClick={() =>
                  router.push(
                    canResume(open.projectId)
                      ? projectUrl(open.projectId)
                      : `/layers?from=${encodeURIComponent(open.id)}`,
                  )
                }
              >
                <Icons.Stack size={14} />{" "}
                {canResume(open.projectId) ? tr("레이어 프로젝트 이어하기") : tr("레이어로 분해")}
              </button>
              {openRecipe && open.tool !== "depth" && (
                <button
                  type="button"
                  className="glass-btn"
                  onClick={() =>
                    router.push(
                      open.tool === "generate"
                        ? `/generate?recipe=${encodeURIComponent(open.id)}`
                        : `/${open.tool}?from=${encodeURIComponent(open.id)}&recipe=${encodeURIComponent(open.id)}`,
                    )
                  }
                >
                  <Icons.Refresh size={14} />{" "}
                  {open.tool === "generate"
                    ? tr("이 설정으로 다시")
                    : open.tool === "scene3d"
                      ? tr("텍스트 설정으로 새 장면 열기")
                      : tr("이 결과에서 이어서 편집")}
                </button>
              )}
              {open.tool === "generate" && !openRecipe && open.prompt && (
                <button
                  type="button"
                  className="glass-btn"
                  onClick={() => router.push(`/generate?prompt=${encodeURIComponent(open.prompt)}`)}
                >
                  <Icons.Refresh size={14} /> {tr("다시 생성")}
                </button>
              )}
              <SendToMenu historyId={open.id} direction="down" />
              <button
                type="button"
                className="glass-btn"
                disabled={!original.item}
                onClick={() => {
                  const blob = original.item?.blob;
                  if (blob)
                    void save(blob, `archimaker-${open.id.slice(0, 8)}.${extensionFor(blob.type)}`);
                }}
              >
                <Icons.Download size={14} /> {tr("파일로 저장")}
              </button>
              <button type="button" className="glass-btn" onClick={() => void remove(open.id)}>
                <Icons.Trash size={14} /> {tr("삭제")}
              </button>
            </>
          }
        />
      )}
    </div>
  );
}
