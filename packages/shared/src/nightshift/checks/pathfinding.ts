import type {
  NightshiftCheckRule,
  NightshiftScene,
  NightshiftSceneObject,
} from "@t3tools/contracts";

import { PATH_LIMITS, type PathResult } from "../fixedScripts.ts";

/** What the path script measured for one batch of checks, keyed by `legKey`. */
export interface PathMeasure {
  readonly speed: number;
  readonly digest: string;
  readonly legs: ReadonlyMap<string, PathResult>;
}

/** Pathfinding results, or why the path script was not run for a scene that could use it. */
export type PathInput = PathMeasure | { readonly unavailable: string };

export const NO_PATH = "No walkable path found";
export const WALLS_CHANGED = "walls or other parts changed since this was measured";

/** How a pathfinding time is labelled wherever it is shown. */
export const pathfindingNote = (speed: number) =>
  `Roblox pathfinding at ${speed} studs/s: ignores doors, hazards, interactions and other players`;

export const legKey = (from: string, to: string) => JSON.stringify([from, to]);

/** Only a Studio capture with no walkable graph is measured with Roblox's path solver. */
export const pathEligible = (scene: Pick<NightshiftScene, "sample" | "source" | "edges">) =>
  !scene.sample && scene.source === "studio-native" && scene.edges.length === 0;

const point = (o: NightshiftSceneObject) =>
  [o.position[0], o.elevation ?? 0, o.position[1]] as const;

/**
 * Every leg the enabled timed route rules need, earliest pickup first, each once: spawn to each
 * jewel, then each ordered pair of jewels and each jewel to the van.
 */
export function pathLegs(
  scene: Pick<NightshiftScene, "objects">,
  rules: ReadonlyArray<Pick<NightshiftCheckRule, "kind" | "enabled">>,
) {
  const kinds = new Set(rules.filter((rule) => rule.enabled).map((rule) => rule.kind));
  const spawn = scene.objects.find((o) => o.role === "spawn");
  const van = scene.objects.find((o) => o.role === "van");
  const jewels = scene.objects.filter((o) => o.role === "jewel");
  const pairs: Array<readonly [NightshiftSceneObject, NightshiftSceneObject]> = [];
  if (spawn && (kinds.has("earliest-pickup") || kinds.has("pair-escape"))) {
    for (const jewel of jewels) pairs.push([spawn, jewel]);
  }
  if (spawn && van && kinds.has("pair-escape") && jewels.length >= 2) {
    for (const a of jewels) for (const b of jewels) if (a !== b) pairs.push([a, b]);
    for (const jewel of jewels) pairs.push([jewel, van]);
  }
  const seen = new Set<string>();
  return pairs.flatMap(([from, to]) => {
    const key = legKey(from.id, to.id);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ key, points: [...point(from), ...point(to)] as const }];
  });
}

export type Leg =
  | {
      readonly kind: "ok";
      readonly length: number;
      readonly seconds: number;
      readonly points: ReadonlyArray<readonly [number, number, number]>;
    }
  | { readonly kind: "no-path" }
  | { readonly kind: "unmeasured"; readonly reason: string };

// The run schema's cap on stored waypoints.
const MAX_POINTS = 600;

/** The waypoints of measured legs, joined, as a run stores them. */
export const pathPoints = (legs: ReadonlyArray<Extract<Leg, { readonly kind: "ok" }>>) =>
  legs.flatMap((leg) => leg.points).slice(0, MAX_POINTS);

/** One measured leg as a time at the walk speed, or why it gives none. */
export function legOf(measure: PathMeasure, from: string, to: string): Leg {
  const result = measure.legs.get(legKey(from, to));
  if (!result) {
    return {
      kind: "unmeasured",
      reason: `More than ${PATH_LIMITS.maxPairs} paths are needed, so this one was not measured`,
    };
  }
  if (result.status === "Success" && result.length !== undefined) {
    return {
      kind: "ok",
      length: result.length,
      seconds: result.length / measure.speed,
      points: (result.waypoints ?? []).map(([x, y, z]) => [x, y, z] as const),
    };
  }
  if (result.status === "NoPath" || result.status === "ClosestNoPath") return { kind: "no-path" };
  if (result.status === "Skipped") {
    return { kind: "unmeasured", reason: "Roblox pathfinding ran out of time before this path" };
  }
  return {
    kind: "unmeasured",
    reason:
      result.status === "Error"
        ? `Roblox pathfinding failed: ${(result.error ?? "no reason given").replace(/[\p{Cc}\p{Cf}]+/gu, " ").slice(0, 200)}`
        : `Roblox pathfinding could not measure this (${result.status})`,
  };
}
