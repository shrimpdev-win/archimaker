import { describe, expect, it } from "vitest";
import {
  buildSegmentSystem,
  heightAtFoot,
  normalizeRegions,
  normalizeScene,
  type SceneModel,
  SceneModelSchema,
  type SegmentModel,
  SegmentModelSchema,
} from "@/lib/spatial";

const expectBox = (box: Record<string, number>, want: Record<string, number>) => {
  for (const [k, v] of Object.entries(want)) expect(box[k]).toBeCloseTo(v);
};

const region = (over: Partial<SegmentModel["regions"][number]> = {}) => ({
  label: "창문 1",
  group: "",
  box: { ymin: 100, xmin: 200, ymax: 300, xmax: 400 },
  polygon: [
    { x: 200, y: 100 },
    { x: 400, y: 100 },
    { x: 400, y: 300 },
    { x: 200, y: 300 },
  ],
  confidence: 0.9,
  ...over,
});

describe("normalizeRegions", () => {
  it("converts 0–1000 coordinates to fractions", () => {
    const [r] = normalizeRegions({ regions: [region()] }, { query: "창문", maxRegions: 12 });
    expectBox(r.box, { x: 0.2, y: 0.1, w: 0.2, h: 0.2 });
    expect(r.polygon[2]).toEqual({ x: 0.4, y: 0.3 });
  });

  it("falls back for a crossing with nonzero signed area and rejects oversized wire outlines", () => {
    const crossing = [
      { x: 0, y: 0 },
      { x: 900, y: 800 },
      { x: 0, y: 900 },
      { x: 500, y: 0 },
    ];
    const oversized = Array.from({ length: 41 }, (_, i) => ({ x: i, y: i }));
    const params = { query: "창문", maxRegions: 12 };
    for (const polygon of [crossing, oversized]) {
      const [out] = normalizeRegions({ regions: [region({ polygon })] }, params);
      expect(out.polygon).toEqual(
        normalizeRegions({ regions: [region({ polygon: [] })] }, params)[0].polygon,
      );
      expect(normalizeScene(scene({ ground: [{ label: "ground", polygon }] })).ground).toEqual([]);
    }
    expect(
      SegmentModelSchema.safeParse({ regions: [region({ polygon: oversized })] }).success,
    ).toBe(false);
    expect(
      SceneModelSchema.safeParse(scene({ ground: [{ label: "ground", polygon: oversized }] }))
        .success,
    ).toBe(false);
  });

  it("repairs swapped boxes and falls back to the box when the outline is unusable", () => {
    const [r] = normalizeRegions(
      {
        regions: [
          region({
            box: { ymin: 300, xmin: 400, ymax: 100, xmax: 200 },
            polygon: [
              { x: 1, y: 1 },
              { x: 2, y: 2 },
            ],
          }),
        ],
      },
      { query: "창문", maxRegions: 12 },
    );
    expectBox(r.box, { x: 0.2, y: 0.1, w: 0.2, h: 0.2 });
    expect(r.polygon).toHaveLength(4);
  });

  it("clamps out-of-frame points and drops empty regions", () => {
    const out = normalizeRegions(
      {
        regions: [
          region({
            polygon: [
              { x: -50, y: 100 },
              { x: 1200, y: 100 },
              { x: 1200, y: 400 },
            ],
          }),
          region({ box: { ymin: 5, xmin: 5, ymax: 5, xmax: 5 }, polygon: [] }),
        ],
      },
      { query: "창문", maxRegions: 12 },
    );
    expect(out).toHaveLength(1);
    expect(out[0].polygon[0].x).toBe(0);
    expect(out[0].polygon[1].x).toBe(1);
  });

  it("keeps the most confident regions and orders them left to right", () => {
    const out = normalizeRegions(
      {
        regions: [
          region({
            label: "오른쪽",
            box: { ymin: 0, xmin: 800, ymax: 100, xmax: 900 },
            polygon: [],
            confidence: 0.8,
          }),
          region({
            label: "낮음",
            box: { ymin: 0, xmin: 0, ymax: 100, xmax: 100 },
            polygon: [],
            confidence: 0.1,
          }),
          region({
            label: "왼쪽",
            box: { ymin: 0, xmin: 100, ymax: 100, xmax: 200 },
            polygon: [],
            confidence: 0.7,
          }),
        ],
      },
      { query: "창문", maxRegions: 2 },
    );
    expect(out.map((r) => r.label)).toEqual(["왼쪽", "오른쪽"]);
  });

  it("maps groups to the requested names, in layer order, and drops unknown groups", () => {
    const out = normalizeRegions(
      {
        regions: [
          region({ label: "건물", group: "Building", confidence: 0.9 }),
          region({ label: "하늘", group: "sky", confidence: 0.9 }),
          region({ label: "???", group: "clouds", confidence: 0.9 }),
        ],
      },
      { query: "레이어", groups: ["sky", "building"], maxRegions: 12 },
    );
    expect(out.map((r) => [r.label, r.group])).toEqual([
      ["하늘", "sky"],
      ["건물", "building"],
    ]);
  });

  it("asks for a partition when groups are given", () => {
    expect(buildSegmentSystem({ groups: ["sky", "building"], maxRegions: 12 })).toContain(
      'Partition Image 1 into these layers, back to front: "sky", "building"',
    );
    expect(buildSegmentSystem({ maxRegions: 5 })).toContain("at most 5 regions");
  });
});

