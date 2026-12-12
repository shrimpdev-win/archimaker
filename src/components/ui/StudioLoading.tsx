"use client";

import { useTranslate } from "@/components/shell/language";
export function StudioLoading({ label }: { label: string }) {
  const tr = useTranslate();
  return (
    <div className="page">
      <p role="status" className="settings-inline">
        <span className="spinner sm" aria-hidden="true" /> {tr(label)} {tr("화면을 여는 중…")}
      </p>
    </div>
  );
}
