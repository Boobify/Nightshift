import type { NightshiftCheckRun, NightshiftSceneChange } from "@t3tools/contracts";

import { environmentKey, subjectKey } from "./checks/latest.ts";

type Verdict = "improved" | "regressed" | "unchanged" | "added" | "removed" | "not-comparable";

export interface NightshiftRunComparison {
  readonly ruleId: string;
  readonly subjectId?: string;
  readonly variant?: string;
  /** False when both sides exist but were recorded in different environments. */
  readonly comparable: boolean;
  readonly before?: NightshiftCheckRun;
  readonly after?: NightshiftCheckRun;
  readonly delta?: number;
  readonly verdict: Verdict;
}

function verdictOf(before?: NightshiftCheckRun, after?: NightshiftCheckRun): Verdict {
  if (!before) return "added";
  if (!after) return "removed";
  if (before.state === after.state) return "unchanged";
  if (after.state === "pass") return "improved";
  if (before.state === "pass" || (before.state === "fail" && after.state === "unknown")) {
    return "regressed";
  }
  return "unchanged";
}

/** Pairs runs by rule, subject and variant; with several on a side, the first given is used. */
export function compareRuns(
  before: ReadonlyArray<NightshiftCheckRun>,
  after: ReadonlyArray<NightshiftCheckRun>,
): NightshiftRunComparison[] {
  const pairs = new Map<string, { before?: NightshiftCheckRun; after?: NightshiftCheckRun }>();
  for (const run of before)
    if (!pairs.has(subjectKey(run))) pairs.set(subjectKey(run), { before: run });
  for (const run of after) {
    const pair = pairs.get(subjectKey(run));
    if (!pair?.after) pairs.set(subjectKey(run), { ...pair, after: run });
  }

  return [...pairs.values()].map(({ before, after }) => {
    const run = (after ?? before)!;
    // Results compare only when recorded in the same environment: the one shared key.
    const comparable = !before || !after || environmentKey(before) === environmentKey(after);
    const delta =
      comparable && before?.value !== undefined && after?.value !== undefined
        ? after.value - before.value
        : undefined;
    return {
      ruleId: run.ruleId,
      ...(run.subjectId !== undefined ? { subjectId: run.subjectId } : {}),
      ...(run.variant !== undefined ? { variant: run.variant } : {}),
      comparable,
      ...(before ? { before } : {}),
      ...(after ? { after } : {}),
      ...(delta !== undefined ? { delta } : {}),
      verdict: comparable ? verdictOf(before, after) : "not-comparable",
    };
  });
}

export function unrelatedRegressions(
  rows: ReadonlyArray<NightshiftRunComparison>,
  change: NightshiftSceneChange,
) {
  const touched = new Set(change.ops.map((op) => op.objectId));
  return rows.filter(
    (row) =>
      row.verdict === "regressed" && (row.subjectId === undefined || !touched.has(row.subjectId)),
  );
}
