"use client";

import { useSyncExternalStore } from "react";
import type { HistoryTool } from "@/lib/client/history";

type UnsavedFile = { key: string; blob: Blob; name: string; reason: string; tool: HistoryTool };
const empty: readonly UnsavedFile[] = [];
let files = empty;
const listeners = new Set<() => void>();
const snapshot = () => files;
const serverSnapshot = () => empty;

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

// Keep the only copy across tool navigation, including a failed write that
// finishes after the studio unmounts. No secret or image goes to Web Storage.
export function retainUnsavedFile(file: UnsavedFile) {
  files = [...files, file];
  for (const cb of listeners) cb();
}

export function releaseSavedFile(blob: Blob) {
  if (!files.some((file) => file.blob === blob)) return;
  files = files.filter((file) => file.blob !== blob);
  for (const cb of listeners) cb();
}

export function useUnsavedResults() {
  return useSyncExternalStore(subscribe, snapshot, serverSnapshot);
}
