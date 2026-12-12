import type { NightshiftCheckRun } from "@t3tools/contracts";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { applySceneChange } from "./change.ts";
import { effectiveState, latestPerCheck, obtainedText, runChecks } from "./checks.ts";
import { ZOO_SAMPLE_FIXTURE, sceneFromFixture } from "./fixture.ts";
import { sceneRevision } from "./revision.ts";

const { scene, rules, proposedChange } = Result.getOrThrow(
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

describe("latestPerCheck", () => {
  const moved = Result.getOrThrow(applySceneChange(scene, proposedChange!)).scene;
  const [r0, r1] = [sceneRevision(scene), sceneRevision(moved)];
  const at = (on: typeof scene, now: string) =>
    runChecks(on, rules, { now, newId: () => `latest-${++runCount}` });
  const pickup = (runs: ReadonlyArray<NightshiftCheckRun>) =>
    runs.find((run) => run.ruleId === "earliest-pickup")!;
  const staleness = { rules, invalidations: [] };

  it("lets a current run outrank a newer stale one, as after a restore", () => {
    const original = at(scene, "2026-12-12T00:01:00Z");
    const applied = at(moved, "2026-12-12T00:02:00Z");
    const all = [...original, ...applied];
    // Restored to the original layout: its own, older results represent it again.
    const restored = pickup(latestPerCheck(all, "zoo", r0, staleness));
    expect(restored.id).toBe(pickup(original).id);
    expect(effectiveState(restored, r0, staleness)).toBe("fail");
    expect(pickup(latestPerCheck(all, "zoo", r1, staleness)).id).toBe(pickup(applied).id);
    // With no current run at all, the newest stale one stands for the check.
    const elsewhere = pickup(latestPerCheck(all, "zoo", "another-revision", staleness));
    expect(elsewhere.id).toBe(pickup(applied).id);
    expect(effectiveState(elsewhere, "another-revision", staleness)).toBe("stale");
  });

  it("keeps an observation above a newer placeholder, and a current one above a stale one", () => {
    const [placeholder] = at(scene, "2026-12-12T00:03:00Z").filter(
      (run) => run.ruleId === "vent-continuity",
    );
    const pass: NightshiftCheckRun = {
      ...placeholder!,
      id: "observed",
      state: "pass",
      recordedBy: "user",
      environment: "Studio Play solo",
      finishedAt: "2026-12-12T00:02:30Z",
    };
    const vent = latestPerCheck([placeholder!, pass], "zoo", r0, staleness).filter(
      (run) => run.ruleId === "vent-continuity",
    );
    expect(vent.map((run) => run.id)).toEqual(["observed"]);
  });

  it("holds a rule that does not depend on geometry to invalidations, not the revision", () => {
    const modes = [{ id: "modes", kind: "mode-regression" as const }];
    const base = pickup(at(scene, "2026-12-12T00:04:00Z"));
    const older = { ...base, id: "modes-old", ruleId: "modes", state: "pass" as const };
    const newer = {
      ...older,
      id: "modes-new",
      sceneRevision: r1,
      state: "fail" as const,
      finishedAt: "2026-12-12T00:05:00Z",
    };
    const current = { rules: modes, invalidations: [] };
    // Neither is stale at r0: the newest wins, whatever revision it was measured at.
    expect(latestPerCheck([older, newer], "zoo", r0, current)[0]?.id).toBe("modes-new");
    // A scripts change between them leaves only the newer one current.
    const scripts = {
      rules: modes,
      invalidations: [{ dependency: "scripts" as const, at: "2026-12-12T00:04:30Z" }],
    };
    const later = { ...older, id: "modes-later", finishedAt: "2026-12-12T00:04:10Z" };
    expect(latestPerCheck([newer, later], "zoo", r0, scripts)[0]?.id).toBe("modes-new");
  });
});
