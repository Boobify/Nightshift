import type {
  NightshiftChangeRecord,
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftInvalidation,
} from "@t3tools/contracts";
import { effectiveState } from "@t3tools/shared/nightshift/checks";

const newestFirst = (a: NightshiftCheckRun, b: NightshiftCheckRun) =>
  b.finishedAt.localeCompare(a.finishedAt) || b.id.localeCompare(a.id);

/** One row per rule, subject and variant on the active scene: its newest run and its state now. */
export function checkRows(input: {
  readonly rules: ReadonlyArray<NightshiftCheckRule>;
  readonly runs: ReadonlyArray<NightshiftCheckRun>;
  readonly sceneId: string | null;
  readonly sceneRevision: string | null;
  readonly invalidations?: ReadonlyArray<NightshiftInvalidation>;
}) {
  const { sceneId, sceneRevision } = input;
  if (sceneId === null || sceneRevision === null) return [];
  const newest = new Map<string, NightshiftCheckRun>();
  for (const run of [...input.runs].sort(newestFirst)) {
    if (run.sceneId !== sceneId) continue;
    const key = JSON.stringify([run.ruleId, run.subjectId ?? null, run.variant ?? null]);
    if (!newest.has(key)) newest.set(key, run);
  }
  const ruleOrder = new Map(input.rules.map((rule, index) => [rule.id, index]));
  return [...newest]
    .map(([key, run]) => ({
      key,
      run,
      title: input.rules.find((rule) => rule.id === run.ruleId)?.title ?? run.ruleId,
      state: effectiveState(run, sceneRevision, {
        rules: input.rules,
        invalidations: input.invalidations ?? [],
      }),
    }))
    .sort(
      (a, b) =>
        (ruleOrder.get(a.run.ruleId) ?? Infinity) - (ruleOrder.get(b.run.ruleId) ?? Infinity) ||
        a.key.localeCompare(b.key),
    );
}

export interface NightshiftSeenMarker {
  /** The newest run when the user last left the view; null when there was none. */
  readonly runId: string | null;
  readonly at: string;
}

export function seenMarker(runs: ReadonlyArray<NightshiftCheckRun>, now: string) {
  const newest = [...runs].sort(newestFirst)[0];
  return newest ? { runId: newest.id, at: newest.finishedAt } : { runId: null, at: now };
}

/** Runs finished after the marker, or null before the first session has ended. */
export function runsSince(
  runs: ReadonlyArray<NightshiftCheckRun>,
  marker: NightshiftSeenMarker | null,
) {
  if (marker === null) return null;
  return runs.filter(
    (run) =>
      run.finishedAt > marker.at ||
      (run.finishedAt === marker.at && marker.runId !== null && run.id > marker.runId),
  ).length;
}

export function latestChange(changes: ReadonlyArray<NightshiftChangeRecord>) {
  let latest: {
    readonly record: NightshiftChangeRecord;
    readonly kind: "applied" | "reverted";
    readonly at: string;
  } | null = null;
  for (const record of changes) {
    const event =
      record.status === "reverted" && record.revertedAt
        ? { kind: "reverted" as const, at: record.revertedAt }
        : record.status === "applied" && record.appliedAt
          ? { kind: "applied" as const, at: record.appliedAt }
          : null;
    if (event && (latest === null || event.at > latest.at)) latest = { record, ...event };
  }
  return latest;
}
