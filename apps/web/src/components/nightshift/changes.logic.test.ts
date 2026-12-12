import type { NightshiftChangeRecord } from "@t3tools/contracts";
import { applySceneChange } from "@t3tools/shared/nightshift/change";
import { runChecks } from "@t3tools/shared/nightshift/checks";
import { sceneFromFixture, ZOO_SAMPLE_FIXTURE } from "@t3tools/shared/nightshift/fixture";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { changeComparison, changeConsequence } from "./changes.logic";

const { scene, rules, proposedChange } = Result.getOrThrow(
  sceneFromFixture(ZOO_SAMPLE_FIXTURE, { sceneId: "zoo", capturedAt: "2026-12-12T00:00:00Z" }),
);
const change = proposedChange!;
const { scene: moved, inverse } = Result.getOrThrow(applySceneChange(scene, change));
let count = 0;
const at = (now: string) => ({ now, newId: () => `run-${++count}` });
const applied: NightshiftChangeRecord = { change, status: "applied", inverse };

describe("changeConsequence", () => {
  it("computes the route before and after from geometry, for proposed and applied changes", () => {
    const proposed = changeConsequence(scene, { change, status: "proposed" });
    expect(proposed).toMatchObject({ kind: "moves", moves: [{ name: "the east jewel" }] });
    if (proposed.kind !== "moves") throw new Error("expected moves");
    expect(proposed.beforeSeconds?.toFixed(1)).toBe("12.4");
    expect(proposed.afterSeconds?.toFixed(1)).toBe("28.3");
    expect(changeConsequence(moved, applied)).toEqual(proposed);
  });

  it("reports a change that no longer applies instead of a number", () => {
    expect(changeConsequence(moved, { change, status: "proposed" })).toEqual({
      kind: "stale",
      reason: "The scene changed since this change was proposed.",
    });
  });
});

describe("changeComparison", () => {
  it("compares the newest runs at the base and applied revisions and lists what is still unknown", () => {
    const old = runChecks(scene, rules, at("2026-12-12T00:00:01Z"));
    const before = runChecks(scene, rules, at("2026-12-12T00:00:02Z"));
    const after = runChecks(moved, rules, at("2026-12-12T00:00:03Z"));
    expect(changeComparison(applied, before)).toBeNull();

    const result = changeComparison(applied, [...after, ...before, ...old])!;
    const jewel = result.rows.find((row) => row.subjectId === "east")!;
    expect(jewel.before?.id).toBe(before[0]!.id);
    expect(jewel.verdict).toBe("improved");
    expect(result.unrelated).toEqual([]);
    expect(result.stillMissing.map((run) => run.ruleId)).toEqual([
      "zoo:vent-continuity",
      "zoo:guard-sightline",
    ]);
  });
});
