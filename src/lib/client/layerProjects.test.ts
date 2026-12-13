import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeStats } from "@/hooks/useHistoryStats";
import {
  addHistory,
  deleteHistory,
  exportHistoryBackup,
  getHistory,
  importHistoryBackup,
  listHistoryActivity,
  listHistoryPage,
} from "@/lib/client/history";
import {
  deleteLayerProject,
  getLayerProject,
  LayerProjectConflictError,
  layerEditCheckpoint,
  listLayerProjects,
  onLayerProjectsChange,
  type SaveLayerProjectInput,
  saveLayerProject,
} from "@/lib/client/layerProjects";
import { DEFAULT_ARCH_LAYER_PLAN } from "@/lib/layers";
import {
  BUILTIN_ENV_PRESETS,
  DEFAULT_SCENE_ENV,
  MAX_ENV_LIGHTS,
  MAX_ENV_WEATHER,
  normalizeSceneEnvironment,
  summarizeSceneEnvironment,
} from "@/lib/scene-env";

function input(): SaveLayerProjectInput {
  const png = new Blob(
    [
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
        "base64",
      ),
    ],
    { type: "image/png" },
  );
  return {
    title: "한옥 정원",
    width: 1,
    height: 1,
    sourceBlob: png,
    previewBlob: png,
    plan: DEFAULT_ARCH_LAYER_PLAN,
    layers: DEFAULT_ARCH_LAYER_PLAN.slice(0, 2).map(({ id, name, role }, i) => ({
      id,
      name,
      role,
      blob: png,
      visible: i === 0,
      opacity: i ? 0.5 : 1,
      offsetX: -i,
      offsetY: i,
      coverage: 0.9,
      usedMatting: i === 1,
      provider: "codex",
      model: "test",
    })),
    env: structuredClone(DEFAULT_SCENE_ENV),
  };
}

