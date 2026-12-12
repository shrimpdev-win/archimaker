"use client";

import Link from "next/link";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { EmptyState } from "@/components/ui/controls";
import { ArtCompose } from "@/components/ui/Illustrations";

// Shown for links to screens that don't exist (e.g. an old bookmark).
export default function NotFound() {
  const tr = useTranslate();
  return (
    <div className="page">
      <EmptyState
        art={<ArtCompose />}
        title={tr("찾는 화면이 없습니다")}
        actions={
          <>
            <Link href="/" className="btn-primary btn-sm">
              <Icons.Home size={14} /> {tr("홈으로")}
            </Link>
            <Link href="/gallery" className="btn-secondary btn-sm">
              <Icons.Grid size={14} /> {tr("갤러리 열기")}
            </Link>
          </>
        }
      >
        {tr(
          "주소가 바뀌었거나 없어진 화면입니다. 왼쪽 도구 레일이나 Ctrl+K로 원하는 도구를 여세요.",
        )}
      </EmptyState>
    </div>
  );
}
