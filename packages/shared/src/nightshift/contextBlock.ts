import type {
  NightshiftChangeRecord,
  NightshiftCheckRun,
  NightshiftCheckState,
  NightshiftDependency,
  NightshiftMediaItem,
  NightshiftMemoryEntry,
  NightshiftPlaytestEvent,
  NightshiftSceneObject,
  NightshiftViewLabel,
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

/** `reference` is the selection's `ns:` reference; `selectedAt`, the scene revision it was picked at. */
interface Quoted {
  readonly reference?: string;
}
interface SceneBound extends Quoted {
  readonly selectedAt?: string;
}

export type NightshiftContextItem =
  | ({ readonly kind: "object"; readonly object: NightshiftSceneObject } & SceneBound)
  /** `state` is the run's state now, so a run from an older revision reads as stale. */
  | ({
      readonly kind: "run";
      readonly run: NightshiftCheckRun;
      readonly state: NightshiftCheckState;
      /** What made it stale, when it is; see `staleCause`. */
      readonly staleCause?: NightshiftDependency | null;
    } & Quoted)
  | ({ readonly kind: "change"; readonly record: NightshiftChangeRecord } & SceneBound)
  /** The fastest route from the spawn to a jewel, recomputed from the current geometry. */
  | ({
      readonly kind: "route";
      readonly jewel: NightshiftSceneObject;
      readonly route: {
        readonly path: ReadonlyArray<string>;
        readonly distance: number;
        readonly seconds: number;
      } | null;
      readonly speed: number;
    } & SceneBound)
  /** A playtest log event; `console` marks a console error line rather than a timeline moment. */
  | ({
      readonly kind: "event";
      readonly playtest: { readonly id: string; readonly name: string };
      readonly index: number;
      readonly console: boolean;
      readonly event?: NightshiftPlaytestEvent;
    } & Quoted)
  | ({ readonly kind: "media"; readonly media: NightshiftMediaItem } & Quoted)
  /** `rect` is x, y, width, height as fractions of the image. */
  | ({
      readonly kind: "region";
      readonly media: NightshiftMediaItem;
      readonly rect: readonly [number, number, number, number];
    } & Quoted)
  | ({ readonly kind: "memory"; readonly entry: NightshiftMemoryEntry } & Quoted);

export interface NightshiftContextMeta {
  readonly projectName: string;
  /** The bound Studio place, or null when none is bound. */
  readonly place: string | null;
  /** Null when no scene is loaded, as for a memory entry or media in an empty project. */
  readonly sceneId: string | null;
  readonly sceneRevision: string | null;
  readonly timestamp: string;
  readonly sample: boolean;
  /** The active scene's newest Studio pictures, when there are any. */
  readonly views?: {
    readonly files: ReadonlyArray<string>;
    readonly sceneRevision: string;
    readonly labels: ReadonlyArray<NightshiftViewLabel>;
  } | null;
}

const MAX_LEGEND = 40;

const viewLines = (views: NonNullable<NightshiftContextMeta["views"]>, current: string | null) => [
  `Pictures: ${views.files.length} from Studio at scene revision ${shortRevision(views.sceneRevision)}${current !== null && current !== views.sceneRevision ? " (STALE: the scene changed since)" : ""}; label positions are computed from the cameras, not read from Studio`,
  ...views.files.map((file) => `  file: ${quote(file, 1000)}`),
  ...views.labels
    .slice(0, MAX_LEGEND)
    .map(
      (label) =>
        `  #${label.number} ${quote(label.name)} ${label.role} at ${label.position.map((v) => v.toFixed(1)).join(", ")} (x, y, z studs)`,
    ),
  ...(views.labels.length > MAX_LEGEND
    ? [`  ${views.labels.length - MAX_LEGEND} more labels not listed`]
    : []),
];

const selectedLine = (item: SceneBound, currentRevision: string | null) =>
  item.selectedAt === undefined || currentRevision === null || item.selectedAt === currentRevision
    ? []
    : [
        `  STALE: selected at scene revision ${shortRevision(item.selectedAt)}; the scene changed since (current revision ${shortRevision(currentRevision)}). Check it again before relying on this.`,
      ];

const mediaLines = (media: NightshiftMediaItem) => [
  `  id: ${quote(media.id)}`,
  `  truth: ${media.truth}`,
  `  kind: ${media.kind}`,
  `  captured: ${media.capturedAt === undefined ? "unknown" : inlineData(media.capturedAt, 64)}`,
  `  file: ${quote(`.nightshift/media/${media.file}`)}`,
];

const fraction = (value: number) => value.toFixed(3);

function itemLines(
  item: NightshiftContextItem,
  currentRevision: string | null,
  labels: ReadonlyArray<NightshiftViewLabel>,
) {
  switch (item.kind) {
    case "object": {
      const { object } = item;
      const label = labels.find((entry) => entry.objectId === object.id);
      return [
        `Object ${quote(object.name)}`,
        `  id: ${quote(object.id)}`,
        `  role: ${object.role}`,
        `  position: ${point(object.position)} studs`,
        `  Studio path: ${object.instancePath === undefined ? "not linked" : quote(object.instancePath)}`,
        ...(label ? [`  label in the pictures: #${label.number}`] : []),
        ...selectedLine(item, currentRevision),
      ];
    }
    case "route": {
      const { jewel, route } = item;
      return [
        `Route to ${quote(jewel.name)}`,
        `  jewel id: ${quote(jewel.id)}`,
        route === null
          ? "  fastest route: none: no walkable route from the spawn"
          : `  fastest route: ${route.path.map((id) => quote(id)).join(" -> ")}, ${route.distance.toFixed(1)} studs, ${route.seconds.toFixed(1)} s at ${item.speed} studs/s (simulated, navigable-estimate, recomputed now)`,
        ...selectedLine(item, currentRevision),
      ];
    }
    case "event": {
      const { event } = item;
      return [
        `${item.console ? "Console line" : "Playtest moment"} ${item.index + 1} of ${quote(item.playtest.name)}`,
        `  playtest: ${quote(item.playtest.id)}`,
        ...(event
          ? [
              `  at: +${(event.t / 1000).toFixed(1)} s, ${event.side}${event.sideInferred ? " (side inferred)" : ""}, ${event.level}`,
              `  text: ${quote(event.text, 1000)}`,
            ]
          : ["  text: not loaded; open the session's log to read it"]),
      ];
    }
    case "media":
      return [`Media ${quote(item.media.name)}`, ...mediaLines(item.media)];
    case "region": {
      const [x, y, w, h] = item.rect;
      return [
        `Region of media ${quote(item.media.name)}`,
        ...mediaLines(item.media),
        `  region: x ${fraction(x)}, y ${fraction(y)}, width ${fraction(w)}, height ${fraction(h)} (fractions of the image); the crop is attached as an image`,
      ];
    }
    case "memory": {
      const { entry } = item;
      return [
        `Project note (${entry.kind})`,
        `  id: ${quote(entry.id)}`,
        `  by: ${entry.provenance.by}${entry.status === "proposed" ? ", proposed and not yet accepted" : ""}`,
        `  updated: ${inlineData(entry.provenance.updatedAt, 64)}`,
        `  text: ${quote(entry.text, 2000)}`,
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
        ...(currentRevision === null || item.state !== "stale"
          ? []
          : [
              `  ${staleRunLine(
                item.staleCause ?? (run.sceneRevision === currentRevision ? null : "geometry"),
                currentRevision,
              )}`,
            ]),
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
        ...selectedLine(item, currentRevision),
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
    meta.sceneId === null || meta.sceneRevision === null
      ? "Scene: none loaded"
      : `Scene: ${quote(meta.sceneId)} at revision ${inlineData(meta.sceneRevision, 64)}`,
    `Time: ${inlineData(meta.timestamp, 64)}`,
    ...(meta.views ? viewLines(meta.views, meta.sceneRevision) : []),
    ...items.flatMap((item) => [
      "",
      ...itemLines(item, meta.sceneRevision, meta.views?.labels ?? []),
      ...(item.reference === undefined ? [] : [`  reference: ${inlineData(item.reference, 600)}`]),
    ]),
  ].join("\n");
  // A fence longer than any backtick run inside, so quoted names cannot close it.
  const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}text\n${body}\n${fence}`;
}