function openRaw() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("archimaker-projects", 1);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function putRaw(store: string, value: unknown) {
  const db = await openRaw();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.objectStore(store).put(value);
    });
  } finally {
    db.close();
  }
}

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("window", new EventTarget());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("layer projects", () => {
  it("asks for persistence, recovers from a denied open and creates both updatedAt indexes", async () => {
    // history caches the browser's storage decision across calls.
    vi.resetModules();
    const fresh = await import("@/lib/client/layerProjects");
    const persist = vi.fn(async () => true);
    vi.stubGlobal("navigator", { storage: { persist, persisted: async () => false } });
    vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
      throw new DOMException("denied", "SecurityError");
    });
    await expect(fresh.listLayerProjects()).rejects.toMatchObject({ name: "SecurityError" });
    expect(await fresh.listLayerProjects()).toEqual([]);
    expect(persist).toHaveBeenCalledOnce();
    const db = await openRaw();
    try {
      for (const name of ["projects", "projectPreviews"]) {
        const store = db.transaction(name).objectStore(name);
        expect(store.keyPath).toBe("id");
        expect(store.index("updatedAt").keyPath).toBe("updatedAt");
      }
    } finally {
      db.close();
    }
  });

  it("round-trips the original, PNG stack, plan, lighting, weather and grading separately from cards", async () => {
    const source = input();
    source.env.lighting = { ...source.env.lighting, mode: "fixed", timeMinutes: 1252 };
    source.env.grading.vignette = 0.4;
    source.env.lights = [
      {
        id: "lamp",
        kind: "point",
        name: "입구",
        x: 0.2,
        y: 0.3,
        radius: 0.1,
        intensity: 1,
        color: "#ffaa00",
        depth: 0.3,
        enabled: true,
      },
    ];
    source.env.weather = [
      { id: "rain", kind: "rain", intensity: 0.5, size: 1, wind: 0, depth: "front", enabled: true },
    ];
    const saved = await saveLayerProject(source);
    expect(saved.id).toMatch(/^[a-f0-9-]{36}$/);
    expect(saved.createdAt).toBe(saved.updatedAt);
    expect(saved.thumbnail?.size).toBe(source.previewBlob.size);
    const loaded = await getLayerProject(saved.id);
    expect(loaded).toMatchObject(source);
    expect(await loaded?.sourceBlob.arrayBuffer()).toEqual(await source.sourceBlob.arrayBuffer());
    expect(await loaded?.layers[1].blob.arrayBuffer()).toEqual(
      await source.layers[1].blob.arrayBuffer(),
    );
    const get = vi.spyOn(IDBObjectStore.prototype, "get");
    expect(await listLayerProjects()).toEqual([
      {
        id: saved.id,
        title: source.title,
        createdAt: saved.createdAt,
        updatedAt: saved.updatedAt,
        width: 1,
        height: 1,
        thumbnail: saved.thumbnail,
        layerCount: 2,
        layerNames: source.layers.map((l) => l.name),
        hasEnv: true,
        envSummary: summarizeSceneEnvironment(source.env),
      },
    ]);
    expect(get).not.toHaveBeenCalled();
  });

  it("sorts by last save, updates both stores, and allocates a new ID for a deleted project", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(10);
    const a = await saveLayerProject(input());
    now.mockReturnValue(20);
    const b = await saveLayerProject(input());
    expect((await listLayerProjects()).map((p) => p.id)).toEqual([b.id, a.id]);
    now.mockReturnValue(30);
    const updated = await saveLayerProject({ ...a, title: "변경", layers: a.layers.slice(1) });
    expect(updated).toMatchObject({ id: a.id, createdAt: 10, updatedAt: 30 });
    expect((await getLayerProject(a.id))?.title).toBe("변경");
    expect(await listLayerProjects()).toMatchObject([
      { id: a.id, title: "변경", layerCount: 1, hasEnv: false },
      { id: b.id },
    ]);
    await deleteLayerProject(a.id);
    expect(await getLayerProject(a.id)).toBeUndefined();
    expect((await listLayerProjects()).map((p) => p.id)).toEqual([b.id]);
    const fresh = await saveLayerProject(updated);
    expect(fresh.id).not.toBe(a.id);
    expect(fresh.createdAt).toBe(30);
  });

  it("rejects a stale second editor even when both saves share a clock tick", async () => {
    vi.spyOn(Date, "now").mockReturnValue(100);
    const first = await saveLayerProject(input());
    const draft = { ...first, expectedUpdatedAt: first.updatedAt };
    const a = await saveLayerProject({ ...draft, title: "A" });
    expect(a.updatedAt).toBeGreaterThan(first.updatedAt);
    const b = saveLayerProject({ ...draft, title: "B" });
    await expect(b).rejects.toBeInstanceOf(LayerProjectConflictError);
    await expect(b).rejects.toMatchObject({
      code: "layer_project_conflict",
      latest: { title: "A", updatedAt: a.updatedAt },
    });
    expect((await getLayerProject(first.id))?.title).toBe("A");
    expect(await listLayerProjects()).toMatchObject([{ title: "A", updatedAt: a.updatedAt }]);
  });

  it("rejects edits beyond the saved effect limits instead of truncating the checkpoint", async () => {
    const draft = input();
    const light = BUILTIN_ENV_PRESETS.find((p) => p.id === "blue-hour")!.env.lights[0];
    const rain = BUILTIN_ENV_PRESETS.find((p) => p.id === "rainy-overcast")!.env.weather[0];
    const lights = Array.from({ length: MAX_ENV_LIGHTS }, (_, i) => ({ ...light, id: String(i) }));
    const weather = Array.from({ length: MAX_ENV_WEATHER }, (_, i) => ({ ...rain, id: String(i) }));
    const saved = await saveLayerProject({ ...draft, env: { ...draft.env, lights, weather } });
    expect(layerEditCheckpoint.parse(saved).env).toEqual(saved.env);
    for (const edit of [
      { weather: [...weather, { ...rain, id: "extra" }] },
      { lights: [...lights, { ...light, id: "extra" }] },
      { weather: [weather[0], weather[0]] },
      { lights: [lights[0], lights[0]] },
    ]) {
      const result = layerEditCheckpoint.safeParse({ ...saved, env: { ...saved.env, ...edit } });
      expect(result.success).toBe(false);
    }
  });

  it("does not silently truncate new effects or overwrite an intact project", async () => {
    const saved = await saveLayerProject(input());
    const weather = {
      id: "rain",
      kind: "rain",
      intensity: 0.5,
      size: 1,
      wind: 0,
      depth: "front",
      enabled: true,
    } as const;
    await expect(
      saveLayerProject({ ...saved, env: { ...saved.env, weather: Array(9).fill(weather) } }),
    ).rejects.toThrow("환경 효과 개수");
    await expect(
      saveLayerProject({ ...saved, env: { ...saved.env, weather: [weather, weather] } }),
    ).rejects.toThrow("올바르지");
    expect((await getLayerProject(saved.id))?.env.weather).toEqual([]);
  });

  it("normalizes partial environments, rejects invalid layers and skips corrupt cards", async () => {
    const saved = await saveLayerProject(input());
    const partial = { grading: { brightness: 8 }, lights: [{}] };
    await putRaw("projects", { ...saved, env: partial });
    expect((await getLayerProject(saved.id))?.env).toEqual(normalizeSceneEnvironment(partial));
    const invalid = { ...saved, layers: [{ ...saved.layers[0], opacity: 2 }] };
    await expect(saveLayerProject(invalid)).rejects.toThrow("올바르지");
    expect(await getLayerProject(saved.id)).toBeDefined();
    await putRaw("projects", invalid);
    expect(await getLayerProject(saved.id)).toBeUndefined();
    await putRaw("projectPreviews", { id: "bad", updatedAt: 1 });
    expect(await listLayerProjects()).toHaveLength(1);
  });

  it("snapshots the requested ID and layer state before thumbnail encoding", async () => {
    const a = await saveLayerProject(input());
    const b = await saveLayerProject(input());
    const draft = { ...input(), id: a.id, title: "원본 편집" };
    const saving = saveLayerProject(draft);
    draft.id = b.id;
    draft.layers[0].visible = false;
    const result = await saving;
    expect(result.id).toBe(a.id);
    expect((await getLayerProject(a.id))?.layers[0].visible).toBe(true);
    expect((await getLayerProject(b.id))?.title).toBe(b.title);
  });

  it("rolls back the original if the preview write fails and sends no change", async () => {
    const saved = await saveLayerProject(input());
    const changed = vi.fn();
    window.addEventListener("archimaker:layer-projects", changed);
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      value,
    ) {
      if (this.name === "projectPreviews") throw new DOMException("full", "QuotaExceededError");
      return put.call(this, value);
    });
    await expect(saveLayerProject({ ...saved, title: "실패" })).rejects.toMatchObject({
      name: "QuotaExceededError",
    });
    expect((await getLayerProject(saved.id))?.title).toBe(saved.title);
    expect((await listLayerProjects())[0].title).toBe(saved.title);
    expect(changed).not.toHaveBeenCalled();
  });

  it("notifies local and remote subscribers once per commit and cleans up the shared channel", async () => {
    const postMessage = vi.fn();
    const close = vi.fn();
    const channels: MockChannel[] = [];
    const create = vi.fn();
    class MockChannel {
      postMessage = postMessage;
      close = close;
      onmessage = vi.fn();
      constructor(name: string) {
        create(name);
        channels.push(this);
      }
    }
    Object.assign(window, { BroadcastChannel: MockChannel });
    const a = vi.fn();
    const b = vi.fn();
    const off = onLayerProjectsChange(a);
    const stop = onLayerProjectsChange(b);
    try {
      const saved = await saveLayerProject(input());
      await saveLayerProject(saved);
      off();
      off();
      await deleteLayerProject(saved.id);
      expect(create).toHaveBeenCalledWith("archimaker:layer-projects");
      expect(create).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenCalledTimes(3);
      channels[0].onmessage({ data: "changed" });
      expect(a).toHaveBeenCalledTimes(2);
      expect(b).toHaveBeenCalledTimes(4);
      expect(close).not.toHaveBeenCalled();
    } finally {
      off();
      stop();
    }
    expect(close).toHaveBeenCalledOnce();
  });

  it("retains optional project links through gallery previews, statistics and v1 backups", async () => {
    const project = await saveLayerProject(input());
    const image = {
      tool: "layers",
      projectId: project.id,
      prompt: project.title,
      provider: "codex",
      model: "test",
      width: 1,
      height: 1,
      blob: project.previewBlob,
    } as const;
    await expect(addHistory([{ ...image, projectId: "a".repeat(129) }])).rejects.toThrow();
    const [item] = await addHistory([image]);
    expect((await listHistoryPage()).entries[0].projectId).toBe(project.id);
    const activity = await listHistoryActivity();
    expect(activity).toMatchObject([{ tool: "layers" }]);
    expect(computeStats(activity).byTool.layers).toBe(1);
    expect(computeStats([]).byTool.layers).toBe(0);
    const { json } = await exportHistoryBackup();
    await deleteHistory(item.id);
    expect(await importHistoryBackup(json)).toMatchObject({ imported: 1 });
    expect((await getHistory(item.id))?.projectId).toBe(project.id);
    expect(await getLayerProject(project.id)).toBeDefined();
  });
});
