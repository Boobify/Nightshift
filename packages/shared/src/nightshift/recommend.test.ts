import type { NightshiftCheckRun, NightshiftChangeRecord } from "@t3tools/contracts";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { applySceneChange } from "./change.ts";
import { runChecks } from "./checks.ts";
import { ZOO_SAMPLE_FIXTURE, sceneFromFixture } from "./fixture.ts";
import { recommend } from "./recommend.ts";
import { sceneRevision } from "./revision.ts";

const { scene, rules, proposedChange } = Result.getOrThrow(
  sceneFromFixture(ZOO_SAMPLE_FIXTURE, { sceneId: "zoo", capturedAt: "2026-12-12T00:00:00.000Z" }),
);
const change = proposedChange!;
let runCount = 0;
const checksAt = (minute: number, target = scene) =>
  runChecks(target, rules, {
    now: `2026-12-12T00:${String(minute).padStart(2, "0")}:00.000Z`,
    newId: () => `run-${++runCount}`,
  });
const now = "2026-12-12T01:00:00.000Z";
const base = {
  focus: "demo-tonight" as const,
  scene,
  sceneRevision: sceneRevision(scene),
  rules,
  runs: checksAt(1),
  changes: [] as NightshiftChangeRecord[],
  overrides: {},
  problems: [],
  now,
};
const pickupKey = `check:${rules[0]!.id}:east`;
const ventKey = `check:${rules[1]!.id}`;

describe("recommend", () => {
  it("asks for a scene when none is loaded", () => {
    const { recommendations } = recommend({ ...base, scene: null, sceneRevision: null, runs: [] });
    expect(recommendations.map((r) => [r.key, r.action.kind])).toEqual([
      ["setup:no-scene", "load-sample"],
    ]);
  });

  it("ranks the failing pickup as a goal blocker above the unobserved checks", () => {
    const { recommendations } = recommend(base);
    expect(recommendations.map((r) => [r.key, r.tier, r.action.kind])).toEqual([
      [pickupKey, "goal-blocker", "plan-fix"],
      [`check:${rules[2]!.id}`, "polish", "record-observation"],
      [ventKey, "polish", "record-observation"],
    ]);
    expect(recommendations[0]).toMatchObject({
      title: "The east jewel is reachable in 12.4 s. Your goal is at least 25 s.",
      nextExperiment: "Compare two layout alternatives on the sample and rerun this check.",
      wouldChange: "A passing rerun at the current revision.",
      runIds: [base.runs[0]!.id],
    });
  });

  it("puts data loss first and orders the tiers", () => {
    const moved = Result.getOrThrow(applySceneChange(scene, change)).scene;
    const passed = checksAt(1, moved);
    const regressed: NightshiftCheckRun[] = [
      ...passed,
      ...checksAt(2, moved).map((run, i) =>
        i === 0 ? { ...run, state: "unknown" as const, missing: ["Route blocked"] } : run,
      ),
    ];
    const { recommendations } = recommend({
      ...base,
      scene: moved,
      sceneRevision: sceneRevision(moved),
      runs: regressed,
      changes: [{ change, status: "applied" }],
      problems: [{ path: ".nightshift/runs/x.json", reason: "Not valid JSON" }],
    });
    expect(recommendations.map((r) => r.tier)).toEqual([
      "data-loss",
      "data-loss",
      "regression",
      "polish",
      "polish",
    ]);
    expect(recommendations[2]?.key).toBe(pickupKey);
  });

  it("flags an applied change whose checks are stale", () => {
    const moved = Result.getOrThrow(applySceneChange(scene, change));
    const { recommendations } = recommend({
      ...base,
      scene: moved.scene,
      sceneRevision: sceneRevision(moved.scene),
      changes: [{ change, status: "applied", inverse: moved.inverse }],
    });
    expect(recommendations).toHaveLength(1);
    expect(recommendations[0]).toMatchObject({
      key: `change:${change.id}:untested`,
      tier: "untested-change",
      title: `"${change.title}" is applied but not re-measured.`,
      action: { kind: "run-checks", changeId: change.id },
      changeIds: [change.id],
    });
    expect(recommendations[0]?.runIds).toHaveLength(3);
  });

  it("flags an applied change while an enabled rule has no run at the current revision", () => {
    const moved = Result.getOrThrow(applySceneChange(scene, change));
    const onlyPickup = checksAt(3, moved.scene).filter((run) => run.ruleId === rules[0]!.id);
    const { recommendations } = recommend({
      ...base,
      scene: moved.scene,
      sceneRevision: sceneRevision(moved.scene),
      runs: onlyPickup,
      changes: [{ change, status: "applied", inverse: moved.inverse }],
    });
    expect(recommendations.map((r) => r.tier)).toEqual(["untested-change"]);
  });

  it("demotes goal blockers to polish while exploring, without dropping anything", () => {
    const demo = recommend(base).recommendations;
    const explore = recommend({ ...base, focus: "explore" }).recommendations;
    expect(explore.find((r) => r.key === pickupKey)?.tier).toBe("polish");
    expect(explore.map((r) => r.key).sort()).toEqual(demo.map((r) => r.key).sort());
  });

  it("pins, snoozes and dismisses, and ignores an expired snooze", () => {
    const at = { updatedAt: now };
    const pinned = recommend({ ...base, overrides: { [ventKey]: { state: "pinned", ...at } } });
    expect(pinned.recommendations[0]).toMatchObject({ key: ventKey, override: "pinned" });

    const hidden = recommend({
      ...base,
      overrides: {
        [pickupKey]: { state: "dismissed", ...at },
        [ventKey]: { state: "snoozed", until: "2026-12-13T00:00:00.000Z", ...at },
      },
    });
    expect(hidden.hiddenCount).toBe(2);
    expect(hidden.hidden.map((r) => r.key)).toEqual([pickupKey, ventKey].sort());
    expect(hidden.recommendations.map((r) => r.key)).toEqual([`check:${rules[2]!.id}`]);

    const forever = recommend({ ...base, overrides: { [ventKey]: { state: "snoozed", ...at } } });
    expect(forever.hiddenCount).toBe(1);

    const expired = recommend({
      ...base,
      overrides: { [ventKey]: { state: "snoozed", until: "2026-12-12T00:30:00.000Z", ...at } },
    });
    expect(expired.hiddenCount).toBe(0);
    expect(expired.recommendations).toHaveLength(3);

    // Compared as instants, not strings: 02:00+02:00 is before `now` (01:00Z).
    for (const until of ["2026-12-12T02:00:00+02:00", "not a date"]) {
      const lapsed = recommend({
        ...base,
        overrides: { [ventKey]: { state: "snoozed", until, ...at } },
      });
      expect(lapsed.hiddenCount).toBe(0);
    }
  });

  it("gives each rule and subject at most one recommendation", () => {
    const { recommendations } = recommend({ ...base, runs: [...checksAt(1), ...checksAt(2)] });
    const pairs = recommendations.flatMap((r) =>
      r.action.ruleId ? [`${r.action.ruleId}:${r.action.subjectId}`] : [],
    );
    expect(new Set(pairs).size).toBe(pairs.length);
    expect(recommendations).toHaveLength(3);
  });
});
