import type { NightshiftCheckRun, NightshiftSceneObject } from "@t3tools/contracts";

import { fastestRoute } from "../route.ts";
import { capitalise, type KindInput, type RunBase, TARGET_MISSING } from "./common.ts";
import { legOf, NO_PATH, type PathMeasure, pathfindingNote, pathPoints } from "./pathfinding.ts";

/**
 * Spawn to each jewel on the walkable graph, pickup included. Without one, Roblox pathfinding
 * when the path script measured it, else a straight line.
 */
export function earliestPickup({ scene, rule, base, paths }: KindInput): NightshiftCheckRun[] {
  const spawn = scene.objects.find((o) => o.role === "spawn");
  const minimum = rule.params.minimumSeconds;
  const jewels = scene.objects.filter((o) => o.role === "jewel");
  if (jewels.length === 0) {
    return [
      {
        ...base(),
        state: "unknown",
        method: "simulated",
        summary: "The earliest pickup could not be measured.",
        missing: ["No jewel in this scene"],
      },
    ];
  }
  if (spawn && scene.edges.length === 0) {
    const unavailable = paths && "unavailable" in paths ? [paths.unavailable] : [];
    return jewels.map((jewel) =>
      paths && "legs" in paths
        ? pathfinding(base, spawn, jewel, paths, minimum)
        : straightLine(base(), spawn, jewel, scene.speed, minimum, unavailable),
    );
  }
  return jewels.map((jewel): NightshiftCheckRun => {
    const route = spawn ? fastestRoute(scene, spawn.id, jewel.id) : null;
    const missing = [
      ...(spawn ? [] : ["No spawn point in the scene"]),
      ...(spawn && !route ? [`No walkable route from the spawn to ${jewel.name}`] : []),
      ...(minimum === undefined ? [TARGET_MISSING] : []),
    ];
    const measured = {
      ...base(),
      subjectId: jewel.id,
      method: "simulated" as const,
      estimateKind: "navigable-estimate" as const,
    };
    if (!route) {
      return {
        ...measured,
        state: "unknown",
        summary: `${capitalise(jewel.name)} could not be measured.`,
        missing,
      };
    }
    const value = route.seconds + (jewel.pickupSeconds ?? 0);
    if (minimum === undefined) {
      return {
        ...measured,
        state: "unknown",
        value,
        units: "s",
        route: route.path,
        summary: `${capitalise(jewel.name)} is reachable in ${value.toFixed(1)} s. No target is set for this check yet.`,
        missing,
      };
    }
    return {
      ...measured,
      state: value >= minimum ? "pass" : "fail",
      value,
      units: "s",
      target: { op: ">=", value: minimum },
      route: route.path,
      summary: `${capitalise(jewel.name)} is reachable in ${value.toFixed(1)} s. Your goal is at least ${minimum} s.`,
      missing,
    };
  });
}

// Roblox's own path solver: unlike a straight line it can pass a target.
function pathfinding(
  base: () => RunBase,
  spawn: NightshiftSceneObject,
  jewel: NightshiftSceneObject,
  measure: PathMeasure,
  minimum: number | undefined,
): NightshiftCheckRun {
  const leg = legOf(measure, spawn.id, jewel.id);
  if (leg.kind === "unmeasured") {
    return straightLine(base(), spawn, jewel, measure.speed, minimum, [leg.reason]);
  }
  const measured = {
    ...base(),
    subjectId: jewel.id,
    method: "simulated" as const,
    estimateKind: "pathfinding" as const,
    walkSpeed: measure.speed,
    geometryDigest: measure.digest,
    route: [spawn.id, jewel.id],
    ...(minimum === undefined ? {} : { target: { op: ">=" as const, value: minimum } }),
  };
  if (leg.kind === "no-path") {
    return {
      ...measured,
      state: "fail",
      summary: `${NO_PATH} from the spawn to ${jewel.name}.`,
      missing: [],
    };
  }
  const value = leg.seconds + (jewel.pickupSeconds ?? 0);
  const time = `${capitalise(jewel.name)} is ${value.toFixed(1)} s away (${leg.length.toFixed(1)} studs, ${pathfindingNote(measure.speed)}).`;
  return {
    ...measured,
    value,
    units: "s",
    path: pathPoints([leg]),
    ...(minimum === undefined
      ? {
          state: "unknown" as const,
          summary: `${time} No target is set for this check yet.`,
          missing: [TARGET_MISSING],
        }
      : {
          state: value >= minimum ? ("pass" as const) : ("fail" as const),
          summary: `${time} Your goal is at least ${minimum} s.`,
          missing: [],
        }),
  };
}

// Without a walkable graph only a lower bound is known: it can prove a fail, never a pass.
function straightLine(
  base: RunBase,
  spawn: NightshiftSceneObject,
  jewel: NightshiftSceneObject,
  speed: number,
  minimum: number | undefined,
  why: ReadonlyArray<string> = [],
): NightshiftCheckRun {
  const distance = Math.hypot(
    jewel.position[0] - spawn.position[0],
    jewel.position[1] - spawn.position[1],
  );
  const value = distance / speed + (jewel.pickupSeconds ?? 0);
  const measured = {
    ...base,
    subjectId: jewel.id,
    method: "simulated" as const,
    estimateKind: "straight-line-lower-bound" as const,
    value,
    units: "s",
  };
  const seconds = value.toFixed(1);
  if (minimum === undefined) {
    return {
      ...measured,
      state: "unknown",
      summary: `${capitalise(jewel.name)} is at least ${seconds} s away in a straight line. No target is set for this check yet.`,
      missing: [TARGET_MISSING, ...why],
    };
  }
  const target = { op: ">=" as const, value: minimum };
  if (value < minimum) {
    return {
      ...measured,
      target,
      state: "fail",
      summary: `Even in a straight line, ${jewel.name} is only ${seconds} s away. Your goal is at least ${minimum} s.`,
      missing: [...why],
    };
  }
  return {
    ...measured,
    target,
    state: "unknown",
    summary: `${capitalise(jewel.name)} is at least ${seconds} s away in a straight line; that cannot confirm your goal of at least ${minimum} s.`,
    missing: [
      "A navigable or recorded time; a straight-line bound cannot confirm the target",
      ...why,
    ],
  };
}
