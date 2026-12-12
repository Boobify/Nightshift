import type { NightshiftChangeRecord } from "@t3tools/contracts";
import { sceneFromFixture, ZOO_SAMPLE_FIXTURE } from "@t3tools/shared/nightshift/fixture";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import {
  centerOn,
  changeGhosts,
  clampScale,
  fitView,
  planBounds,
  routeLegs,
  scaleBar,
  VIEWPORT,
  viewToWorld,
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
