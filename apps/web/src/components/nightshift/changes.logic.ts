import type {
  NightshiftChangeRecord,
  NightshiftCheckRun,
  NightshiftScene,
} from "@t3tools/contracts";
import { applySceneChange } from "@t3tools/shared/nightshift/change";
import { describeSceneChange } from "@t3tools/shared/nightshift/changeDiff";
import { compareRuns, unrelatedRegressions } from "@t3tools/shared/nightshift/compare";
import { fastestRoute } from "@t3tools/shared/nightshift/route";
import * as Result from "effect/Result";

const newestFirst = (a: NightshiftCheckRun, b: NightshiftCheckRun) =>
  b.finishedAt.localeCompare(a.finishedAt) || b.id.localeCompare(a.id);

/** The newest run per rule and subject recorded at one scene revision. */
function latestRunsAt(runs: ReadonlyArray<NightshiftCheckRun>, sceneId: string, revision: string) {
  const newest = new Map<string, NightshiftCheckRun>();
  for (const run of [...runs].sort(newestFirst)) {
    if (run.sceneId !== sceneId || run.sceneRevision !== revision) continue;
    const key = `${run.ruleId}\u0000${run.subjectId ?? ""}`;
    if (!newest.has(key)) newest.set(key, run);
  }
  const chosen = new Set(newest.values());
  return runs.filter((run) => chosen.has(run));
}

/** Earliest pickup (route plus pickup time) to the moved jewel, or to the first jewel. */
function pickupSeconds(scene: NightshiftScene, movedIds: ReadonlySet<string>) {
  const jewels = scene.objects.filter((o) => o.role === "jewel");
  const jewel = jewels.find((o) => movedIds.has(o.id)) ?? jewels[0];
  const spawn = scene.objects.find((o) => o.role === "spawn");
  const route = jewel && spawn ? fastestRoute(scene, spawn.id, jewel.id) : null;
  return jewel && route ? route.seconds + (jewel.pickupSeconds ?? 0) : null;
}

/**
 * What the change does to the current scene, recomputed from geometry: a proposed change is
 * applied to it, an applied one is undone to find the scene before it.
 */
export function changeConsequence(scene: NightshiftScene, record: NightshiftChangeRecord) {
  const reverse = record.status === "applied";
  const step = reverse ? record.inverse : record.change;
  if (!step) {
    return { kind: "stale" as const, reason: "This change has no stored undo." };
  }
  const result = applySceneChange(scene, step);
  if (Result.isFailure(result)) {
    return { kind: "stale" as const, reason: result.failure.reason };
  }
  const [before, after] = reverse ? [result.success.scene, scene] : [scene, result.success.scene];
  const movedIds = new Set(record.change.ops.map((op) => op.objectId));
  return {
    kind: "moves" as const,
    before,
    after,
    moves: describeSceneChange(before, record.change),
    beforeSeconds: pickupSeconds(before, movedIds),
    afterSeconds: pickupSeconds(after, movedIds),
  };
}

/**
 * Runs at the change's base revision against runs at its applied revision, once both exist.
 * The before runs stay as recorded; nothing is re-measured here.
 */
export function changeComparison(
  record: NightshiftChangeRecord,
  runs: ReadonlyArray<NightshiftCheckRun>,
) {
  const appliedRevision = record.inverse?.baseRevision;
  if (appliedRevision === undefined) return null;
  const { sceneId, baseRevision } = record.change;
  const before = latestRunsAt(runs, sceneId, baseRevision);
  const after = latestRunsAt(runs, sceneId, appliedRevision);
  if (before.length === 0 || after.length === 0) return null;
  const rows = compareRuns(before, after);
  return {
    rows,
    unrelated: unrelatedRegressions(rows, record.change),
    stillMissing: after.filter((run) => run.state === "unknown"),
  };
}
