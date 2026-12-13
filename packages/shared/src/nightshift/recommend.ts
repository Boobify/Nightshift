import {
  canonicalJsonDigest,
  type NightshiftChangeRecord,
  type NightshiftCheckRule,
  type NightshiftDemoState,
  type NightshiftCheckRun,
  type NightshiftFocus,
  type NightshiftInvalidation,
  type NightshiftOverrides,
  type NightshiftPlaytestSummary,
  type NightshiftProblem,
  type NightshiftRecommendation,
  type NightshiftRecommendationTier,
  type NightshiftScene,
} from "@t3tools/contracts";

import {
  AGENT_CAPTURED,
  AGENT_REPORTED,
  designGoalLabel,
  effectiveState,
  environmentKey,
  isAgentReported,
  isOnAgentScene,
  runsByCheck,
  staleCause,
  TARGET_MISSING,
} from "./checks.ts";
import { CHECK_KINDS } from "./checks/kinds.ts";
import { launchRecommendations } from "./checks/launchReadiness.ts";
import { WALLS_CHANGED } from "./checks/pathfinding.ts";
import { signalRecommendations } from "./playtestSignals.ts";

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

// A rule with more failing results than this is one recommendation, not one per result.
const GROUP_ABOVE = 3;
const GROUP_RUN_IDS = 20;

/** How the newest run was obtained, in words, then the goal it is held against. */
function evidenceReason(
  run: NightshiftCheckRun,
  rule: NightshiftCheckRule,
  scene: NightshiftScene,
) {
  const obtained = [run.method, run.estimateKind].filter(Boolean).join(", ");
  const how = isAgentReported(run)
    ? `${AGENT_REPORTED} (${obtained}) at the current revision.`
    : isOnAgentScene(run)
      ? `${AGENT_CAPTURED} (${obtained}) at the current revision.`
      : run.method === "manual"
        ? "Recorded manually at the current revision."
        : run.method === "measured"
          ? "Measured at the current revision."
          : run.estimateKind === "straight-line-lower-bound"
            ? "Straight-line lower bound at the current revision."
            : run.estimateKind === "navigable-estimate"
              ? "Simulated from the walkable graph at the current revision."
              : "Simulated at the current revision.";
  return `${how} ${designGoalLabel(rule, scene)}: ${rule.designGoal.text}`.slice(0, 4000);
}

