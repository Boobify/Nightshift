import type {
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftCheckState,
  NightshiftInvalidation,
  NightshiftScene,
} from "@t3tools/contracts";

import { ruleTarget } from "./checks/common.ts";
import { CHECK_KINDS, unobserved } from "./checks/kinds.ts";
import { sceneRevision } from "./revision.ts";

export { meetsTarget, ruleTarget, TARGET_MISSING, targetText } from "./checks/common.ts";
export {
  CHECK_AREAS,
  CHECK_KINDS,
  goalText,
  paramsProblem,
  ruleUnits,
  type NightshiftCheckArea,
} from "./checks/kinds.ts";

export const AGENT_REPORTED = "Reported by an agent with Studio access";
export const AGENT_CAPTURED = "Simulated on a scene an agent captured";

/** Whether an agent reported this result rather than Nightshift computing or a person recording it. */
export const isAgentReported = (run: Pick<NightshiftCheckRun, "recordedBy">) =>
  run.recordedBy === "agent";

/** Nightshift computed it, but on geometry an agent captured rather than one it read itself. */
export const isOnAgentScene = (run: Pick<NightshiftCheckRun, "recordedBy" | "source" | "method">) =>
  !isAgentReported(run) && run.source === "studio-agent" && run.method === "simulated";

/** How a result was obtained, in words: "simulated, navigable-estimate", or who reported it. */
export const obtainedText = (
  run: Pick<NightshiftCheckRun, "method" | "estimateKind" | "recordedBy" | "source">,
) => {
  const how = [run.method, run.estimateKind].filter(Boolean).join(", ");
  return isAgentReported(run)
    ? `${AGENT_REPORTED} (${how})`
    : isOnAgentScene(run)
      ? `${AGENT_CAPTURED} (${how})`
      : how;
};

/** How a goal is introduced: a sample's target on a real scene is not the user's design goal. */
export const designGoalLabel = (
  rule: Pick<NightshiftCheckRule, "designGoal">,
  scene: Pick<NightshiftScene, "sample"> | null,
) =>
  rule.designGoal.source === "sample" && scene !== null && !scene.sample
    ? "Sample target, not your design goal"
    : "Design goal";

export function runChecks(
  scene: NightshiftScene,
  rules: ReadonlyArray<NightshiftCheckRule>,
  { now, newId }: { readonly now: string; readonly newId: () => string },
): NightshiftCheckRun[] {
  const revision = sceneRevision(scene);
  return rules
    .filter((rule) => rule.enabled)
    .flatMap((rule) => {
      const input = {
        scene,
        rule,
        target: ruleTarget(rule),
        base: () => ({
          id: newId(),
          ruleId: rule.id,
          sceneId: scene.id,
          sceneRevision: revision,
          environment: scene.sample ? "Offline fixture" : "Offline scene graph",
          source: scene.source,
          sample: scene.sample,
          startedAt: now,
          finishedAt: now,
          recordedBy: "rule" as const,
        }),
      };
      return (CHECK_KINDS[rule.kind].compute ?? unobserved)(input);
    });
}

/** Rule ids were once prefixed `<sceneId>:`; scene ids hold no ':', so the rest is the rule's id. */
export const canonicalRuleId = (id: string) => id.slice(id.indexOf(":") + 1);

/** What, besides the scene revision, can make a run stale: the rules and recorded invalidations. */
export interface NightshiftStaleness {
  readonly rules: ReadonlyArray<Pick<NightshiftCheckRule, "id" | "kind">>;
  readonly invalidations: ReadonlyArray<Pick<NightshiftInvalidation, "dependency" | "at">>;
}

/**
 * Geometry follows the scene revision alone: a geometry-dependent run is stale exactly when it was
 * measured at another revision, so restoring a layout makes its evidence current again. Scripts
 * and tunables are time-based: a run is stale once one it depends on was invalidated after it
 * finished. The run itself never changes.
 */
export function effectiveState(
  run: NightshiftCheckRun,
  currentRevision: string,
  staleness?: NightshiftStaleness,
): NightshiftCheckState {
  const kind = staleness?.rules.find((rule) => rule.id === run.ruleId)?.kind;
  // A run of an unknown rule is held to every dependency.
  const dependsOn = kind ? CHECK_KINDS[kind].dependsOn : ["geometry", "scripts", "tunables"];
  if (dependsOn.includes("geometry") && run.sceneRevision !== currentRevision) return "stale";
  const finished = Date.parse(run.finishedAt);
  const invalidated = staleness?.invalidations.some(
    (entry) =>
      entry.dependency !== "geometry" &&
      dependsOn.includes(entry.dependency) &&
      Date.parse(entry.at) > finished,
  );
  return invalidated ? "stale" : run.state;
}
