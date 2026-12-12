import type {
  NightshiftChangeRecord,
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftFocus,
  NightshiftOverrides,
  NightshiftProblem,
  NightshiftRecommendation,
  NightshiftRecommendationTier,
  NightshiftScene,
} from "@t3tools/contracts";

import { effectiveState } from "./checks.ts";

const TIERS: ReadonlyArray<NightshiftRecommendationTier> = [
  "data-loss",
  "goal-blocker",
  "regression",
  "untested-change",
  "polish",
];

interface Candidate {
  readonly recommendation: NightshiftRecommendation;
  readonly shortfall?: number | undefined;
}

const newestFirst = (a: NightshiftCheckRun, b: NightshiftCheckRun) =>
  b.finishedAt.localeCompare(a.finishedAt) || b.id.localeCompare(a.id);

function shortfallOf(run: NightshiftCheckRun) {
  if (run.value === undefined || !run.target || run.target.value === 0) return undefined;
  const gap = run.target.op === ">=" ? run.target.value - run.value : run.value - run.target.value;
  return gap / Math.abs(run.target.value);
}

export function recommend(input: {
  readonly focus: NightshiftFocus;
  readonly scene: NightshiftScene | null;
  readonly sceneRevision: string | null;
  readonly rules: ReadonlyArray<NightshiftCheckRule>;
  readonly runs: ReadonlyArray<NightshiftCheckRun>;
  readonly changes: ReadonlyArray<NightshiftChangeRecord>;
  readonly overrides: NightshiftOverrides;
  readonly problems: ReadonlyArray<NightshiftProblem>;
  readonly now: string;
}) {
  const { scene, sceneRevision } = input;
  const candidates: Candidate[] = [];

  if (input.problems.length > 0) {
    candidates.push({
      recommendation: {
        key: "data-loss:unreadable-records",
        tier: "data-loss",
        title: "Some Nightshift records could not be read",
        reason: `${input.problems.length} file(s) in .nightshift/ failed to decode and were skipped: ${input.problems
          .slice(0, 3)
          .map((p) => p.path)
          .join(", ")}.`,
        runIds: [],
        changeIds: [],
        effort: "small",
        nextExperiment: "Open the listed files and fix them, or restore them from Git.",
        wouldChange: "Every file in .nightshift/ decoding cleanly.",
        action: { kind: "review-change" },
      },
    });
  }
  for (const record of input.changes) {
    if (record.status !== "applied" || record.inverse) continue;
    candidates.push({
      recommendation: {
        key: `change:${record.change.id}:no-inverse`,
        tier: "data-loss",
        title: `"${record.change.title}" is applied but has no stored undo.`,
        reason: "Without the stored inverse this change cannot be restored.",
        runIds: [],
        changeIds: [record.change.id],
        effort: "medium",
        nextExperiment: "Compare the scene with its last known revision and record the undo.",
        wouldChange: "An inverse change stored with the record.",
        action: { kind: "review-change", changeId: record.change.id },
      },
    });
  }

  if (!scene || sceneRevision === null) {
    candidates.push({
      recommendation: {
        key: "setup:no-scene",
        tier: "polish",
        title: "Load the sample scene to start.",
        reason: "No scene is loaded, so there is nothing to check yet.",
        runIds: [],
        changeIds: [],
        effort: "small",
        nextExperiment: "Load the sample and run the checks once.",
        wouldChange: "A loaded scene.",
        action: { kind: "load-sample" },
      },
    });
  } else {
    const rulesById = new Map(input.rules.map((rule) => [rule.id, rule]));
    const pairs = new Map<string, NightshiftCheckRun[]>();
    for (const run of input.runs) {
      if (run.sceneId !== scene.id || !rulesById.has(run.ruleId)) continue;
      const key = `check:${run.ruleId}${run.subjectId === undefined ? "" : `:${run.subjectId}`}`;
      pairs.set(key, [...(pairs.get(key) ?? []), run]);
    }

    const applied = input.changes
      .filter((r) => r.status === "applied" && r.change.sceneId === scene.id)
      .sort((a, b) => (b.appliedAt ?? "").localeCompare(a.appliedAt ?? ""))[0];
    const staleRuns: NightshiftCheckRun[] = [];

    for (const [key, runs] of [...pairs].sort(([a], [b]) => a.localeCompare(b))) {
      const [newest, previous] = [...runs].sort(newestFirst);
      if (!newest) continue;
      const rule = rulesById.get(newest.ruleId)!;
      const state = effectiveState(newest, sceneRevision);
      const target = {
        ruleId: newest.ruleId,
        ...(newest.subjectId === undefined ? {} : { subjectId: newest.subjectId }),
      };
      const common = { key, runIds: [newest.id], changeIds: [] };

      const regressed = (state === "fail" || state === "unknown") && previous?.state === "pass";
      if (state === "fail" || regressed) {
        const tier =
          state === "fail" && input.focus !== "explore"
            ? "goal-blocker"
            : regressed
              ? "regression"
              : "polish";
        candidates.push({
          recommendation: {
            ...common,
            ...(tier === "regression" ? { runIds: [newest.id, previous!.id] } : {}),
            tier,
            title:
              tier === "regression"
                ? `${rule.title} passed before and is now ${state}.`
                : newest.summary,
            reason: `Measured ${newest.method}${newest.estimateKind ? ` (${newest.estimateKind})` : ""} at the current revision against the design goal: ${rule.designGoal.text}.`,
            effort: "medium",
            nextExperiment: "Compare two layout alternatives on the sample and rerun this check.",
            wouldChange: "A passing rerun at the current revision.",
            action: { kind: "plan-fix", ...target },
          },
          shortfall: state === "fail" ? shortfallOf(newest) : undefined,
        });
      } else if (state === "stale" && applied && rule.enabled) {
        staleRuns.push(newest);
      } else if (state === "unknown") {
        candidates.push({
          recommendation: {
            ...common,
            tier: "polish",
            title: newest.missing[0] ?? newest.summary,
            reason: newest.summary,
            effort: "small",
            nextExperiment: "Record this observation in Play mode and attach it to the check.",
            wouldChange: "A recorded observation at the current revision.",
            action: { kind: "record-observation", ...target },
          },
        });
      }
    }

    const measured = new Set(
      input.runs.filter((run) => run.sceneRevision === sceneRevision).map((run) => run.ruleId),
    );
    const unmeasured = input.rules.filter((rule) => rule.enabled && !measured.has(rule.id));
    if (applied && unmeasured.length > 0) {
      candidates.push({
        recommendation: {
          key: `change:${applied.change.id}:untested`,
          tier: "untested-change",
          title: `"${applied.change.title}" is applied but not re-measured.`,
          reason: `${unmeasured.length} check(s) have no run at the current scene revision.`,
          runIds: staleRuns.slice(0, 100).map((run) => run.id),
          changeIds: [applied.change.id],
          effort: "small",
          nextExperiment: "Run the checks at the current revision.",
          wouldChange: "A run of every check at the current revision.",
          action: { kind: "run-checks", changeId: applied.change.id },
        },
      });
    }
  }

  const hidden: NightshiftRecommendation[] = [];
  const visible: Candidate[] = [];
  for (const candidate of candidates) {
    const override = input.overrides[candidate.recommendation.key];
    // An unparseable `until` compares as NaN, so the snooze counts as expired.
    const snoozed =
      override?.state === "snoozed" &&
      (override.until === undefined || Date.parse(override.until) > Date.parse(input.now));
    if (override?.state === "dismissed" || snoozed) {
      hidden.push(candidate.recommendation);
    } else if (override?.state === "pinned") {
      visible.push({
        ...candidate,
        recommendation: { ...candidate.recommendation, override: "pinned" },
      });
    } else {
      visible.push(candidate);
    }
  }

  const rank = (c: Candidate) => [
    c.recommendation.override === "pinned" ? 0 : 1,
    TIERS.indexOf(c.recommendation.tier),
    c.shortfall === undefined ? 1 : 0,
    -(c.shortfall ?? 0),
  ];
  const recommendations = visible
    .sort((a, b) => {
      const [ra, rb] = [rank(a), rank(b)];
      for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i]! - rb[i]!;
      return a.recommendation.key.localeCompare(b.recommendation.key);
    })
    .map((c) => c.recommendation);
  hidden.sort((a, b) => a.key.localeCompare(b.key));
  return { recommendations, hidden, hiddenCount: hidden.length };
}
