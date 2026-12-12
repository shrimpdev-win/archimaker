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
export function useSaveImage() {
  const toast = useToast();
  return async (blob: Blob, fileName: string) => {
    if (!inDesktopApp()) {
      downloadBlob(blob, fileName);
      return;
    }
    try {
      const data = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
      const path = await call<string | null>("save_image", { fileName, data });
      if (path) {
        releaseSavedFile(blob);
        toast.success(translate("파일로 저장했습니다."));
      }
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error ? err.message : translate("저장하지 못했습니다."));
    }
  };
}
