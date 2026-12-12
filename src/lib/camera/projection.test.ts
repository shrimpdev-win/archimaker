import { describe, expect, it } from "vitest";
import { BUILDING_MASS, getBuildingMass, projectScene } from "@/lib/camera/projection";
import type { CameraAzimuth, CameraDistance, CameraHeight } from "@/lib/camera/spec";
import { CAMERA_AZIMUTHS, CAMERA_HEIGHTS } from "@/lib/presets";

describe("camera/projection", () => {
  it("does not lower the aerial viewing angle when minimal framing is selected", () => {
    const scene = projectScene({
      camera: {
        height: "aerial",
        azimuth: "front-left",
        distance: "context",
        composition: "minimal",
      },
      width: 1536,
      height: 864,
    });
    expect(scene.bbox.fill).toBeCloseTo(0.25, 3);
    expect(scene.horizonY).toBeLessThan(0);
    const area = (points: { x: number; y: number }[]) =>
      Math.abs(
        points.reduce((sum, p, i) => {
          const q = points[(i + 1) % points.length];
          return sum + p.x * q.y - q.x * p.y;
        }, 0),
      ) / 2;
    const roof = scene.faces.find((f) => f.id === "top");
    expect(roof).toBeDefined();
    const walls = scene.faces.filter((f) => f.id !== "top").reduce((n, f) => n + area(f.points), 0);
    expect(area(roof!.points)).toBeGreaterThan(walls);
  });
  it("1. 정면·아이레벨(azimuth: front, height: eye)이면 front 면만 보이고 top 면은 보이지 않는다", () => {
    const scene = projectScene({
      camera: { azimuth: "front", height: "eye" },
      width: 1024,
      height: 768,
    });
    const visibleIds = scene.faces.map((f) => f.id);
    expect(visibleIds).toEqual(["front"]);
    expect(visibleIds).not.toContain("top");
  });

  it("2. 정면 좌 45°·아이레벨(azimuth: front-left, height: eye)이면 front와 left 면이 보인다", () => {
    const scene = projectScene({
      camera: { azimuth: "front-left", height: "eye" },
      width: 1024,
      height: 768,
    });
    const visibleIds = scene.faces.map((f) => f.id);
    expect(visibleIds).toContain("front");
    expect(visibleIds).toContain("left");
    expect(visibleIds).not.toContain("top");
    expect(visibleIds).not.toContain("right");
    expect(visibleIds).not.toContain("back");
  });

  it("3. 조감(height: aerial, azimuth: front-left)이면 top 면이 보인다", () => {
    const scene = projectScene({
      camera: { height: "aerial", azimuth: "front-left" },
      width: 1024,
      height: 768,
    });
    const visibleIds = scene.faces.map((f) => f.id);
    expect(visibleIds).toContain("top");
    expect(visibleIds).toContain("front");
    expect(visibleIds).toContain("left");
  });

  it("4. 8방위 × 6높이 전 조합(48개)에서 에러 없이 실행되고 모든 좌표가 유한수이며 최소 1개 이상의 면이 보인다", () => {
    const azimuths = CAMERA_AZIMUTHS.map((a) => a.id as CameraAzimuth);
    const heights = CAMERA_HEIGHTS.map((h) => h.id as CameraHeight);

    expect(azimuths.length * heights.length).toBe(48);

    for (const azimuth of azimuths) {
      for (const height of heights) {
        const scene = projectScene({
          camera: { azimuth, height },
          width: 1536,
          height: 1024,
        });

        expect(scene.faces.length).toBeGreaterThanOrEqual(1);
        if (scene.horizonY !== null) {
          expect(Number.isFinite(scene.horizonY)).toBe(true);
        }

        for (const face of scene.faces) {
          expect(face.points.length).toBe(4);
          expect(Number.isFinite(face.depth)).toBe(true);
          for (const pt of face.points) {
            expect(Number.isFinite(pt.x)).toBe(true);
            expect(Number.isFinite(pt.y)).toBe(true);
          }
        }

        expect(Number.isFinite(scene.bbox.minX)).toBe(true);
        expect(Number.isFinite(scene.bbox.minY)).toBe(true);
        expect(Number.isFinite(scene.bbox.maxX)).toBe(true);
        expect(Number.isFinite(scene.bbox.maxY)).toBe(true);
        expect(Number.isFinite(scene.bbox.fill)).toBe(true);
      }
    }
  });

  it("5. 수직 보정(verticals: corrected, projection: two-point) 시 보이는 측면/정면의 수직 모서리 화면 Δx가 0.5px 미만이다", () => {
    const azimuths: CameraAzimuth[] = [
      "front",
      "front-left",
      "front-right",
      "left",
      "right",
      "back-left",
      "back-right",
      "back",
    ];

    for (const azimuth of azimuths) {
      const scene = projectScene({
        camera: {
          projection: "two-point",
          verticals: "corrected",
          height: "eye",
          azimuth,
        },
        width: 1536,
        height: 1024,
      });

      const sideFaces = scene.faces.filter((f) => f.id !== "top");
      expect(sideFaces.length).toBeGreaterThanOrEqual(1);

      for (const face of sideFaces) {
        // Vertices [0]->[3] and [1]->[2] are the two vertical edges of each side face
        const dxLeftEdge = Math.abs(face.points[0].x - face.points[3].x);
        const dxRightEdge = Math.abs(face.points[1].x - face.points[2].x);
        expect(dxLeftEdge).toBeLessThan(0.5);
        expect(dxRightEdge).toBeLessThan(0.5);
      }
    }
  });

  it("6. 거리 버킷(detail, full, context)별로 투영된 bbox.fill이 목표 점유율(1.4, 0.6, 0.33)의 ±5% 이내이다", () => {
    const cases: { distance: CameraDistance; target: number }[] = [
      { distance: "detail", target: 1.4 },
      { distance: "full", target: 0.6 },
      { distance: "context", target: 0.33 },
    ];

    for (const { distance, target } of cases) {
      const scene = projectScene({
        camera: {
          azimuth: "front-left",
          height: "eye",
          distance,
        },
        width: 1536,
        height: 1024,
      });

      const occupancy = distance === "detail" ? scene.bbox.width / scene.width : scene.bbox.fill;
      const relError = Math.abs(occupancy - target) / target;
      expect(relError).toBeLessThan(0.05);
    }
  });

  it.each([
    [1536, 864],
    [864, 1536],
  ])("crops both ends of a detail in a %i × %i frame", (width, height) => {
    for (const projection of ["one-point", "two-point", "orthographic", "isometric"] as const) {
      for (const buildingType of ["house", "tower"]) {
        const { bbox } = projectScene({
          width,
          height,
          buildingType,
          camera: { projection, distance: "detail", composition: "thirds" },
        });
        expect(bbox.minX).toBeLessThan(0);
        expect(bbox.maxX).toBeGreaterThan(width);
      }
    }
  });

  it.each([
    ["worm", 0.3],
    ["drone", 30],
    ["aerial", 150],
  ] as const)("retains the %s altitude for a 150m tower", (height, meters) => {
    const scene = projectScene({
      width: 1000,
      height: 800,
      buildingType: "tower",
      camera: { height, azimuth: "front", projection: "two-point" },
    });
    expect(scene.faces.some((f) => f.id === "top")).toBe(false);
    const facade = scene.faces.find((f) => f.id === "front")!;
    const bottomY = facade.points[0].y;
    const topY = facade.points[3].y;
    expect((bottomY - scene.horizonY!) / (bottomY - topY)).toBeCloseTo(meters / 150, 6);
  });

  it.each([0, -1, 1.5, NaN, Infinity])("rejects invalid frame dimension %s", (width) => {
    expect(() => projectScene({ width, height: 500 })).toThrow(RangeError);
    expect(() => projectScene({ width: 500, height: width })).toThrow(RangeError);
  });

  it("7. 근평면 클리핑 후 gridLines에 NaN이나 Infinity 좌표가 하나도 없다", () => {
    const testConfigs = [
      {
        azimuth: "front-left" as const,
        height: "worm" as const,
        lens: "ultra-wide" as const,
        distance: "detail" as const,
      },
      {
        azimuth: "front" as const,
        height: "eye" as const,
        lens: "normal" as const,
        distance: "full" as const,
      },
      { azimuth: "back-right" as const, height: "aerial" as const, distance: "context" as const },
      { azimuth: "front" as const, height: "top" as const },
      { projection: "isometric" as const, azimuth: "front-left" as const },
      { projection: "orthographic" as const, azimuth: "front" as const },
      { projection: "orthographic" as const, height: "top" as const },
    ];

    for (const camera of testConfigs) {
      const scene = projectScene({
        camera,
        width: 1536,
        height: 1024,
      });

      expect(scene.gridLines.length).toBeGreaterThan(0);
      for (const seg of scene.gridLines) {
        expect(Number.isFinite(seg.x1)).toBe(true);
        expect(Number.isFinite(seg.y1)).toBe(true);
        expect(Number.isFinite(seg.x2)).toBe(true);
        expect(Number.isFinite(seg.y2)).toBe(true);
      }
    }
  });

  it("구도(composition) 및 건물 매스 헬퍼가 명세대로 동작한다", () => {
    expect(getBuildingMass("tower")).toEqual(BUILDING_MASS.tower);
    expect(getBuildingMass("unknown")).toEqual(BUILDING_MASS.default);

    const leadingScene = projectScene({
      camera: { composition: "leading", azimuth: "front" },
      width: 1000,
      height: 800,
    });
    expect(leadingScene.leadingLines).toHaveLength(2);

    const framedScene = projectScene({
      camera: { composition: "framed", azimuth: "front-left" },
      width: 1000,
      height: 800,
    });
    expect(framedScene.foregroundFrame).toHaveLength(2);
    expect(Math.abs(framedScene.bbox.fill - 0.45) / 0.45).toBeLessThan(0.05);

    const minimalScene = projectScene({
      camera: { composition: "minimal", azimuth: "front-left" },
      width: 1000,
      height: 800,
    });
    expect(Math.abs(minimalScene.bbox.fill - 0.3) / 0.3).toBeLessThan(0.05);
    expect(minimalScene.bbox.centerY).toBeCloseTo((2 / 3) * 800, 1);
  });
});
