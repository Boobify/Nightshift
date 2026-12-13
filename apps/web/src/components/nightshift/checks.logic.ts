import type {
  NightshiftBaseline,
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftCheckState,
  NightshiftEvidence,
  NightshiftProjectState,
} from "@t3tools/contracts";
import {
  CHECK_AREAS,
  CHECK_KINDS,
  effectiveState,
  launchItem,
  snapshotRuns,
  type NightshiftCheckArea,
} from "@t3tools/shared/nightshift/checks";
import { compareRuns } from "@t3tools/shared/nightshift/compare";

type EnabledState = Extract<NightshiftProjectState, { enabled: true }>;

/**
 * The rules by area, each with its newest results per subject, variant and environment (with the
 * state they have now, most relevant first) and its full history on the active scene, newest first.
 */
// What needs attention first: failing, then stale, then unknown, then passing.
const RELEVANCE: Record<NightshiftCheckState, number> = {
  fail: 0,
  stale: 1,
  unknown: 2,
  blocked: 2,
  pass: 3,
};

export function checksByArea(state: EnabledState) {
  const sceneId = state.scene?.id ?? null;
  const revision = state.sceneRevision;
  const history = snapshotRuns(state).filter((run) => run.sceneId === sceneId);
  const ruleEntry = (rule: NightshiftCheckRule) => ({
    rule,
    latest: state.latestByCheck
      .filter((run) => run.ruleId === rule.id && run.sceneId === sceneId)
      .map((run) => ({
        run,
        state: revision === null ? run.state : effectiveState(run, revision, state),
      }))
      .sort((a, b) => RELEVANCE[a.state] - RELEVANCE[b.state]),
    history: history.filter((run) => run.ruleId === rule.id),
  });
  const groups = new Map<NightshiftCheckArea, Array<ReturnType<typeof ruleEntry>>>();
  for (const rule of state.rules) {
    const area = CHECK_KINDS[rule.kind].area;
    groups.set(area, [...(groups.get(area) ?? []), ruleEntry(rule)]);
  }
  return CHECK_AREAS.flatMap((area) => {
    const rules = groups.get(area);
    return rules ? [{ area, rules }] : [];
  });
}

/** A launch rule's why line, Roblox docs link and, for a manual item, how to record it. */
export function launchDetails(rule: Pick<NightshiftCheckRule, "kind" | "params">) {
  const item = rule.kind === "launch-readiness" ? launchItem(rule.params.launchItem) : undefined;
  return item ? { why: item.why, docs: item.docs, manual: item.manual ?? null } : null;
}

/**
 * A baseline against the current results: one row per rule, subject and variant, with a row for
 * whatever is missing on either side.
 */
export function baselineRows(baseline: NightshiftBaseline, state: EnabledState) {
  const current = state.latestByCheck.filter((run) => run.sceneId === state.scene?.id);
  const revision = state.sceneRevision;
  return compareRuns(baseline.runs, current).map((row) => ({
    ...row,
    // What the current result says now, stale included.
    afterState:
      row.after === undefined
        ? undefined
        : revision === null
          ? row.after.state
          : effectiveState(row.after, revision, state),
    missing:
      row.before === undefined
        ? ("baseline" as const)
        : row.after === undefined
          ? ("current" as const)
          : null,
  }));
}

/** The baselines of the active scene; a baseline holds one scene's results. */
export const sceneBaselines = (state: EnabledState) =>
  state.baselines.filter(
    (baseline) => baseline.sceneId === undefined || baseline.sceneId === state.scene?.id,
  );

/** The revision a baseline was measured at, when it is not the current one. */
export const baselineRevisionNote = (baseline: NightshiftBaseline, state: EnabledState) =>
  baseline.sceneRevision !== undefined && baseline.sceneRevision !== state.sceneRevision
    ? baseline.sceneRevision.slice(0, 8)
    : null;

/** Evidence as a short label; the panel names media items with `MediaEvidenceLabel`. */
export const evidenceLabel = (evidence: NightshiftEvidence) =>
  evidence.kind === "media"
    ? `Media ${evidence.ref}`
    : evidence.kind === "run"
      ? `Run ${evidence.ref.slice(0, 8)}`
      : evidence.kind === "thread"
        ? `Thread ${evidence.ref}`
        : evidence.kind === "playtest"
          ? `Playtest ${evidence.ref.slice(0, 8)}`
          : `Note: ${evidence.ref}`;

const EVIDENCE_KINDS = ["media", "note", "run", "thread"] as const;

/** One evidence item per line, as `<kind> <ref>`; the lines that do not parse are returned too. */
export function parseEvidence(text: string) {
  const items: NightshiftEvidence[] = [];
  const invalid: string[] = [];
  for (const line of text.split("\n").map((l) => l.trim())) {
    if (line === "") continue;
    const [kind, ...rest] = line.split(/\s+/);
    const ref = rest.join(" ");
    const match = EVIDENCE_KINDS.find((candidate) => candidate === kind?.toLowerCase());
    if (match && ref !== "") items.push({ kind: match, ref });
    else invalid.push(line);
  }
  return { items, invalid };
}

/** Where a run was recorded: the environment and whatever detail it carries. */
export const environmentText = (run: NightshiftCheckRun) =>
  [
    run.environment,
    run.environmentDetail?.device,
    run.environmentDetail?.network,
    run.environmentDetail?.build,
    run.environmentDetail?.view,
  ]
    .filter((part) => part !== undefined && part !== "")
    .join(" · ");
