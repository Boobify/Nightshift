import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { ZOO_SAMPLE_FIXTURE, sceneFromFixture } from "./fixture.ts";
import { sceneRevision } from "./revision.ts";

const options = { sceneId: "zoo", capturedAt: "2026-12-12T00:00:00.000Z" };

describe("sceneFromFixture", () => {
  it("maps the zoo sample to a sample scene, rules and the proposed move", () => {
    const { scene, rules, proposedChange } = Result.getOrThrow(
      sceneFromFixture(ZOO_SAMPLE_FIXTURE, options),
    );

    expect(scene).toMatchObject({ source: "fixture", sample: true, speed: 10, units: "studs" });
    expect(scene.objects.map((o) => [o.id, o.role, o.name])).toEqual([
      ["spawn", "spawn", "spawn"],
      ["bridge", "waypoint", "bridge"],
      ["vent", "vent", "vent"],
      ["east", "jewel", "the east jewel"],
      ["obstruction", "obstruction", "obstruction"],
    ]);
    expect(scene.objects.every((o) => o.basis === "observed" && o.elevation === null)).toBe(true);
    expect(scene.objects.find((o) => o.id === "east")?.pickupSeconds).toBe(0.4);
    expect(scene.objects.find((o) => o.id === "obstruction")).toMatchObject({
      position: [15, 12],
      size: [30, 34],
    });
    expect(scene.edges.map((e) => e.kind)).toEqual(["walk", "walk", "vent", "vent"]);
    expect(scene.gaps).toHaveLength(3);

    expect(rules.map((r) => [r.kind, r.enabled, r.designGoal.text])).toEqual([
      ["earliest-pickup", true, "Earliest legal jewel pickup takes at least 25 seconds"],
      [
        "vent-continuity",
        true,
        "Vents are continuous, clear at both ends and can be crawled both ways",
      ],
      ["guard-sightline", true, "No single guard position covers two objectives"],
    ]);
    expect(rules[0]?.params.minimumSeconds).toBe(25);

    expect(proposedChange).toMatchObject({
      baseRevision: sceneRevision(scene),
      proposedBy: "fixture",
      ops: [{ type: "move", objectId: "east", from: [60, 60], to: [210, 160] }],
    });
  });

  it("has no proposed change when the fixture has no move", () => {
    const { proposedMove: _, ...withoutMove } = ZOO_SAMPLE_FIXTURE;
    expect(Result.getOrThrow(sceneFromFixture(withoutMove, options)).proposedChange).toBeNull();
  });

  it.each([
    ["missing points", { ...ZOO_SAMPLE_FIXTURE, points: undefined }],
    [
      "a non-numeric coordinate",
      { ...ZOO_SAMPLE_FIXTURE, points: { ...ZOO_SAMPLE_FIXTURE.points, east: [60, "60"] } },
    ],
    [
      "an edge naming an unknown point",
      { ...ZOO_SAMPLE_FIXTURE, edges: [...ZOO_SAMPLE_FIXTURE.edges, ["spawn", "roof"]] },
    ],
  ])("rejects a fixture with %s as a typed error", (_, fixture) => {
    const result = sceneFromFixture(fixture, options);
    expect(Result.isFailure(result) && result.failure._tag).toBe("NightshiftInvalidFixture");
  });
});
