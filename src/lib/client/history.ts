"use client";

import { z } from "zod";
import {
  type CameraSpec,
  type GuideMode,
  type GuideSource,
  normalizeCamera,
} from "@/lib/camera/spec";
import { bytesToBase64 } from "@/lib/client/bytes";
import {
  checkedHistoryImage,
  type HistoryPageCursor,
  type HistoryPreview,
  makeHistoryThumbnail,
} from "@/lib/client/history-preview";
import { base64ToBlob } from "@/lib/client/image";
import { translate } from "@/lib/i18n";
import { MAX_IMAGE_BYTES } from "@/lib/image/budget";
import {
  ASPECT_RATIOS,
  type AspectRatio,
  PRESET_IDS,
  QUALITIES,
  QUALITY_IDS,
  type Quality,
} from "@/lib/presets";
import { OrbitValuesSchema, type ProviderId, ProviderIdSchema, ViewSchema } from "@/lib/schemas";

// Generated images are kept in the browser (IndexedDB) rather than on the
// server: no storage service to run, and images never leave the user's
// machine except to the model provider. Trade-off: history is per-browser.

export type HistoryTool =
  | "generate"
  | "scene3d"
  | "inpaint"
  | "control"
  | "transform"
  | "layers"
  | "depth";

export const TOOL_LABEL: Record<HistoryTool, string> = {
  generate: "텍스트→이미지",
  scene3d: "3D 스튜디오",
  inpaint: "마스킹 편집",
  control: "구조 제어",
  transform: "변환",
  layers: "레이어 분해",
  depth: "뎁스 맵",
};

export type GenerateRecipe = {
  v: 1;
  prompt: string;
  promptMode: "compose" | "raw";
  buildingType?: string;
  view?: string;
  style?: string;
  lighting?: string;
  camera?: CameraSpec;
  aspectRatio: AspectRatio;
  quality: Quality;
  guide?: GuideMode;
  guideSource?: GuideSource;
};

export type HistoryItem = {
  id: string;
  createdAt: number;
  tool: HistoryTool;
  prompt: string;
  provider: ProviderId;
  model: string;
  blob: Blob;
  width: number;
  height: number;
  recipe?: GenerateRecipe;
  projectId?: string;
};

export type NewHistoryItem = Omit<HistoryItem, "id" | "createdAt">;
export type HistoryEntry = HistoryItem;
export type HistoryListResult = { entries: HistoryEntry[]; corruptCount: number };
export type HistoryBackupResult = { exportedCount: number; skippedCorrupt: number; json: string };
export type HistoryImportResult = {
  imported: number;
  skippedDuplicate: number;
  skippedInvalid: number;
};
export type { HistoryPageCursor, HistoryPreview } from "@/lib/client/history-preview";

const BaseRecipeEnvelopeSchema = z.object({
  v: z.literal(1),
  prompt: z.string().min(1),
});

function pickValid<T>(schema: z.ZodType<T>, val: unknown): T | undefined {
  const r = schema.safeParse(val);
  return r.success ? r.data : undefined;
}

function parsePartialCamera(raw: unknown): CameraSpec | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const spec: CameraSpec = {};

  const proj = pickValid(z.enum(PRESET_IDS.cameraProjection), obj.projection);
  const height = pickValid(z.enum(PRESET_IDS.cameraHeight), obj.height);
  const azimuth = pickValid(z.enum(PRESET_IDS.cameraAzimuth), obj.azimuth);
  const lens = pickValid(z.enum(PRESET_IDS.cameraLens), obj.lens);
  const distance = pickValid(z.enum(PRESET_IDS.cameraDistance), obj.distance);
  const composition = pickValid(z.enum(PRESET_IDS.cameraComposition), obj.composition);
  const verticals = pickValid(z.enum(PRESET_IDS.cameraVerticals), obj.verticals);
  const orbit = pickValid(OrbitValuesSchema, obj.orbit);

  if (proj) spec.projection = proj;
  if (height) spec.height = height;
  if (azimuth) spec.azimuth = azimuth;
  if (lens) spec.lens = lens;
  if (distance) spec.distance = distance;
  if (composition) spec.composition = composition;
  if (verticals) spec.verticals = verticals;
  if (orbit) spec.orbit = orbit;

  const normalized = normalizeCamera(spec);
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

