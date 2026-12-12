import { describe, expect, it } from "vitest";
import { z } from "zod";
import { PRESET_IDS } from "@/lib/presets";
import {
  CameraSpecSchema,
  DescribeResultSchema,
  EditParamsSchema,
  EnhanceParamsSchema,
  GenerateParamsSchema,
} from "@/lib/schemas";

describe("request schemas", () => {
  describe.each([
    { name: "generate", schema: GenerateParamsSchema, extra: {} },
    { name: "control", schema: EditParamsSchema, extra: { mode: "control", control: "sketch" } },
    { name: "enhance", schema: EnhanceParamsSchema, extra: {} },
  ])("$name view compatibility", ({ schema, extra }) => {
    const base = { provider: "codex", prompt: "경사지 주택", ...extra };

    it("converts the legacy 3D perspective value to exterior", () => {
      expect(schema.parse({ ...base, view: "perspective" })).toMatchObject({ view: "exterior" });
    });

    it("preserves every current view and allows an omitted view", () => {
      for (const view of PRESET_IDS.view) {
        expect(schema.parse({ ...base, view })).toMatchObject({ view });
      }
      expect(schema.parse(base)).not.toHaveProperty("view");
    });

    it.each(["panorama", "", null, 42])("still rejects invalid view %s", (view) => {
      expect(schema.safeParse({ ...base, view }).success).toBe(false);
    });
  });

  it("rejects unknown transform presets including camera group", () => {
    const r1 = EditParamsSchema.safeParse({
      mode: "transform",
      provider: "gemini",
      selections: { time: "midnight-disco" },
    });
    expect(r1.success).toBe(false);

    const r2 = EditParamsSchema.safeParse({
      mode: "transform",
      provider: "gemini",
      selections: { camera: "teleport-behind" },
    });
    expect(r2.success).toBe(false);

    const ok = EditParamsSchema.safeParse({
      mode: "transform",
      provider: "gemini",
      selections: { camera: "orbit-left" },
    });
    expect(ok.success).toBe(true);
  });

  it("rejects unknown providers and presets", () => {
    expect(GenerateParamsSchema.safeParse({ provider: "llama", prompt: "x" }).success).toBe(false);
    expect(
      GenerateParamsSchema.safeParse({ provider: "gemini", prompt: "x", style: "rococo" }).success,
    ).toBe(false);
  });

  it("validates camera spec: allows empty object and valid ids, rejects unknown ids", () => {
    expect(CameraSpecSchema.safeParse({}).success).toBe(true);
    expect(
      GenerateParamsSchema.safeParse({
        provider: "gemini",
        prompt: "x",
        camera: {},
      }).success,
    ).toBe(true);
    expect(
      GenerateParamsSchema.safeParse({
        provider: "gemini",
        prompt: "x",
        camera: {
          projection: "two-point",
          height: "eye",
          azimuth: "front-left",
          lens: "normal",
          distance: "full",
          composition: "thirds",
          verticals: "corrected",
        },
      }).success,
    ).toBe(true);
    expect(
      GenerateParamsSchema.safeParse({
        provider: "gemini",
        prompt: "x",
        camera: { lens: "fisheye-8mm" },
      }).success,
    ).toBe(false);
    expect(
      EnhanceParamsSchema.safeParse({
        provider: "codex",
        prompt: "x",
        camera: { azimuth: "north-west" },
      }).success,
    ).toBe(false);
  });

  it("caps image count at 4", () => {
    const r = GenerateParamsSchema.safeParse({ provider: "gemini", prompt: "x", count: 5 });
    expect(r.success).toBe(false);
  });

  it("rejects blank prompts", () => {
    expect(GenerateParamsSchema.safeParse({ provider: "gemini", prompt: "   " }).success).toBe(
      false,
    );
  });
});

describe("describe JSON schema", () => {
  // OpenAI strict structured output requires every property to be required
  // and additionalProperties:false.
  it("is compatible with OpenAI strict mode including nested cameraSpec", () => {
    const schema = z.toJSONSchema(DescribeResultSchema, { io: "output" }) as {
      properties: Record<string, unknown>;
      required: string[];
      additionalProperties: unknown;
    };
    expect(schema.additionalProperties).toBe(false);
    expect([...schema.required].sort()).toEqual(Object.keys(schema.properties).sort());

    const camProp = schema.properties.cameraSpec as {
      properties: Record<string, unknown>;
      required: string[];
      additionalProperties: unknown;
    };
    expect(camProp.additionalProperties).toBe(false);
    expect([...camProp.required].sort()).toEqual(Object.keys(camProp.properties).sort());
  });
});
