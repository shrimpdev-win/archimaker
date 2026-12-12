import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deleteAnalysisRecord,
  getAnalysisRecord,
  listAnalysisRecords,
  onAnalysisRecordsChange,
  saveAnalysisRecord,
} from "@/lib/client/analysisRecords";

function input(): Parameters<typeof saveAnalysisRecord>[0] {
  return {
    width: 1,
    height: 1,
    provider: "gemini",
    model: "test",
    language: "en",
    sourceBlob: new Blob(
      [
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
          "base64",
        ),
      ],
      { type: "image/png" },
    ),
    result: {
      summary: "Courtyard house",
      imageKind: "photo",
      buildingType: "house",
      style: "modern",
      massing: "two floors",
      facade: "windows",
      materials: ["oak", "brick"],
      colorPalette: ["brown"],
      lighting: "sunset",
      camera: "wide",
      context: "garden",
      notableFeatures: ["porch"],
      cameraSpec: {
        projection: "two-point",
        height: "eye",
        azimuth: "unknown",
        lens: "wide",
        distance: "unknown",
        composition: "unknown",
        verticals: "corrected",
      },
      promptEn: "A house in the woods",
      promptKo: "숲속의 집",
    },
  };
}

function openRaw() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("archimaker-analyses", 1);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("window", new EventTarget());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("analysis archive", () => {
  it("requests persistence and creates separate id stores with timestamp indexes", async () => {
    vi.resetModules();
    const fresh = await import("@/lib/client/analysisRecords");
    const persist = vi.fn(async () => true);
    vi.stubGlobal("navigator", { storage: { persist, persisted: async () => false } });
    await fresh.saveAnalysisRecord(input());
    expect(persist).toHaveBeenCalledOnce();
    const db = await openRaw();
    try {
      for (const name of ["analyses", "analysisPreviews"]) {
        const store = db.transaction(name).objectStore(name);
        expect(store.keyPath).toBe("id");
        expect(store.index("createdAt").keyPath).toBe("createdAt");
      }
    } finally {
      db.close();
    }
  });

  it("round-trips full reports and only reads the preview index for cards", async () => {
    const original = input();
    const saved = await saveAnalysisRecord(original);
    const loaded = await getAnalysisRecord(saved.id);
    expect(loaded).toMatchObject(original);
    expect(await loaded?.sourceBlob.arrayBuffer()).toEqual(await original.sourceBlob.arrayBuffer());
    expect(loaded?.thumbnail?.size).toBe(original.sourceBlob.size);
    const get = vi.spyOn(IDBObjectStore.prototype, "get");
    const cards = await listAnalysisRecords();
    expect(get).not.toHaveBeenCalled();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      id: saved.id,
      result: original.result,
      cameraSummary: expect.stringMatching(/.+/),
    });
    expect(cards[0]).not.toHaveProperty("sourceBlob");
  });

  it("orders by creation time, then removes both copies without affecting other records", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(100);
    const a = await saveAnalysisRecord(input());
    now.mockReturnValue(300);
    const b = await saveAnalysisRecord(input());
    now.mockReturnValue(200);
    const c = await saveAnalysisRecord(input());
    expect((await listAnalysisRecords()).map((r) => r.id)).toEqual([b.id, c.id, a.id]);
    await deleteAnalysisRecord(c.id);
    expect(await getAnalysisRecord(c.id)).toBeUndefined();
    expect((await listAnalysisRecords()).map((r) => r.id)).toEqual([b.id, a.id]);
  });

  it("filters invalid report, blob and metadata fields while preserving intact cards", async () => {
    const saved = await saveAnalysisRecord(input());
    const [card] = await listAnalysisRecords();
    const db = await openRaw();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(["analyses", "analysisPreviews"], "readwrite");
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        const records = tx.objectStore("analyses");
        records.put({ ...saved, id: "bad-result", result: { ...saved.result, cameraSpec: null } });
        records.put({ ...saved, id: "bad-image", sourceBlob: "invalid" });
        records.put({ ...saved, id: "empty", sourceBlob: new Blob([], { type: "image/png" }) });
        const previews = tx.objectStore("analysisPreviews");
        previews.put({ ...card, id: "bad-result", result: { ...card.result, materials: [1] } });
        previews.put({ ...card, id: "bad-time", createdAt: 9e15 });
        previews.put({ ...card, id: "bad-thumb", thumbnail: new Blob(["text"]) });
      });
    } finally {
      db.close();
    }
    for (const id of ["bad-result", "bad-image", "empty"])
      expect(await getAnalysisRecord(id)).toBeUndefined();
    expect(await listAnalysisRecords()).toEqual([card]);
  });

  it("rolls back a failed second write without signalling a change", async () => {
    const add = IDBObjectStore.prototype.add;
    const changed = vi.fn();
    const unsubscribe = onAnalysisRecordsChange(changed);
    const id = crypto.randomUUID();
    vi.spyOn(crypto, "randomUUID").mockReturnValue(id);
    vi.spyOn(IDBObjectStore.prototype, "add").mockImplementation(function (
      this: IDBObjectStore,
      value,
    ) {
      if (this.name === "analysisPreviews") throw new DOMException("full", "QuotaExceededError");
      return add.call(this, value);
    });
    try {
      await expect(saveAnalysisRecord(input())).rejects.toMatchObject({
        name: "QuotaExceededError",
      });
      expect(await getAnalysisRecord(id)).toBeUndefined();
      expect(await listAnalysisRecords()).toEqual([]);
      expect(changed).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it("notifies local listeners once after save/delete and relays remote commits without loops", async () => {
    const post = vi.fn();
    const close = vi.fn();
    let receive: (event: { data: string }) => void = () => {
      throw new Error("no receiver");
    };
    Object.assign(window, {
      BroadcastChannel: class {
        constructor(name: string) {
          expect(name).toBe("archimaker:analyses");
        }
        postMessage = post;
        close = close;
        set onmessage(fn: typeof receive) {
          receive = fn;
        }
      },
    });
    const first = vi.fn();
    const second = vi.fn();
    const off1 = onAnalysisRecordsChange(first);
    const off2 = onAnalysisRecordsChange(second);
    try {
      const row = await saveAnalysisRecord(input());
      expect(first).toHaveBeenCalledOnce();
      off1();
      off1();
      receive({ data: "changed" });
      expect(post).toHaveBeenCalledOnce();
      await deleteAnalysisRecord(row.id);
      expect(first).toHaveBeenCalledOnce();
      expect(second).toHaveBeenCalledTimes(3);
      expect(post).toHaveBeenCalledTimes(2);
      expect(close).not.toHaveBeenCalled();
    } finally {
      off1();
      off2();
    }
    expect(close).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("archimaker:analyses"));
    expect(second).toHaveBeenCalledTimes(3);
  });
  it("can retry a denied open and save without cross-window messaging", async () => {
    vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
      throw new DOMException("denied", "SecurityError");
    });
    await expect(listAnalysisRecords()).rejects.toMatchObject({ name: "SecurityError" });
    const change = vi.fn();
    const off = onAnalysisRecordsChange(change);
    try {
      await saveAnalysisRecord(input());
      expect(change).toHaveBeenCalledOnce();
      expect(await listAnalysisRecords()).toHaveLength(1);
    } finally {
      off();
    }
  });
});
