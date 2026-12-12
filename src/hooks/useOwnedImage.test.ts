// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOwnedImage } from "@/hooks/useOwnedImage";
import type { SourceImage } from "@/lib/client/image";

const { releaseSource } = vi.hoisted(() => ({ releaseSource: vi.fn() }));
vi.mock("@/lib/client/image", () => ({ releaseSource }));

let root: Root;
let state: ReturnType<typeof useOwnedImage>;
function Harness() {
  state = useOwnedImage();
  return null;
}
function source(url: string): SourceImage {
  return { url, width: 10, height: 10, canvas: document.createElement("canvas") };
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("owned reference image", () => {
  it("releases replaced images and the final image on unmount", async () => {
    const first = source("blob:first");
    const second = source("blob:second");
    await act(async () => state[1](first));
    await act(async () => state[1](second));
    expect(releaseSource).toHaveBeenCalledWith(first);
    expect(releaseSource).not.toHaveBeenCalledWith(second);
    await act(async () => root.unmount());
    expect(releaseSource).toHaveBeenCalledWith(second);
  });

  it("releases an asynchronous image delivered after its panel unmounts", async () => {
    const set = state[1];
    await act(async () => root.unmount());
    const late = source("blob:late");
    await act(async () => set(late));
    expect(releaseSource).toHaveBeenCalledWith(late);
  });
});
