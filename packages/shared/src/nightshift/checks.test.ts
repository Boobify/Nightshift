import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { effectiveState, runChecks } from "./checks.ts";
import { ZOO_SAMPLE_FIXTURE, sceneFromFixture } from "./fixture.ts";
import { sceneRevision } from "./revision.ts";

const { scene, rules } = Result.getOrThrow(
  sceneFromFixture(ZOO_SAMPLE_FIXTURE, { sceneId: "zoo", capturedAt: "2026-12-12T00:00:00Z" }),
);
let runCount = 0;
const context = { now: "2026-12-12T00:00:01Z", newId: () => `run-${++runCount}` };

describe("runChecks", () => {
  it("measures the sample's earliest pickup as a failing navigable estimate", () => {
    const [pickup] = runChecks(scene, rules, context);
    expect(pickup).toMatchObject({
      subjectId: "east",
      state: "fail",
      value: 12.4,
      units: "s",
      target: { op: ">=", value: 25 },
      method: "simulated",
      estimateKind: "navigable-estimate",
      route: ["spawn", "bridge", "east"],
      sceneRevision: sceneRevision(scene),
      sample: true,
      source: "fixture",
      summary: "The east jewel is reachable in 12.4 s. Your goal is at least 25 s.",
    });
  });

  it("never passes vent continuity or guard sightlines without an observation", () => {
    const runs = runChecks(scene, rules, context).slice(1);
    expect(runs.map((r) => [r.state, r.method])).toEqual([
      ["unknown", "manual"],
      ["unknown", "manual"],
    ]);
    expect(runs.every((r) => r.missing.length > 0)).toBe(true);
  });

  it("is unknown and says why when the spawn or the goal is missing", () => {
    const noSpawn = { ...scene, objects: scene.objects.filter((o) => o.role !== "spawn") };
    const noGoal = rules.map((r) => ({ ...r, params: {} }));
    expect(runChecks(noSpawn, rules, context)[0]?.missing).toEqual(["No spawn point in the scene"]);
    expect(runChecks(scene, noGoal, context)[0]).toMatchObject({
      state: "unknown",
      missing: ["No minimum time set on the rule"],
    });
  });

  it("reports a scene with no jewel as unknown instead of dropping the check", () => {
    const noJewel = { ...scene, objects: scene.objects.filter((o) => o.role !== "jewel") };
    const pickups = runChecks(noJewel, rules, context).filter((r) => r.ruleId === rules[0]!.id);
    expect(pickups).toHaveLength(1);
    expect(pickups[0]).toMatchObject({ state: "unknown", missing: ["No jewel in this scene"] });
    expect(pickups[0]?.subjectId).toBeUndefined();
  });

  it("derives staleness from the scene revision", () => {
    const [run] = runChecks(scene, rules, context);
    expect(effectiveState(run!, sceneRevision(scene))).toBe("fail");
    expect(effectiveState(run!, "other-revision")).toBe("stale");
  });
});
