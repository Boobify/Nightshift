import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { effectiveState, obtainedText, runChecks } from "./checks.ts";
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
    // Without a target the time is still measured and shown, but nothing is judged.
    const untargeted = runChecks(scene, noGoal, context)[0];
    expect(untargeted).toMatchObject({
      state: "unknown",
      value: expect.closeTo(12.4, 1),
      missing: ["A target for this check: set one in the rule or import your design brief"],
    });
    expect(untargeted).not.toHaveProperty("target");
    const flat = { ...scene, edges: [] };
    expect(runChecks(flat, noGoal, context)[0]).toMatchObject({
      state: "unknown",
      estimateKind: "straight-line-lower-bound",
      missing: ["A target for this check: set one in the rule or import your design brief"],
    });
  });

  it("uses a straight-line lower bound without edges: it can fail, never pass", () => {
    const at = (x: number, z: number) => [x, z] as const;
    const bare = (jewelAt: readonly [number, number]) => ({
      ...scene,
      edges: [],
      speed: 10,
      objects: scene.objects
        .filter((o) => o.role === "spawn" || o.id === "east")
        .map((o) =>
          o.role === "spawn"
            ? { ...o, position: at(0, 0) }
            : { ...o, position: [...jewelAt] as [number, number], pickupSeconds: 0 },
        ),
    });
    const near = runChecks(bare([30, 40]), rules, context)[0];
    expect(near).toMatchObject({
      state: "fail",
      value: 5,
      method: "simulated",
      estimateKind: "straight-line-lower-bound",
      target: { op: ">=", value: 25 },
    });
    expect(near?.route).toBeUndefined();
    const far = runChecks(bare([300, 400]), rules, context)[0];
    expect(far).toMatchObject({
      state: "unknown",
      value: 50,
      estimateKind: "straight-line-lower-bound",
      missing: ["A navigable or recorded time; a straight-line bound cannot confirm the target"],
    });
    const exact = runChecks(bare([150, 200]), rules, context)[0];
    expect(exact?.state).toBe("unknown");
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

  it("goes stale when a dependency is invalidated after the run, by the rule's kind", () => {
    const [pickup, vent] = runChecks(scene, rules, context);
    const revision = sceneRevision(scene);
    const after = (dependency: "geometry" | "scripts" | "tunables") => ({
      rules,
      invalidations: [{ dependency, at: "2026-12-12T00:00:02Z" }],
    });
    // The pickup time depends on geometry and tunables, not on scripts.
    expect(effectiveState(pickup!, revision, after("scripts"))).toBe("fail");
    expect(effectiveState(pickup!, revision, after("tunables"))).toBe("stale");
    expect(effectiveState(vent!, revision, after("scripts"))).toBe("stale");
    // An invalidation before the run finished does not touch it.
    const before = {
      rules,
      invalidations: [{ dependency: "scripts" as const, at: "2026-12-12T00:00:00Z" }],
    };
    expect(effectiveState(vent!, revision, before)).toBe("unknown");
    // A kind that does not depend on geometry survives a new revision.
    const mode = { ...rules[1]!, id: "mode-practice", kind: "mode-regression" as const };
    const modeRun = { ...vent!, ruleId: "mode-practice" };
    expect(effectiveState(modeRun, "other", { rules: [mode], invalidations: [] })).toBe("unknown");
  });

  it("judges geometry by the scene revision alone, so restored evidence is current again", () => {
    const [pickup] = runChecks(scene, rules, context);
    const revision = sceneRevision(scene);
    const moved = {
      rules,
      invalidations: [{ dependency: "geometry" as const, at: "2026-12-12T00:00:09Z" }],
    };
    // A later geometry record does not touch a run at the current revision.
    expect(effectiveState(pickup!, revision, moved)).toBe("fail");
    expect(effectiveState(pickup!, "other-revision", moved)).toBe("stale");
  });

  it("records computed runs as the rule's and labels where their geometry came from", () => {
    const [pickup] = runChecks(scene, rules, context);
    expect(pickup?.recordedBy).toBe("rule");
    expect(obtainedText(pickup!)).toBe("simulated, navigable-estimate");
    expect(obtainedText({ ...pickup!, source: "studio-agent" })).toBe(
      "Simulated on a scene an agent captured (simulated, navigable-estimate)",
    );
    expect(
      obtainedText({ ...pickup!, source: "studio-agent", recordedBy: "agent", method: "measured" }),
    ).toBe("Reported by an agent with Studio access (measured, navigable-estimate)");
  });
});
