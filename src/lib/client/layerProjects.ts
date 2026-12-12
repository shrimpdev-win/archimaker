"use client";

import { useEffect, useReducer, useState } from "react";
import { z } from "zod";
import { requestPersistentStorage } from "@/lib/client/history";
import { checkedHistoryImage } from "@/lib/client/history-preview";
import { translate } from "@/lib/i18n";
import type { LayerPlanItem, LayerRole } from "@/lib/layers";
import {
  isDefaultEnvironment,
  normalizeSceneEnvironment,
  type SceneEnvironment,
  summarizeSceneEnvironment,
} from "@/lib/scene-env";
import { type ProviderId, ProviderIdSchema } from "@/lib/schemas";

export type StoredLayer = {
  id: string;
  name: string;
  role: LayerRole;
  blob: Blob;
  visible: boolean;
  opacity: number;
  offsetX: number;
  offsetY: number;
  coverage: number;
  usedMatting?: boolean;
  provider: ProviderId;
  model: string;
};

export type LayerProject = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  width: number;
  height: number;
  sourceBlob: Blob;
  previewBlob: Blob;
  thumbnail: Blob | null;
  plan: LayerPlanItem[];
  layers: StoredLayer[];
  env: SceneEnvironment;
};

export type LayerProjectPreview = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  width: number;
  height: number;
  thumbnail: Blob | null;
  layerCount: number;
  layerNames: string[];
  hasEnv: boolean;
  envSummary: string;
};

export type SaveLayerProjectInput = {
  id?: string; // if set, updates existing project (preserves createdAt)
  title: string;
  width: number;
  height: number;
  sourceBlob: Blob;
  previewBlob: Blob;
  plan: LayerPlanItem[];
  layers: StoredLayer[];
  env: SceneEnvironment;
};

const PROJECTS = "projects";
const PREVIEWS = "projectPreviews";
const CHANGE = "archimaker:layer-projects";
const timestamp = z.number().int().min(0).max(8.64e15);
const image = z
  .instanceof(Blob)
  .refine((b) => b.size > 0 && ["image/png", "image/jpeg", "image/webp"].includes(b.type));
const metadata = z.object({
  id: z.string().min(1).max(128),
  title: z.string().min(1),
  createdAt: timestamp,
  updatedAt: timestamp,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  thumbnail: image.nullable(),
});
const planItem = z.object({
  id: z.string().min(1),
  name: z.string(),
  role: z.enum(["background", "prop"]),
  description: z.string(),
});
const storedLayer = planItem.omit({ description: true }).extend({
  role: z.enum(["background", "prop", "polygon"]),
  blob: image.refine((b) => b.type === "image/png"),
  visible: z.boolean(),
  opacity: z.number().min(0).max(1),
  offsetX: z.number().int(),
  offsetY: z.number().int(),
  coverage: z.number().min(0).max(1),
  usedMatting: z.boolean().optional(),
  provider: ProviderIdSchema,
  model: z.string(),
});
const projectSchema = metadata.extend({
  sourceBlob: image,
  previewBlob: image,
  plan: z.array(planItem),
  layers: z.array(storedLayer),
  env: z.unknown().transform(normalizeSceneEnvironment),
});
export const layerEditCheckpoint = projectSchema
  .pick({
    id: true,
    updatedAt: true,
    title: true,
    plan: true,
    env: true,
  })
  .extend({
    layers: z
      .array(
        storedLayer.pick({
          id: true,
          name: true,
          visible: true,
          opacity: true,
          offsetX: true,
          offsetY: true,
        }),
      )
      .refine((items) => new Set(items.map((item) => item.id)).size === items.length),
  });
const previewSchema = metadata.extend({
  layerCount: z.number().int().nonnegative(),
  layerNames: z.array(z.string()),
  hasEnv: z.boolean(),
  envSummary: z.string(),
});

function openDb(): Promise<IDBDatabase> {
  void requestPersistentStorage();
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("archimaker-projects", 1);
    req.onupgradeneeded = () => {
      for (const name of [PROJECTS, PREVIEWS]) {
        const store = req.result.createObjectStore(name, { keyPath: "id" });
        store.createIndex("updatedAt", "updatedAt");
      }
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
}

// Close after each operation so version changes in another window never wait on an idle tab.
async function runTransaction<T>(
  stores: string[],
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const db = await openDb();
  try {
    const tx = db.transaction(stores, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () =>
        reject(tx.error ?? new Error(translate("레이어 프로젝트 저장소 작업이 중단되었습니다.")));
    });
    let result: T;
    try {
      result = await run(tx);
    } catch (err) {
      // A synchronous put() failure must also roll back the other store.
      if (!tx.error) tx.abort();
      await Promise.allSettled([done]);
      throw err;
    }
    await done;
    return result;
  } finally {
    db.close();
  }
}

