// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSource } from "@/hooks/useSource";
import type { SourceImage } from "@/lib/client/image";

const { loadSource, releaseSource, getHistory, error, params } = vi.hoisted(() => ({
  loadSource: vi.fn(),
  releaseSource: vi.fn(),
  getHistory: vi.fn(),
  error: vi.fn(),
  params: new URLSearchParams(),
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => params }));
vi.mock("@/lib/client/image", () => ({ loadSource, releaseSource }));
vi.mock("@/lib/client/history", () => ({ getHistory }));
vi.mock("@/components/shell/Toast", () => ({ useToast: () => ({ error }) }));

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: Error) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function source(url: string): SourceImage {
  return { url, width: 10, height: 10, canvas: document.createElement("canvas") };
}

let root: Root;
let state: ReturnType<typeof useSource>;
function Harness() {
  state = useSource();
  return null;
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  params.delete("from");
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("source image ownership", () => {
  it("invalidates a running task immediately when its drawing is replaced", async () => {
    const previous = source("blob:a");
    await act(async () => state.setSource(previous));
    const oldBind = state.bindSource;
    const task = new AbortController();
    const run = oldBind(task.signal);
    const pending = deferred<SourceImage>();
    loadSource.mockReturnValueOnce(pending.promise);
    await act(async () => {
      void state.load(new Blob());
      expect(run.aborted).toBe(true);
      expect(() => oldBind(task.signal)).toThrow();
    });
    expect(state.loading).toBe(true);
    await act(async () => pending.resolve(source("blob:b")));
    expect(() => oldBind(task.signal)).toThrow();
    const next = state.bindSource(task.signal);
    expect(next.aborted).toBe(false);
    task.abort();
    expect(next.aborted).toBe(true);
  });

  it("disables execution during a gallery lookup and clears the old source on a missing handoff", async () => {
    await act(async () => state.setSource(source("blob:old")));
    const handoff = deferred<undefined>();
    getHistory.mockReturnValueOnce(handoff.promise);
    params.set("from", "missing-image");
    await act(async () => root.render(createElement(Harness)));
    expect(state.loading).toBe(true);
    expect(state.source).toBeNull();
    expect(() => state.bindSource(new AbortController().signal)).toThrow();
    await act(async () => handoff.resolve(undefined));
    expect(state.loading).toBe(false);
    expect(state.source).toBeNull();
    expect(error).toHaveBeenCalledOnce();
  });

  it("keeps the last selected image when decoding finishes out of order", async () => {
    const old = deferred<SourceImage>();
    const recent = deferred<SourceImage>();
    loadSource.mockReturnValueOnce(old.promise).mockReturnValueOnce(recent.promise);
    let first: Promise<SourceImage | null>;
    let second: Promise<SourceImage | null>;
    await act(async () => {
      first = state.load(new Blob());
      second = state.load(new Blob());
    });
    const newer = source("blob:new");
    await act(async () => {
      recent.resolve(newer);
      await second;
    });
    const stale = source("blob:old");
    await act(async () => {
      old.resolve(stale);
      expect(await first).toBeNull();
    });
    expect(state.source).toBe(newer);
    expect(state.loading).toBe(false);
    expect(releaseSource).toHaveBeenCalledWith(stale);
    expect(releaseSource).not.toHaveBeenCalledWith(newer);
  });

  it("releases an image decoded after unmount", async () => {
    const pending = deferred<SourceImage>();
    loadSource.mockReturnValueOnce(pending.promise);
    let load: Promise<SourceImage | null>;
    await act(async () => {
      load = state.load(new Blob());
      root.unmount();
    });
    const late = source("blob:late");
    await act(async () => {
      pending.resolve(late);
      expect(await load).toBeNull();
    });
    expect(releaseSource).toHaveBeenCalledWith(late);
  });

  it("does not restore a cleared image or display errors from an obsolete load", async () => {
    const pending = deferred<SourceImage>();
    loadSource.mockReturnValueOnce(pending.promise);
    let load: Promise<SourceImage | null>;
    await act(async () => {
      load = state.load(new Blob());
      state.setSource(null);
    });
    await act(async () => {
      pending.reject(new Error("old decode failure"));
      await load;
    });
    expect(state.source).toBeNull();
    expect(state.loading).toBe(false);
    expect(error).not.toHaveBeenCalled();
  });

  it("does not let a delayed gallery handoff replace a user upload", async () => {
    const handoff = deferred<{ blob: Blob }>();
    getHistory.mockReturnValueOnce(handoff.promise);
    params.set("from", "saved-image");
    await act(async () => root.render(createElement(Harness)));
    const uploaded = source("blob:upload");
    loadSource.mockResolvedValueOnce(uploaded);
    await act(async () => {
      await state.load(new Blob());
      handoff.resolve({ blob: new Blob() });
    });
    expect(loadSource).toHaveBeenCalledTimes(1);
    expect(state.source).toBe(uploaded);
  });
});

function Background() {
  state = useSource("/inpaint");
  return null;
}
it("keeps the source and signal across remounts and replaces them on a new handoff", async () => {
  const first = source("blob:first");
  const next = source("blob:next");
  params.set("from", "first");
  getHistory.mockResolvedValue({ blob: new Blob() });
  loadSource.mockResolvedValueOnce(first).mockResolvedValueOnce(next);
  await act(async () => root.render(createElement(Background)));
  const id = state.sourceId;
  const signal = state.bindSource(new AbortController().signal);
  await act(async () => root.render(null));
  await act(async () => root.render(createElement(Background)));
  expect(getHistory).toHaveBeenCalledOnce();
  await act(async () => root.render(null));
  params.delete("from");
  await act(async () => root.render(createElement(Background)));
  expect(state.sourceId).toBe(id);
  expect(state.source).toBe(first);
  expect(signal.aborted).toBe(false);
  expect(releaseSource).not.toHaveBeenCalledWith(first);
  params.set("from", "next");
  await act(async () => root.render(createElement(Background)));
  expect(signal.aborted).toBe(true);
  expect(releaseSource).toHaveBeenCalledWith(first);
  expect(state.source).toBe(next);
  await act(async () => state.setSource(null));
  expect(releaseSource).toHaveBeenCalledWith(next);
});
it("finishes loading an uploaded source while the tool is closed", async () => {
  const late = deferred<SourceImage>();
  const image = source("blob:late");
  loadSource.mockReturnValueOnce(late.promise);
  await act(async () => root.render(createElement(Background)));
  await act(async () => {
    void state.load(new Blob());
  });
  await act(async () => root.render(null));
  late.resolve(image);
  await act(async () => root.render(createElement(Background)));
  expect(state.source).toBe(image);
  expect(state.loading).toBe(false);
  expect(releaseSource).not.toHaveBeenCalledWith(image);
});

it("retries a failed gallery handoff when the same link is reopened", async () => {
  const retry = source("blob:retry");
  params.set("from", "retry");
  getHistory.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ blob: new Blob() });
  loadSource.mockResolvedValueOnce(retry);
  await act(async () => root.render(createElement(Background)));
  expect(state.source).toBeNull();
  await act(async () => root.render(null));
  await act(async () => root.render(createElement(Background)));
  expect(state.source).toBe(retry);
});