/**
 * Validates a stored recipe from IndexedDB. Unknown preset IDs in optional
 * fields are stripped rather than failing the whole recipe, while completely
 * malformed values return `undefined`.
 */
export function parseRecipe(raw: unknown): GenerateRecipe | undefined {
  const base = BaseRecipeEnvelopeSchema.safeParse(raw);
  if (!base.success) return undefined;

  const obj = raw as Record<string, unknown>;
  const promptMode = pickValid(z.enum(["compose", "raw"]), obj.promptMode) ?? "compose";
  const aspectRatio = pickValid(z.enum(ASPECT_RATIOS), obj.aspectRatio) ?? "16:9";
  const quality = pickValid(z.enum(QUALITY_IDS), obj.quality) ?? QUALITIES[1].id;

  const recipe: GenerateRecipe = {
    v: 1,
    prompt: base.data.prompt,
    promptMode,
    aspectRatio,
    quality,
  };

  const buildingType = pickValid(z.enum(PRESET_IDS.buildingType), obj.buildingType);
  const view = pickValid(ViewSchema, obj.view);
  const style = pickValid(z.enum(PRESET_IDS.style), obj.style);
  const lighting = pickValid(z.enum(PRESET_IDS.lighting), obj.lighting);
  const camera = parsePartialCamera(obj.camera);
  const guide = pickValid(z.enum(["off", "balanced", "strict"]), obj.guide);
  const guideSource = pickValid(z.enum(["generated", "photo-edges", "photo"]), obj.guideSource);

  if (buildingType) recipe.buildingType = buildingType;
  if (view) recipe.view = view;
  if (style) recipe.style = style;
  if (lighting) recipe.lighting = lighting;
  if (camera) recipe.camera = camera;
  if (guide) recipe.guide = guide;
  if (guideSource) recipe.guideSource = guideSource;

  return recipe;
}

const DB_NAME = "archimaker";
const DB_VERSION = 2;
const STORE = "history";
const PREVIEWS = "historyPreviews";
const CHANGE_EVENT = "archimaker:history";

const MetadataSchema = z.object({
  id: z.string().min(1),
  createdAt: z.number().int().min(0).max(8.64e15),
  tool: z.enum(["generate", "scene3d", "inpaint", "control", "transform", "layers", "depth"]),
  projectId: z.string().min(1).max(128).optional(),
  prompt: z.string(),
  model: z.string(),
  provider: ProviderIdSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  recipe: z.unknown().optional().transform(parseRecipe),
});

const imageMimes = new Set(["image/png", "image/jpeg", "image/webp"]);
function readItem(value: unknown): HistoryItem | undefined {
  const result = MetadataSchema.safeParse(value);
  if (!result.success || !value || typeof value !== "object" || !("blob" in value)) return;
  const blob = value.blob;
  if (!(blob instanceof Blob) || !blob.size || !imageMimes.has(blob.type)) return;
  return { ...result.data, blob };
}

const errorNamed = (err: unknown, name: string) =>
  !!err && typeof err === "object" && "name" in err && err.name === name;
export function isQuotaError(err: unknown): boolean {
  return errorNamed(err, "QuotaExceededError");
}
export function isDbBlockedError(err: unknown): boolean {
  return errorNamed(err, "GalleryBlockedError");
}

let dbPromise: Promise<IDBDatabase> | null = null;

export type StorageProtection = "on" | "off" | "unsupported";

let persistPromise: Promise<StorageProtection> | null = null;

/**
 * Asks the webview to exempt this app's storage from automatic eviction when
 * the disk runs low. The gallery is the only copy of every result, so this
 * runs when the gallery database is first opened. The browser decides
 * without a prompt; the outcome is shown in Settings rather than assumed.
 */
