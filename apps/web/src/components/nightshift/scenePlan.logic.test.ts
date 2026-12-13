import type { NightshiftChangeRecord } from "@t3tools/contracts";
import { sceneFromFixture, ZOO_SAMPLE_FIXTURE } from "@t3tools/shared/nightshift/fixture";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import {
  centerOn,
  changeGhosts,
  clampScale,
  fitView,
  isInView,
  labelFontSize,
  labelOffsets,
  measuredPath,
  planBounds,
  planFit,
  routeLegs,
  scaleBar,
  sliceScene,
  VIEWPORT,
  viewToWorld,
  wheelIntent,
  worldToView,
  zoomAt,
} from "./scenePlan.logic";

const { scene, proposedChange } = Result.getOrThrow(
  sceneFromFixture(ZOO_SAMPLE_FIXTURE, { sceneId: "zoo", capturedAt: "2026-12-12T00:00:00Z" }),
);

describe("plan geometry", () => {
  it("pads the bounds around objects, obstruction footprints and extra points", () => {
    expect(planBounds(scene.objects, [[210, 160]])).toEqual({
      minX: -21,
      minZ: -21,
      maxX: 231,
      maxZ: 181,
    });
  });

  it("fits the bounds at one scale for both axes and round-trips world and view points", () => {
    const view = fitView({ minX: 0, minZ: 0, maxX: 200, maxZ: 100 });
    expect(view).toEqual({ cx: 100, cz: 50, scale: VIEWPORT.width / 200 });
    expect(worldToView(view, [100, 50])).toEqual([VIEWPORT.width / 2, VIEWPORT.height / 2]);
    expect(worldToView(view, [0, 0])).toEqual([0, VIEWPORT.height / 2 - 50 * view.scale]);
    expect(viewToWorld(view, worldToView(view, [37, -12]))).toEqual([37, -12]);
  });

  it("centers an object, keeps the point under the pointer when zooming, and clamps the zoom", () => {
    const view = { cx: 0, cz: 0, scale: 2 };
    expect(centerOn(view, [60, 60])).toEqual({ cx: 60, cz: 60, scale: 2 });
    expect(centerOn(view, [60, 60], 4)).toEqual({ cx: 60, cz: 60, scale: 4 });

    const anchor = [100, 50] as const;
    const zoomed = zoomAt(view, 2, anchor, 2);
    expect(zoomed.scale).toBe(4);
    expect(viewToWorld(zoomed, anchor)).toEqual(viewToWorld(view, anchor));

    expect(clampScale(0.01, 2)).toBe(0.5);
    expect(clampScale(1000, 2)).toBe(80);
    expect(zoomAt(view, 1000, anchor, 2).scale).toBe(80);
  });

  it("rounds the scale bar down to 1, 2 or 5 times a power of ten studs", () => {
    expect(scaleBar(1, 100)).toEqual({ studs: 100, length: 100 });
    expect(scaleBar(1.7, 100)).toEqual({ studs: 50, length: 85 });
    expect(scaleBar(0.3, 100)).toEqual({ studs: 200, length: 60 });
    expect(scaleBar(40, 100)).toEqual({ studs: 2, length: 80 });
  });
});

describe("routeLegs", () => {
  it("times each leg at the scene's speed and adds the pickup", () => {
    const legs = routeLegs(scene, ["spawn", "bridge", "east"], 0.4);
    expect(legs.legs.map((leg) => [leg.from, leg.to, leg.seconds])).toEqual([
      ["spawn", "bridge", 6],
      ["bridge", "east", 6],
    ]);
    expect(legs.pickupSeconds).toBe(0.4);
    expect(legs.totalSeconds.toFixed(1)).toBe("12.4");
  });
});

describe("changeGhosts", () => {
  const record = (
    status: NightshiftChangeRecord["status"],
    to: readonly [number, number],
    at: string,
  ): NightshiftChangeRecord => ({
    change: { ...proposedChange!, createdAt: at, ops: [{ ...proposedChange!.ops[0]!, to }] },
    status,
    ...(status === "applied" ? { appliedAt: at } : {}),
  });

  it("uses the newest proposed or applied change touching each object", () => {
    const ghosts = changeGhosts(
      [
        record("proposed", [1, 1], "2026-12-12T01:00:00Z"),
        record("proposed", [210, 160], "2026-12-12T02:00:00Z"),
        record("reverted", [9, 9], "2026-12-12T03:00:00Z"),
      ],
      scene,
    );
    expect(ghosts.get("east")).toEqual({ kind: "proposed", from: [60, 60], to: [210, 160] });
  });

  it("shows where an applied change moved the object from", () => {
    const moved = {
      ...scene,
      objects: scene.objects.map((o) =>
        o.id === "east" ? { ...o, position: [210, 160] as const } : o,
      ),
    };
    const ghosts = changeGhosts([record("applied", [210, 160], "2026-12-12T02:00:00Z")], moved);
    expect(ghosts.get("east")).toEqual({ kind: "applied", from: [60, 60], to: [210, 160] });
  });
});

