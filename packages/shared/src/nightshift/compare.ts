import type { NightshiftCheckRun, NightshiftSceneChange } from "@t3tools/contracts";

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

/** Results compare only when recorded on the same device and network, emulated or not. */
const sameEnvironment = (
  a: Pick<NightshiftCheckRun, "environmentDetail">,
  b: Pick<NightshiftCheckRun, "environmentDetail">,
) =>
  a.environmentDetail?.device === b.environmentDetail?.device &&
  a.environmentDetail?.network === b.environmentDetail?.network &&
  (a.environmentDetail?.emulator ?? false) === (b.environmentDetail?.emulator ?? false);

/** Pairs runs by rule, subject and variant; with several on a side, the first given is used. */
export function compareRuns(
  before: ReadonlyArray<NightshiftCheckRun>,
  after: ReadonlyArray<NightshiftCheckRun>,
): NightshiftRunComparison[] {
  const pairs = new Map<string, { before?: NightshiftCheckRun; after?: NightshiftCheckRun }>();
  const keyOf = (run: NightshiftCheckRun) =>
    JSON.stringify([run.ruleId, run.subjectId ?? null, run.variant ?? null]);
  for (const run of before) if (!pairs.has(keyOf(run))) pairs.set(keyOf(run), { before: run });
  for (const run of after) {
    const pair = pairs.get(keyOf(run));
    if (!pair?.after) pairs.set(keyOf(run), { ...pair, after: run });
  }

  return [...pairs.values()].map(({ before, after }) => {
    const run = (after ?? before)!;
    const comparable = !before || !after || sameEnvironment(before, after);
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