export function requestPersistentStorage(): Promise<StorageProtection> {
  if (persistPromise) return persistPromise;
  const storage = typeof navigator === "undefined" ? undefined : navigator.storage;
  if (typeof storage?.persist !== "function" || typeof storage.persisted !== "function") {
    persistPromise = Promise.resolve("unsupported");
    return persistPromise;
  }
  persistPromise = (async (): Promise<StorageProtection> => {
    if (await storage.persisted()) return "on";
    return (await storage.persist()) ? "on" : "off";
  })().catch((err: unknown) => {
    console.warn("persistent storage request failed", err);
    // Not cached: a later call (e.g. opening Settings) asks again.
    persistPromise = null;
    return "off";
  });
  return persistPromise;
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  void requestPersistentStorage();
  const forget = () => {
    if (dbPromise === opening) dbPromise = null;
  };
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    let blocked = false;
    req.onupgradeneeded = () => {
      const db = req.result;
      const store = db.objectStoreNames.contains(STORE)
        ? (req.transaction as IDBTransaction).objectStore(STORE)
        : db.createObjectStore(STORE, { keyPath: "id" });
      if (!store.indexNames.contains("createdAt")) store.createIndex("createdAt", "createdAt");
      if (!db.objectStoreNames.contains(PREVIEWS)) {
        const previews = db.createObjectStore(PREVIEWS, { keyPath: "id" });
        previews.createIndex("order", ["createdAt", "id"]);
        previews.createIndex("activity", ["createdAt", "tool"]);
        // Migrate just metadata in this transaction; thumbnails are populated a page at a time.
        const scan = store.openCursor();
        scan.onsuccess = () => {
          const cur = scan.result;
          if (!cur) return;
          const item = readItem(cur.value);
          if (item) {
            const { blob: _original, ...metadata } = item;
            previews.add(metadata);
          }
          cur.continue();
        };
      }
    };
    req.onblocked = () => {
      blocked = true;
      reject(
        new DOMException(
          translate("다른 ArchiMaker 창을 닫은 뒤 갤러리를 다시 여세요."),
          "GalleryBlockedError",
        ),
      );
    };
    req.onsuccess = () => {
      const db = req.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => {
        db.close();
        forget();
      };
      db.onclose = forget;
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error(translate("IndexedDB를 열 수 없습니다.")));
  });
  dbPromise = opening;
  void opening.catch(forget);
  return opening;
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    let cause: DOMException | null = null;
    tx.oncomplete = () => resolve();
    tx.onerror = (event) => {
      const failed = event.target as IDBRequest | null;
      if (!cause && failed?.error) cause = failed.error;
    };
    tx.onabort = () => reject(cause ?? tx.error ?? new Error(translate("IndexedDB 트랜잭션 중단")));
  });
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function makeChannel(): BroadcastChannel | null {
  if (typeof window.BroadcastChannel !== "function") return null;
  try {
    return new window.BroadcastChannel(CHANGE_EVENT);
  } catch {
    console.warn("gallery cross-window notifications unavailable");
    return null;
  }
}

let listeningChannel: BroadcastChannel | null = null;
let subscriberCount = 0;
function notify() {
  window.dispatchEvent(new Event(CHANGE_EVENT));
  const channel = listeningChannel ?? makeChannel();
  try {
    channel?.postMessage("changed");
  } catch {
    console.warn("gallery change could not be broadcast");
  } finally {
    if (channel !== listeningChannel) channel?.close();
  }
}

export function onHistoryChange(cb: () => void): () => void {
  if (++subscriberCount === 1) {
    listeningChannel = makeChannel();
    if (listeningChannel)
      listeningChannel.onmessage = (e) => {
        if (e.data === "changed") window.dispatchEvent(new Event(CHANGE_EVENT));
      };
  }
  window.addEventListener(CHANGE_EVENT, cb);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (--subscriberCount === 0) {
      listeningChannel?.close();
      listeningChannel = null;
    }
    window.removeEventListener(CHANGE_EVENT, cb);
  };
}

type PreparedHistoryItem = { item: HistoryItem; thumbnail: Blob | null };

