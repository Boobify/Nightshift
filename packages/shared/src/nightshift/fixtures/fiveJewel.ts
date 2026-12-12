import {
  NIGHTSHIFT_SCHEMA_VERSION,
  type NightshiftScene,
  type NightshiftSceneObject,
} from "@t3tools/contracts";

const POINTS: ReadonlyArray<
  readonly [id: string, role: NightshiftSceneObject["role"], x: number, z: number]
> = [
  ["spawn", "spawn", 0, 0],
  ["van", "van", -200, -20],
  ["lobby", "waypoint", 0, 160],
  ["hall", "waypoint", 240, 160],
  ["vent-west", "vent", -120, 40],
  ["vent-vault", "vent", 420, 300],
  ["west", "jewel", -220, 200],
  ["north", "jewel", 0, 380],
  ["east", "jewel", 240, 40],
  ["gallery", "jewel", 260, 360],
  ["vault", "jewel", 560, 520],
];

const EDGES: ReadonlyArray<readonly [string, string]> = [
  ["vent-west", "van"],
  ["spawn", "lobby"],
  ["spawn", "east"],
  ["spawn", "vent-west"],
  ["vent-west", "west"],
  ["lobby", "west"],
  ["lobby", "north"],
  ["lobby", "hall"],
  ["hall", "east"],
  ["hall", "gallery"],
  ["hall", "vent-vault"],
  ["vent-vault", "vault"],
  ["north", "gallery"],
  ["gallery", "vault"],
];

/**
 * A synthetic five-jewel layout with a van, two vents and a walkable graph. Some pickup orders fall
 * outside 60–90 s and some jewels have one clearly best approach, so every computed kind has
 * something to report. Sample data: it says nothing about a real build.
 */
export function fiveJewelSampleScene({
  sceneId,
  capturedAt,
}: {
  readonly sceneId: string;
  readonly capturedAt: string;
}): NightshiftScene {
  const roles = new Map(POINTS.map(([id, role]) => [id, role]));
  return {
    schemaVersion: NIGHTSHIFT_SCHEMA_VERSION,
    id: sceneId,
    venue: "Five-jewel sample",
    source: "fixture",
    sample: true,
    units: "studs",
    speed: 16,
    capturedAt,
    objects: POINTS.map(([id, role, x, z]) => ({
      id,
      name: role === "jewel" ? `the ${id} jewel` : id,
      role,
      position: [x, z],
      elevation: null,
      ...(role === "jewel" ? { pickupSeconds: 2 } : {}),
      basis: "observed",
    })),
    edges: EDGES.map(([from, to]) => ({
      from,
      to,
      kind: roles.get(from) === "vent" || roles.get(to) === "vent" ? "vent" : "walk",
      inferred: false,
    })),
    gaps: ["No elevation captured", "Edges are authored walkable segments, not a physics test"],
  };
}
