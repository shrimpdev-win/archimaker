// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { getToolDraft, resultSession, setToolDraft, sourceSession } from "./toolSession";

it("isolates private stores and shares keyed source lifetimes", () => {
  expect(sourceSession().get()).not.toBe(sourceSession().get());
  expect(sourceSession("/a").get().lifetime).toBe(sourceSession("/a").get().lifetime);
  expect(sourceSession("/a").get().lifetime).not.toBe(sourceSession("/b").get().lifetime);
});

it("publishes stable result snapshots without changing the server snapshot", () => {
  const store = resultSession("/a");
  const listener = vi.fn();
  const off = store.subscribe(listener);
  const snapshot = { ...store.get(), expected: 4 };
  store.set(snapshot);
  store.set(snapshot);
  off();
  expect(resultSession("/a").get()).toBe(snapshot);
  expect(store.server().expected).toBe(1);
  store.set(store.server());
  expect(listener).toHaveBeenCalledOnce();
});

it("preserves per-tool drafts independently", () => {
  setToolDraft("/a", { prompt: "house" });
  setToolDraft("/b", { prompt: "office" });
  expect(getToolDraft<{ prompt: string }>("/a")?.prompt).toBe("house");
});