async function saveBatch(items: PreparedHistoryItem[], skipExisting: boolean): Promise<number> {
  if (!items.length) return 0;
  const db = await openDb();
  const tx = db.transaction([STORE, PREVIEWS], "readwrite");
  const finished = done(tx);
  const originals = tx.objectStore(STORE);
  const cards = tx.objectStore(PREVIEWS);
  let inserted = 0;
  const add = ({ item, thumbnail }: PreparedHistoryItem) => {
    originals.add(item);
    const { blob: _original, ...metadata } = item;
    cards.add({ ...metadata, thumbnail });
    inserted++;
  };
  try {
    for (const prepared of items) {
      if (skipExisting) {
        const check = originals.getKey(prepared.item.id);
        check.onsuccess = () => {
          if (check.result === undefined) add(prepared);
        };
      } else {
        add(prepared);
      }
    }
  } catch (error) {
    tx.abort();
    await finished.catch(() => {});
    throw error;
  }
  await finished;
  if (inserted) notify();
  return inserted;
}

export async function addHistory(items: NewHistoryItem[]): Promise<HistoryItem[]> {
  const now = Date.now();
  const saved = items.map((item, i) => {
    const parsed = readItem({ ...item, id: crypto.randomUUID(), createdAt: now + i });
    if (!parsed) throw new Error(translate("갤러리에 저장할 이미지 정보가 올바르지 않습니다."));
    return parsed;
  });
  const prepared: PreparedHistoryItem[] = [];
  for (const item of saved) prepared.push({ item, thumbnail: await makeHistoryThumbnail(item) });
  await saveBatch(prepared, false);
  return saved;
}

async function scanHistory(
  limit?: number,
  checkBackup?: (item: HistoryItem) => void,
): Promise<HistoryListResult> {
  const db = await openDb();
  const store = db.transaction(STORE, "readonly").objectStore(STORE);
  const entries: HistoryItem[] = [];
  let corruptCount = 0;
  // The primary-key scan includes rows with an absent or invalid createdAt index key.
  const sorted = limit !== undefined && store.indexNames.contains("createdAt");
  const req = sorted ? store.index("createdAt").openCursor(null, "prev") : store.openCursor();
  return new Promise((resolve, reject) => {
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor || (sorted && limit !== undefined && entries.length >= limit)) {
        if (!sorted) entries.sort((a, b) => b.createdAt - a.createdAt || indexedDB.cmp(b.id, a.id));
        resolve({ entries: limit === undefined ? entries : entries.slice(0, limit), corruptCount });
        return;
      }
      const entry = readItem(cursor.value);
      if (entry) {
        try {
          checkBackup?.(entry);
        } catch (error) {
          reject(error);
          return;
        }
        entries.push(entry);
      } else corruptCount++;
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

export function listHistorySafe(): Promise<HistoryListResult> {
  return scanHistory();
}

export async function listHistory(limit?: number): Promise<HistoryItem[]> {
  return (await scanHistory(limit)).entries;
}

export async function getHistory(id: string): Promise<HistoryItem | undefined> {
  const db = await openDb();
  const row: unknown = await request(db.transaction(STORE).objectStore(STORE).get(id));
  return readItem(row);
}

export async function deleteHistory(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE, PREVIEWS], "readwrite");
  tx.objectStore(STORE).delete(id);
  tx.objectStore(PREVIEWS).delete(id);
  await done(tx);
  notify();
}

