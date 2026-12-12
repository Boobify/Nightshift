import type { NightshiftCheckRun, NightshiftChangeRecord } from "@t3tools/contracts";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { applySceneChange } from "./change.ts";
import { runChecks } from "./checks.ts";
import { defaultRules, ZOO_SAMPLE_FIXTURE, sceneFromFixture } from "./fixture.ts";
import { STARTER_CHECKLIST } from "./demo.ts";
import { demoStatusLine, recommend } from "./recommend.ts";
import { fiveJewelSampleScene } from "./fixtures/fiveJewel.ts";
import { sceneRevision } from "./revision.ts";
import { sampleRouteRules } from "./suite.ts";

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
      reason:
        "Simulated from the walkable graph at the current revision. Design goal: Earliest legal jewel pickup takes at least 25 seconds",
      nextExperiment: "Compare two layout alternatives on the sample and rerun this check.",
      wouldChange: "A passing rerun at the current revision.",
      runIds: [base.runs[0]!.id],
    });
  });

  it("keeps a recorded pass when the rule's placeholder is newer, and raises no regression", () => {
    const pass: NightshiftCheckRun = {
      ...base.runs[1]!,
      id: "user-pass",
      state: "pass",
      environment: "Studio Play solo",
      source: "manual-import",
      recordedBy: "user",
      finishedAt: "2026-12-12T00:02:00.000Z",
      noEvidenceAcknowledged: true,
    };
    const { recommendations } = recommend({ ...base, runs: [...base.runs, pass, ...checksAt(3)] });
    expect(recommendations.map((r) => r.key)).not.toContain(ventKey);
    expect(recommendations.map((r) => r.tier)).not.toContain("regression");
  });

  it("asks to rerun when every result is from another layout and no change is applied", () => {
    const moved = Result.getOrThrow(applySceneChange(scene, change)).scene;
    const { recommendations } = recommend({
      ...base,
      scene: moved,
      sceneRevision: sceneRevision(moved),
    });
    expect(recommendations.length).toBeGreaterThan(0);
    expect(recommendations.find((r) => r.key === `check:${rules[0]!.id}:stale`)).toMatchObject({
      tier: "untested-change",
      title: `Rerun or re-record ${rules[0]!.title}: geometry changed since it was measured`,
      reason: expect.stringContaining("the geometry is at revision"),
      action: { kind: "run-checks" },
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
      reason: "3 checks have no run at the current scene revision.",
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
    expect(recommendations[0]?.reason).toBe("2 checks have no run at the current scene revision.");
  });

  it("says check in the singular when one check has no run", () => {
    const moved = Result.getOrThrow(applySceneChange(scene, change));
    const allButOne = checksAt(3, moved.scene).filter((run) => run.ruleId !== rules[0]!.id);
    const { recommendations } = recommend({
      ...base,
      scene: moved.scene,
      sceneRevision: sceneRevision(moved.scene),
      runs: allButOne,
      changes: [{ change, status: "applied", inverse: moved.inverse }],
    });
    expect(recommendations[0]?.reason).toBe("1 check has no run at the current scene revision.");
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

  it("names a straight-line bound as one in the reason", () => {
    const [pickup, ...rest] = base.runs;
    const bound = { ...pickup!, estimateKind: "straight-line-lower-bound" as const };
    const { recommendations } = recommend({ ...base, runs: [bound, ...rest] });
    expect(recommendations[0]?.reason).toBe(
      "Straight-line lower bound at the current revision. Design goal: Earliest legal jewel pickup takes at least 25 seconds",
    );
  });

  it("sends an empty capture to the Studio tab, naming what was read", () => {
    const empty = {
      ...scene,
      objects: [],
      edges: [],
      place: { dataModel: "Server" as const, instancesSeen: 42 },
    };
    const { recommendations } = recommend({
      ...base,
      scene: empty,
      sceneRevision: sceneRevision(empty),
      runs: [],
    });
    expect(recommendations[0]).toMatchObject({
      key: "setup:empty-scene",
      tier: "goal-blocker",
      title: "The capture found no gameplay objects.",
      reason:
        "The capture read the Server data model and saw 42 instances, but none matched a gameplay role.",
      nextExperiment:
        "Edit .nightshift/mapping.json to match your object names, or tag instances with a NightshiftRole attribute, then capture again.",
      action: { kind: "open-studio" },
    });
  });

  it("flags two proposals for one object, and proposals on an older revision", () => {
    const other = {
      ...change,
      id: "agent.move-east",
      title: "Move east north",
      proposedBy: "agent" as const,
    };
    const stale = { ...change, id: "agent.old", title: "Old plan", baseRevision: "0123456789" };
    const { recommendations } = recommend({
      ...base,
      changes: [change, other, stale].map((c) => ({ change: c, status: "proposed" as const })),
    });
    expect(recommendations.find((r) => r.key === "conflict:east")).toMatchObject({
      tier: "goal-blocker",
      title: "Two proposals change the east jewel. Compare them before applying either.",
      changeIds: [change.id, other.id, stale.id],
      action: { kind: "review-change", changeId: change.id },
    });
    expect(recommendations.find((r) => r.key.startsWith("stale-plans:"))).toMatchObject({
      tier: "untested-change",
      title: "Plans written against an older scene need a refresh",
      reason: 'Written before the scene changed: "Old plan".',
      changeIds: [stale.id],
    });
    // Applied or reverted changes are not proposals.
    const settled = recommend({
      ...base,
      changes: [
        { change, status: "proposed" },
        { change: other, status: "reverted" },
      ],
    });
    expect(settled.recommendations.map((r) => r.key)).not.toContain("conflict:east");
  });

  it("keys stale plans by the plans, so a dismissal does not hide later ones", () => {
    const stale = (id: string) => ({
      change: { ...change, id, baseRevision: "0123456789" },
      status: "proposed" as const,
    });
    const first = recommend({ ...base, changes: [stale("a")] }).recommendations;
    const key = first.find((r) => r.key.startsWith("stale-plans:"))!.key;
    const later = recommend({
      ...base,
      changes: [stale("a"), stale("b")],
      overrides: { [key]: { state: "dismissed", updatedAt: now } },
    });
    expect(later.recommendations.some((r) => r.key.startsWith("stale-plans:"))).toBe(true);
  });

  it("says who reported a result and whose goal it is held against", () => {
    const [pickup, ...rest] = base.runs;
    const agent = {
      ...pickup!,
      method: "measured" as const,
      source: "studio-agent" as const,
      recordedBy: "agent" as const,
    };
    expect(recommend({ ...base, runs: [agent, ...rest] }).recommendations[0]?.reason).toBe(
      "Reported by an agent with Studio access (measured, navigable-estimate) at the current revision. Design goal: Earliest legal jewel pickup takes at least 25 seconds",
    );
    // The sample's rules held against a real scene: the target is the sample's, not the user's.
    const real = { ...scene, sample: false };
    const sampleRules = rules.map((r) => ({
      ...r,
      designGoal: { ...r.designGoal, source: "sample" as const },
    }));
    const reason = recommend({ ...base, scene: real, rules: sampleRules }).recommendations[0]
      ?.reason;
    expect(reason).toContain("Sample target, not your design goal: Earliest legal jewel pickup");
    const long = sampleRules.map((r) => ({ ...r, designGoal: { text: "x".repeat(4000) } }));
    expect(
      recommend({ ...base, rules: long }).recommendations[0]?.reason.length,
    ).toBeLessThanOrEqual(4000);
  });

  it("opens the playtest a failed assertion came from, as a regression after a pass", () => {
    const vent = base.runs.find((run) => run.ruleId === rules[1]!.id)!;
    const manual = (id: string, state: "pass" | "fail", minute: number): NightshiftCheckRun => ({
      ...vent,
      id,
      state,
      method: "manual",
      finishedAt: `2026-12-12T00:${minute}:00.000Z`,
      evidence: [{ kind: "playtest", ref: `playtest-${id}` }],
    });
    const failed = recommend({ ...base, runs: [...base.runs, manual("f1", "fail", 30)] });
    expect(failed.recommendations.find((r) => r.key === ventKey)).toMatchObject({
      tier: "goal-blocker",
      action: { kind: "open-playtest", playtestId: "playtest-f1" },
    });
    const regressed = recommend({
      ...base,
      runs: [...base.runs, manual("p1", "pass", 20), manual("f2", "fail", 30)],
    });
    expect(regressed.recommendations.find((r) => r.key === ventKey)).toMatchObject({
      tier: "regression",
      runIds: ["f2", "p1"],
      action: { kind: "open-playtest", playtestId: "playtest-f2" },
    });
  });

  it("asks for a target when a rule has none, instead of a verdict", () => {
    const untargeted = defaultRules();
    let n = 0;
    const runs = runChecks(scene, untargeted, { now, newId: () => `t-${++n}` });
    const pickup = recommend({ ...base, rules: untargeted, runs }).recommendations.find(
      (r) => r.action.ruleId === "earliest-pickup",
    );
    expect(pickup).toMatchObject({
      tier: "polish",
      title: "Earliest jewel pickup has no target yet.",
      action: { kind: "set-target", ruleId: "earliest-pickup", subjectId: "east" },
    });
    expect(untargeted[0]?.designGoal.text).toBe("Earliest legal jewel pickup: no target set yet");
  });

  it("groups a rule's many failing orders into one, and treats an invalidated run as stale", () => {
    const five = fiveJewelSampleScene({ sceneId: "five", capturedAt: now });
    const routeRules = sampleRouteRules();
    const runs = runChecks(five, routeRules, { now, newId: () => `run-${++runCount}` });
    const input = {
      ...base,
      scene: five,
      sceneRevision: sceneRevision(five),
      rules: routeRules,
      runs,
    };
    const { recommendations } = recommend(input);
    const keys = recommendations.map((r) => r.key);
    expect(keys).not.toContain("check:pair-escape:west:west->gallery");
    const group = recommendations.find((r) => r.key === "check:pair-escape:group")!;
    expect(group.title).toMatch(
      /^14 of 20 .+ results miss the target\. Worst: \S+ at \d+\.\d s\.$/,
    );
    expect(group.runIds).toHaveLength(14);
    expect(group.action).toEqual({ kind: "open-checks", ruleId: "pair-escape" });
    // Two or three failures of a rule keep one recommendation each.
    expect(keys.filter((key) => key.startsWith("check:earliest-pickup:"))).toHaveLength(2);
    const dismissed = recommend({
      ...input,
      overrides: { "check:pair-escape:group": { state: "dismissed", updatedAt: now } },
    });
    expect(dismissed.hidden.map((r) => r.key)).toContain("check:pair-escape:group");
    expect(dismissed.recommendations.some((r) => r.key.startsWith("check:pair-escape"))).toBe(
      false,
    );
    // Once tunables change, the route results are stale: nothing fails on old evidence.
    const later = recommend({
      ...input,
      invalidations: [
        {
          id: "i",
          dependency: "tunables",
          reason: "speed",
          at: "2026-12-12T02:00:00.000Z",
          by: "user",
        },
      ],
    });
    expect(later.recommendations.filter((r) => r.tier === "goal-blocker")).toEqual([]);
    // Each stale rule asks once to be measured again, naming what changed.
    const stale = later.recommendations.find((r) => r.key === "check:pair-escape:stale")!;
    expect(stale).toMatchObject({
      tier: "untested-change",
      title: "Rerun or re-record Two-jewel escape: tunables changed since it was measured",
      action: { kind: "run-checks" },
    });
    expect(stale.runIds).toHaveLength(20);
  });

  it("asks for the first missing demo item tonight, with its smallest next capture", () => {
    const [coldJoin, bothRoles, rematch] = STARTER_CHECKLIST;
    const demo = [
      { item: coldJoin!, status: "ready" as const },
      { item: bothRoles!, status: "stale" as const },
      { item: rematch!, status: "missing" as const },
    ];
    const demoTonight = recommend({ ...base, demo }).recommendations.find((r) =>
      r.key.startsWith("demo:"),
    );
    expect(demoTonight).toMatchObject({
      key: "demo:missing:rematch",
      tier: "goal-blocker",
      title:
        "Rematch under five seconds has no evidence yet. Record the end screen through to the rematch with a visible clock.",
      action: { kind: "open-demo" },
    });
    // Only in that focus.
    expect(
      recommend({ ...base, focus: "full-rebuild", demo }).recommendations.some((r) =>
        r.key.startsWith("demo:"),
      ),
    ).toBe(false);
    expect(demoStatusLine(demo)).toBe("Footage ready: 1/3 items. Retention is unknown.");
  });
});
