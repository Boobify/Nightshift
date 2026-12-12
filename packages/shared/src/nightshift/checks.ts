import type {
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftCheckState,
  NightshiftScene,
} from "@t3tools/contracts";

import { sceneRevision } from "./revision.ts";
import { fastestRoute } from "./route.ts";

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const UNOBSERVABLE = {
  "vent-continuity": {
    summary: "Vent continuity has not been observed in this build.",
    missing: "A real crawl through each vent in both directions in Play mode",
  },
  "guard-sightline": {
    summary: "Guard sightlines have not been observed in this build.",
    missing: "A capture of what each guard position can see",
  },
};

export function runChecks(
  scene: NightshiftScene,
  rules: ReadonlyArray<NightshiftCheckRule>,
  { now, newId }: { readonly now: string; readonly newId: () => string },
): NightshiftCheckRun[] {
  const revision = sceneRevision(scene);
  const base = (rule: NightshiftCheckRule) => ({
    id: newId(),
    ruleId: rule.id,
    sceneId: scene.id,
    sceneRevision: revision,
    environment: scene.sample ? "Offline fixture" : "Offline scene graph",
    source: scene.source,
    sample: scene.sample,
    startedAt: now,
    finishedAt: now,
  });

  return rules
    .filter((rule) => rule.enabled)
    .flatMap((rule): NightshiftCheckRun[] => {
      if (rule.kind !== "earliest-pickup") {
        const { summary, missing } = UNOBSERVABLE[rule.kind];
        return [{ ...base(rule), state: "unknown", method: "manual", summary, missing: [missing] }];
      }

      const spawn = scene.objects.find((o) => o.role === "spawn");
      const minimum = rule.params.minimumSeconds;
      const jewels = scene.objects.filter((o) => o.role === "jewel");
      if (jewels.length === 0) {
        return [
          {
            ...base(rule),
            state: "unknown",
            method: "simulated",
            summary: "The earliest pickup could not be measured.",
            missing: ["No jewel in this scene"],
          },
        ];
      }
      return jewels.map((jewel): NightshiftCheckRun => {
        const route = spawn ? fastestRoute(scene, spawn.id, jewel.id) : null;
        const missing = [
          ...(spawn ? [] : ["No spawn point in the scene"]),
          ...(spawn && !route ? [`No walkable route from the spawn to ${jewel.name}`] : []),
          ...(minimum === undefined ? ["No minimum time set on the rule"] : []),
        ];
        const measured = {
          ...base(rule),
          subjectId: jewel.id,
          method: "simulated" as const,
          estimateKind: "navigable-estimate" as const,
        };
        if (!route || minimum === undefined) {
          return {
            ...measured,
            state: "unknown",
            summary: `${capitalise(jewel.name)} could not be measured.`,
            missing,
          };
        }
        const value = route.seconds + (jewel.pickupSeconds ?? 0);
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
    });
}

export function effectiveState(
  run: NightshiftCheckRun,
  currentRevision: string,
): NightshiftCheckState {
  return run.sceneRevision === currentRevision ? run.state : "stale";
}
