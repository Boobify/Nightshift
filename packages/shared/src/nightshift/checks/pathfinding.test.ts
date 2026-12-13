import type {
  NightshiftCheckRule,
  NightshiftScene,
  NightshiftSceneObject,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { effectiveState, runChecks, staleCause } from "../checks.ts";
import type { PathResult } from "../fixedScripts.ts";
import { legKey, pathEligible, pathLegs, type PathMeasure } from "./pathfinding.ts";

const object = (id: string, role: NightshiftSceneObject["role"], x: number, z: number) => ({
  id,
  name: id,
  role,
  position: [x, z] as const,
  elevation: 3,
  basis: "observed" as const,
});
const scene: NightshiftScene = {
  schemaVersion: 1,
  id: "studio-place",
  venue: "Place",
  source: "studio-native",
  sample: false,
  units: "studs",
  speed: 16,
  capturedAt: "2026-12-12T00:00:00Z",
  objects: [
    object("spawn", "spawn", 0, 0),
    object("east", "jewel", 160, 0),
    object("west", "jewel", -160, 0),
    object("van", "van", 0, 200),
  ],
  edges: [],
  gaps: [],
};
const rule = (
  kind: "earliest-pickup" | "pair-escape",
  params: NightshiftCheckRule["params"],
): NightshiftCheckRule => ({
  id: kind,
  kind,
  title: kind,
  designGoal: { text: "" },
  params,
  enabled: true,
});
let count = 0;
const context = { now: "2026-12-12T00:00:01Z", newId: () => `run-${++count}` };
const success = (length: number): PathResult => ({
  status: "Success",
  length,
  waypoints: [
    [0, 3, 0, "Walk"],
    [length, 3, 0, "Walk"],
  ],
});
const measure = (legs: Record<string, PathResult>): PathMeasure => ({
  speed: 16,
  digest: "4-00000001-00000002",
  legs: new Map(
    Object.entries(legs).map(([pair, result]) => {
      const [from, to] = pair.split(">");
      return [legKey(from!, to!), result];
    }),
  ),
});

describe("pathLegs", () => {
  it("lists each leg the timed rules need once, earliest pickup first", () => {
    const legs = pathLegs(scene, [rule("earliest-pickup", {}), rule("pair-escape", {})]);
    expect(legs.map((leg) => JSON.parse(leg.key))).toEqual([
      ["spawn", "east"],
      ["spawn", "west"],
      ["east", "west"],
      ["west", "east"],
      ["east", "van"],
      ["west", "van"],
    ]);
    expect(legs[0]!.points).toEqual([0, 3, 0, 160, 3, 0]);
    expect(pathLegs(scene, [{ ...rule("earliest-pickup", {}), enabled: false }])).toEqual([]);
  });

  it("applies only to a Studio capture without a walkable graph", () => {
    expect(pathEligible(scene)).toBe(true);
    expect(pathEligible({ ...scene, sample: true })).toBe(false);
    expect(pathEligible({ ...scene, source: "fixture" })).toBe(false);
    expect(
      pathEligible({
        ...scene,
        edges: [{ from: "spawn", to: "east", kind: "walk", inferred: true }],
      }),
    ).toBe(false);
  });
});

describe("earliest pickup with Roblox pathfinding", () => {
  it("times the path length at the walk speed and can pass the target", () => {
    const paths = measure({ "spawn>east": success(480), "spawn>west": success(320) });
    const [east, west] = runChecks(scene, [rule("earliest-pickup", { minimumSeconds: 25 })], {
      ...context,
      paths,
    });
    expect(east).toMatchObject({
      state: "pass",
      value: 30,
      estimateKind: "pathfinding",
      walkSpeed: 16,
      geometryDigest: "4-00000001-00000002",
      path: [
        [0, 3, 0],
        [480, 3, 0],
      ],
    });
    expect(east!.summary).toContain(
      "Roblox pathfinding at 16 studs/s: ignores doors, hazards, interactions and other players",
    );
    expect(west).toMatchObject({ state: "fail", value: 20 });
  });

  it("fails with no walkable path, and falls back to a straight line when a path is missing", () => {
    const paths = measure({
      "spawn>east": { status: "NoPath" },
      "spawn>west": { status: "Skipped" },
    });
    const [east, west] = runChecks(scene, [rule("earliest-pickup", { minimumSeconds: 5 })], {
      ...context,
      paths,
    });
    expect(east).toMatchObject({ state: "fail", estimateKind: "pathfinding" });
    expect(east!.summary).toContain("No walkable path found");
    expect(west).toMatchObject({ state: "unknown", estimateKind: "straight-line-lower-bound" });
    expect(west!.missing).toContain("Roblox pathfinding ran out of time before this path");
  });

  it("keeps straight lines, saying why, when the script could not run", () => {
    const [east] = runChecks(scene, [rule("earliest-pickup", { minimumSeconds: 5 })], {
      ...context,
      paths: { unavailable: "Roblox pathfinding was not run: Studio is in Play mode" },
    });
    expect(east).toMatchObject({ estimateKind: "straight-line-lower-bound", state: "unknown" });
    expect(east!.missing).toContain("Roblox pathfinding was not run: Studio is in Play mode");
  });
});

describe("pair escape with Roblox pathfinding", () => {
  it("sums the three measured legs and both pickups; a leg with no path fails the order", () => {
    const paths = measure({
      "spawn>east": success(160),
      "spawn>west": success(160),
      "east>west": success(320),
      "west>east": { status: "NoPath" },
      "east>van": success(256),
      "west>van": success(256),
    });
    const runs = runChecks(
      scene,
      [rule("pair-escape", { minimumSeconds: 30, maximumSeconds: 60 })],
      {
        ...context,
        paths,
      },
    );
    expect(runs).toHaveLength(2);
    expect(runs[0]).toMatchObject({
      variant: "east->west",
      state: "pass",
      value: 46,
      route: ["spawn", "east", "west", "van"],
    });
    expect(runs[1]).toMatchObject({ variant: "west->east", state: "fail" });
    expect(runs[1]!.summary).toContain("No walkable path found");
  });
});

describe("staleness by walls", () => {
  it("makes only pathfinding results stale once the walls changed after them", () => {
    const rules = [rule("earliest-pickup", { minimumSeconds: 25 })];
    const [measured] = runChecks(scene, rules, {
      ...context,
      paths: measure({ "spawn>east": success(480), "spawn>west": success(480) }),
    });
    const [bound] = runChecks(scene, rules, context);
    const walls = {
      rules,
      invalidations: [{ dependency: "walls" as const, at: "2026-12-12T00:05:00Z" }],
    };
    const revision = measured!.sceneRevision;
    expect(staleCause(measured!, revision, walls)).toBe("walls");
    expect(effectiveState(measured!, revision, walls)).toBe("stale");
    expect(staleCause(bound!, revision, walls)).toBeNull();
    const before = {
      rules,
      invalidations: [{ dependency: "walls" as const, at: "2026-12-11T00:00:00Z" }],
    };
    expect(effectiveState(measured!, revision, before)).toBe("pass");
  });
});
