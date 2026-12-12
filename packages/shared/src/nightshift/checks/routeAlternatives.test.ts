import type { NightshiftCheckRule, NightshiftScene } from "@t3tools/contracts";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { runChecks } from "../checks.ts";
import { ZOO_SAMPLE_FIXTURE, sceneFromFixture } from "../fixture.ts";
import { fiveJewelSampleScene } from "../fixtures/fiveJewel.ts";

const rule = (maxGapPercent?: number): NightshiftCheckRule => ({
  id: "route-alternatives",
  kind: "route-alternatives",
  title: "Alternative routes",
  designGoal: { text: "15 %" },
  params: maxGapPercent === undefined ? {} : { maxGapPercent },
  enabled: true,
});
let count = 0;
const context = { now: "2026-12-12T00:00:01Z", newId: () => `run-${++count}` };
const run = (scene: NightshiftScene, maxGapPercent?: number) =>
  runChecks(scene, [rule(maxGapPercent)], context);
const zoo = Result.getOrThrow(
  sceneFromFixture(ZOO_SAMPLE_FIXTURE, { sceneId: "zoo", capturedAt: "2026-12-12T00:00:00Z" }),
).scene;

describe("route-alternatives", () => {
  it("flags the kit sample: 12.4 s over the bridge against about 14.7 s through the vent", () => {
    const [east] = run(zoo, 15);
    // (14.725 - 12.4) / 12.4
    expect(east?.value).toBeCloseTo(18.75, 1);
    expect(east).toMatchObject({
      subjectId: "east",
      state: "fail",
      units: "%",
      target: { op: "<=", value: 15 },
      method: "simulated",
      estimateKind: "navigable-estimate",
      route: ["spawn", "bridge", "east"],
    });
    expect(east?.summary).toMatch(
      /^Review: the next option to the east jewel takes 18\.\d % longer than the best route \(best 12\.4 s, next option 14\.7 s\)\.$/,
    );
    expect(east?.summary).toContain("best 12.4 s, next option 14.7 s");
    expect(run(zoo, 20)[0]?.state).toBe("pass");
  });

  it("judges each jewel of the five-jewel sample on its own", () => {
    const scene = fiveJewelSampleScene({ sceneId: "five", capturedAt: "2026-12-12T00:00:00Z" });
    const states = Object.fromEntries(run(scene, 15).map((r) => [r.subjectId, r.state]));
    expect(states).toEqual({
      west: "fail",
      north: "fail",
      east: "fail",
      gallery: "pass",
      vault: "pass",
    });
  });

  it("fails a jewel only one approach reaches, and leaves it unknown without a target", () => {
    const chain = { ...zoo, edges: zoo.edges.filter((e) => e.from !== "vent" && e.to !== "vent") };
    expect(run(chain, 15)[0]).toMatchObject({
      state: "fail",
      summary: "Only one approach reaches the east jewel",
    });
    expect(run(zoo)[0]).toMatchObject({
      state: "unknown",
      missing: ["A target for this check: set one in the rule or import your design brief"],
    });
  });
});