export async function listHistoryPage(
  limit = 40,
  before?: HistoryPageCursor,
): Promise<{
  entries: HistoryPreview[];
  nextCursor: HistoryPageCursor | null;
}> {
  if (!Number.isSafeInteger(limit) || limit <= 0)
    throw new RangeError(translate("페이지 크기는 양의 정수여야 합니다."));
  const db = await openDb();
  const index = db.transaction(PREVIEWS).objectStore(PREVIEWS).index("order");
  const range = before ? IDBKeyRange.upperBound([before.createdAt, before.id], true) : null;
  type MigratingPreview = Omit<HistoryPreview, "thumbnail"> & { thumbnail?: Blob | null };
  const rows: MigratingPreview[] = [];
  const hasMore = await new Promise<boolean>((resolve, reject) => {
    const req = index.openCursor(range, "prev");
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur || rows.length === limit) return resolve(Boolean(cur));
      const meta = MetadataSchema.safeParse(cur.value);
      if (meta.success) {
        const thumbnail = cur.value.thumbnail;
        rows.push({
          ...meta.data,
          thumbnail: thumbnail === undefined || thumbnail instanceof Blob ? thumbnail : null,
        });
      }
      cur.continue();
    };
    req.onerror = () => reject(req.error);
  });
  const last = rows.at(-1);
  const entries: HistoryPreview[] = [];
  for (const row of rows) {
    if (row.thumbnail !== undefined) {
      entries.push({ ...row, thumbnail: row.thumbnail });
      continue;
    }
    const original = await getHistory(row.id);
    if (!original) continue;
    const preview = { ...row, thumbnail: await makeHistoryThumbnail(original) };
    entries.push(preview);
    // The row might have been deleted in another window during thumbnail encoding.
    const tx = db.transaction(PREVIEWS, "readwrite");
    const cards = tx.objectStore(PREVIEWS);
    const current = cards.get(row.id);
    current.onsuccess = () => {
      if (current.result?.createdAt === row.createdAt && current.result.thumbnail === undefined)
        cards.put(preview);
    };
    try {
      await done(tx);
    } catch (err) {
      // The read succeeded; gallery access must keep working even with a full disk.
      if (!isQuotaError(err)) throw err;
    }
  }
  return {
    entries,
    nextCursor: hasMore && last ? { id: last.id, createdAt: last.createdAt } : null,
  };
}