function read<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let channel: BroadcastChannel | null = null;
let subscribers = 0;
function makeChannel() {
  if (typeof window.BroadcastChannel !== "function") return null;
  try {
    return new window.BroadcastChannel(CHANGE);
  } catch {
    console.warn("layer project cross-window notifications unavailable");
    return null;
  }
}

function notify() {
  window.dispatchEvent(new Event(CHANGE));
  const sender = channel ?? makeChannel();
  try {
    sender?.postMessage("changed");
  } catch {
    console.warn("layer project change could not be broadcast");
  } finally {
    if (sender !== channel) sender?.close();
  }
}

export function onLayerProjectsChange(cb: () => void): () => void {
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

// Include the asynchronous PNG preparation in the queue so a gallery export
// or deletion immediately after navigation observes the editor's last commit.
let editorWrites = Promise.resolve();
export function queueLayerProjectSave<T>(write: () => Promise<T>): Promise<T> {
  const result = editorWrites.then(write);
  editorWrites = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export async function saveLayerProject(input: SaveLayerProjectInput): Promise<LayerProject> {
  const { id } = input;
  const draft = projectSchema.safeParse({
    ...input,
    id: id ?? crypto.randomUUID(),
    createdAt: 0,
    updatedAt: 0,
    thumbnail: null,
  });
  if (!draft.success)
    throw new Error(translate("저장할 레이어 프로젝트 정보가 올바르지 않습니다."));
  const project = draft.data;
  const { width, height, previewBlob, env, layers } = project;
  // Use the same decoder and thumbnail limits as the gallery without manufacturing history metadata.
  try {
    project.thumbnail =
      (await checkedHistoryImage({ blob: previewBlob, width, height }, true))?.thumbnail ?? null;
  } catch {
    console.warn("layer project thumbnail unavailable");
  }
  await runTransaction([PROJECTS, PREVIEWS], "readwrite", async (tx) => {
    const store = tx.objectStore(PROJECTS);
    const previous = id ? await read(store.get(id)) : undefined;
    const now = Date.now();
    if (id && !previous) project.id = crypto.randomUUID();
    project.createdAt = timestamp.safeParse(previous?.createdAt).data ?? now;
    project.updatedAt = now;
    const preview: LayerProjectPreview = {
      ...metadata.parse(project),
      layerCount: layers.length,
      layerNames: layers.map((l) => l.name),
      hasEnv: !isDefaultEnvironment(env),
      envSummary: summarizeSceneEnvironment(env),
    };
    store.put(project);
    tx.objectStore(PREVIEWS).put(preview);
  });
  notify();
  return project;
}

export async function getLayerProject(id: string): Promise<LayerProject | undefined> {
  await editorWrites;
  const row = await runTransaction([PROJECTS], "readonly", (tx) =>
    read(tx.objectStore(PROJECTS).get(id)),
  );
  return projectSchema.safeParse(row).data;
}

export async function listLayerProjects(): Promise<LayerProjectPreview[]> {
  const rows: unknown[] = await runTransaction([PREVIEWS], "readonly", (tx) =>
    read(tx.objectStore(PREVIEWS).index("updatedAt").getAll()),
  );
  return rows.reverse().flatMap((row) => {
    const parsed = previewSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

export async function deleteLayerProject(id: string): Promise<void> {
  await editorWrites;
  await runTransaction([PROJECTS, PREVIEWS], "readwrite", async (tx) => {
    tx.objectStore(PROJECTS).delete(id);
    tx.objectStore(PREVIEWS).delete(id);
  });
  notify();
}

export function useLayerProjects() {
  const [projects, setProjects] = useState<LayerProjectPreview[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, retry] = useReducer((n: number) => n + 1, 0);
  useEffect(() => onLayerProjectsChange(retry), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh after commits and explicit retries
  useEffect(() => {
    let active = true;
    setLoaded(false);
    listLayerProjects().then(
      (next) => {
        if (!active) return;
        setProjects(next);
        setError(null);
        setLoaded(true);
      },
      () => {
        if (!active) return;
        setError(translate("레이어 프로젝트를 불러오지 못했습니다. 저장소 접근을 확인하세요."));
        setLoaded(true);
      },
    );
    return () => {
      active = false;
    };
  }, [revision]);
  return { projects, loaded, error, retry, remove: deleteLayerProject };
}
