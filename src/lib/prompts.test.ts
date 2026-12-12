import { describe, expect, it } from "vitest";
import { projectScene } from "@/lib/camera/projection";
import type { CameraSpec } from "@/lib/camera/spec";
import {
  CAMERA_AZIMUTHS,
  CAMERA_COMPOSITIONS,
  CAMERA_DISTANCES,
  CAMERA_HEIGHTS,
  CAMERA_LENSES,
  CAMERA_PROJECTIONS,
  CAMERA_VERTICALS,
} from "@/lib/presets";
import {
  buildEditPrompt,
  buildEnhanceInput,
  buildGeneratePrompt,
  cameraLines,
  isEmptyTransform,
} from "@/lib/prompts";
import { EditParamsSchema, EnhanceParamsSchema, GenerateParamsSchema } from "@/lib/schemas";

const gen = (o: Record<string, unknown>) =>
  GenerateParamsSchema.parse({ provider: "gemini", prompt: "경사지 주택", ...o });
const edit = (o: Record<string, unknown>) => EditParamsSchema.parse({ provider: "codex", ...o });

describe("buildGeneratePrompt", () => {
  it("weaves selected presets into the prompt and is byte-identical when camera is empty", () => {
    const withoutCam = buildGeneratePrompt(
      gen({ view: "aerial", style: "hanok", lighting: "night" }),
      0,
    );
    const withEmptyCam = buildGeneratePrompt(
      gen({ view: "aerial", style: "hanok", lighting: "night", camera: {} }),
      0,
    );
    expect(withEmptyCam).toBe(withoutCam);
    expect(withoutCam).toContain("경사지 주택");
    expect(withoutCam).toContain("bird's-eye");
    expect(withoutCam).toContain("hanok");
    expect(withoutCam).toContain("night scene");
    expect(withoutCam).not.toContain("style references");
    expect(withoutCam).not.toContain("Camera:");
  });

  it("includes camera & framing lines and priority clause when View and Camera coexist", () => {
    const p = buildGeneratePrompt(
      gen({
        view: "exterior",
        camera: {
          height: "eye",
          azimuth: "front-left",
          lens: "normal",
          projection: "two-point",
          verticals: "corrected",
          distance: "full",
          composition: "thirds",
        },
      }),
      0,
    );
    expect(p).toContain("eye-level (1.6 m)");
    expect(p).toContain("front-left 45° view");
    expect(p).toContain("35 mm lens");
    expect(p).toContain("two-point perspective");
    expect(p).toContain("parallel upright verticals");
    expect(p).toContain("Framing: whole building; its larger side ≈60% of the frame.");
    expect(p).toContain("silhouette center at 67% width, 55% height");
    expect(p).toContain("right third");
    expect(p).toContain("do not recenter");
    expect(p).toContain("Camera overrides View.");
  });

  it("strips conflicting camera axes before building prompt", () => {
    const lines = cameraLines({
      projection: "isometric",
      lens: "tele",
      height: "eye",
      azimuth: "front",
    });
    expect(lines.join("\n")).toContain("isometric axonometric projection");
    expect(lines.join("\n")).not.toContain("85 mm");
    expect(lines.join("\n")).not.toContain("eye-level");
    expect(lines.join("\n")).not.toContain("head-on front facade");
  });

  it("includes camera lines in buildEnhanceInput", () => {
    const enh = buildEnhanceInput(
      EnhanceParamsSchema.parse({
        provider: "codex",
        prompt: "노출콘크리트 주택",
        camera: { height: "drone", distance: "context" },
      }),
    );
    expect(enh).toContain("Camera: drone (30 m)");
    expect(enh).toContain("Framing: small building amid site; its larger side ≈");
  });

  it("mentions references only when attached", () => {
    expect(buildGeneratePrompt(gen({}), 2)).toContain(
      "The attached images are style references only",
    );
  });

  it("adds composition guide role lines and adjusts reference wording when guide is active", () => {
    const balanced = buildGeneratePrompt(gen({ guide: "balanced" }), 2);
    expect(balanced).toContain("Image 1 is a composition guide, not a design");
    expect(balanced).not.toContain("Match them exactly.");
    expect(balanced).toContain("Images after the first are style references only");

    const strict = buildGeneratePrompt(gen({ guide: "strict" }), 0);
    expect(strict).toContain("Match them exactly.");

    const photoRef = buildGeneratePrompt(gen({ guide: "balanced", guideSource: "photo-edges" }), 0);
    expect(photoRef).toContain("Image 1 is a composition reference");
  });

  it("preserves the raw brief while honoring active camera and attachment controls", () => {
    expect(buildGeneratePrompt(gen({ promptMode: "raw", view: "aerial" }), 0)).toBe("경사지 주택");
    const raw = buildGeneratePrompt(
      gen({ promptMode: "raw", view: "aerial", camera: { height: "worm" } }),
      1,
    );
    expect(raw).toContain("ground-level (0.3 m)");
    expect(raw).toContain("style references only");
    expect(raw).not.toContain("bird's-eye");

    const rawWithGuide = buildGeneratePrompt(
      gen({ promptMode: "raw", view: "aerial", camera: { height: "worm" }, guide: "balanced" }),
      1,
    );
    expect(rawWithGuide).toContain("경사지 주택");
    expect(rawWithGuide).toContain("Image 1 is a composition guide, not a design");
    expect(rawWithGuide).toContain("Images after the first are style references only");
    expect(rawWithGuide).toContain("ground-level (0.3 m)");
  });
});