export async function listHistoryActivity(): Promise<Pick<HistoryItem, "createdAt" | "tool">[]> {
  const db = await openDb();
  const index = db.transaction(PREVIEWS).objectStore(PREVIEWS).index("activity");
  const rows: Pick<HistoryItem, "createdAt" | "tool">[] = [];
  return new Promise((resolve, reject) => {
    const req = index.openKeyCursor();
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) return resolve(rows);
      const [createdAt, tool] = cur.key as [number, HistoryTool];
      if (Number.isSafeInteger(createdAt) && Object.hasOwn(TOOL_LABEL, tool))
        rows.push({ createdAt, tool });
      cur.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

async function digest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
}

const MAX_BACKUP_RAW = 256 * 1024 * 1024;
export const MAX_BACKUP_JSON_BYTES = 384 * 1024 * 1024;
const MAX_BACKUP_ENTRIES = 10_000;
const MAX_BACKUP_PROMPT = 65_536;
const backupMetadata = MetadataSchema.extend({
  id: z.string().min(1).max(128),
  prompt: z.string().max(MAX_BACKUP_PROMPT),
  model: z.string().max(512),
  recipe: MetadataSchema.shape.recipe.refine(
    (recipe) => !recipe || recipe.prompt.length <= MAX_BACKUP_PROMPT,
  ),
});

export class HistoryBackupLimitError extends Error {
  readonly code = "backup_limit" as const;

  constructor() {
    super(translate("백업 용량이 안전 한도를 초과해 분할 저장이 필요합니다."));
    this.name = "HistoryBackupLimitError";
  }
}

// Avoid allocating another complete encoded copy just to check the UTF-8 size.
function checkJsonSize(text: string) {
  if (text.length > MAX_BACKUP_JSON_BYTES) throw new HistoryBackupLimitError();
  if (text.length * 3 <= MAX_BACKUP_JSON_BYTES) return;
  let bytes = 0;
  const encoder = new TextEncoder();
  const buffer = new Uint8Array(64 * 1024);
  for (let i = 0; i < text.length; ) {
    const { read, written } = encoder.encodeInto(text.slice(i, i + buffer.length), buffer);
    bytes += written;
    if (bytes > MAX_BACKUP_JSON_BYTES) throw new HistoryBackupLimitError();
    i += read;
  }
}

export async function exportHistoryBackup(): Promise<HistoryBackupResult> {
  let rawBytes = 0;
  let count = 0;
  const encoder = new TextEncoder();
  let jsonBytes = JSON.stringify({ version: 1, entries: [] }).length;
  // Stop the cursor before decoding, hashing or accumulating Base64 strings.
  const { entries, corruptCount } = await scanHistory(undefined, ({ blob, ...meta }) => {
    rawBytes += blob.size;
    if (
      ++count > MAX_BACKUP_ENTRIES ||
      rawBytes > MAX_BACKUP_RAW ||
      !backupMetadata.safeParse(meta).success
    )
      throw new HistoryBackupLimitError();
    const record = JSON.stringify({
      ...meta,
      mimeType: blob.type,
      sha256: "0".repeat(64),
      data: "",
    });
    jsonBytes += encoder.encode(record).length + 4 * Math.ceil(blob.size / 3) + (count > 1 ? 1 : 0);
    if (jsonBytes > MAX_BACKUP_JSON_BYTES) throw new HistoryBackupLimitError();
  });
  let skippedCorrupt = corruptCount;
  const records = [];
  for (const { blob, ...meta } of entries) {
    let image: Awaited<ReturnType<typeof checkedHistoryImage>>;
    try {
      image = await checkedHistoryImage({ blob, ...meta });
    } catch {
      skippedCorrupt++;
      continue;
    }
    if (!image) {
      skippedCorrupt++;
      continue;
    }
    records.push({
      ...meta,
      mimeType: blob.type,
      sha256: await digest(image.bytes),
      data: bytesToBase64(image.bytes),
    });
  }
  return {
    exportedCount: records.length,
    skippedCorrupt,
    json: JSON.stringify({ version: 1, entries: records }),
  };
}

const backupImage = backupMetadata.extend({
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  data: z
    .string()
    .min(1)
    .max(4 * Math.ceil(MAX_IMAGE_BYTES / 3)),
});

export async function importHistoryBackup(jsonText: string): Promise<HistoryImportResult> {
  checkJsonSize(jsonText);
  let source: unknown;
  try {
    source = JSON.parse(jsonText);
  } catch {
    throw new Error(translate("갤러리 백업 JSON을 읽을 수 없습니다."));
  }
  if (
    source &&
    typeof source === "object" &&
    "entries" in source &&
    Array.isArray(source.entries) &&
    source.entries.length > MAX_BACKUP_ENTRIES
  )
    throw new HistoryBackupLimitError();
  let rawBytes = 0;
  const envelope = z
    .object({ version: z.literal(1), entries: z.array(z.unknown()) })
    .safeParse(source);
  if (!envelope.success) throw new Error(translate("지원하지 않는 갤러리 백업 형식입니다."));
  const valid = new Map<string, PreparedHistoryItem>();
  let skippedInvalid = 0;
  let skippedDuplicate = 0;
  for (const raw of envelope.data.entries) {
    const parsed = backupImage.safeParse(raw);
    if (!parsed.success) {
      skippedInvalid++;
      continue;
    }
    const { data, sha256, mimeType, ...metadata } = parsed.data;
    rawBytes +=
      Math.floor((data.length * 3) / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
    if (rawBytes > MAX_BACKUP_RAW) throw new HistoryBackupLimitError();
    let blob: Blob;
    let image: Awaited<ReturnType<typeof checkedHistoryImage>>;
    try {
      blob = base64ToBlob(data, mimeType);
      image = await checkedHistoryImage({ ...metadata, blob }, true);
    } catch {
      skippedInvalid++;
      continue;
    }
    if (!image || (await digest(image.bytes)) !== sha256) {
      skippedInvalid++;
      continue;
    }
    if (valid.has(metadata.id)) {
      skippedDuplicate++;
      continue;
    }
    valid.set(metadata.id, { item: { ...metadata, blob }, thumbnail: image.thumbnail });
  }
  const imported = await saveBatch([...valid.values()], true);
  return { imported, skippedDuplicate: skippedDuplicate + valid.size - imported, skippedInvalid };
}
