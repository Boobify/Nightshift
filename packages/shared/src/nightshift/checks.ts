import type {
  NightshiftEstimateKind,
  NightshiftProjectState,
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftCheckState,
  NightshiftInvalidation,
  NightshiftScene,
  NightshiftStaleCause,
} from "@t3tools/contracts";

import { ruleTarget } from "./checks/common.ts";
import { CHECK_KINDS, unobserved } from "./checks/kinds.ts";
import type { ScriptScan } from "./checks/launchReadiness.ts";
import type { PathInput } from "./checks/pathfinding.ts";
import {
  checkKey,
  isPlaceholder,
  newestFirst,
  subjectKey,
  type NightshiftRunKey,
} from "./checks/latest.ts";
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
export { checkKey, environmentKey, newestFirst, values } from "./checks/latest.ts";
export {
  hitFromLines,
  launchItem,
  launchPatterns,
  NO_SCRIPTS,
  scanFiles,
  type ScriptHit,
  type ScriptScan,
} from "./checks/launchReadiness.ts";
export {
  NO_PATH,
  pathEligible,
  pathfindingNote,
  pathLegs,
  WALLS_CHANGED,
  type PathInput,
  type PathMeasure,
} from "./checks/pathfinding.ts";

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
  {
    now,
    newId,
    scripts,
    paths,
  }: {
    readonly now: string;
    readonly newId: () => string;
    readonly scripts?: ScriptScan;
    readonly paths?: PathInput;
  },
): NightshiftCheckRun[] {
  const revision = sceneRevision(scene);
  return rules
    .filter((rule) => rule.enabled)
    .flatMap((rule) => {
      const input = {
        scene,
        rule,
        target: ruleTarget(rule),
        scripts,
        paths,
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
type StalenessKey = Pick<NightshiftCheckRun, "ruleId" | "sceneRevision" | "finishedAt"> & {
  readonly estimateKind?: NightshiftEstimateKind | undefined;
};

export function effectiveState(
  run: StalenessKey & Pick<NightshiftCheckRun, "state">,
  currentRevision: string,
  staleness?: NightshiftStaleness,
): NightshiftCheckState {
  return staleCause(run, currentRevision, staleness) === null ? run.state : "stale";
}

/**
 * What made a run stale: its geometry revision, or the dependency invalidated since; else null.
 * A pathfinding time also follows the place's walls, which the scene revision does not cover.
 */
export function staleCause(
  run: StalenessKey,
  currentRevision: string,
  staleness?: NightshiftStaleness,
): NightshiftStaleCause | null {
  const kind = staleness?.rules.find((rule) => rule.id === run.ruleId)?.kind;
  // A run of an unknown rule is held to every dependency.
  const declared: ReadonlyArray<NightshiftStaleCause> = kind
    ? CHECK_KINDS[kind].dependsOn
    : ["geometry", "scripts", "tunables"];
  const dependsOn = run.estimateKind === "pathfinding" ? [...declared, "walls"] : declared;
  if (dependsOn.includes("geometry") && run.sceneRevision !== currentRevision) return "geometry";
  const finished = Date.parse(run.finishedAt);
  const invalidated = staleness?.invalidations.find(
    (entry) =>
      entry.dependency !== "geometry" &&
      dependsOn.includes(entry.dependency) &&
      Date.parse(entry.at) > finished,
  );
  return invalidated?.dependency ?? null;
}

/**
 * Each check's runs on a scene: those current at `currentRevision` first, then stale ones, each
 * newest first, so a restored layout's own results represent it again. A placeholder never buries
 * an observation still current at its revision. The one "latest per check" for every consumer.
 */
export function runsByCheck<R extends NightshiftRunKey>(
  runs: ReadonlyArray<R>,
  sceneId: string | null,
  currentRevision: string | null,
  staleness?: NightshiftStaleness,
) {
  const groups = new Map<string, R[]>();
  if (sceneId === null) return groups;
  const onScene = runs.filter((run) => run.sceneId === sceneId).sort(newestFirst);
  const observed = new Map<string, R[]>();
  for (const run of onScene) {
    if (isPlaceholder(run)) continue;
    const key = subjectKey(run);
    const list = observed.get(key);
    if (list) list.push(run);
    else observed.set(key, [run]);
  }
  for (const run of onScene) {
    const buried =
      isPlaceholder(run) &&
      observed
        .get(subjectKey(run))
        ?.some((other) => effectiveState(other, run.sceneRevision, staleness) !== "stale");
    if (buried) continue;
    const key = checkKey(run);
    const group = groups.get(key);
    if (group) group.push(run);
    else groups.set(key, [run]);
  }
  if (currentRevision === null) return groups;
  const stale = (run: R) => (effectiveState(run, currentRevision, staleness) === "stale" ? 1 : 0);
  // Stable: within each half the runs stay newest first.
  for (const group of groups.values()) group.sort((a, b) => stale(a) - stale(b));
  // A check is ordered by the run that now represents it.
  return new Map([...groups].sort(([, a], [, b]) => newestFirst(a[0]!, b[0]!)));
}

/** The newest run of each check on a scene, newest first. */
export const latestPerCheck = <R extends NightshiftRunKey>(
  runs: ReadonlyArray<R>,
  sceneId: string | null,
  currentRevision: string | null,
  staleness?: NightshiftStaleness,
) => [...runsByCheck(runs, sceneId, currentRevision, staleness).values()].map((group) => group[0]!);

/**
 * Every run a snapshot carries, each once, newest first: the newest runs, the latest per check and
 * the runs each change's comparison names. Resolve a run id through this, never `runs` alone.
 */
export function snapshotRuns(
  state: Pick<
    Extract<NightshiftProjectState, { enabled: true }>,
    "runs" | "latestByCheck" | "evidenceRuns"
  >,
) {
  const byId = new Map<string, NightshiftCheckRun>();
  for (const run of [...state.runs, ...state.latestByCheck, ...state.evidenceRuns]) {
    byId.set(run.id, run);
  }
  return [...byId.values()].sort(newestFirst);
}
