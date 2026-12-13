import type { NightshiftCheckRun } from "@t3tools/contracts";

/** What picking the latest run per check reads; a run index entry carries exactly this. */
export type NightshiftRunKey = Pick<
  NightshiftCheckRun,
  | "id"
  | "ruleId"
  | "sceneId"
  | "sceneRevision"
  | "subjectId"
  | "variant"
  | "state"
  | "recordedBy"
  | "value"
  | "finishedAt"
  | "environment"
  | "environmentDetail"
  | "estimateKind"
>;

export const newestFirst = (
  a: Pick<NightshiftCheckRun, "finishedAt" | "id">,
  b: Pick<NightshiftCheckRun, "finishedAt" | "id">,
) => b.finishedAt.localeCompare(a.finishedAt) || b.id.localeCompare(a.id);

/** The values of reads that have one, dropping the problems. */
export const values = <A>(reads: ReadonlyArray<{ readonly value?: A | undefined }>) =>
  reads.flatMap((read) => (read.value === undefined ? [] : [read.value]));

/** Two results compare only in the same environment, on the same device and network, emulated or not. */
export const environmentKey = (
  run: Pick<NightshiftCheckRun, "environment" | "environmentDetail">,
) =>
  JSON.stringify([
    run.environment,
    run.environmentDetail?.device ?? null,
    run.environmentDetail?.network ?? null,
    run.environmentDetail?.emulator ?? false,
  ]);

/** Rule, subject and variant: what a result is about, wherever it was recorded. */
export const subjectKey = (run: Pick<NightshiftCheckRun, "ruleId" | "subjectId" | "variant">) =>
  JSON.stringify([run.ruleId, run.subjectId ?? null, run.variant ?? null]);

/** One check: rule, subject, variant and environment. */
export const checkKey = (run: NightshiftRunKey) => subjectKey(run) + environmentKey(run);

/** The rule's stand-in for a check nobody has observed: unknown, with no value. */
export const isPlaceholder = (run: Pick<NightshiftCheckRun, "recordedBy" | "state" | "value">) =>
  run.recordedBy === "rule" && run.state === "unknown" && run.value === undefined;
