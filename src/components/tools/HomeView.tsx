"use client";

import Link from "next/link";
import { type IconName, Icons } from "@/components/Icon";
import { ActiveJobsBanner } from "@/components/shell/ActiveJobs";
import { useTranslate } from "@/components/shell/language";
import { navItem, shortcutFor } from "@/components/shell/nav";
import { useProvider } from "@/components/shell/ProviderContext";
import { ColumnChart, HBarList, SparkBars, StatTile } from "@/components/ui/charts";
import { Keys } from "@/components/ui/controls";
import { HeroAxonometric } from "@/components/ui/Illustrations";
import { useHistoryImage } from "@/hooks/useHistoryList";
import { type HistoryStats, useHistoryStats } from "@/hooks/useHistoryStats";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { useAnalysisRecords } from "@/lib/client/analysisRecords";
import { type HistoryTool, TOOL_LABEL } from "@/lib/client/history";
import { useLayerProjects } from "@/lib/client/layerProjects";
import { localeTag, translate } from "@/lib/i18n";

const TOOL_ORDER = [
  "/generate",
  "/scene3d",
  "/control",
  "/inpaint",
  "/transform",
  "/describe",
  "/layers",
  "/entourage",
];

const TOOL_TAGS: Record<string, string[]> = {
  "/generate": ["투시도·조감도", "카메라·구도", "프롬프트 강화"],
  "/scene3d": ["GLB·OBJ", "궤도 카메라", "2점 투시 보정"],
  "/control": ["Canny", "라인아트", "뎁스"],
  "/inpaint": ["브러시 마스크", "제거·교체", "원본 합성"],
  "/transform": ["시간대·계절", "재질", "시점 이동"],
  "/describe": ["양식 분석", "카메라 추출", "프롬프트"],
  "/layers": ["배경·소품", "조명·날씨", "PSD"],
  "/entourage": ["사람", "나무", "차량"],
};

const FLOWS: { title: string; icon: IconName; desc: string; steps: string[] }[] = [
  {
    title: "스케치를 실사 렌더로",
    icon: "Layers",
    desc: "손 스케치·매스 모형의 형태를 고정해 렌더하고, 아쉬운 부분만 다시 그립니다.",
    steps: ["/control", "/inpaint", "/gallery"],
  },
  {
    title: "3D 매스로 구도 잡기",
    icon: "CubeOpen",
    desc: "기본 매스나 모델로 앵글을 잡아 실사화한 뒤 시간대·계절을 바꿔 봅니다.",
    steps: ["/scene3d", "/transform", "/gallery"],
  },
  {
    title: "레퍼런스 재해석",
    icon: "DocText",
    desc: "참고 사진의 양식·구도를 추출해 새 설계 의도와 섞어 다시 생성합니다.",
    steps: ["/describe", "/generate", "/inpaint"],
  },
];

function relativeTime(ts: number, now: number): string {
  const sec = Math.max(0, Math.round((now - ts) / 1000));
  if (sec < 60) return translate("방금 전");
  const min = Math.round(sec / 60);
  if (min < 60) return translate("{0}분 전", min);
  const hr = Math.round(min / 60);
  if (hr < 24) return translate("{0}시간 전", hr);
  const day = Math.round(hr / 24);
  if (day < 30) return translate("{0}일 전", day);
  return new Date(ts).toLocaleDateString(localeTag());
}