const scene = (over: Partial<SceneModel> = {}): SceneModel => ({
  horizonY: 400,
  cameraHeightM: 1.6,
  ground: [],
  scaleReferences: [],
  confidence: 0.8,
  notes: "보행자 눈높이",
  ...over,
});

describe("heightAtFoot", () => {
  it("scales with the distance below the horizon", () => {
    // Eye height 1.6 m, foot 0.2 below the horizon on a 1000 px image:
    // a 1.6 m object reaches exactly the horizon (200 px).
    expect(heightAtFoot(0.6, 0.4, 1.6, 1.6, 1000)).toBeCloseTo(200);
    expect(heightAtFoot(0.6, 0.4, 1.6, 3.2, 1000)).toBeCloseTo(400);
    expect(heightAtFoot(0.3, 0.4, 1.6, 1.7, 1000)).toBe(0);
  });
});

describe("normalizeScene", () => {
  it("keeps the model's eye height when the references agree", () => {
    const s = normalizeScene(
      scene({ scaleReferences: [{ label: "person", footY: 600, topY: 387.5, heightM: 1.7 }] }),
    );
    expect(s.horizonY).toBeCloseTo(0.4);
    expect(s.cameraHeightM).toBe(1.6);
    expect(s.heightSource).toBe("model");
  });

  it("follows objects of known size when the guessed eye height disagrees", () => {
    // A 1.7 m person whose head is 0.1 below a horizon at 0.4 implies a ~3.4 m eye height.
    const s = normalizeScene(
      scene({
        cameraHeightM: 30,
        scaleReferences: [
          { label: "person", footY: 600, topY: 500, heightM: 1.7 },
          { label: "person", footY: 700, topY: 550, heightM: 1.7 },
        ],
      }),
    );
    expect(s.cameraHeightM).toBeCloseTo(3.4);
    expect(s.heightSource).toBe("references");
  });

  it("does not let a lone or inconsistent reference override the model", () => {
    // Live case: a 2.2 m door on a raised deck implies 0.94 m; the model said 1.6 m.
    const deck = { label: "door", footY: 690, topY: 503, heightM: 2.2 };
    const lone = normalizeScene(scene({ horizonY: 610, scaleReferences: [deck] }));
    expect(lone.cameraHeightM).toBe(1.6);
    expect(lone.heightSource).toBe("model");
    // A person on the terrace (1.6 m) and the door on the deck disagree with each other.
    const person = { label: "person", footY: 900, topY: 592, heightM: 1.7 };
    const mixed = normalizeScene(scene({ horizonY: 610, scaleReferences: [deck, person] }));
    expect(mixed.heightSource).toBe("model");
    // Without a model guess even one reference beats the default.
    const guessless = normalizeScene(
      scene({ horizonY: 610, cameraHeightM: Number.NaN, scaleReferences: [deck] }),
    );
    expect(guessless.cameraHeightM).toBeCloseTo(0.94, 2);
    expect(guessless.heightSource).toBe("references");
  });

  it("ignores references above the horizon and falls back to a standing eye height", () => {
    const s = normalizeScene(
      scene({
        cameraHeightM: Number.NaN,
        scaleReferences: [{ label: "person", footY: 300, topY: 200, heightM: 1.7 }],
      }),
    );
    expect(s.cameraHeightM).toBe(1.6);
    expect(s.heightSource).toBe("default");
  });

  it("allows horizons outside the frame and drops degenerate ground outlines", () => {
    const s = normalizeScene(
      scene({
        horizonY: -350,
        ground: [
          {
            label: "광장",
            polygon: [
              { x: 0, y: 600 },
              { x: 1000, y: 600 },
              { x: 1000, y: 1000 },
            ],
          },
          { label: "점", polygon: [{ x: 1, y: 1 }] },
        ],
      }),
    );
    expect(s.horizonY).toBeCloseTo(-0.35);
    expect(s.ground.map((g) => g.label)).toEqual(["광장"]);
  });
});
