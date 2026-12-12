"use client";

import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { useSaveImage } from "@/hooks/useSaveImage";
import { useUnsavedResults } from "@/hooks/useUnsavedResults";
import { TOOL_LABEL } from "@/lib/client/history";

export function UnsavedResults({ blobs }: { blobs?: readonly Blob[] }) {
  const tr = useTranslate();
  const files = useUnsavedResults();
  const save = useSaveImage();
  const shown = blobs ? files.filter((f) => blobs.includes(f.blob)) : files;
  if (!shown.length) return null;
  return (
    <section className="notice" aria-label={tr("미저장 결과")}>
      <Icons.Warning size={18} />
      <div>
        <strong>
          {tr("갤러리에 저장하지 못한 결과")} {shown.length}
          {tr("장")}
        </strong>
        <p>
          {tr(
            "앱을 닫기 전에 파일로 저장하세요. 다른 도구로 이동해도 이번 세션의 갤러리에서 저장할 수 있습니다.",
          )}
        </p>
        {shown.map((file, i) => (
          <div key={file.key} className="settings-inline">
            <span>
              {tr(TOOL_LABEL[file.tool])} · {file.reason}
            </span>
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() => void save(file.blob, file.name)}
            >
              <Icons.Download size={14} />{" "}
              {shown.length > 1 ? tr("결과 {0} 파일로 저장", i + 1) : tr("파일로 저장")}
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