describe("buildEditPrompt", () => {
  it("lists every selected transform preset plus the free-text instruction", () => {
    const p = buildEditPrompt(
      edit({
        mode: "transform",
        selections: { time: "night", season: "winter" },
        prompt: "간판 제거",
      }),
      0,
    );
    expect(p).toContain("night");
    expect(p).toContain("snow");
    expect(p).toContain("간판 제거");
    expect(p).toContain("camera position, framing and composition unchanged");
  });

  it("replaces camera preservation clause when transform camera group is selected (Phase 5)", () => {
    const p = buildEditPrompt(
      edit({
        mode: "transform",
        selections: { camera: "orbit-left", time: "sunset" },
      }),
      0,
    );
    expect(p).toContain("move the viewpoint about 45° to the left");
    expect(p).toContain("sunset");
    expect(p).toContain(
      "Preserve the building's design, proportions, materials, openings and site except for explicitly requested changes",
    );
    expect(p).not.toContain("camera position, framing and composition unchanged");
  });

  it("describes the control map type and includes camera & guide when specified", () => {
    const p = buildEditPrompt(
      edit({
        mode: "control",
        control: "depth",
        prompt: "목조 주택",
        camera: { height: "drone", azimuth: "front-left" },
        guide: "balanced",
      }),
      2,
    );
    expect(p).toContain("depth map");
    expect(p).toContain("목조 주택");
    expect(p).toContain("Camera: drone (30 m)");
    expect(p).toContain("Image 2 is a composition guide");
    expect(p).toContain("Any images after the second are style references only");
  });

  it("supports camera spec and guide in transform and inpaint modes", () => {
    const tf = buildEditPrompt(
      edit({
        mode: "transform",
        camera: { height: "aerial", composition: "minimal" },
        guide: "strict",
      }),
      1,
    );
    expect(tf).toContain("aerial (150 m)");
    expect(tf).toContain("Image 2 is a composition guide");
    expect(tf).toContain("Apply only the listed changes and viewpoint movement");

    const inp = buildEditPrompt(
      edit({
        mode: "inpaint",
        prompt: "유리 온실 증축",
        camera: { lens: "wide", verticals: "corrected" },
      }),
      0,
    );
    expect(inp).toContain("24 mm wide-angle lens");
    expect(inp).toContain("parallel upright verticals");
  });

  it("detects empty transforms", () => {
    expect(isEmptyTransform(edit({ mode: "transform" }))).toBe(true);
    expect(isEmptyTransform(edit({ mode: "transform", prompt: "x" }))).toBe(false);
    expect(isEmptyTransform(edit({ mode: "transform", camera: { azimuth: "front-left" } }))).toBe(
      false,
    );
  });
});

