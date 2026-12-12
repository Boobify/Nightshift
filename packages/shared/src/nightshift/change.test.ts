import { NightshiftSceneChange, type NightshiftCheckRun } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { applySceneChange } from "./change.ts";
import { runChecks } from "./checks.ts";
import { ZOO_SAMPLE_FIXTURE, sceneFromFixture } from "./fixture.ts";
import { sceneRevision } from "./revision.ts";

const { scene, rules, proposedChange } = Result.getOrThrow(
  sceneFromFixture(ZOO_SAMPLE_FIXTURE, { sceneId: "zoo", capturedAt: "2026-12-12T00:00:00Z" }),
);
const change = proposedChange!;
const decodeChange = Schema.decodeSync(NightshiftSceneChange);
let runCount = 0;
const context = { now: "2026-12-12T00:00:01Z", newId: () => `run-${++runCount}` };
const outcome = ({ id: _id, sceneRevision: _revision, ...rest }: NightshiftCheckRun) => rest;

describe("applySceneChange", () => {
  it("moves the jewel, and the recomputed pickup passes from the moved geometry", () => {
    const { scene: moved } = Result.getOrThrow(applySceneChange(scene, change));
    const [pickup] = runChecks(moved, rules, context);

    const spawn = ZOO_SAMPLE_FIXTURE.points.spawn!;
    const bridge = ZOO_SAMPLE_FIXTURE.points.bridge!;
    const [x, z] = ZOO_SAMPLE_FIXTURE.proposedMove!.to;
    const expected =
      (Math.hypot(bridge[0] - spawn[0], bridge[1] - spawn[1]) +
        Math.hypot(x - bridge[0], z - bridge[1])) /
        ZOO_SAMPLE_FIXTURE.speed +
      ZOO_SAMPLE_FIXTURE.pickupSeconds;
    expect(pickup?.state).toBe("pass");
    expect(pickup?.value).toBeGreaterThan(25);
    expect(pickup?.value).toBeCloseTo(expected, 10);
  });

  it("rejects a second application as stale", () => {
    const { scene: moved } = Result.getOrThrow(applySceneChange(scene, change));
    const again = applySceneChange(moved, change);
    expect(Result.isFailure(again) && again.failure._tag).toBe("NightshiftStaleChange");

    const rebased = { ...change, baseRevision: sceneRevision(moved) };
    expect(Result.isFailure(applySceneChange(moved, rebased))).toBe(true);
  });

  it("rejects a change authored against an old revision or a missing object", () => {
    expect(Result.isFailure(applySceneChange(scene, { ...change, baseRevision: "old" }))).toBe(
      true,
    );
    const missing = {
      ...change,
      ops: [
        { type: "move" as const, objectId: "roof", from: [0, 0] as const, to: [1, 1] as const },
      ],
    };
    expect(Result.isFailure(applySceneChange(scene, missing))).toBe(true);
  });

  it("applies ops all-or-nothing", () => {
    const partlyStale = {
      ...change,
      ops: [...change.ops, { ...change.ops[0]!, objectId: "bridge" }],
    };
    expect(Result.isFailure(applySceneChange(scene, partlyStale))).toBe(true);
    expect(scene.objects.find((o) => o.id === "east")?.position).toEqual([60, 60]);
  });

  it("restores a deep-equal scene and identical results through the inverse", () => {
    const { scene: moved, inverse } = Result.getOrThrow(applySceneChange(scene, change));
    expect(inverse.baseRevision).toBe(sceneRevision(moved));

    const { scene: restored } = Result.getOrThrow(applySceneChange(moved, inverse));
    expect(restored).toEqual(scene);
    expect(sceneRevision(restored)).toBe(sceneRevision(scene));
    expect(runChecks(restored, rules, context).map(outcome)).toEqual(
      runChecks(scene, rules, context).map(outcome),
    );
  });

  it("keeps the inverse id and title within the schema bounds", () => {
    const long = { ...change, id: "c".repeat(128), title: "t".repeat(256) };
    const { inverse } = Result.getOrThrow(applySceneChange(scene, long));
    expect(decodeChange(inverse)).toEqual(inverse);
    expect(inverse.id).not.toBe(long.id);
  });
});
