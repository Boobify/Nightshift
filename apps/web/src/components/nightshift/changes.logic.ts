import type {
  NightshiftChangeRecord,
  NightshiftProjectState,
  NightshiftScene,
} from "@t3tools/contracts";
import { applySceneChange } from "@t3tools/shared/nightshift/change";
import { describeSceneChange } from "@t3tools/shared/nightshift/changeDiff";
import { snapshotRuns } from "@t3tools/shared/nightshift/checks";
import { compareRuns, unrelatedRegressions } from "@t3tools/shared/nightshift/compare";
import { fastestRoute } from "@t3tools/shared/nightshift/route";
import * as Result from "effect/Result";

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
 * The runs the server chose at the change's base revision against those at its applied revision,
 * once both exist; `not-loaded` when the change is older than the evidence the snapshot carries.
 * The before runs stay as recorded; nothing is re-measured here.
 */
export function changeComparison(
  record: NightshiftChangeRecord,
  state: Pick<
    Extract<NightshiftProjectState, { enabled: true }>,
    "runs" | "latestByCheck" | "evidenceRuns" | "changeEvidence"
  >,
) {
  if (record.inverse === undefined) return null;
  const evidence = state.changeEvidence.find((entry) => entry.changeId === record.change.id);
  if (!evidence) return "not-loaded" as const;
  const byId = new Map(snapshotRuns(state).map((run) => [run.id, run]));
  const side = (ids: ReadonlyArray<string>) => ids.flatMap((id) => byId.get(id) ?? []);
  const before = side(evidence.before);
  const after = side(evidence.after);
  if (before.length === 0 || after.length === 0) return null;
  const rows = compareRuns(before, after);
  return {
    rows,
    unrelated: unrelatedRegressions(rows, record.change),
    stillMissing: after.filter((run) => run.state === "unknown"),
  };
}
