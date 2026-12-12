import type { NightshiftCheckRun, NightshiftScene } from "@t3tools/contracts";

import { fastestRoute } from "../route.ts";
import { capitalise, type KindInput, meetsTarget, TARGET_MISSING } from "./common.ts";

const sameEdge = (edge: { from: string; to: string }, a: string, b: string) =>
  (edge.from === a && edge.to === b) || (edge.from === b && edge.to === a);

/**
 * Per jewel: the fastest route, and the fastest one left when any single edge of it is removed.
 * The gap is how much slower that alternative is, as a percentage of the best.
 */
export function routeAlternatives({ scene, target, base }: KindInput): NightshiftCheckRun[] {
  const spawn = scene.objects.find((o) => o.role === "spawn");
  const jewels = scene.objects.filter((o) => o.role === "jewel");
  const missing = [
    ...(spawn ? [] : ["No spawn point in the scene"]),
    ...(jewels.length > 0 ? [] : ["No jewel in this scene"]),
    ...(scene.edges.length > 0 ? [] : ["No walkable graph: the scene has no edges to route on"]),
  ];
  if (!spawn || missing.length > 0) {
    return [
      {
        ...base(),
        state: "unknown",
        method: "simulated",
        estimateKind: "navigable-estimate",
        summary: "Alternative routes could not be compared.",
        missing,
      },
    ];
  }

  return jewels.map((jewel): NightshiftCheckRun => {
    const measured = {
      ...base(),
      subjectId: jewel.id,
      method: "simulated" as const,
      estimateKind: "navigable-estimate" as const,
    };
    const pickup = jewel.pickupSeconds ?? 0;
    const best = fastestRoute(scene, spawn.id, jewel.id);
    if (!best) {
      return {
        ...measured,
        state: "unknown",
        summary: `${capitalise(jewel.name)} could not be reached.`,
        missing: [`No walkable route from the spawn to ${jewel.name}`],
      };
    }
    let alternative: ReturnType<typeof fastestRoute> = null;
    for (let i = 0; i + 1 < best.path.length; i++) {
      const [a, b] = [best.path[i]!, best.path[i + 1]!];
      const without: NightshiftScene = {
        ...scene,
        edges: scene.edges.filter((edge) => !sameEdge(edge, a, b)),
      };
      const candidate = fastestRoute(without, spawn.id, jewel.id);
      if (candidate && (!alternative || candidate.seconds < alternative.seconds)) {
        alternative = candidate;
      }
    }
    const bestSeconds = best.seconds + pickup;
    if (!alternative) {
      return {
        ...measured,
        state: target ? "fail" : "unknown",
        route: best.path,
        summary: `Only one approach reaches ${jewel.name}`,
        missing: target ? [] : [TARGET_MISSING],
      };
    }
    const gap = ((alternative.seconds + pickup - bestSeconds) / bestSeconds) * 100;
    const timing = `best ${bestSeconds.toFixed(1)} s, next option ${(alternative.seconds + pickup).toFixed(1)} s`;
    const result = { ...measured, value: gap, units: "%", route: best.path };
    if (!target) {
      return {
        ...result,
        state: "unknown",
        summary: `${capitalise(jewel.name)}: ${timing}, a ${gap.toFixed(1)} % gap. No target is set for this check yet.`,
        missing: [TARGET_MISSING],
      };
    }
    return meetsTarget(gap, target)
      ? {
          ...result,
          target,
          state: "pass",
          summary: `${capitalise(jewel.name)}: ${timing}, within ${target.value} %.`,
          missing: [],
        }
      : {
          ...result,
          target,
          state: "fail",
          // The gap is (next - best) / best: how much longer the next option takes.
          summary: `Review: the next option to ${jewel.name} takes ${gap.toFixed(1)} % longer than the best route (${timing}).`,
          missing: [],
        };
  });
}
