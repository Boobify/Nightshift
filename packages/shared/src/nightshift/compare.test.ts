import type { NightshiftCheckRun } from "@t3tools/contracts";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { applySceneChange } from "./change.ts";
import { runChecks } from "./checks.ts";
import { compareRuns, unrelatedRegressions } from "./compare.ts";
import { ZOO_SAMPLE_FIXTURE, sceneFromFixture } from "./fixture.ts";

const { scene, rules, proposedChange } = Result.getOrThrow(
  sceneFromFixture(ZOO_SAMPLE_FIXTURE, { sceneId: "zoo", capturedAt: "2026-12-12T00:00:00Z" }),
);
const change = proposedChange!;
let runCount = 0;
const context = { now: "2026-12-12T00:00:01Z", newId: () => `run-${++runCount}` };

describe("compareRuns", () => {
  it("marks the moved jewel improved with no unrelated regressions", () => {
    const before = runChecks(scene, rules, context);
    const { scene: moved } = Result.getOrThrow(applySceneChange(scene, change));
    const after = runChecks(moved, rules, context);

    const rows = compareRuns(before, after);
    const jewel = rows.find((r) => r.subjectId === "east");
    expect(jewel?.verdict).toBe("improved");
    expect(jewel?.delta).toBeCloseTo(after[0]!.value! - before[0]!.value!, 10);
    expect(rows.filter((r) => r.subjectId !== "east").map((r) => r.verdict)).toEqual([
      "unchanged",
      "unchanged",
    ]);
    expect(unrelatedRegressions(rows, change)).toEqual([]);
  });

  it("classifies regressions, additions and removals", () => {
    const [pickup, vent] = runChecks(scene, rules, context) as [
      NightshiftCheckRun,
      NightshiftCheckRun,
    ];
    const passing = { ...pickup, state: "pass" as const };
    const rows = compareRuns(
      [passing, { ...vent, state: "fail" as const }, { ...vent, ruleId: "gone" }],
      [
        { ...pickup, state: "fail" },
        { ...vent, state: "unknown" },
        { ...vent, ruleId: "new" },
      ],
    );
    expect(rows.map((r) => r.verdict)).toEqual(["regressed", "regressed", "removed", "added"]);
    expect(unrelatedRegressions(rows, change).map((r) => r.ruleId)).toEqual([vent.ruleId]);
  });
});
