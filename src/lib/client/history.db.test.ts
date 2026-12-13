import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NewHistoryItem } from "@/lib/client/history";
import { makeHistoryThumbnail } from "@/lib/client/history-preview";
import { MAX_IMAGE_BYTES } from "@/lib/image/budget";

// The module caches its connection and persistence request, so every test
// gets a fresh copy of it and an empty in-memory IndexedDB.
async function load() {
  vi.resetModules();
  return import("@/lib/client/history");
}

function item(prompt: string): NewHistoryItem {
  const image =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==";
  return {
    tool: "generate",
    prompt,
    provider: "codex",
    model: "test",
    blob: new Blob([Buffer.from(image, "base64")], { type: "image/png" }),
    width: 1,
    height: 1,
  };
}

function openRaw(version: number, upgrade?: (db: IDBDatabase) => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("archimaker", version);
    req.onupgradeneeded = () => upgrade?.(req.result);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let events: EventTarget;
beforeEach(() => {
  events = new EventTarget();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  vi.stubGlobal("window", events);
  vi.stubGlobal("navigator", {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("gallery history store", () => {
  it("adds, lists newest first, reads and deletes items, announcing each change", async () => {
    const h = await load();
    const changed = vi.fn();
    events.addEventListener("archimaker:history", changed);

    const [a, b] = await h.addHistory([item("첫 번째"), item("두 번째")]);
    expect(b.createdAt).toBeGreaterThan(a.createdAt);
    expect((await h.listHistory()).map((x) => x.prompt)).toEqual(["두 번째", "첫 번째"]);
    expect((await h.listHistory(1)).map((x) => x.id)).toEqual([b.id]);
    expect((await h.getHistory(a.id))?.prompt).toBe("첫 번째");

    await h.deleteHistory(a.id);
    expect(await h.getHistory(a.id)).toBeUndefined();
    expect((await h.listHistory()).map((x) => x.id)).toEqual([b.id]);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("opens a gallery created by an earlier app version without touching its data", async () => {
    const legacy = await openRaw(1, (db) => {
      const store = db.createObjectStore("history", { keyPath: "id" });
      store.createIndex("createdAt", "createdAt");
    });
    await new Promise<void>((resolve, reject) => {
      const tx = legacy.transaction("history", "readwrite");
      tx.objectStore("history").put({ ...item("기존 이미지"), id: "old", createdAt: 1 });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    legacy.close();

    const h = await load();
    expect((await h.listHistory()).map((x) => x.id)).toEqual(["old"]);
  });

  it("steps aside for a newer version instead of blocking its upgrade", async () => {
    const h = await load();
    await h.addHistory([item("유지")]);
    const blocked = vi.fn();
    const newer = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("archimaker", 3);
      req.onblocked = blocked;
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    expect(blocked).not.toHaveBeenCalled();
    newer.close();
    // This build is now older than the stored database: fail loudly rather
    // than keep using a closed connection.
    await expect(h.listHistory()).rejects.toMatchObject({ name: "VersionError" });
  });
});

describe("requestPersistentStorage", () => {
  it("reports unsupported when the webview has no storage manager", async () => {
    const h = await load();
    expect(await h.requestPersistentStorage()).toBe("unsupported");
  });

  it("asks for persistence once, when the gallery is first opened", async () => {
    const persist = vi.fn(async () => true);
    const persisted = vi.fn(async () => false);
    vi.stubGlobal("navigator", { storage: { persist, persisted } });
    const h = await load();
    await h.listHistory();
    await h.addHistory([item("a")]);
    expect(await h.requestPersistentStorage()).toBe("on");
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it("does not ask again when storage is already persistent", async () => {
    const persist = vi.fn(async () => true);
    vi.stubGlobal("navigator", { storage: { persist, persisted: async () => true } });
    const h = await load();
    expect(await h.requestPersistentStorage()).toBe("on");
    expect(persist).not.toHaveBeenCalled();
  });

  it("reports a refusal as off", async () => {
    vi.stubGlobal("navigator", {
      storage: { persist: async () => false, persisted: async () => false },
    });
    const h = await load();
    expect(await h.requestPersistentStorage()).toBe("off");
  });

  it("reports a failed request as off, logs it and asks again next time", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const persist = vi
      .fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(new Error("denied"))
      .mockResolvedValueOnce(true);
    vi.stubGlobal("navigator", { storage: { persist, persisted: async () => false } });
    const h = await load();
    expect(await h.requestPersistentStorage()).toBe("off");
    expect(warn).toHaveBeenCalled();
    expect(await h.requestPersistentStorage()).toBe("on");
  });
});

function putRaw(db: IDBDatabase, rows: unknown[], store = "history"): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    for (const row of rows) tx.objectStore(store).put(row);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}

describe("history recovery and previews", () => {
  it("skips corrupt primary rows including a missing index key, and repairs a missing v1 index", async () => {
    const legacy = await openRaw(1, (db) => db.createObjectStore("history", { keyPath: "id" }));
    const entry = { ...item("legacy"), id: "legacy", createdAt: 1 };
    await putRaw(legacy, [
      entry,
      { ...entry, id: "no-date", createdAt: undefined },
      { ...entry, id: "no-image", blob: null },
    ]);
    legacy.close();
    const h = await load();
    expect(await h.listHistorySafe()).toMatchObject({
      entries: [{ id: "legacy" }],
      corruptCount: 2,
    });
    expect((await h.listHistory(1)).map((r) => r.id)).toEqual(["legacy"]);
    expect(await h.getHistory("no-image")).toBeUndefined();
    expect(await h.exportHistoryBackup()).toMatchObject({ exportedCount: 1, skippedCorrupt: 2 });
    const page = await h.listHistoryPage(1);
    expect(page.entries[0].thumbnail?.size).toBe(entry.blob.size);
    expect(page.entries[0]).not.toHaveProperty("blob");
    expect(await h.listHistoryActivity()).toEqual([{ createdAt: 1, tool: "generate" }]);
  });

  it("clears a rejected open promise and closes a late blocked upgrade so a retry can succeed", async () => {
    const h = await load();
    vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
      throw new DOMException("locked", "SecurityError");
    });
    await expect(h.listHistory()).rejects.toMatchObject({ name: "SecurityError" });
    const legacy = await openRaw(1, (db) => db.createObjectStore("history", { keyPath: "id" }));
    await expect(
      h.listHistory().catch((e) => {
        expect(h.isDbBlockedError(e)).toBe(true);
        throw e;
      }),
    ).rejects.toMatchObject({ name: "GalleryBlockedError" });
    legacy.close();
    expect(await h.listHistory()).toEqual([]);
    expect(h.isQuotaError(new DOMException("full", "QuotaExceededError"))).toBe(true);
    expect(h.isQuotaError(new DOMException("denied", "SecurityError"))).toBe(false);
  });

  it("pages previews across equal timestamps and reads stats without loading originals", async () => {
    const h = await load();
    vi.spyOn(Date, "now").mockReturnValue(100);
    await h.addHistory([item("one"), item("two")]);
    await h.addHistory([item("three")]);
    const originalGets = vi.spyOn(IDBObjectStore.prototype, "get");
    const first = await h.listHistoryPage(2);
    expect(first.entries.length).toBe(2);
    expect(first.nextCursor).not.toBeNull();
    const second = await h.listHistoryPage(2, first.nextCursor ?? undefined);
    expect(second.entries.length).toBe(1);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.entries, ...second.entries].map((r) => r.id)).size).toBe(3);
    expect(
      first.entries.every((r) => !Object.hasOwn(r, "blob") && r.thumbnail instanceof Blob),
    ).toBe(true);
    expect((await h.listHistoryActivity()).length).toBe(3);
    expect(originalGets).not.toHaveBeenCalled();
  });

  it("does not store a full-size thumbnail when no bitmap decoder is available", async () => {
    const h = await load();
    const wide =
      "iVBORw0KGgoAAAANSUhEUgAAASwAAAACCAAAAADHx75bAAAAD0lEQVR4nGNgGAWjgBYAAAJaAAFnQZQOAAAAAElFTkSuQmCC";
    await h.addHistory([
      {
        ...item("large"),
        width: 300,
        height: 2,
        blob: new Blob([Buffer.from(wide, "base64")], { type: "image/png" }),
      },
    ]);
    expect((await h.listHistoryPage()).entries[0].thumbnail).toBeNull();
  });

  it("applies byte and pixel budgets before decoding a thumbnail, even with small declared dimensions", async () => {
    const decode = vi.fn();
    vi.stubGlobal("createImageBitmap", decode);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const record = { ...item("original"), id: "one", createdAt: 1 };
    const tooLarge = new Blob(["x"], { type: "image/png" });
    vi.spyOn(tooLarge, "size", "get").mockReturnValue(MAX_IMAGE_BYTES + 1);
    const read = vi.spyOn(tooLarge, "arrayBuffer");
    expect(await makeHistoryThumbnail({ ...record, blob: tooLarge })).toBeNull();
    expect(read).not.toHaveBeenCalled();
    const header = await record.blob.arrayBuffer();
    const view = new DataView(header);
    view.setUint32(16, 10000);
    view.setUint32(20, 10000);
    expect(
      await makeHistoryThumbnail({ ...record, blob: new Blob([header], { type: "image/png" }) }),
    ).toBeNull();
    expect(decode).not.toHaveBeenCalled();
  });

  it("notifies local and remote listeners once per write and closes the last subscription", async () => {
    const channels: MockChannel[] = [];
    class MockChannel {
      onmessage?: (e: { data: unknown }) => void;
      closed = false;
      constructor() {
        channels.push(this);
      }
      postMessage(data: unknown) {
        for (const channel of channels)
          if (channel !== this && !channel.closed) channel.onmessage?.({ data });
      }
      close() {
        this.closed = true;
      }
    }
    Object.assign(events, { BroadcastChannel: MockChannel });
    const local = vi.fn(),
      remote = vi.fn();
    const h = await load();
    const off = h.onHistoryChange(local);
    const other = new MockChannel();
    other.onmessage = remote;
    await h.addHistory([item("new")]);
    expect(local).toHaveBeenCalledTimes(1);
    expect(remote).toHaveBeenCalledTimes(1);
    other.postMessage("changed");
    expect(local).toHaveBeenCalledTimes(2);
    off();
    off();
    other.postMessage("changed");
    expect(local).toHaveBeenCalledTimes(2);
    expect(channels[0].closed).toBe(true);
  });
});

describe("portable backup", () => {
  it("rejects cumulative export size before reading any pixel bytes", async () => {
    const h = await load();
    await h.addHistory(Array.from({ length: 9 }, () => item("small")));
    vi.spyOn(Blob.prototype, "size", "get").mockReturnValue(32 * 1024 * 1024);
    const read = vi.spyOn(Blob.prototype, "arrayBuffer");
    const backup = h.exportHistoryBackup();
    await expect(backup).rejects.toBeInstanceOf(h.HistoryBackupLimitError);
    await expect(backup).rejects.toMatchObject({ code: "backup_limit" });
    await expect(backup).rejects.toThrow("분할 저장");
    expect(read).not.toHaveBeenCalled();
  });

  it("limits backup entry count and skips oversized IDs, prompts, recipe prompts and model names", async () => {
    const h = await load();
    await h.addHistory([item("valid")]);
    const row = JSON.parse((await h.exportHistoryBackup()).json).entries[0];
    const long = "x".repeat(65537);
    const entries = [
      { ...row, id: "x".repeat(129) },
      { ...row, prompt: long },
      { ...row, model: "x".repeat(513) },
      { ...row, recipe: { v: 1, prompt: long } },
    ];
    await expect(h.importHistoryBackup(JSON.stringify({ version: 1, entries }))).resolves.toEqual({
      imported: 0,
      skippedInvalid: 4,
      skippedDuplicate: 0,
    });
    expect(h.MAX_BACKUP_JSON_BYTES).toBe(384 * 1024 * 1024);
    const restore = h.importHistoryBackup(
      JSON.stringify({ version: 1, entries: Array(10001).fill(null) }),
    );
    await expect(restore).rejects.toBeInstanceOf(h.HistoryBackupLimitError);
    await expect(restore).rejects.toMatchObject({ code: "backup_limit" });
    await expect(h.importHistoryBackup("{")).rejects.not.toBeInstanceOf(h.HistoryBackupLimitError);
  });

  it("decodes small previews, exports and imports and skips damaged pixels even with a valid digest", async () => {
    const h = await load();
    const original = item("valid");
    const damaged = new Uint8Array(await original.blob.arrayBuffer());
    damaged[41] = 0; // Break the zlib stream in IDAT while preserving the PNG header.
    const decode = vi.fn(async (blob: Blob) => {
      if (new Uint8Array(await blob.arrayBuffer())[41] === 0) throw new Error("Invalid pixels");
      return { width: 1, height: 1, close: vi.fn() };
    });
    vi.stubGlobal("createImageBitmap", decode);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const [good, bad] = await h.addHistory([
      original,
      { ...original, blob: new Blob([damaged], { type: "image/png" }) },
    ]);
    expect(decode).toHaveBeenCalledTimes(2);
    const page = await h.listHistoryPage();
    expect(page.entries.find((entry) => entry.id === good.id)?.thumbnail).toBeInstanceOf(Blob);
    expect(page.entries.find((entry) => entry.id === bad.id)?.thumbnail).toBeNull();

    decode.mockClear();
    const backup = await h.exportHistoryBackup();
    expect(backup).toMatchObject({ exportedCount: 1, skippedCorrupt: 1 });
    expect(decode).toHaveBeenCalledTimes(2);
    const record = JSON.parse(backup.json).entries[0];
    const entries = [
      { ...record, id: "import-good" },
      {
        ...record,
        id: "import-bad",
        data: Buffer.from(damaged).toString("base64"),
        sha256: Buffer.from(await crypto.subtle.digest("SHA-256", damaged)).toString("hex"),
      },
    ];
    decode.mockClear();
    expect(await h.importHistoryBackup(JSON.stringify({ version: 1, entries }))).toEqual({
      imported: 1,
      skippedDuplicate: 0,
      skippedInvalid: 1,
    });
    expect(decode).toHaveBeenCalledTimes(2);
    expect(await h.getHistory("import-bad")).toBeUndefined();
  });

  it("restores bytes, IDs, timestamps, metadata and recipe, and skips duplicates on concurrent import", async () => {
    const h = await load();
    const recipe = {
      v: 1,
      prompt: "재료",
      promptMode: "raw",
      aspectRatio: "3:2",
      quality: "draft",
    } as const;
    const [saved] = await h.addHistory([{ ...item("비오는 집"), recipe }]);
    const out = await h.exportHistoryBackup();
    expect(out).toMatchObject({ exportedCount: 1, skippedCorrupt: 0 });
    await h.deleteHistory(saved.id);
    const results = await Promise.all([
      h.importHistoryBackup(out.json),
      h.importHistoryBackup(out.json),
    ]);
    expect(results.map((r) => r.imported).sort()).toEqual([0, 1]);
    expect(results.map((r) => r.skippedDuplicate).sort()).toEqual([0, 1]);
    const restored = await h.getHistory(saved.id);
    expect(restored).toMatchObject({
      id: saved.id,
      createdAt: saved.createdAt,
      recipe,
      prompt: "비오는 집",
    });
    expect(await restored?.blob.arrayBuffer()).toEqual(await saved.blob.arrayBuffer());
    expect(await h.importHistoryBackup(out.json)).toEqual({
      imported: 0,
      skippedDuplicate: 1,
      skippedInvalid: 0,
    });
    expect((await h.listHistoryActivity()).length).toBe(1);
  });

  it("skips bad base64, digests and malformed entries and never overwrites existing IDs", async () => {
    const h = await load();
    const [saved] = await h.addHistory([item("keep me")]);
    const backup = JSON.parse((await h.exportHistoryBackup()).json);
    const original = backup.entries[0];
    const rows = [
      { ...original, prompt: "do not overwrite" },
      { ...original, id: "new" },
      { ...original, id: "new" },
      null,
      { ...original, id: "bad-hash", sha256: "0".repeat(64) },
      { ...original, id: "bad-data", data: "%" },
      { ...original, id: "invalid-blob", data: btoa("broken image") },
      { ...original, id: "different-mime", mimeType: "image/webp" },
      { ...original, id: "different-size", height: 9999 },
    ];
    expect(await h.importHistoryBackup(JSON.stringify({ ...backup, entries: rows }))).toEqual({
      imported: 1,
      skippedDuplicate: 2,
      skippedInvalid: 6,
    });
    expect((await h.getHistory(saved.id))?.prompt).toBe("keep me");
    await expect(h.importHistoryBackup("{")).rejects.toThrow();
    await expect(
      h.importHistoryBackup(JSON.stringify({ version: 2, entries: [] })),
    ).rejects.toThrow();
    expect((await h.listHistory()).length).toBe(2);
  });

  it("rolls back original and preview records together on a failed batch", async () => {
    const h = await load();
    const [saved] = await h.addHistory([item("baseline")]);
    const backup = JSON.parse((await h.exportHistoryBackup()).json);
    const original = backup.entries[0];
    const db = await openRaw(2);
    await putRaw(db, [{ id: "collision", createdAt: 4 }], "historyPreviews");
    db.close();
    const entries = ["first", "collision"].map((id) => ({ ...original, id }));
    await expect(
      h.importHistoryBackup(JSON.stringify({ ...backup, entries })),
    ).rejects.toMatchObject({ name: "ConstraintError" });
    expect((await h.listHistory()).map((r) => r.id)).toEqual([saved.id]);
    expect((await h.listHistoryActivity()).length).toBe(1);
  });
});
