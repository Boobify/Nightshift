import type { NightshiftCheckRun, NightshiftSceneChange } from "@t3tools/contracts";

type Verdict = "improved" | "regressed" | "unchanged" | "added" | "removed";

export interface NightshiftRunComparison {
  readonly ruleId: string;
  readonly subjectId?: string;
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

export function compareRuns(
  before: ReadonlyArray<NightshiftCheckRun>,
  after: ReadonlyArray<NightshiftCheckRun>,
): NightshiftRunComparison[] {
  const pairs = new Map<string, { before?: NightshiftCheckRun; after?: NightshiftCheckRun }>();
  const keyOf = (run: NightshiftCheckRun) => JSON.stringify([run.ruleId, run.subjectId ?? null]);
  for (const run of before) pairs.set(keyOf(run), { before: run });
  for (const run of after) pairs.set(keyOf(run), { ...pairs.get(keyOf(run)), after: run });

  return [...pairs.values()].map(({ before, after }) => {
    const run = (after ?? before)!;
    const delta =
      before?.value !== undefined && after?.value !== undefined
        ? after.value - before.value
        : undefined;
    return {
      ruleId: run.ruleId,
      ...(run.subjectId !== undefined ? { subjectId: run.subjectId } : {}),
      ...(before ? { before } : {}),
      ...(after ? { after } : {}),
      ...(delta !== undefined ? { delta } : {}),
      verdict: verdictOf(before, after),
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
