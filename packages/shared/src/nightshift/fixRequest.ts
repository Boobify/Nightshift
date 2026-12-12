import type {
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftCheckTarget,
  NightshiftProjectConfig,
  NightshiftScene,
  NightshiftSceneObject,
} from "@t3tools/contracts";

import { fastestRoute } from "./route.ts";

// Imported names and ids go in as JSON strings, so they read as data and cannot start a line.
export const quote = (value: string) => JSON.stringify(value);

export const point = ([x, z]: readonly [number, number]) => `(${x}, ${z})`;

export const targetText = (target: NightshiftCheckTarget, units: string) =>
  `${target.op === ">=" ? "at least" : "at most"} ${target.value} ${units}`.trimEnd();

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
}) {
  const { scene, run, rule, route } = input;
  const units = run.units ?? "";
  const how = [run.method, run.estimateKind].filter(Boolean).join(", ");
  const measured =
    run.value === undefined
      ? `Not measured (${run.state}, ${how})`
      : `${`${run.value.toFixed(1)} ${units}`.trimEnd()} (${how})`;
  const target = run.target ? ` against a target of ${targetText(run.target, units)}` : "";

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
          `- Fastest route: ${route.path.map(quote).join(" -> ")}, ${route.distance.toFixed(1)} studs at ${scene.speed} studs/s`,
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
    `Goal: ${quote(rule.designGoal.text)}. Measured: ${measured}${target}.`,
    "",
    "Current evidence",
    `- Run: ${run.id}`,
    `- Environment: ${quote(run.environment)}`,
    `- Measured at: ${run.finishedAt}`,
    `- Scene: ${quote(scene.id)} at revision ${input.sceneRevision}`,
    `- Project: ${quote(input.project.name)}, request written ${input.generatedAt}`,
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