describe("camera constraint coherence", () => {
  it("keeps all seven-axis combinations within the 600-character camera addition budget", () => {
    const axes = {
      projection: CAMERA_PROJECTIONS,
      height: CAMERA_HEIGHTS,
      azimuth: CAMERA_AZIMUTHS,
      lens: CAMERA_LENSES,
      distance: CAMERA_DISTANCES,
      composition: CAMERA_COMPOSITIONS,
      verticals: CAMERA_VERTICALS,
    };
    const keys = Object.keys(axes) as (keyof typeof axes)[];
    const base = gen({ guide: "strict", view: "exterior" });
    const baselineLength = buildGeneratePrompt(base, 0).length;
    let maxDelta = 0;
    let maxCamera: CameraSpec = {};
    const visit = (index: number, camera: CameraSpec) => {
      if (index === keys.length) {
        const delta = buildGeneratePrompt({ ...base, camera }, 0).length - baselineLength;
        if (delta > maxDelta) {
          maxDelta = delta;
          maxCamera = camera;
        }
        return;
      }
      const key = keys[index];
      for (const preset of axes[key]) visit(index + 1, { ...camera, [key]: preset.id });
    };
    visit(0, {});
    console.info(`Maximum camera addition: ${maxDelta}/600 characters`);
    expect(maxDelta, JSON.stringify(maxCamera)).toBeLessThanOrEqual(600);
  });

  it.each(["front", "back", "left", "right"] as const)(
    "preserves a head-on %s direction with two-point selected",
    (azimuth) => {
      const text = cameraLines({ azimuth, projection: "two-point", verticals: "corrected" }).join(
        "\n",
      );
      expect(text).toContain("head-on two-point limit");
      expect(text).toContain("one horizontal vanishing point at infinity");
      expect(text).toContain("no corner rotation");
      expect(text).not.toContain("two horizon vanishing points");
      expect(text).not.toContain("45°");
      if (azimuth === "back") expect(text).toContain("front faces away, hidden");
    },
  );

  it.each(["front-left", "back-left"] as const)(
    "retains ordinary two-point perspective for %s",
    (azimuth) => {
      const text = cameraLines({ azimuth, projection: "two-point" }).join("\n");
      expect(text).toContain("two horizon vanishing points");
      expect(text).toContain("sides named from it; never mirror");
      if (azimuth === "back-left") expect(text).toContain("front faces away, hidden");
    },
  );

  it("uses a plan for top orthographic and an elevation for ordinary orthographic", () => {
    const top = buildGeneratePrompt(
      gen({
        camera: { height: "top", projection: "orthographic", azimuth: "front" },
        guide: "strict",
      }),
      0,
    );
    expect(top).toContain("orthographic roof/site plan");
    expect(top).toContain("roofs and ground only; vertical walls and their windows occluded");
    expect(top).toContain("front plan orientation");
    expect(top).not.toContain("head-on front facade");
    expect(top).not.toContain("elevation");
    expect(top).not.toContain("converging ground grid");
    expect(cameraLines({ projection: "orthographic", azimuth: "front" }).join("\n")).toContain(
      "orthographic elevation",
    );
  });

  it("keeps isometric parallel and avoids perspective or sky requirements in its guide", () => {
    const text = buildGeneratePrompt(
      gen({ camera: { projection: "isometric", composition: "minimal" }, guide: "strict" }),
      0,
    );
    expect(text).toContain("30°/30°");
    expect(text).toContain("35.264° above horizontal");
    expect(text).toContain("equal-axis scale, parallel edges");
    expect(text).toContain("upright verticals; no horizon or vanishing points");
    expect(text).not.toContain("converging ground grid");
    expect(text).not.toContain("open sky");
  });

  it.each([
    { azimuth: "front-left", composition: "thirds", distance: "full" },
    { azimuth: "front-right", composition: "thirds", distance: "context" },
    { azimuth: "front", composition: "center", distance: "full" },
    { projection: "isometric", composition: "thirds", distance: "full" },
    { projection: "orthographic", height: "top", composition: "minimal", distance: "context" },
    { composition: "minimal" },
  ] satisfies CameraSpec[])("matches the guide's silhouette center and scale for %j", (camera) => {
    const scene = projectScene({ camera, width: 1200, height: 800 });
    const text = cameraLines(camera).join("\n");
    expect(text).toContain(`${Math.round((scene.bbox.centerX / scene.width) * 100)}% width`);
    expect(text).toContain(`${Math.round((scene.bbox.centerY / scene.height) * 100)}% height`);
    const fill = Math.round(scene.bbox.fill * 100);
    expect(text).toContain(`its larger side ≈${fill}% of the frame`);
  });

  it.each(["photo", "photo-edges"] as const)(
    "does not impose generated coordinates on a %s reference",
    (guideSource) => {
      const text = buildGeneratePrompt(
        gen({
          guide: "balanced",
          guideSource,
          camera: { azimuth: "front-left", composition: "thirds", distance: "full" },
        }),
        0,
      );
      expect(text).toContain("Image 1 is a composition reference");
      expect(text).not.toContain("67% width");
      expect(text).not.toContain("height/frame height");
    },
  );

  it("keeps the generated layout consistent with an explicitly selected raw-mode camera", () => {
    const text = buildGeneratePrompt(
      gen({
        promptMode: "raw",
        camera: { composition: "thirds", distance: "full" },
        guide: "balanced",
      }),
      0,
    );
    expect(text).toContain("33% width, 55% height");
  });

  it("gives detail framing priority over a small-building minimal composition", () => {
    const text = buildGeneratePrompt(
      gen({ camera: { distance: "detail", composition: "minimal" }, guide: "strict" }),
      0,
    );
    expect(text).toContain("detail crop wins over small scale");
    expect(text).not.toContain("complete requested building inside");
    expect(text).not.toContain("Keep the building small");
  });

  it.each([
    ["front-left", "screen left→right: left side, front"],
    ["front-right", "screen left→right: front, right side"],
    ["back-left", "screen left→right: rear, left side"],
    ["back-right", "screen left→right: right side, rear"],
  ] as const)("names the on-screen face order for %s", (azimuth, order) => {
    const text = cameraLines({ azimuth }).join("\n");
    expect(text).toContain(order);
    expect(text).toContain("Front = main facade (entrance, largest glazing)");
  });

  it("asks for a real detail crop and visibly converging verticals", () => {
    expect(cameraLines({ distance: "detail" }).join("\n")).toContain(
      "both building ends cut off by the frame",
    );
    expect(cameraLines({ projection: "three-point" }).join("\n")).toContain(
      "verticals visibly converge (5–10° lean)",
    );
  });

  it("uses continuous controls in the prompt and in the projected guide", () => {
    const orbit = { azimuthDeg: 27, heightM: 4.3, focalMm: 43, fill: 0.74 };
    const text = cameraLines({ orbit }).join("\n");
    expect(text).toContain("27° azimuth");
    expect(text).toContain("4.3 m camera height");
    expect(text).toContain("43 mm");
    expect(text).toContain("74%");
    expect(projectScene({ camera: { orbit }, width: 1200, height: 800 }).azimuthDeg).toBe(27);
  });

  it("keeps corners and side faces when the camera moves", () => {
    for (const camera of ["frontal", "straighten"] as const) {
      const text = buildEditPrompt(edit({ mode: "transform", selections: { camera } }), 0);
      expect(text).toContain("openings stay on the face they belong to");
      expect(text).toContain("never unfold the building into one plane");
      expect(text).toContain("order, relative height and proportions");
    }
    const straighten = buildEditPrompt(
      edit({ mode: "transform", selections: { camera: "straighten" } }),
      0,
    );
    expect(straighten).toContain("keeping the same viewpoint, corner and framing");
  });

  it.each(["worm", "drone", "aerial"] as const)("provides visible height cues for %s", (height) => {
    const text = cameraLines({ height }).join("\n");
    const cue = {
      worm: "horizon at the building base",
      drone: "upper surfaces/ground behind",
      aerial: "looking steeply down; roofs/site dominant, small building",
    }[height];
    expect(text).toContain(cue);
  });

  it("allows requested material and context changes while preserving unrequested attributes", () => {
    const text = buildEditPrompt(
      edit({
        mode: "transform",
        selections: { camera: "higher", material: "timber", context: "urban" },
      }),
      0,
    );
    expect(text).toContain("vertical timber cladding");
    expect(text).toContain("dense urban street context");
    expect(text).toContain("materials, openings and site except for explicitly requested changes");
    expect(text).not.toContain("change only the viewpoint");
    expect(text).not.toContain("site exactly the same");
  });
});
