import { NightshiftCheckRule, NightshiftCheckRun, NightshiftScene } from "@t3tools/contracts";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { runChecks } from "./checks.ts";
import { ZOO_SAMPLE_FIXTURE, sceneFromFixture } from "./fixture.ts";
import { sceneRevision } from "./revision.ts";
import { decodeSceneImport } from "./sceneImport.ts";

const roundTrips = <S extends Schema.Codec<unknown, unknown>>(schema: S, value: S["Type"]) =>
  expect(Schema.decodeUnknownSync(schema)(Schema.encodeSync(schema)(value))).toEqual(value);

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
    [
      "a move that does not start where its point is",
      { ...ZOO_SAMPLE_FIXTURE, proposedMove: { id: "east", from: [0, 0], to: [210, 160] } },
    ],
    [
      "5000 points plus an obstruction",
      {
        ...ZOO_SAMPLE_FIXTURE,
        points: Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`p${i}`, [i, 0]])),
        edges: [],
        proposedMove: undefined,
      },
    ],
  ])("rejects a fixture with %s as a typed error", (_, fixture) => {
    const result = sceneFromFixture(fixture, options);
    expect(Result.isFailure(result) && result.failure._tag).toBe("NightshiftInvalidFixture");
  });

  it("produces a scene, rules and runs that round-trip through their own schemas", () => {
    const { scene, rules } = Result.getOrThrow(sceneFromFixture(ZOO_SAMPLE_FIXTURE, options));
    roundTrips(NightshiftScene, scene);
    for (const rule of rules) roundTrips(NightshiftCheckRule, rule);
    let n = 0;
    for (const run of runChecks(scene, rules, {
      now: options.capturedAt,
      newId: () => `r${++n}`,
    })) {
      roundTrips(NightshiftCheckRun, run);
    }
    expect(rules.map((rule) => rule.id)).toEqual([
      "earliest-pickup",
      "vent-continuity",
      "guard-sightline",
    ]);
  });
});

describe("decodeSceneImport", () => {
  const scene = Result.getOrThrow(sceneFromFixture(ZOO_SAMPLE_FIXTURE, options)).scene;
  const read = (value: unknown) =>
    decodeSceneImport(typeof value === "string" ? value : JSON.stringify(value), {
      fixtureSceneId: "imported",
      capturedAt: options.capturedAt,
    });

  it("reads a scene as a manual import, and the kit's fixture as a fixture it can change", () => {
    const plain = Result.getOrThrow(read(scene));
    if ("export" in plain) throw new Error("expected a scene");
    expect(plain.scene).toEqual({ ...scene, source: "manual-import" });
    const fixture = Result.getOrThrow(read(ZOO_SAMPLE_FIXTURE));
    if ("export" in fixture) throw new Error("expected a scene");
    expect(fixture.scene).toMatchObject({ id: "imported", source: "fixture", sample: true });
    expect(fixture.rules).toHaveLength(3);
    expect(fixture.proposedChange?.sceneId).toBe("imported");
  });

  it.each([
    ["not JSON", "{", "The text is not valid JSON."],
    [
      "a duplicate object id",
      { ...scene, objects: [...scene.objects, scene.objects[0]] },
      'Object id "spawn" is used twice',
    ],
    [
      "an edge to a missing object",
      { ...scene, edges: [{ from: "spawn", to: "roof", kind: "walk", inferred: false }] },
      "Edge spawn - roof names an object that is not in the scene",
    ],
  ])("refuses %s with its first problem", (_, value, reason) => {
    expect(read(value)).toEqual(Result.fail(reason));
  });

  it("keeps a decode error to one bounded line", () => {
    const result = read({ ...scene, venue: "x".repeat(10_000) });
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure.length).toBeLessThanOrEqual(4000);
      expect(result.failure).not.toContain("\n");
    }
  });
});