describe("map interaction", () => {
  it("zooms on Ctrl or ⌘ with the wheel, which is also how a trackpad pinch arrives; a plain wheel scrolls", () => {
    expect(wheelIntent({ ctrlKey: false, metaKey: false })).toBe("scroll");
    expect(wheelIntent({ ctrlKey: true, metaKey: false })).toBe("zoom");
    expect(wheelIntent({ ctrlKey: false, metaKey: true })).toBe("zoom");
  });

  it("fits every object and both ends of every ghost inside the viewport", () => {
    const ghosts = new Map([
      ["east", { kind: "proposed" as const, from: [60, 60] as const, to: [210, 160] as const }],
      ["vent", { kind: "applied" as const, from: [-80, -40] as const, to: [0, 60] as const }],
    ]);
    const view = planFit(scene.objects, ghosts);
    const points = [
      ...scene.objects.map((o) => o.position),
      ...[...ghosts.values()].flatMap((g) => [g.from, g.to]),
    ];
    for (const point of points) expect(isInView(view, point)).toBe(true);
    expect(planFit(scene.objects, new Map()).scale).toBeGreaterThan(view.scale);
  });

  it("tells whether a point is inside the viewport, less a margin", () => {
    const view = { cx: 0, cz: 0, scale: 1 };
    expect(isInView(view, [0, 0])).toBe(true);
    expect(isInView(view, [VIEWPORT.width / 2 - 1, 0])).toBe(true);
    expect(isInView(view, [VIEWPORT.width / 2 - 1, 0], 20)).toBe(false);
    expect(isInView(view, [0, VIEWPORT.height])).toBe(false);
  });

  it("keeps labels at least 11 screen pixels tall in a narrow panel and never below 10 view units", () => {
    expect(labelFontSize(VIEWPORT.width)).toBe(11);
    expect(labelFontSize(VIEWPORT.width * 2)).toBe(10);
    expect(labelFontSize(VIEWPORT.width / 2)).toBe(22);
    expect(labelFontSize(0)).toBe(10);
  });
});

describe("labelOffsets", () => {
  const box = (left: number, top: number, width = 40, height = 10) => ({
    left,
    top,
    width,
    height,
  });

  it("leaves labels that do not touch where they are", () => {
    expect(labelOffsets([box(0, 0), box(100, 0), box(0, 50)])).toEqual([0, 0, 0]);
  });

  it("moves a later label below, then above, an earlier one it would overlap", () => {
    expect(labelOffsets([box(0, 0), box(10, 2)])).toEqual([0, 11]);
    expect(labelOffsets([box(0, 0), box(0, 11), box(5, 0)])).toEqual([0, 0, -11]);
  });

  it("keeps a label in place when every nearby slot is taken", () => {
    const stack = [-2, -1, 0, 1, 2].map((row) => box(0, row * 11));
    expect(labelOffsets([...stack, box(0, 0)]).at(-1)).toBe(0);
  });
});

describe("changeGhosts ordering", () => {
  it("orders changes by their parsed time, not by how the timestamp is written", () => {
    const at = (createdAt: string, to: readonly [number, number]): NightshiftChangeRecord => ({
      change: { ...proposedChange!, createdAt, ops: [{ ...proposedChange!.ops[0]!, to }] },
      status: "proposed",
    });
    // 02:00+05:00 is 21:00 the day before, so the 01:00Z change is the newer one.
    const ghosts = changeGhosts(
      [at("2026-12-12T02:00:00+05:00", [1, 1]), at("2026-12-12T01:00:00Z", [2, 2])],
      scene,
    );
    expect(ghosts.get("east")?.to).toEqual([2, 2]);
  });
});

describe("sliceScene", () => {
  const layered = {
    ...scene,
    objects: scene.objects.map((o) => ({ ...o, elevation: o.id === "east" ? 10 : 0 })),
  };
  const proposal: NightshiftChangeRecord = { change: proposedChange!, status: "proposed" };
  const path = ["spawn", "bridge", "east"];

  it("shows everything at all heights, with the route and the change", () => {
    const sliced = sliceScene(layered, null, [proposal], path);
    expect(sliced.shown.objects).toHaveLength(layered.objects.length);
    expect(sliced.routeShown).toBe(true);
    expect(sliced.ghosts.has("east")).toBe(true);
  });

  it("hides a route or a change that touches an object off the slice", () => {
    const ground = sliceScene(layered, "0", [proposal], path);
    expect(ground.shown.objects.map((o) => o.id)).not.toContain("east");
    expect(ground.routeShown).toBe(false);
    expect(ground.ghosts.size).toBe(0);

    const upper = sliceScene(layered, "10", [proposal], path);
    expect(upper.shown.objects.map((o) => o.id)).toEqual(["east"]);
    expect(upper.routeShown).toBe(false);
    expect(upper.ghosts.has("east")).toBe(true);
  });

  it("has no route to show when there is no path", () => {
    expect(sliceScene(layered, null, [], undefined).routeShown).toBe(false);
  });

  describe("measuredPath", () => {
    it("draws the newest pathfinding time to a jewel, without its pickup", () => {
      const run = {
        id: "r-1",
        ruleId: "earliest-pickup",
        sceneId: "zoo",
        sceneRevision: "rev",
        subjectId: "east",
        state: "pass" as const,
        method: "simulated" as const,
        estimateKind: "pathfinding" as const,
        value: 30,
        walkSpeed: 16,
        path: [
          [0, 3, 0],
          [100, 3, 50],
          [160, 3, 0],
        ] as const,
        environment: "Offline scene graph",
        source: "studio-native" as const,
        sample: false,
        startedAt: "2026-12-12T00:00:00.000Z",
        finishedAt: "2026-12-12T00:00:00.000Z",
        summary: "",
        missing: [],
      };
      const rules = [{ id: "earliest-pickup", kind: "earliest-pickup" as const }];
      const east = scene.objects.find((o) => o.id === "east")!;
      const measured = measuredPath([run], rules, scene, "east")!;
      expect(measured.points).toEqual([
        [0, 0],
        [100, 50],
        [160, 0],
      ]);
      expect(measured.seconds).toBeCloseTo(30 - (east.pickupSeconds ?? 0));
      expect(measured.length).toBeCloseTo(measured.seconds * 16);
      expect(
        measuredPath([{ ...run, estimateKind: "straight-line-lower-bound" }], rules, scene, "east"),
      ).toBeNull();
      expect(measuredPath([run], rules, scene, "west")).toBeNull();
    });
  });
});