function Dashboard({
  stats,
  error,
  now,
}: {
  stats: HistoryStats | null;
  error: string | null;
  now: number;
}) {
  const tr = useTranslate();
  if (error) return <div className="form-error">{error}</div>;
  if (!stats) {
    return (
      <div className="stat-row" aria-busy="true">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="stat">
            <span className="skeleton" style={{ height: 12, width: "40%" }} />
            <span className="skeleton" style={{ height: 26, width: "55%", marginTop: 12 }} />
          </div>
        ))}
      </div>
    );
  }

  const tools = (Object.keys(TOOL_LABEL) as HistoryTool[]).map((t) => ({
    key: t,
    label: tr(TOOL_LABEL[t]),
    value: stats.byTool[t] ?? 0,
  }));
  const ranked = [...tools].sort((a, b) => b.value - a.value);
  const top = ranked[0]?.value ? ranked[0] : null;
  const delta = stats.last7 - stats.prev7;
  const todayKey = stats.days.at(-1)?.date.getTime();

  return (
    <>
      <div className="stat-row">
        <StatTile
          icon="Stack"
          label={tr("전체 이미지")}
          value={stats.total.toLocaleString()}
          unit={tr("장")}
          foot={tr("이 PC의 갤러리에 보관 중")}
        />
        <StatTile
          icon="Chart"
          label={tr("최근 7일")}
          value={stats.last7.toLocaleString()}
          unit={tr("장")}
          foot={
            <>
              <span className={`delta ${delta > 0 ? "up" : delta < 0 ? "down" : "flat"}`}>
                {delta > 0 ? "▲" : delta < 0 ? "▼" : "–"} {Math.abs(delta)}
              </span>
              {tr("이전 7일 대비")}
            </>
          }
        >
          <SparkBars values={stats.days.map((d) => d.count)} current={7} />
        </StatTile>
        <StatTile
          icon="Bolt"
          label={tr("가장 많이 쓴 도구")}
          text
          value={top ? tr(top.label) : "—"}
          foot={
            top
              ? tr(
                  "{0}장 · 전체의 {1}%",
                  top.value,
                  Math.round((top.value / Math.max(1, stats.total)) * 100),
                )
              : tr("아직 기록이 없습니다")
          }
        />
        <StatTile
          icon="Clock"
          label={tr("마지막 작업")}
          text
          value={stats.lastAt ? relativeTime(stats.lastAt, now) : "—"}
          foot={
            stats.lastAt
              ? new Date(stats.lastAt).toLocaleString(localeTag(), {
                  month: "long",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })
              : tr("첫 이미지를 만들어 보세요")
          }
        />
      </div>
      <div className="dash-grid">
        <ColumnChart
          title={tr("최근 14일 생성량")}
          subtitle={tr("하루 단위 · 14일 합계 {0}장", stats.last7 + stats.prev7)}
          unit={tr("장")}
          data={stats.days.map((d) => ({
            key: String(d.date.getTime()),
            label: String(d.date.getDate()),
            full: d.date.toLocaleDateString(localeTag(), {
              month: "long",
              day: "numeric",
              weekday: "short",
            }),
            value: d.count,
            emphasis: d.date.getTime() === todayKey,
          }))}
        />
        <HBarList
          title={tr("도구별 사용")}
          subtitle={tr("전체 기간 · 생성 장수")}
          unit={tr("장")}
          rows={ranked}
        />
      </div>
    </>
  );
}

function RecentThumbnail({ thumbnail }: { thumbnail: Blob | null }) {
  const tr = useTranslate();
  const url = useHistoryImage(thumbnail ?? undefined);
  if (!url)
    return thumbnail ? null : (
      <span className="hint" style={{ display: "grid", height: "100%", placeItems: "center" }}>
        {tr("미리보기 없음")}
      </span>
    );
  // biome-ignore lint/performance/noImgElement: local gallery thumbnail
  return <img src={url} alt="" loading="lazy" />;
}

