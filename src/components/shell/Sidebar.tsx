"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { isActive, NAV, type NavItem, shortcutFor } from "@/components/shell/nav";
import { useToolJobs } from "@/lib/client/jobStore";

function RailLink({ item, active }: { item: NavItem; active: boolean }) {
  const tr = useTranslate();
  const I = Icons[item.icon];
  const key = shortcutFor(item.href);
  const jobs = useToolJobs(item.href);
  const running = jobs.some((job) => job.status === "running");
  const unread = jobs.find((job) => job.unread);
  const status = running
    ? tr("작업 중")
    : unread?.status === "error"
      ? tr("작업 실패")
      : unread
        ? tr("작업 완료")
        : "";
  const suffix = status ? ` · ${status}` : "";
  const label = tr(item.label).includes(tr(item.short))
    ? tr(item.label)
    : `${tr(item.short)}: ${tr(item.label)}`;
  return (
    <Link
      prefetch={false}
      href={item.href}
      className={`rail-item ${active ? "active" : ""}`}
      aria-label={label + suffix}
      aria-current={active ? "page" : undefined}
      data-tip={`${tr(item.label)}${suffix}${key ? ` · Ctrl+${key}` : ""} — ${tr(item.desc)}`}
      data-tip-pos="right"
    >
      <I />
      {status && (
        <span
          className="rail-job"
          data-status={running ? "running" : unread?.status}
          aria-hidden="true"
        />
      )}
      <span className="rail-label">{tr(item.short)}</span>
    </Link>
  );
}

// Vertical tool rail. Settings lives behind the titlebar gear, so the rail
// holds tools only; sections are separated by a hairline.
export function Sidebar() {
  const tr = useTranslate();
  const pathname = usePathname();
  const tools = NAV.filter((s) => s.title !== "시스템");

  return (
    <nav className="rail" aria-label={tr("도구")}>
      {tools.map((section, i) => (
        <Fragment key={section.title}>
          {i > 0 && <span className="rail-sep" aria-hidden="true" />}
          {section.items.map((it) => (
            <RailLink key={it.href} item={it} active={isActive(pathname, it.href)} />
          ))}
        </Fragment>
      ))}
    </nav>
  );
}
