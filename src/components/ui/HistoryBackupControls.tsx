"use client";

import { useRef, useState } from "react";
import { Icons } from "@/components/Icon";
import { useTranslate } from "@/components/shell/language";
import { useToast } from "@/components/shell/Toast";
import {
  exportHistoryBackup,
  HistoryBackupLimitError,
  importHistoryBackup,
  isDbBlockedError,
  isQuotaError,
  MAX_BACKUP_JSON_BYTES,
} from "@/lib/client/history";
import { downloadBlob } from "@/lib/client/image";

export function HistoryBackupControls() {
  const tr = useTranslate();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"export" | "import" | null>(null);
  const [message, setMessage] = useState("");

  const transfer = async (file?: File) => {
    setBusy(file ? "import" : "export");
    setMessage("");
    try {
      if (file) {
        if (file.size > MAX_BACKUP_JSON_BYTES) throw new HistoryBackupLimitError();
        const { imported, skippedDuplicate, skippedInvalid } = await importHistoryBackup(
          await file.text(),
        );
        setMessage(
          tr(
            "복원 완료 · 추가 {0}장 · 중복 {1}장 · 읽을 수 없는 항목 {2}개",
            imported,
            skippedDuplicate,
            skippedInvalid,
          ),
        );
      } else {
        const { json, exportedCount, skippedCorrupt } = await exportHistoryBackup();
        const day = new Date().toISOString().slice(0, 10);
        downloadBlob(
          new Blob([json], { type: "application/json" }),
          `archimaker-gallery-${day}.json`,
        );
        setMessage(
          tr(
            "백업 다운로드 요청 · {0}장{1}",
            exportedCount,
            skippedCorrupt ? ` ${tr("· 손상된 항목 {0}개 제외", skippedCorrupt)}` : "",
          ),
        );
      }
    } catch (err) {
      const reason =
        err instanceof Error && "code" in err && err.code === "backup_limit"
          ? err.message
          : isQuotaError(err)
            ? tr("저장 공간이 부족합니다. 공간을 확보한 뒤 다시 시도하세요.")
            : isDbBlockedError(err)
              ? tr("다른 ArchiMaker 창을 닫고 다시 시도하세요.")
              : file
                ? tr("갤러리 백업 JSON 파일을 확인하고 다시 시도하세요.")
                : tr("갤러리를 읽지 못했습니다. 다시 시도하세요.");
      setMessage(reason);
      toast.error(reason);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="history-transfer">
      <div className="settings-inline">
        <button
          type="button"
          className="btn-secondary btn-sm"
          disabled={busy !== null}
          onClick={() => void transfer()}
        >
          <Icons.Download size={14} /> {busy === "export" ? tr("백업 준비 중…") : tr("갤러리 백업")}
        </button>
        <button
          type="button"
          className="btn-secondary btn-sm"
          disabled={busy !== null}
          onClick={() => input.current?.click()}
        >
          <Icons.Upload size={14} /> {busy === "import" ? tr("복원 중…") : tr("백업 복원")}
        </button>
      </div>
      <input
        ref={input}
        hidden
        type="file"
        accept=".json,application/json"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void transfer(file);
        }}
      />
      <span className="hint" role="status">
        {message}
      </span>
    </div>
  );
}