export function HomeView() {
  const tr = useTranslate();
  const now = useMinuteClock();
  const { loaded, desktop, providers } = useProvider();
  const needsSetup = loaded && desktop && providers.every((p) => !p.textReady && !p.loading);
  const { stats, recent: entries, error, recentError } = useHistoryStats(6);
  const { projects, error: projectError, retry, loaded: projectsLoaded } = useLayerProjects();
  const {
    records: [latestAnalysis],
  } = useAnalysisRecords();
  const tools = TOOL_ORDER.flatMap((href) => {
    const it = navItem(href);
    return it ? [it] : [];
  });

  return (
    <div className="page">
      <ActiveJobsBanner />
      <section className="home-hero">
        <HeroAxonometric className="home-hero-art" />
        <h1>{tr("스케치에서 렌더까지, 한 화면에서")}</h1>
        <p>{tr("글·사진·스케치·3D 모델로 건축 이미지를 만들고 고칩니다.")}</p>
        <div className="hero-cta">
          {needsSetup ? (
            <Link
              prefetch={false}
              href="/settings#codex"
              className="btn-primary"
              style={{ whiteSpace: "normal" }}
            >
              {tr("AI 연결 시작하기 (API 키 또는 구독 CLI)")}
            </Link>
          ) : (
            <Link prefetch={false} href="/generate" className="btn-primary">
              <Icons.Sparkles size={16} /> {tr("텍스트로 생성")}
            </Link>
          )}
          <Link prefetch={false} href="/scene3d" className="btn-secondary">
            <Icons.CubeOpen size={16} /> {tr("3D 모델로")}
          </Link>
          <Link prefetch={false} href="/control" className="btn-secondary">
            <Icons.Layers size={16} /> {tr("스케치를 실사로")}
          </Link>
        </div>
      </section>

      {projectError && (
        <div className="form-error">
          <p role="status">{projectError}</p>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={!projectsLoaded}
            onClick={retry}
          >
            {tr("다시 불러오기")}
          </button>
        </div>
      )}
      {projects.length > 0 && (
        <section aria-label={tr("최근 레이어 프로젝트 이어하기")}>
          <div className="block-head layer-project-head">
            <h2>{tr("최근 레이어 프로젝트 이어하기")}</h2>
            <Link prefetch={false} href="/gallery" className="btn-ghost btn-sm">
              {tr("전체 보기")} <Icons.Chevron size={13} />
            </Link>
          </div>
          <div className="layer-project-grid recent-projects">
            {projects.slice(0, 4).map((p) => (
              <Link
                prefetch={false}
                key={p.id}
                href={`/layers?project=${encodeURIComponent(p.id)}`}
                className="recent-project"
              >
                <span className="layer-project-cover">
                  <RecentThumbnail thumbnail={p.thumbnail} />
                </span>
                <span className="recent-project-text">
                  <strong title={p.title}>{p.title}</strong>
                  <span>
                    {tr("레이어")} {p.layerCount}
                    {tr("개 ·")} {relativeTime(p.updatedAt, now)}
                  </span>
                </span>
                <Icons.ArrowRight size={15} />
              </Link>
            ))}
          </div>
        </section>
      )}

      <div className="block-head">
        <div>
          <h2>{tr("도구")}</h2>
        </div>
      </div>
      <div className="tool-grid">
        {tools.map((t) => {
          const I = Icons[t.icon];
          const key = shortcutFor(t.href);
          return (
            <Link prefetch={false} key={t.href} href={t.href} className="tool-card">
              <span className="tool-card-top">
                <span className="tool-card-ico">
                  <I size={19} />
                </span>
              </span>
              <h3>{tr(t.label)}</h3>
              <p>{tr(t.desc)}</p>
              <span className="tool-card-foot">
                {(TOOL_TAGS[t.href] ?? []).map((tag) => (
                  <span key={tag} className="tag">
                    {tr(tag)}
                  </span>
                ))}
                {key && (
                  <span style={{ marginLeft: "auto" }}>
                    <Keys keys={["Ctrl", key]} />
                  </span>
                )}
                <Icons.ArrowRight size={15} className="tool-card-go" />
              </span>
            </Link>
          );
        })}
      </div>

      <div className="block-head">
        <div>
          <h2>{tr("작업 현황")}</h2>
        </div>
        <div className="analysis-shortcuts">
          {latestAnalysis && (
            <Link
              prefetch={false}
              href={`/describe?analysis=${encodeURIComponent(latestAnalysis.id)}`}
              className="btn-ghost btn-sm"
              data-tip={latestAnalysis.result.summary}
            >
              <Icons.DocText size={14} /> {tr("최근 분석 리포트")}
            </Link>
          )}
          <Link prefetch={false} href="/gallery" className="btn-ghost btn-sm">
            {tr("갤러리 열기")} <Icons.Chevron size={13} />
          </Link>
        </div>
      </div>
      <Dashboard stats={stats} error={error} now={now} />

      {(entries.length > 0 || recentError) && (
        <>
          <div className="block-head">
            <div>
              <h2>{tr("최근 작업")}</h2>
            </div>
            <Link prefetch={false} href="/gallery" className="btn-ghost btn-sm">
              {tr("전체 보기")} <Icons.Chevron size={13} />
            </Link>
          </div>
          {recentError && (
            <div className="form-error" role="status">
              {recentError}
            </div>
          )}
          <div className="thumb-grid">
            {entries.map((e) => (
              <Link
                prefetch={false}
                key={e.id}
                href={`/gallery?open=${encodeURIComponent(e.id)}`}
                className="thumb"
                data-tip={e.prompt || undefined}
                aria-label={tr(
                  "{0} · {1} 갤러리에서 열기",
                  tr(TOOL_LABEL[e.tool]),
                  e.prompt || relativeTime(e.createdAt, now),
                )}
              >
                <RecentThumbnail thumbnail={e.thumbnail} />
                <span className="badge badge-glass">{tr(TOOL_LABEL[e.tool])}</span>
                <span className="thumb-meta">{relativeTime(e.createdAt, now)}</span>
              </Link>
            ))}
          </div>
        </>
      )}

      <div className="block-head">
        <div>
          <h2>{tr("추천 워크플로")}</h2>
        </div>
      </div>
      <div className="flow-grid">
        {FLOWS.map((f) => {
          const FI = Icons[f.icon];
          return (
            <div key={f.title} className="flow-card">
              <div className="flow-title">
                <FI size={16} /> {tr(f.title)}
              </div>
              <p className="flow-desc">{tr(f.desc)}</p>
              <div className="flow-steps">
                {f.steps.map((href, i) => {
                  const it = navItem(href);
                  if (!it) return null;
                  const SI = Icons[it.icon];
                  return (
                    <span key={href} style={{ display: "contents" }}>
                      {i > 0 && <Icons.Chevron size={13} className="flow-arrow" />}
                      <Link prefetch={false} href={href} className="flow-step">
                        <SI size={14} /> {tr(it.short)}
                      </Link>
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
