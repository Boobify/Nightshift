import type {
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftProjectConfig,
  NightshiftScene,
  NightshiftSceneObject,
  NightshiftStaleCause,
} from "@t3tools/contracts";

import { targetText } from "./checks/common.ts";
import { WALLS_CHANGED } from "./checks/pathfinding.ts";
import { designGoalLabel, obtainedText, staleCause, type NightshiftStaleness } from "./checks.ts";
import { fastestRoute } from "./route.ts";

/**
 * A stored or imported value made safe to put inside one line of text: control characters and
 * line breaks become spaces and it is capped, so it can never start a line of its own.
 */
export const inlineData = (value: string, max = 200) => {
  const flat = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** Stored names, ids and texts go in as JSON strings of their inline form, so they read as data. */
export const quote = (value: string, max?: number) => JSON.stringify(inlineData(value, max));

/** The first 8 characters of a revision, as shown everywhere else. */
export const shortRevision = (revision: string) => inlineData(revision, 64).slice(0, 8);

/** The line that marks a stale run, naming what changed since it was measured. */
export const staleRunLine = (cause: NightshiftStaleCause | null, currentRevision: string) =>
  cause === "geometry"
    ? `STALE: measured before the geometry changed (current revision ${shortRevision(currentRevision)}). Rerun the check before relying on this.`
    : cause === "walls"
      ? `STALE: ${WALLS_CHANGED}. Rerun the checks before relying on this.`
      : `STALE: ${cause ?? "something it depends on"} changed since it was measured. Rerun or re-record the check before relying on this.`;

export const point = ([x, z]: readonly [number, number]) => `(${x}, ${z})`;

export { targetText };

/** A run's units as plain inline text; units are free text in the record. */
export const unitsOf = (run: Pick<NightshiftCheckRun, "units">) => inlineData(run.units ?? "", 16);

const objectLine = (label: string, object: NightshiftSceneObject) =>
  `- ${label} ${quote(object.name)} (id ${quote(object.id)}) at ${point(object.position)}`;

/** The plan-only request a finding turns into: plain text the user edits before sending. */
export function composeFixRequest(input: {
  readonly project: Pick<NightshiftProjectConfig, "name">;
  readonly scene: NightshiftScene;
  readonly sceneRevision: string;
  readonly run: NightshiftCheckRun;
  readonly rule: NightshiftCheckRule;
  readonly route: ReturnType<typeof fastestRoute>;
  readonly generatedAt: string;
  /** The rules and invalidations; without them only the geometry revision can make it stale. */
  readonly staleness?: NightshiftStaleness;
}) {
  const { scene, run, rule, route } = input;
  const units = unitsOf(run);
  const how = obtainedText(run);
  const measured =
    run.value === undefined
      ? `Not measured (${run.state}, ${how})`
      : `${`${run.value.toFixed(1)} ${units}`.trimEnd()} (${how})`;
  const target = run.target ? ` against a target of ${targetText(run.target, units)}` : "";
  const cause = staleCause(run, input.sceneRevision, input.staleness);

  const byId = new Map(scene.objects.map((o) => [o.id, o]));
  const spawn = scene.objects.find((o) => o.role === "spawn");
  const jewel = run.subjectId === undefined ? undefined : byId.get(run.subjectId);
  const onRoute = new Set(route?.path ?? []);
  const vents = scene.objects.filter(
    (o) =>
      o.role === "vent" &&
      !onRoute.has(o.id) &&
      spawn !== undefined &&
      jewel !== undefined &&
      fastestRoute(scene, spawn.id, o.id) !== null &&
      fastestRoute(scene, o.id, jewel.id) !== null,
  );

  const geometry = [
    ...(spawn ? [objectLine("Spawn", spawn)] : ["- No spawn point in the scene"]),
    ...(route
      ? [
          `- Fastest route: ${route.path.map((id) => quote(id)).join(" -> ")}, ${route.distance.toFixed(1)} studs at ${scene.speed} studs/s`,
          ...route.path.slice(1, -1).flatMap((id) => {
            const object = byId.get(id);
            return object ? [objectLine(`On the route: ${object.role}`, object)] : [];
          }),
        ]
      : ["- No walkable route from the spawn to the jewel"]),
    ...(jewel ? [objectLine("Jewel", jewel)] : []),
    ...vents.map((vent) => objectLine("Vent on an alternative route:", vent)),
  ];

  return [
    `${designGoalLabel(rule, scene) === "Design goal" ? "Goal" : `Goal (${designGoalLabel(rule, scene)})`}: ${quote(rule.designGoal.text)}. Measured: ${measured}${target}.`,
    "",
    "Current evidence",
    `- Run: ${quote(run.id)} (rule ${quote(run.ruleId)})`,
    `- Environment: ${quote(run.environment)}`,
    `- Measured at: ${inlineData(run.finishedAt, 64)}`,
    `- Measured at scene revision ${shortRevision(run.sceneRevision)}`,
    ...(cause === null ? [] : [`- ${staleRunLine(cause, input.sceneRevision)}`]),
    `- Scene: ${quote(scene.id)} (${quote(scene.venue)}), current revision ${shortRevision(input.sceneRevision)}`,
    `- Project: ${quote(input.project.name)}, request written ${inlineData(input.generatedAt, 64)}`,
    ...(scene.sample || run.sample ? ["- SAMPLE: synthetic fixture data, not a live build."] : []),
    "",
    "Relevant geometry (positions in studs, X then Z)",
    ...geometry,
    "",
    "Request",
    "Propose two layout alternatives. For each alternative, give:",
    "- the consequences for the thief and for the guard",
    "- the affected objects by stable id",
    "- a rollback plan",
    "- the tests to rerun",
    "",
    "Constraints",
    "- Do not add an artificial wait or delay to reach the target: it pads the timer without adding a decision, both roles feel it as dead time, and the design goal is to earn time through interesting choices.",
    "- Do not change anything yet. Reply with a plan only.",
  ].join("\n");
}
