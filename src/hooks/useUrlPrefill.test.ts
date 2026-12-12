// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUrlPrefill } from "@/hooks/useUrlPrefill";
import type { CameraSpec } from "@/lib/camera/spec";
import type { GenerateRecipe } from "@/lib/client/history";
import { buildEditPrompt } from "@/lib/prompts";

const { getHistory, error, params } = vi.hoisted(() => ({
  getHistory: vi.fn(),
  error: vi.fn(),
  params: new URLSearchParams(),
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => params }));
vi.mock("@/components/shell/Toast", () => ({ useToast: () => ({ error }) }));
vi.mock("@/lib/client/history", async (original) => ({
  ...(await original<typeof import("@/lib/client/history")>()),
  getHistory,
}));

// The camera the gallery image was generated with.
const madeWith: CameraSpec = { projection: "two-point", height: "drone", azimuth: "front-left" };
const stored = {
  id: "h1",
  prompt: "경사지 주택",
  recipe: {
    v: 1,
    prompt: "경사지 주택",
    promptMode: "compose",
    camera: madeWith,
    aspectRatio: "16:9",
    quality: "high",
  },
};

type OnHistory = NonNullable<Parameters<typeof useUrlPrefill>[0]["onHistory"]>;

let root: Root;
let onHistory: ReturnType<typeof vi.fn<OnHistory>>;
let onCamera: ReturnType<typeof vi.fn<(camera: CameraSpec) => void>>;
let onPrompt: ReturnType<typeof vi.fn<(value: string) => void>>;
let rerender: () => Promise<void>;

async function mount(inheritRecipeCamera?: boolean) {
  function Harness() {
    useUrlPrefill({ onCamera, onHistory, onPrompt, inheritRecipeCamera });
    return null;
  }
  root = createRoot(document.createElement("div"));
  rerender = async () => {
    await act(async () => root.render(createElement(Harness)));
  };
  await rerender();
}

function received(): GenerateRecipe | undefined {
  expect(onHistory).toHaveBeenCalledTimes(1);
  return onHistory.mock.calls[0][1];
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  onHistory = vi.fn<OnHistory>();
  onCamera = vi.fn<(camera: CameraSpec) => void>();
  onPrompt = vi.fn<(value: string) => void>();
  for (const k of [...params.keys()]) params.delete(k);
  params.set("from", "h1");
  getHistory.mockResolvedValue(stored);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("gallery hand-off (?from=)", () => {
  it("passes the recipe camera to screens that use it as the current view", async () => {
    await mount();
    expect(received()?.camera).toEqual(madeWith);
  });

  it("withholds the recipe camera from Transform, keeping the rest of the recipe", async () => {
    await mount(false);
    const recipe = received();
    expect(recipe?.camera).toBeUndefined();
    expect(recipe?.quality).toBe("high");
    expect(recipe?.prompt).toBe("경사지 주택");
  });

  it("still applies an explicit ?camera= on Transform", async () => {
    params.set("camera", "p2.hdr.af-l");
    await mount(false);
    expect(onCamera).toHaveBeenCalledWith(madeWith);
    expect(onHistory.mock.calls[0][2]).toEqual({ cameraFromUrl: true });
  });

  it("keeps the recipe camera when the URL camera is malformed", async () => {
    params.set("camera", "unknown");
    await mount();
    expect(error).toHaveBeenCalledOnce();
    expect(onHistory.mock.calls[0][2].cameraFromUrl).toBe(false);
    expect(received()?.camera).toEqual(madeWith);
  });

  it("reapplies a camera after removing it and follows prompt-only navigation", async () => {
    params.set("camera", "p2.hdr.af-l");
    params.set("prompt", "첫 설계");
    await mount();
    params.delete("camera");
    params.set("prompt", "다음 설계");
    await rerender();
    params.set("camera", "p2.hdr.af-l");
    await rerender();
    expect(onCamera).toHaveBeenCalledTimes(2);
    expect(onPrompt.mock.calls).toEqual([["첫 설계"], ["다음 설계"]]);
  });

  it("ignores a late lookup after navigation to a different recipe", async () => {
    let finish!: (item: typeof stored) => void;
    getHistory.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await mount();
    params.set("from", "next");
    await rerender();
    await act(async () => finish({ ...stored, id: "stale" }));
    expect(onHistory).toHaveBeenCalledTimes(1);
    expect(onHistory.mock.calls[0][0]?.id).toBe("h1");
  });
});

describe("why Transform must not re-send the recipe camera", () => {
  const lightingOnly = {
    mode: "transform",
    provider: "codex",
    prompt: "",
    selections: { time: "night" },
    guide: "off",
    quality: "standard",
    count: 1,
  } as const;

  it("keeps the composition for an option-only change", () => {
    const prompt = buildEditPrompt(lightingOnly, 0);
    expect(prompt).toContain("camera position, framing and composition unchanged");
    expect(prompt).not.toContain("viewpoint movement");
  });

  it("would turn the same change into a viewpoint move if the camera came along", () => {
    const prompt = buildEditPrompt({ ...lightingOnly, camera: madeWith }, 0);
    expect(prompt).toContain("viewpoint movement");
  });
});
