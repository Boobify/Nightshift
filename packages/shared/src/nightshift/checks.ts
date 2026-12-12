import type {
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftCheckState,
  NightshiftScene,
  NightshiftSceneObject,
} from "@t3tools/contracts";

import { sceneRevision } from "./revision.ts";
import { fastestRoute } from "./route.ts";

/** The missing line of a pickup check whose rule has no target yet. */
export const TARGET_MISSING =
  "A target for this check: set one in the rule or import your design brief";

export const AGENT_REPORTED = "Reported by an agent with Studio access";

/** Whether an agent reported this result rather than Nightshift computing or a person recording it. */
export const isAgentReported = (run: Pick<NightshiftCheckRun, "recordedBy" | "source">) =>
  run.recordedBy === "agent" || run.source === "studio-agent";

/** How a result was obtained, in words: "simulated, navigable-estimate", or who reported it. */
export const obtainedText = (
  run: Pick<NightshiftCheckRun, "method" | "estimateKind" | "recordedBy" | "source">,
) => {
  const how = [run.method, run.estimateKind].filter(Boolean).join(", ");
  return isAgentReported(run) ? `${AGENT_REPORTED} (${how})` : how;
};

/** How a goal is introduced: a sample's target on a real scene is not the user's design goal. */
export const designGoalLabel = (
  rule: Pick<NightshiftCheckRule, "designGoal">,
  scene: Pick<NightshiftScene, "sample"> | null,
) =>
  rule.designGoal.source === "sample" && scene !== null && !scene.sample
    ? "Sample target, not your design goal"
    : "Design goal";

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
      if (spawn && scene.edges.length === 0) {
        return jewels.map((jewel) => straightLine(base(rule), spawn, jewel, scene.speed, minimum));
      }
      return jewels.map((jewel): NightshiftCheckRun => {
        const route = spawn ? fastestRoute(scene, spawn.id, jewel.id) : null;
        const missing = [
          ...(spawn ? [] : ["No spawn point in the scene"]),
          ...(spawn && !route ? [`No walkable route from the spawn to ${jewel.name}`] : []),
          ...(minimum === undefined ? [TARGET_MISSING] : []),
        ];
        const measured = {
          ...base(rule),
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
    });
}

// Without a walkable graph only a lower bound is known: it can prove a fail, never a pass.
function straightLine(
  base: Omit<NightshiftCheckRun, "state" | "method" | "summary" | "missing">,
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

/** Rule ids were once prefixed `<sceneId>:`; scene ids hold no ':', so the rest is the rule's id. */
export const canonicalRuleId = (id: string) => id.slice(id.indexOf(":") + 1);

export function effectiveState(
  run: NightshiftCheckRun,
  currentRevision: string,
): NightshiftCheckState {
  return run.sceneRevision === currentRevision ? run.state : "stale";
}
