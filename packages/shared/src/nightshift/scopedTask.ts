import type { NightshiftProjectState, NightshiftRecommendation } from "@t3tools/contracts";

import { designGoalLabel, effectiveState, obtainedText, snapshotRuns } from "./checks.ts";
import { ruleTarget } from "./checks/common.ts";
import { ruleUnits } from "./checks/kinds.ts";
import { inlineData, quote, shortRevision, targetText, unitsOf } from "./fixRequest.ts";

type EnabledState = Extract<NightshiftProjectState, { enabled: true }>;

export type ScopedTaskMode = "plan-only" | "review-before-apply" | "bounded";

const SCOPED_TASK_MODE_TEXT: Record<ScopedTaskMode, string> = {
  "plan-only": "Reply with a plan. Change nothing.",
  "review-before-apply": "Prepare the change and stop for my review before applying.",
  bounded:
    "You may apply changes within the allowed scope and the app's permission settings. Stop at the first stop condition.",
};

export interface ScopedTaskScope {
  readonly files: ReadonlyArray<string>;
  /** Scene object ids. */
  readonly objects: ReadonlyArray<string>;
}

/** The objects a recommendation's evidence names: its subject, the cited routes and the changed objects. */
export function scopedTaskDefaults(
  recommendation: NightshiftRecommendation,
  state: EnabledState,
): ScopedTaskScope {
  const objects = new Set<string>();
  if (recommendation.action.subjectId) objects.add(recommendation.action.subjectId);
  for (const run of snapshotRuns(state)) {
    if (!recommendation.runIds.includes(run.id)) continue;
    if (run.subjectId) objects.add(run.subjectId);
    for (const id of run.route ?? []) objects.add(id);
  }
  for (const record of state.changes) {
    if (!recommendation.changeIds.includes(record.change.id)) continue;
    for (const op of record.change.ops) objects.add(op.objectId);
  }
  return {
    files: recommendation.key === "setup:empty-scene" ? [".nightshift/mapping.json"] : [],
    objects: [...objects],
  };
}

/**
 * A recommendation as a bounded request for an agent, in plain text the user edits before sending.
 * The mode only changes what is asked; it never changes the app's permission settings.
 */
export function composeScopedTask(input: {
  readonly recommendation: NightshiftRecommendation;
  readonly state: EnabledState;
  readonly mode: ScopedTaskMode;
  readonly allowed: ScopedTaskScope;
  readonly constraints: ReadonlyArray<string>;
}) {
  const { recommendation, state, allowed } = input;
  const revision = state.sceneRevision;
  const rule = state.rules.find((r) => r.id === recommendation.action.ruleId);
  const runs = snapshotRuns(state);
  const cited = runs.filter((run) => recommendation.runIds.includes(run.id));
  const objectsById = new Map((state.scene?.objects ?? []).map((o) => [o.id, o]));

  const evidence = [
    ...(state.scene && revision !== null
      ? [
          `- Scene: ${quote(state.scene.id)} (${quote(state.scene.venue)}), current revision ${shortRevision(revision)}${state.scene.sample ? ", SAMPLE: synthetic fixture data, not a live build" : ""}`,
        ]
      : ["- No scene is loaded."]),
    ...cited.map((run) => {
      const units = unitsOf(run);
      const value =
        run.value === undefined ? "no value" : `${run.value.toFixed(1)} ${units}`.trimEnd();
      const target = run.target ? ` against ${targetText(run.target, units)}` : "";
      const how = obtainedText(run);
      const runState = revision === null ? run.state : effectiveState(run, revision, state);
      return `- Run ${quote(run.id)} (rule ${quote(run.ruleId)}): ${runState}, ${value}${target}; ${how}; scene revision ${shortRevision(run.sceneRevision)}${run.sample ? "; SAMPLE" : ""}`;
    }),
    ...(cited.length === 0 ? ["- No check run is cited for this."] : []),
  ];

  const objectLines = allowed.objects.map((id) => {
    const object = objectsById.get(id);
    return object
      ? `- Object ${quote(object.name)} (id ${quote(id)}${object.instancePath ? `, Studio path ${quote(object.instancePath)}` : ""})`
      : `- Object id ${quote(id)}`;
  });
  const fileLines = allowed.files.map((file) => `- File ${quote(file, 400)}`);

  const missing = runs
    .filter((run) => revision !== null && run.sceneRevision === revision && run.state === "unknown")
    .flatMap((run) => run.missing)
    .slice(0, 20);
  const goalTarget = rule ? ruleTarget(rule) : undefined;
  const acceptance = [
    ...(rule
      ? [
          `- ${quote(rule.title)} passes at the new scene revision${goalTarget && rule ? `: ${targetText(goalTarget, ruleUnits(rule) ?? "")}` : ""} (${designGoalLabel(rule, state.scene) === "Design goal" ? "design goal" : `${designGoalLabel(rule, state.scene)}:`} ${quote(rule.designGoal.text, 400)})`,
        ]
      : [`- ${quote(recommendation.wouldChange, 400)}`]),
    ...missing.map((line) => `- Still missing: ${quote(line, 400)}`),
  ];

  return [
    "Goal",
    `- ${quote(recommendation.title, 400)}`,
    `- Why: ${quote(recommendation.reason, 400)}`,
    "",
    "Current evidence",
    ...evidence,
    "",
    "Allowed files and objects",
    ...(fileLines.length === 0 ? ["- No files. Ask before editing any file."] : fileLines),
    ...(objectLines.length === 0 ? ["- No scene objects."] : objectLines),
    "- Nothing outside this list.",
    "",
    "Constraints",
    "- Do not publish the place or the game.",
    "- Do not change live configuration or data (data stores, settings, configs).",
    "- Do not make purchases or upload assets.",
    "- Respect the app's permission prompts.",
    "- Hold the Studio lease (nightshift_submit, kind lease, acquire) before changing a place, and release it after.",
    "- Report results with nightshift_submit.",
    ...input.constraints.flatMap((line) => {
      const text = inlineData(line, 400);
      return text ? [`- ${text}`] : [];
    }),
    "",
    "Acceptance checks",
    ...acceptance,
    "",
    "Stop conditions",
    "- An acceptance check still fails after two attempts.",
    "- Any permission is denied.",
    "- nightshift_submit refuses a result as stale.",
    "- Another thread holds the Studio lease.",
    "",
    "Request",
    SCOPED_TASK_MODE_TEXT[input.mode],
  ].join("\n");
}
