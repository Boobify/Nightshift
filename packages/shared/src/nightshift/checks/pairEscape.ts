import type { NightshiftCheckRun } from "@t3tools/contracts";

import { fastestRoute } from "../route.ts";
import { type KindInput, meetsTarget, TARGET_MISSING, targetText } from "./common.ts";
import { type Leg, legOf, NO_PATH, pathfindingNote, pathPoints } from "./pathfinding.ts";

// n jewels give n × (n − 1) ordered pairs; above this the batch would swamp the run history.
const MAX_JEWELS = 12;

/**
 * Every ordered pair of jewels: spawn → first → second → van, both pickups included. Five jewels
 * give 20 runs; each run's subject is the first jewel and its variant names the order.
 */
export function pairEscape({ scene, target, base, paths }: KindInput): NightshiftCheckRun[] {
  const measure = paths && "legs" in paths && scene.edges.length === 0 ? paths : undefined;
  const spawn = scene.objects.find((o) => o.role === "spawn");
  const van = scene.objects.find((o) => o.role === "van");
  const jewels = scene.objects.filter((o) => o.role === "jewel");
  const missing = [
    ...(spawn ? [] : ["No spawn point in the scene"]),
    ...(van ? [] : ["No van in this scene: mark the escape point with the role van"]),
    ...(jewels.length >= 2 ? [] : ["Fewer than two jewels in this scene"]),
    ...(scene.edges.length > 0 || measure
      ? []
      : ["No walkable graph: the scene has no edges to route on"]),
    ...(paths && "unavailable" in paths ? [paths.unavailable] : []),
    ...(jewels.length > MAX_JEWELS
      ? [`Too many jewels to enumerate pairs (limit ${MAX_JEWELS})`]
      : []),
  ];
  if (!spawn || !van || missing.length > 0) {
    return [
      {
        ...base(),
        state: "unknown",
        method: "simulated",
        summary: "Two-jewel escapes could not be measured.",
        missing,
      },
    ];
  }

  if (measure) {
    return jewels.flatMap((first) =>
      jewels
        .filter((second) => second !== first)
        .map((second): NightshiftCheckRun => {
          const order = `spawn → ${first.name} → ${second.name} → van`;
          const legs = [
            legOf(measure, spawn.id, first.id),
            legOf(measure, first.id, second.id),
            legOf(measure, second.id, van.id),
          ];
          const measured = {
            ...base(),
            subjectId: first.id,
            variant: `${first.id}->${second.id}`,
            method: "simulated" as const,
            estimateKind: "pathfinding" as const,
            walkSpeed: measure.speed,
            geometryDigest: measure.digest,
            route: [spawn.id, first.id, second.id, van.id],
            ...(target ? { target } : {}),
          };
          const unmeasured = legs.find((leg) => leg.kind === "unmeasured");
          if (unmeasured) {
            return {
              ...measured,
              state: "unknown",
              summary: `${order} could not be measured.`,
              missing: [unmeasured.reason],
            };
          }
          if (legs.some((leg) => leg.kind === "no-path")) {
            return { ...measured, state: "fail", summary: `${NO_PATH} for ${order}.`, missing: [] };
          }
          const ok = legs as Array<Extract<Leg, { kind: "ok" }>>;
          const value =
            ok.reduce((sum, leg) => sum + leg.seconds, 0) +
            (first.pickupSeconds ?? 0) +
            (second.pickupSeconds ?? 0);
          const time = `${order}: ${value.toFixed(1)} s (${pathfindingNote(measure.speed)}).`;
          return {
            ...measured,
            value,
            units: "s",
            path: pathPoints(ok),
            ...(target
              ? {
                  state: meetsTarget(value, target) ? ("pass" as const) : ("fail" as const),
                  summary: `${time} Your goal is ${targetText(target, "s")}.`,
                  missing: [],
                }
              : {
                  state: "unknown" as const,
                  summary: `${time} No target is set for this check yet.`,
                  missing: [TARGET_MISSING],
                }),
          };
        }),
    );
  }

  return jewels.flatMap((first) =>
    jewels
      .filter((second) => second !== first)
      .map((second): NightshiftCheckRun => {
        const order = `spawn → ${first.name} → ${second.name} → van`;
        const a = fastestRoute(scene, spawn.id, first.id);
        const b = fastestRoute(scene, first.id, second.id);
        const c = fastestRoute(scene, second.id, van.id);
        const measured = {
          ...base(),
          subjectId: first.id,
          variant: `${first.id}->${second.id}`,
          method: "simulated" as const,
          estimateKind: "navigable-estimate" as const,
        };
        if (!a || !b || !c) {
          return {
            ...measured,
            state: "unknown",
            summary: `${order} could not be measured.`,
            missing: [`No walkable route for ${order}`],
          };
        }
        const value =
          a.seconds +
          b.seconds +
          c.seconds +
          (first.pickupSeconds ?? 0) +
          (second.pickupSeconds ?? 0);
        const measuredValue = {
          ...measured,
          value,
          units: "s",
          route: [...a.path, ...b.path.slice(1), ...c.path.slice(1)],
        };
        const time = `${order}: ${value.toFixed(1)} s.`;
        if (!target) {
          return {
            ...measuredValue,
            state: "unknown",
            summary: `${time} No target is set for this check yet.`,
            missing: [TARGET_MISSING],
          };
        }
        return {
          ...measuredValue,
          target,
          state: meetsTarget(value, target) ? "pass" : "fail",
          summary: `${time} Your goal is ${targetText(target, "s")}.`,
          missing: [],
        };
      }),
  );
}
