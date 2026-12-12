"use client";

import Link from "next/link";
import { useEffect } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { EmptyState } from "@/components/ui/controls";

// Catches render errors inside a screen so the app shell (rail, app bar,
// status bar) stays usable. Results already saved to the gallery are safe.
export default function ErrorScreen({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const tr = useTranslate();
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="page">
      <EmptyState
        icon="Warning"
        title={tr("화면을 표시하는 중 문제가 생겼습니다")}
        actions={
          <>
            <button type="button" className="btn-primary btn-sm" onClick={() => retry()}>
              <Icons.Refresh size={14} /> {tr("다시 시도")}
            </button>
            <Link href="/" className="btn-secondary btn-sm">
              <Icons.Home size={14} /> {tr("홈으로")}
            </Link>
          </>
        }
      >
        {tr("화면을 다시 열거나 갤러리에서 저장된 결과와 미저장 결과를 확인하세요.")}
      </EmptyState>
    </div>
  );
}
