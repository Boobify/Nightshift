import type { NightshiftCheckRun, NightshiftSceneObject } from "@t3tools/contracts";

import { fastestRoute } from "../route.ts";
import { capitalise, type KindInput, type RunBase, TARGET_MISSING } from "./common.ts";

/** Spawn to each jewel on the walkable graph, pickup included; a straight line without one. */
export function earliestPickup({ scene, rule, base }: KindInput): NightshiftCheckRun[] {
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
    return jewels.map((jewel) => straightLine(base(), spawn, jewel, scene.speed, minimum));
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

// Without a walkable graph only a lower bound is known: it can prove a fail, never a pass.
function straightLine(
  base: RunBase,
  spawn: NightshiftSceneObject,
  jewel: NightshiftSceneObject,
  speed: number,
  minimum: number | undefined,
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
      missing: [TARGET_MISSING],
    };
  }
  const target = { op: ">=" as const, value: minimum };
  if (value < minimum) {
    return {
      ...measured,
      target,
      state: "fail",
      summary: `Even in a straight line, ${jewel.name} is only ${seconds} s away. Your goal is at least ${minimum} s.`,
      missing: [],
    };
  }
  return {
    ...measured,
    target,
    state: "unknown",
    summary: `${capitalise(jewel.name)} is at least ${seconds} s away in a straight line; that cannot confirm your goal of at least ${minimum} s.`,
    missing: ["A navigable or recorded time; a straight-line bound cannot confirm the target"],
  };
}
