"use client";

import { useToast } from "@/components/shell/Toast";
import { releaseSavedFile } from "@/hooks/useUnsavedResults";
import { call, inDesktopApp } from "@/lib/ai/tauri";
import { bytesToBase64 } from "@/lib/client/bytes";
import { downloadBlob } from "@/lib/client/image";
import { translate } from "@/lib/i18n";

// In the desktop app, saving goes through a native "Save as" dialog owned by
// Rust (the webview can't pick paths itself). In a plain browser (dev), fall
// back to an <a download>.
type SaveImage<T> = (blob: Blob, fileName: string) => Promise<T>;

// Existing action callbacks expect Promise<void>. Consumers that clear
// unsaved work must explicitly request a confirmed write.
export function useSaveImage(options: { reportCompletion: true }): SaveImage<boolean>;
export function useSaveImage(): SaveImage<void>;
export function useSaveImage(options?: { reportCompletion: true }) {
  const toast = useToast();
  const save: SaveImage<boolean> = async (blob, fileName) => {
    try {
      if (!inDesktopApp()) {
        downloadBlob(blob, fileName);
        // An anchor download has no completion or cancellation signal.
        return false;
      }
      const data = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
      const path = await call<string | null>("save_image", { fileName, data });
      if (!path) return false;
      releaseSavedFile(blob);
      toast.success(translate("파일로 저장했습니다."));
      return true;
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error ? err.message : translate("저장하지 못했습니다."));
      return false;
    }
  };
  if (options?.reportCompletion) return save;
  return async (blob: Blob, fileName: string) => {
    await save(blob, fileName);
  };
}
