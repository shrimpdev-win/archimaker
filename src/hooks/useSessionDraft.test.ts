// @vitest-environment jsdom
import { act, createElement, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSessionDraft } from "@/hooks/useSessionDraft";

let root: Root;
let edit: (text: string) => void;
const draftKey = "test-generate-draft";
function Harness({ skipRestore = false }: { skipRestore?: boolean }) {
  const [text, setText] = useState("");
  edit = setText;
  useSessionDraft(
    draftKey,
    text,
    (saved) => {
      if (typeof saved === "string") setText(saved);
    },
    skipRestore,
  );
  return createElement("span", {}, text);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sessionStorage.clear();
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("restores a saved draft in StrictMode before writing and persists subsequent edits", async () => {
  sessionStorage.setItem(draftKey, JSON.stringify("복원할 설계"));
  await act(async () => root.render(createElement(StrictMode, {}, createElement(Harness))));
  expect(JSON.parse(sessionStorage.getItem(draftKey) ?? "null")).toBe("복원할 설계");
  await act(async () => edit("돌아올 때의 설계"));
  expect(JSON.parse(sessionStorage.getItem(draftKey) ?? "null")).toBe("돌아올 때의 설계");
});

it("lets an explicit handoff start with fresh options", async () => {
  sessionStorage.setItem(draftKey, JSON.stringify("이전 설계"));
  await act(async () => root.render(createElement(Harness, { skipRestore: true })));
  expect(JSON.parse(sessionStorage.getItem(draftKey) ?? "null")).toBe("");
});
