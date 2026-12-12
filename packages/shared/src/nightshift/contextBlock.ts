import type {
  NightshiftChangeRecord,
  NightshiftCheckRun,
  NightshiftCheckState,
  NightshiftSceneObject,
} from "@t3tools/contracts";

import {
  inlineData,
  point,
  quote,
  shortRevision,
  staleRunLine,
  targetText,
  unitsOf,
} from "./fixRequest.ts";
import { obtainedText } from "./checks.ts";

export type NightshiftContextItem =
  | { readonly kind: "object"; readonly object: NightshiftSceneObject }
  /** `state` is the run's state now, so a run from an older revision reads as stale. */
  | { readonly kind: "run"; readonly run: NightshiftCheckRun; readonly state: NightshiftCheckState }
  | { readonly kind: "change"; readonly record: NightshiftChangeRecord };

export interface NightshiftContextMeta {
  readonly projectName: string;
  /** The bound Studio place, or null when none is bound. */
  readonly place: string | null;
  readonly sceneId: string;
  readonly sceneRevision: string;
  readonly timestamp: string;
  readonly sample: boolean;
}

function itemLines(item: NightshiftContextItem, currentRevision: string) {
  switch (item.kind) {
    case "object": {
      const { object } = item;
      return [
        `Object ${quote(object.name)}`,
        `  id: ${quote(object.id)}`,
        `  role: ${object.role}`,
        `  position: ${point(object.position)} studs`,
        `  Studio path: ${object.instancePath === undefined ? "not linked" : quote(object.instancePath)}`,
      ];
    }
    case "run": {
      const { run } = item;
      const units = unitsOf(run);
      const value =
        run.value === undefined
          ? "not measured"
          : `${`${run.value.toFixed(1)} ${units}`.trimEnd()}${run.target ? ` against a target of ${targetText(run.target, units)}` : ""}`;
      return [
        `Check run ${quote(run.id)}`,
        `  summary: ${quote(run.summary)}`,
        `  state: ${item.state}`,
        `  value: ${value}`,
        `  method: ${obtainedText(run)}`,
        `  environment: ${quote(run.environment)}`,
        `  measured at scene revision ${shortRevision(run.sceneRevision)}`,
        ...(run.sceneRevision === currentRevision ? [] : [`  ${staleRunLine(currentRevision)}`]),
        ...(run.missing.length > 0
          ? [`  missing: ${run.missing.map((line) => quote(line)).join(", ")}`]
          : []),
      ];
    }
    case "change": {
      const { change, status } = item.record;
      return [
        `Change ${quote(change.title)}`,
        `  id: ${quote(change.id)}`,
        `  status: ${status}`,
        "  ops:",
        ...change.ops.map(
          (op) => `    ${op.type} ${quote(op.objectId)} from ${point(op.from)} to ${point(op.to)}`,
        ),
      ];
    }
  }
}

/** The fenced block that enters the thread, exactly as previewed. */
export function composeContextBlock(
  items: ReadonlyArray<NightshiftContextItem>,
  meta: NightshiftContextMeta,
) {
  const body = [
    `Nightshift context${meta.sample ? " (SAMPLE DATA: synthetic fixture, not a live build)" : ""}`,
    `Project: ${quote(meta.projectName)}`,
    `Place: ${meta.place === null ? "No Studio place bound" : quote(meta.place)}`,
    `Scene: ${quote(meta.sceneId)} at revision ${inlineData(meta.sceneRevision, 64)}`,
    `Time: ${inlineData(meta.timestamp, 64)}`,
    ...items.flatMap((item) => ["", ...itemLines(item, meta.sceneRevision)]),
  ].join("\n");
  // A fence longer than any backtick run inside, so quoted names cannot close it.
  const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}text\n${body}\n${fence}`;
}
