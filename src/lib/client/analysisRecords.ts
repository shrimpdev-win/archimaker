"use client";

import { useEffect, useReducer, useState } from "react";
import { z } from "zod";
import { extractedToCameraSpec } from "@/lib/camera/extract";
import { summarizeCamera } from "@/lib/camera/spec";
import { requestPersistentStorage } from "@/lib/client/history";
import { makeHistoryThumbnail } from "@/lib/client/history-preview";
import { translate } from "@/lib/i18n";
import { DescribeResultSchema, ProviderIdSchema } from "@/lib/schemas";

const RECORDS = "analyses";
const PREVIEWS = "analysisPreviews";
const CHANGE = "archimaker:analyses";
const image = z
  .instanceof(Blob)
  .refine((blob) => blob.size > 0 && ["image/jpeg", "image/png", "image/webp"].includes(blob.type));
const metadata = z.object({
  id: z.string().min(1).max(128),
  createdAt: z.number().int().min(0).max(8.64e15),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  language: z.enum(["ko", "en"]),
  provider: ProviderIdSchema,
  model: z.string(),
  thumbnail: image.nullable(),
  result: DescribeResultSchema,
});
const recordSchema = metadata.extend({ sourceBlob: image });
const previewSchema = metadata.extend({ cameraSummary: z.string() });
export type AnalysisRecord = z.infer<typeof recordSchema>;
export type AnalysisPreview = Omit<AnalysisRecord, "sourceBlob"> & { cameraSummary: string };

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("archimaker-analyses", 1);
    request.onupgradeneeded = () => {
      for (const name of [RECORDS, PREVIEWS]) {
        const store = request.result.createObjectStore(name, { keyPath: "id" });
        store.createIndex("createdAt", "createdAt");
      }
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

// Schedule both writes synchronously and expose results only after commit.
async function transact<T>(
  stores: string[],
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      tx.onabort = () =>
        reject(tx.error ?? new Error(translate("분석 기록 작업이 중단되었습니다.")));
      try {
        const request = run(tx);
        tx.oncomplete = () => resolve(request.result);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

let channel: BroadcastChannel | null = null;
let subscribers = 0;

function makeChannel() {
  if (typeof window.BroadcastChannel !== "function") return null;
  try {
    return new window.BroadcastChannel(CHANGE);
  } catch {
    console.warn("analysis cross-window notifications unavailable");
    return null;
  }
}

function notify() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(CHANGE));
  const sender = channel ?? makeChannel();
  try {
    sender?.postMessage("changed");
  } catch {
    console.warn("analysis change could not be broadcast");
  } finally {
    if (sender !== channel) sender?.close();
  }
}

export function onAnalysisRecordsChange(cb: () => void): () => void {
  if (++subscribers === 1) {
    channel = makeChannel();
    if (channel)
      channel.onmessage = (event) => {
        if (event.data === "changed") window.dispatchEvent(new Event(CHANGE));
      };
  }
  const listener = () => cb();
  window.addEventListener(CHANGE, listener);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    window.removeEventListener(CHANGE, listener);
    if (--subscribers === 0) {
      channel?.close();
      channel = null;
    }
  };
}

export async function saveAnalysisRecord(
  input: Omit<AnalysisRecord, "id" | "createdAt" | "thumbnail">,
): Promise<AnalysisRecord> {
  const record = recordSchema.parse({
    ...input,
    id: crypto.randomUUID(),
    createdAt: Date.now(),
    thumbnail: null,
  });
  void requestPersistentStorage();
  const { sourceBlob, ...preview } = record;
  // The thumbnail helper takes a HistoryItem. This adapter never writes to image history.
  record.thumbnail = await makeHistoryThumbnail({
    ...preview,
    tool: "generate",
    prompt: record.result.promptEn,
    blob: sourceBlob,
  });
  const card: AnalysisPreview = {
    ...preview,
    thumbnail: record.thumbnail,
    cameraSummary: summarizeCamera(extractedToCameraSpec(record.result.cameraSpec)),
  };
  await transact([RECORDS, PREVIEWS], "readwrite", (tx) => {
    tx.objectStore(RECORDS).add(record);
    return tx.objectStore(PREVIEWS).add(card);
  });
  notify();
  return record;
}

export async function getAnalysisRecord(id: string): Promise<AnalysisRecord | undefined> {
  const row: unknown = await transact([RECORDS], "readonly", (tx) =>
    tx.objectStore(RECORDS).get(id),
  );
  return recordSchema.safeParse(row).data;
}

export async function listAnalysisRecords(): Promise<AnalysisPreview[]> {
  const rows: unknown[] = await transact([PREVIEWS], "readonly", (tx) =>
    tx.objectStore(PREVIEWS).index("createdAt").getAll(),
  );
  return rows.reverse().flatMap((row) => {
    const parsed = previewSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

export async function deleteAnalysisRecord(id: string): Promise<void> {
  await transact([RECORDS, PREVIEWS], "readwrite", (tx) => {
    tx.objectStore(RECORDS).delete(id);
    return tx.objectStore(PREVIEWS).delete(id);
  });
  notify();
}

export function useAnalysisRecords() {
  const [records, setRecords] = useState<AnalysisPreview[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, retry] = useReducer((n: number) => n + 1, 0);
  useEffect(() => onAnalysisRecordsChange(retry), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload after commits and manual retries
  useEffect(() => {
    let active = true;
    setLoaded(false);
    listAnalysisRecords().then(
      (next) => {
        if (!active) return;
        setRecords(next);
        setError(null);
        setLoaded(true);
      },
      () => {
        if (!active) return;
        setError(translate("분석 기록을 불러오지 못했습니다. 저장소 접근을 확인하세요."));
        setLoaded(true);
      },
    );
    return () => {
      active = false;
    };
  }, [revision]);
  return { records, loaded, error, retry, remove: deleteAnalysisRecord };
}
