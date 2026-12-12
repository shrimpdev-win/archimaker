"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { navItem } from "@/components/shell/nav";
import { Elapsed, formatElapsed } from "@/components/ui/controls";
import { type AppJob, cancelJob, dismissJob, useAllJobs } from "@/lib/client/jobStore";

const statusLabel = { running: "작업 중", done: "완료", cancelled: "취소됨", error: "실패" };

function JobRow({ job, onNavigate }: { job: AppJob; onNavigate?: () => void }) {
  const tr = useTranslate();
  const router = useRouter();
  const Icon = Icons[navItem(job.tool)?.icon ?? "Sparkles"];
  const running = job.status === "running";
  const detail = job.error || job.detail || tr("요청 처리");
  const action = running ? tr("취소") : tr("지우기");
  return (
    <div className="job-row" data-status={job.status}>
      <button
        type="button"
        className="job-open"
        data-tip={detail}
        onClick={() => {
          onNavigate?.();
          router.push(job.tool);
        }}
      >
        <Icon size={18} />
        <span className="job-text">
          <strong>
            {job.title}
            <span className="sr-only"> {tr("작업으로 이동")}</span>
          </strong>
          <span>{detail}</span>
        </span>
        <span className="job-status">
          <span>
            {running && <span className="spinner sm" />}
            {tr(statusLabel[job.status])}
          </span>
          {running ? (
            <Elapsed since={job.startedAt} />
          ) : (
            <span>
              {formatElapsed(
                Math.floor(((job.finishedAt ?? job.startedAt) - job.startedAt) / 1000),
              )}
            </span>
          )}
        </span>
      </button>
      <button
        type="button"
        className="btn-ghost btn-xs"
        aria-label={`${job.title} ${action}`}
        onClick={() => (running ? cancelJob(job.id) : dismissJob(job.id))}
      >
        {action}
      </button>
    </div>
  );
}

export function ActiveJobsButton() {
  const tr = useTranslate();
  const jobs = useAllJobs();
  const running = jobs.filter((j) => j.status === "running").length;
  const unread = jobs.filter((j) => j.unread);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const pathname = usePathname();

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector("button")?.focus();
    function outside(event: Event) {
      if (event.target instanceof Node && !wrap.current?.contains(event.target)) setOpen(false);
    }
    function onEscape(event: KeyboardEvent) {
      if (event.code !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", onEscape);
    };
  }, [open]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: keyboard shortcuts can navigate with the panel open
  useEffect(() => setOpen(false), [pathname]);

  if (!jobs.length && !open) return null;
  const label = running
    ? tr("작업 중 {0}", running)
    : unread.length
      ? tr("새 알림 {0}", unread.length)
      : tr("최근 작업");
  const failed = unread.some((j) => j.status === "error");
  return (
    <div ref={wrap} className="jobs-wrap">
      <button
        type="button"
        className="jobs-chip"
        ref={trigger}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-haspopup="dialog"
        data-live={Boolean(running || unread.length)}
        onClick={() => setOpen(!open)}
      >
        {running ? (
          <span className="spinner sm" />
        ) : failed ? (
          <Icons.Warning size={14} />
        ) : (
          <Icons.CheckCircle size={14} />
        )}
        {label}
      </button>
      {open && (
        <div className="jobs-panel" role="dialog" aria-label={tr("작업 현황")} id={id} ref={panel}>
          <div className="jobs-heading">
            <h2>{tr("작업 현황")}</h2>
            <button
              type="button"
              className="btn-icon"
              aria-label={tr("작업 현황 닫기")}
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
              }}
            >
              <Icons.X size={16} />
            </button>
          </div>
          {jobs.map((job) => (
            <JobRow key={job.id} job={job} onNavigate={() => setOpen(false)} />
          ))}
          {!jobs.length && <p className="hint">{tr("최근 작업이 없습니다.")}</p>}
        </div>
      )}
    </div>
  );
}

export function ActiveJobsBanner() {
  const tr = useTranslate();
  const jobs = useAllJobs().filter((job) => job.status === "running" || job.unread);
  const id = useId();
  if (!jobs.length) return null;
  return (
    <section className="jobs-banner" aria-labelledby={id}>
      <h2 id={id}>
        {jobs.some((job) => job.status === "running") ? tr("진행 중인 작업") : tr("새 작업 알림")}
      </h2>
      <div className="jobs-strip">
        {jobs.map((job) => (
          <JobRow key={job.id} job={job} />
        ))}
      </div>
    </section>
  );
}
