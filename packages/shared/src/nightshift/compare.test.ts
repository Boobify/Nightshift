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

  it("compares only within one environment: the name counts as much as the device", () => {
    const [pickup] = runChecks(scene, rules, context) as [NightshiftCheckRun];
    const studio = { ...pickup, environment: "Studio Play solo", value: 30 };
    const phone = { ...pickup, environment: "Phone, 4G", value: 20 };
    const [row] = compareRuns([studio], [phone]);
    expect(row).toMatchObject({ comparable: false, verdict: "not-comparable" });
    expect(row).not.toHaveProperty("delta");
    expect(compareRuns([studio], [{ ...studio, value: 31 }])[0]?.delta).toBe(1);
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

  it("pairs each pickup order and refuses to compare across environments", () => {
    const [run] = runChecks(scene, rules, context);
    const phone = { ...run!, environmentDetail: { device: "Phone A", network: "4G" } };
    const emulated = {
      ...phone,
      id: "e",
      environmentDetail: { ...phone.environmentDetail, emulator: true },
    };
    const [row] = compareRuns([phone], [{ ...emulated, value: 1 }]);
    expect(row).toMatchObject({ comparable: false, verdict: "not-comparable" });
    expect(row).not.toHaveProperty("delta");
    expect(compareRuns([phone], [{ ...phone, id: "p2" }])[0]?.comparable).toBe(true);
    const orders = compareRuns([{ ...run!, variant: "a->b" }], [{ ...run!, variant: "b->a" }]);
    expect(orders.map((r) => [r.variant, r.verdict])).toEqual([
      ["a->b", "removed"],
      ["b->a", "added"],
    ]);
  });
});
