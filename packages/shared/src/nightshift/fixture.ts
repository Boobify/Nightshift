import {
  NIGHTSHIFT_SCHEMA_VERSION,
  NightshiftFixtureImport,
  NightshiftInvalidFixture,
  type NightshiftCheckRule,
  type NightshiftScene,
  type NightshiftSceneChange,
  type NightshiftSceneObject,
} from "@t3tools/contracts";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { sceneRevision } from "./revision.ts";

export const ZOO_SAMPLE_FIXTURE: NightshiftFixtureImport = {
  kind: "synthetic-fixture",
  venue: "Zoo crossing sample",
  units: "studs",
  speed: 10,
  pickupSeconds: 0.4,
  minimumSeconds: 25,
  points: {
    spawn: [0, 0],
    bridge: [60, 0],
    vent: [0, 80],
    east: [60, 60],
  },
  edges: [
    ["spawn", "bridge"],
    ["bridge", "east"],
    ["spawn", "vent"],
    ["vent", "east"],
  ],
  obstruction: { x: 15, z: 12, width: 30, depth: 34 },
  proposedMove: { id: "east", from: [60, 60], to: [210, 160] },
};

const OBSTRUCTION_ID = "obstruction";

const decodeFixture = Schema.decodeUnknownExit(NightshiftFixtureImport);

function roleOf(id: string, jewelId: string): NightshiftSceneObject["role"] {
  if (id === jewelId) return "jewel";
  if (id === "spawn") return "spawn";
  if (id.startsWith("vent")) return "vent";
  return "waypoint";
}

export function sceneFromFixture(
  input: unknown,
  { sceneId, capturedAt }: { readonly sceneId: string; readonly capturedAt: string },
) {
  const decoded = decodeFixture(input);
  if (Exit.isFailure(decoded)) {
    return Result.fail(new NightshiftInvalidFixture({ reason: String(decoded.cause) }));
  }
  const fixture = decoded.value;
  const ids = Object.keys(fixture.points);
  const unknownEdge = fixture.edges.find((edge) =>
    edge.some((id) => !Object.hasOwn(fixture.points, id)),
  );
  if (unknownEdge) {
    return Result.fail(
      new NightshiftInvalidFixture({
        reason: `Edge ${unknownEdge.join(" - ")} names an unknown point`,
      }),
    );
  }
  if (fixture.obstruction && ids.includes(OBSTRUCTION_ID)) {
    return Result.fail(
      new NightshiftInvalidFixture({ reason: `A point may not be named "${OBSTRUCTION_ID}"` }),
    );
  }
  const move = fixture.proposedMove;
  if (move && !Object.hasOwn(fixture.points, move.id)) {
    return Result.fail(
      new NightshiftInvalidFixture({ reason: `Proposed move names an unknown point "${move.id}"` }),
    );
  }

  const jewelId = move?.id ?? "east";
  const objects: NightshiftSceneObject[] = ids.map((id) => {
    const role = roleOf(id, jewelId);
    return {
      id,
      name: role === "jewel" ? `the ${id} jewel` : id,
      role,
      position: fixture.points[id]!,
      elevation: null,
      ...(role === "jewel" ? { pickupSeconds: fixture.pickupSeconds } : {}),
      basis: "observed",
    };
  });
  if (fixture.obstruction) {
    const { x, z, width, depth } = fixture.obstruction;
    objects.push({
      id: OBSTRUCTION_ID,
      name: OBSTRUCTION_ID,
      role: "obstruction",
      position: [x, z],
      elevation: null,
      size: [width, depth],
      basis: "observed",
    });
  }
  const isVent = (id: string) => roleOf(id, jewelId) === "vent";

  const scene: NightshiftScene = {
    schemaVersion: NIGHTSHIFT_SCHEMA_VERSION,
    id: sceneId,
    venue: fixture.venue,
    source: "fixture",
    sample: true,
    units: "studs",
    speed: fixture.speed,
    capturedAt,
    objects,
    edges: fixture.edges.map(([from, to]) => ({
      from,
      to,
      kind: isVent(from) || isVent(to) ? "vent" : "walk",
      inferred: false,
    })),
    gaps: [
      "No elevation captured",
      "Edges are authored walkable segments, not a physics test",
      "The obstruction is drawn for context and does not block routes in this sample",
    ],
  };

  const rules: NightshiftCheckRule[] = [
    {
      id: `${sceneId}:earliest-pickup`,
      kind: "earliest-pickup",
      title: "Earliest jewel pickup",
      designGoal: {
        text: `Earliest legal jewel pickup takes at least ${fixture.minimumSeconds} seconds`,
      },
      params: { minimumSeconds: fixture.minimumSeconds },
      enabled: true,
    },
    {
      id: `${sceneId}:vent-continuity`,
      kind: "vent-continuity",
      title: "Vent continuity",
      designGoal: { text: "Vents are continuous, clear at both ends and can be crawled both ways" },
      params: {},
      enabled: true,
    },
    {
      id: `${sceneId}:guard-sightline`,
      kind: "guard-sightline",
      title: "Guard sightlines",
      designGoal: { text: "No single guard position covers two objectives" },
      params: {},
      enabled: true,
    },
  ];

  const proposedChange: NightshiftSceneChange | null = move
    ? {
        // A file name under .nightshift/changes/, so no ':'.
        id: `${sceneId}.proposed-move`,
        sceneId,
        baseRevision: sceneRevision(scene),
        title: `Move ${move.id} to (${move.to.join(", ")})`,
        rationale: "Proposed by the sample fixture",
        proposedBy: "fixture",
        createdAt: capturedAt,
        ops: [{ type: "move", objectId: move.id, from: move.from, to: move.to }],
      }
    : null;

  return Result.succeed({ scene, rules, proposedChange });
}