function emptySceneReason(scene: NightshiftScene) {
  const { dataModel, instancesSeen } = scene.place ?? {};
  if (dataModel === undefined) return `The scene "${scene.venue}" has no objects.`;
  const seen =
    instancesSeen === undefined
      ? "an unknown number of instances"
      : `${instancesSeen} instance${instancesSeen === 1 ? "" : "s"}`;
  return `The capture read the ${dataModel} data model and saw ${seen}, but none matched a gameplay role.`;
}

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
  readonly invalidations?: ReadonlyArray<NightshiftInvalidation>;
  readonly demo?: NightshiftDemoState["checklist"];
  /** Newest first; their marker signals add at most three polish recommendations. */
  readonly playtests?: ReadonlyArray<Pick<NightshiftPlaytestSummary, "id" | "name" | "signals">>;
}) {
  const { scene, sceneRevision } = input;
  const staleness = { rules: input.rules, invalidations: input.invalidations ?? [] };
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

  const missingDemo = input.demo?.find((entry) => entry.status === "missing");
  if (input.focus === "demo-tonight" && missingDemo) {
    const { item } = missingDemo;
    candidates.push({
      recommendation: {
        key: `demo:missing:${item.id}`,
        tier: "goal-blocker",
        title: `${item.label} has no evidence yet. ${item.nextCapture.replace(/\.+$/, "")}.`,
        reason: "The demo checklist links no check run, playtest or media item to this item.",
        runIds: [],
        changeIds: [],
        effort: "small",
        nextExperiment: item.nextCapture,
        wouldChange: item.gameplay
          ? "A linked capture labelled actual gameplay, a passing check or a passed playtest."
          : "A linked record for this item.",
        action: { kind: "open-demo" },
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
    if (scene.objects.length === 0) {
      candidates.push({
        recommendation: {
          key: "setup:empty-scene",
          tier: "goal-blocker",
          title: "The capture found no gameplay objects.",
          reason: emptySceneReason(scene),
          runIds: [],
          changeIds: [],
          effort: "small",
          nextExperiment:
            "Edit .nightshift/mapping.json to match your object names, or tag instances with a NightshiftRole attribute, then capture again.",
          wouldChange: "A capture that finds the spawn, jewels and vents.",
          action: { kind: "open-studio" },
        },
      });
    }
    const proposed = input.changes.filter(
      (r) => r.status === "proposed" && r.change.sceneId === scene.id,
    );
    const byObject = new Map<string, NightshiftChangeRecord[]>();
    for (const record of proposed) {
      for (const objectId of new Set(record.change.ops.map((op) => op.objectId))) {
        byObject.set(objectId, [...(byObject.get(objectId) ?? []), record]);
      }
    }
    for (const [objectId, records] of byObject) {
      if (records.length < 2) continue;
      const name = scene.objects.find((o) => o.id === objectId)?.name ?? objectId;
      candidates.push({
        recommendation: {
          key: `conflict:${objectId}`.slice(0, 512),
          tier: "goal-blocker",
          title: `Two proposals change ${name}. Compare them before applying either.`,
          reason: `${records.length} proposed changes move ${name}: ${records
            .slice(0, 5)
            .map((r) => `"${r.change.title}"`)
            .join(", ")}.`,
          runIds: [],
          changeIds: records.slice(0, 100).map((r) => r.change.id),
          effort: "small",
          nextExperiment: "Compare their consequences in the Changes tab and keep one.",
          wouldChange: "At most one proposal per object.",
          action: { kind: "review-change", changeId: records[0]!.change.id },
        },
      });
    }
    const stalePlans = proposed.filter((r) => r.change.baseRevision !== sceneRevision);
    if (stalePlans.length > 0) {
      candidates.push({
        recommendation: {
          // Keyed by the plans, so dismissing these does not hide plans that go stale later.
          key: `stale-plans:${canonicalJsonDigest(stalePlans.map((r) => r.change.id).sort())}`,
          tier: "untested-change",
          title: "Plans written against an older scene need a refresh",
          reason: `Written before the scene changed: ${stalePlans
            .slice(0, 5)
            .map((r) => `"${r.change.title}"`)
            .join(", ")}${stalePlans.length > 5 ? ` and ${stalePlans.length - 5} more` : ""}.`,
          runIds: [],
          changeIds: stalePlans.slice(0, 100).map((r) => r.change.id),
          effort: "small",
          nextExperiment: "Re-plan each one against the current scene, or dismiss it.",
          wouldChange: "Every proposal based on the current revision.",
          action: { kind: "review-change", changeId: stalePlans[0]!.change.id },
        },
      });
    }

    const rulesById = new Map(input.rules.map((rule) => [rule.id, rule]));
    // One entry per check (rule, subject, variant and environment), keyed as the user sees it; a
    // second environment of the same result gets its own key, in a stable order.
    const pairs = new Map<string, NightshiftCheckRun[]>();
    const checks = [...runsByCheck(input.runs, scene.id, sceneRevision, staleness).values()].sort(
      (a, b) => environmentKey(a[0]!).localeCompare(environmentKey(b[0]!)),
    );
    for (const runs of checks) {
      const run = runs[0]!;
      if (!rulesById.has(run.ruleId)) continue;
      const base = `check:${run.ruleId}${run.subjectId === undefined ? "" : `:${run.subjectId}`}${run.variant === undefined ? "" : `:${run.variant}`}`;
      pairs.set((pairs.has(base) ? `${base}@${run.environment}` : base).slice(0, 512), runs);
    }

    const applied = input.changes
      .filter((r) => r.status === "applied" && r.change.sceneId === scene.id)
      .sort((a, b) => (b.appliedAt ?? "").localeCompare(a.appliedAt ?? ""))[0];
    const staleRuns: NightshiftCheckRun[] = [];
    const staleByRule = new Map<string, NightshiftRecommendation & { runIds: string[] }>();
    // Plain failures by rule, held back until it is known whether the rule has too many.
    const failing = new Map<string, Array<Candidate & { readonly run: NightshiftCheckRun }>>();
    const launch: Parameters<typeof launchRecommendations>[0][number][] = [];

    for (const [key, runs] of [...pairs].sort(([a], [b]) => a.localeCompare(b))) {
      const [newest, previous] = runs;
      if (!newest) continue;
      const rule = rulesById.get(newest.ruleId)!;
      const state = effectiveState(newest, sceneRevision, staleness);
      // Launch items are grouped by theme below, in the lowest tier.
      if (rule.kind === "launch-readiness") {
        if (rule.enabled) launch.push({ rule, run: newest, state });
        continue;
      }
      const target = {
        ruleId: newest.ruleId,
        ...(newest.subjectId === undefined ? {} : { subjectId: newest.subjectId }),
      };
      const common = { key, runIds: [newest.id], changeIds: [] };

      // A pass on another layout, or from before scripts or tunables changed, is not one to lose.
      const regressed =
        (state === "fail" || state === "unknown") &&
        previous !== undefined &&
        effectiveState(previous, sceneRevision, staleness) === "pass";
      // A failed assertion from a playtest opens that session, where the failure was seen.
      const playtestId = newest.evidence?.find((item) => item.kind === "playtest")?.ref;
      if (state === "fail" && playtestId !== undefined) {
        const tier = regressed ? "regression" : "goal-blocker";
        candidates.push({
          recommendation: {
            ...common,
            ...(regressed ? { runIds: [newest.id, previous!.id] } : {}),
            tier,
            title: regressed
              ? `${rule.title} passed before and failed in a playtest.`
              : newest.summary,
            reason: evidenceReason(newest, rule, scene),
            effort: "medium",
            nextExperiment: "Open the playtest, read the log around the failure and reproduce it.",
            wouldChange: "A passing playtest of the same scenario at the current revision.",
            action: {
              kind: "open-playtest",
              ruleId: newest.ruleId,
              playtestId: playtestId.slice(0, 128),
            },
          },
        });
      } else if (state === "fail" || regressed) {
        const tier =
          state === "fail" && input.focus !== "explore"
            ? "goal-blocker"
            : regressed
              ? "regression"
              : "polish";
        const push = (candidate: Candidate) =>
          tier === "regression"
            ? candidates.push(candidate)
            : failing.set(newest.ruleId, [
                ...(failing.get(newest.ruleId) ?? []),
                { ...candidate, run: newest },
              ]);
        push({
          recommendation: {
            ...common,
            ...(tier === "regression" ? { runIds: [newest.id, previous!.id] } : {}),
            tier,
            title:
              tier === "regression"
                ? `${rule.title} passed before and is now ${state}.`
                : newest.summary,
            reason: evidenceReason(newest, rule, scene),
            effort: "medium",
            nextExperiment: "Compare two layout alternatives on the sample and rerun this check.",
            wouldChange: "A passing rerun at the current revision.",
            action: { kind: "plan-fix", ...target },
          },
          shortfall: state === "fail" ? shortfallOf(newest) : undefined,
        });
      } else if (
        state === "stale" &&
        rule.enabled &&
        (!applied || staleCause(newest, sceneRevision, staleness) !== "geometry")
      ) {
        // The check has no current result (the one representing it is stale) and no applied
        // change asks for a rerun: scripts or tunables changed, or the layout did without one.
        const cause = staleCause(newest, sceneRevision, staleness)!;
        const existing = staleByRule.get(newest.ruleId);
        if (existing) {
          existing.runIds.push(newest.id);
          continue;
        }
        const computed = CHECK_KINDS[rule.kind].compute !== undefined;
        staleByRule.set(newest.ruleId, {
          key: `check:${newest.ruleId}:stale`.slice(0, 512),
          tier: "untested-change",
          title: `Rerun or re-record ${rule.title}: ${cause} changed since it was measured`,
          reason:
            cause === "geometry"
              ? `The newest result was measured at scene revision ${newest.sceneRevision.slice(0, 8)}; the geometry is at revision ${sceneRevision.slice(0, 8)} now. It no longer says how this layout plays.`
              : cause === "walls"
                ? `The newest result was measured at ${newest.finishedAt}; ${WALLS_CHANGED}. Run the checks again.`
                : `The newest result was measured at ${newest.finishedAt}, before ${cause} changed. It no longer says how the build behaves.`,
          runIds: [newest.id],
          changeIds: [],
          effort: "small",
          nextExperiment: computed
            ? "Run the checks again."
            : "Record this observation again in Play mode.",
          wouldChange: "A result measured after the change.",
          action: computed ? { kind: "run-checks" } : { kind: "record-observation", ...target },
        });
      } else if (state === "stale" && applied && rule.enabled) {
        staleRuns.push(newest);
      } else if (state === "unknown" && newest.missing.includes(TARGET_MISSING)) {
        candidates.push({
          recommendation: {
            ...common,
            tier: "polish",
            title: `${rule.title} has no target yet.`,
            reason: newest.summary,
            effort: "small",
            nextExperiment:
              "Set the target in the Checks tab, or import your design brief and install the After Hours suite, then rerun the checks.",
            wouldChange: "A target to hold the measured time against.",
            action: { kind: "set-target", ...target },
          },
        });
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

    candidates.push(...launchRecommendations(launch).map((recommendation) => ({ recommendation })));
    for (const recommendation of staleByRule.values()) {
      candidates.push({
        recommendation: { ...recommendation, runIds: recommendation.runIds.slice(0, 100) },
      });
    }

    for (const [ruleId, group] of failing) {
      if (group.length <= GROUP_ABOVE) {
        candidates.push(...group.map(({ run: _run, ...candidate }) => candidate));
        continue;
      }
      const rule = rulesById.get(ruleId)!;
      const results = [...pairs.values()].filter((runs) => runs[0]!.ruleId === ruleId).length;
      const ranked = [...group].sort(
        (a, b) => (b.shortfall ?? -Infinity) - (a.shortfall ?? -Infinity),
      );
      const worst = ranked[0]!;
      const named =
        worst.run.variant ??
        scene.objects.find((o) => o.id === worst.run.subjectId)?.name ??
        worst.run.subjectId ??
        worst.run.id;
      const value =
        worst.run.value === undefined
          ? ""
          : ` at ${worst.run.value.toFixed(1)}${worst.run.units ? ` ${worst.run.units}` : ""}`;
      const more = group.length - GROUP_RUN_IDS;
      candidates.push({
        recommendation: {
          key: `check:${ruleId}:group`.slice(0, 512),
          tier: worst.recommendation.tier,
          title: `${group.length} of ${results} ${rule.title} results miss the target. Worst: ${named}${value}.`,
          reason:
            `${evidenceReason(worst.run, rule, scene)}${more > 0 ? ` The evidence lists ${GROUP_RUN_IDS} of the ${group.length} failing runs; ${more} more are in the Checks tab.` : ""}`.slice(
              0,
              4000,
            ),
          runIds: ranked.slice(0, GROUP_RUN_IDS).map((c) => c.run.id),
          changeIds: [],
          effort: "medium",
          nextExperiment: "Open the Checks tab at this rule and compare the failing results.",
          wouldChange: "Every result of this rule meeting its target at the current revision.",
          action: { kind: "open-checks", ruleId },
        },
        shortfall: worst.shortfall,
      });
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
          reason:
            unmeasured.length === 1
              ? "1 check has no run at the current scene revision."
              : `${unmeasured.length} checks have no run at the current scene revision.`,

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

  candidates.push(
    ...signalRecommendations(input.playtests ?? []).map((recommendation) => ({ recommendation })),
  );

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

/** The honest status line for Today in the demo focus; Nightshift holds no audience metrics. */
export function demoStatusLine(checklist: NightshiftDemoState["checklist"]) {
  const ready = checklist.filter((entry) => entry.status === "ready").length;
  return `Footage ready: ${ready}/${checklist.length} items. Retention is unknown.`;
}
