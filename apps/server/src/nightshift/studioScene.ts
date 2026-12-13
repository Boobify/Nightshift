import {
  NIGHTSHIFT_SCHEMA_VERSION,
  NightshiftObjectRole,
  type NightshiftScene,
  type NightshiftSceneObject,
  type NightshiftScenePlace,
} from "@t3tools/contracts";
import type { Vec3 } from "@t3tools/shared/nightshift/sceneViews";
import { nameHasWords } from "@t3tools/shared/nightshift/studioNames";
import * as Schema from "effect/Schema";

// Studio replies are untrusted: only these shapes are used, everything else is ignored.
export const StudioTreeRow = Schema.Struct({
  name: Schema.String,
  className: Schema.String,
  fullPath: Schema.String,
  unexploredChildCount: Schema.optionalKey(Schema.Finite),
});
export type StudioTreeRow = typeof StudioTreeRow.Type;

export const StudioInstance = Schema.Struct({
  name: Schema.String,
  className: Schema.String,
  path: Schema.String,
  uniqueId: Schema.optionalKey(Schema.String),
  properties: Schema.Record(Schema.String, Schema.Unknown),
  attributes: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  // Read only for `totalDescendants`; any other shape is ignored.
  children: Schema.optionalKey(Schema.Unknown),
});
export type StudioInstance = typeof StudioInstance.Type;

export const StudioInspectResult = Schema.Union([
  Schema.Struct({ matches: Schema.Array(StudioInstance) }),
  StudioInstance,
]);

/** Studio's text with control and direction characters removed, whitespace collapsed, capped. */
export const studioExcerpt = (text: string, max = 200) =>
  text
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * Studio may put a note paragraph before its JSON. Only the text before the first line that
 * starts with `[` or `{` is the note; everything from there on must be one JSON value.
 */
export const splitStudioJson = (text: string) => {
  const start = /^[ \t]*[[{]/m.exec(text);
  const note = studioExcerpt(start ? text.slice(0, start.index) : text, 500);
  return {
    note: note === "" ? undefined : note,
    value: start ? parseJson(text.slice(start.index)) : undefined,
  };
};

/** The message for a reply Nightshift could not read, with what Studio sent as plain text. */
export const unreadableReply = (tool: string, why: string, text: string) =>
  `Studio's reply to ${tool} could not be read: ${why}. Try again; if it keeps happening, the Studio MCP server has changed what it sends. Studio sent: "${studioExcerpt(text)}"`;

const MappingRule = Schema.Struct({
  role: NightshiftObjectRole,
  // Whole words of the name, in order, ignoring case (see `nameHasWords`).
  nameContains: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty())),
  className: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty())),
  // Part of the full path, ignoring case.
  pathContains: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty())),
  // An instance with more descendants than this is a container, not an object.
  maxDescendants: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type MappingRule = typeof MappingRule.Type;

/** `.nightshift/mapping.json`: how instance names and classes become map roles. */
export const NightshiftRoleMapping = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  // An attribute holding a role name overrides the matchers; the role is then not inferred.
  attribute: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(100)),
  rules: Schema.Array(MappingRule).check(Schema.isMaxLength(200)),
});
export type NightshiftRoleMapping = typeof NightshiftRoleMapping.Type;

// More descendants than this is a folder or an area, not one object.
const CONTAINER_SIZE = 100;

export const DEFAULT_MAPPING: NightshiftRoleMapping = {
  schemaVersion: 1,
  attribute: "NightshiftRole",
  rules: [
    { role: "jewel", nameContains: "jewel", maxDescendants: CONTAINER_SIZE },
    { role: "vent", nameContains: "vent", maxDescendants: CONTAINER_SIZE },
    { role: "vent", nameContains: "grille", maxDescendants: CONTAINER_SIZE },
    { role: "spawn", nameContains: "spawn", maxDescendants: CONTAINER_SIZE },
    { role: "van", nameContains: "van", maxDescendants: CONTAINER_SIZE },
    { role: "door", nameContains: "door", maxDescendants: CONTAINER_SIZE },
    { role: "guard-point", nameContains: "guard", maxDescendants: CONTAINER_SIZE },
    { role: "hazard", nameContains: "tiger", maxDescendants: CONTAINER_SIZE },
    { role: "hazard", nameContains: "hazard", maxDescendants: CONTAINER_SIZE },
  ],
};

/**
 * The first rule an instance meets. `descendants` is how many descendants Studio reported or the
 * tree showed; without it, `maxDescendants` is not applied.
 */
export const matchRule = (
  row: Pick<StudioTreeRow, "name" | "className"> & {
    readonly fullPath?: string;
    readonly descendants?: number;
  },
  mapping: NightshiftRoleMapping,
): MappingRule | null =>
  mapping.rules.find(
    (rule) =>
      (rule.nameContains !== undefined ||
        rule.className !== undefined ||
        rule.pathContains !== undefined) &&
      (rule.nameContains === undefined || nameHasWords(row.name, rule.nameContains)) &&
      (rule.className === undefined || rule.className === row.className) &&
      (rule.pathContains === undefined ||
        (row.fullPath ?? "").toLowerCase().includes(rule.pathContains.toLowerCase())) &&
      (rule.maxDescendants === undefined ||
        row.descendants === undefined ||
        row.descendants <= rule.maxDescendants),
  ) ?? null;

const isRole = Schema.is(NightshiftObjectRole);

// Studio writes vectors as "x, y, z".
const vectorOf = (value: unknown): Vec3 | null => {
  const parts =
    typeof value === "string"
      ? value.split(",").map((part) => Number(part.trim()))
      : Array.isArray(value)
        ? value.map(Number)
        : null;
  return parts && parts.length === 3 && parts.every(Number.isFinite)
    ? (parts as unknown as Vec3)
    : null;
};
const firstVector = (properties: Record<string, unknown>, keys: ReadonlyArray<string>) => {
  for (const key of keys) {
    const vector = vectorOf(properties[key]);
    if (vector) return vector;
  }
  return null;
};

/** Where an instance is, from `inspect_instance` properties; a Model has only its pivot. */
export const positionOf = (properties: Record<string, unknown>) =>
  firstVector(properties, ["CFrame.Position", "Position", "WorldPivot.Position"]);

/** How big an instance is, when Studio reports it; never negative. */
export const sizeOf = (properties: Record<string, unknown>) => {
  const size = firstVector(properties, ["Size", "ExtentsSize"]);
  return size && size.every((side) => side >= 0) ? size : null;
};

/** `inspect_instance`'s descendant count, when its `children` carries one. */
export const descendantsOf = (instance: StudioInstance) => {
  const children = instance.children;
  const total =
    typeof children === "object" && children !== null && "totalDescendants" in children
      ? children.totalDescendants
      : undefined;
  return typeof total === "number" && Number.isFinite(total) ? total : undefined;
};

const fnv1a = (text: string) => {
  let hash = 0xcbf29ce484222325n;
  for (const char of text) {
    hash ^= BigInt(char.codePointAt(0)!);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
};

const boundedId = (id: string) => (id.length <= 128 ? id : `${id.slice(0, 110)}#${fnv1a(id)}`);

const NO_UNIQUE_ID_GAP =
  "Some instances have no usable unique id; they are tracked by path and will not survive a rename";

/** Studio reports a placeholder all-zero id for some instances, so ids are trusted only when unique. */
const usableUniqueIds = (results: ReadonlyArray<StudioCaptureResult>) => {
  const counts = new Map<string, number>();
  for (const result of results) {
    for (const { uniqueId } of result.instances) {
      if (uniqueId && !/^[0-]*$/.test(uniqueId))
        counts.set(uniqueId, (counts.get(uniqueId) ?? 0) + 1);
    }
  }
  return new Set([...counts].filter(([, count]) => count === 1).map(([id]) => id));
};

/** Reads `get_studio_state`'s text: the Edit data model when available, else the Server one. */
export function dataModelFromState(
  text: string,
): { readonly dataModel: "Edit" | "Server"; readonly mode: string } | { readonly error: string } {
  const lines = text.split("\n").map((entry) => entry.replace(/^\s*-?\s*/, ""));
  const line = (label: string) =>
    lines
      .find((entry) => entry.startsWith(`${label}:`))
      ?.slice(label.length + 1)
      .trim();
  const mode = line("Current Studio Mode") ?? "unknown";
  const available = (line("Available DataModels") ?? "")
    .split(",")
    .map((model) => model.trim())
    .filter(Boolean);
  if (available.includes("Edit")) return { dataModel: "Edit", mode };
  if (available.includes("Server")) return { dataModel: "Server", mode };
  return {
    error: `Studio reported no Edit or Server data model to read (mode: ${mode.slice(0, 40)}, available: ${available.join(", ").slice(0, 80) || "none"}).`,
  };
}

export interface StudioCaptureResult {
  readonly row: StudioTreeRow;
  readonly role: NightshiftObjectRole;
  readonly instances: ReadonlyArray<StudioInstance>;
  readonly ambiguous?: boolean;
}

/** A read-only Studio capture as a scene: observed objects, no edges, and gaps that say so. */
export function sceneFromStudio(input: {
  readonly sceneId: string;
  readonly venue: string;
  readonly capturedAt: string;
  readonly place: NightshiftScenePlace;
  readonly dataModel: "Edit" | "Server" | "Client";
  readonly speed: number;
  readonly mapping: NightshiftRoleMapping;
  readonly results: ReadonlyArray<StudioCaptureResult>;
  readonly skippedByCap: number;
  readonly unexplored: number;
  /** One line per matched instance that could not be inspected. */
  readonly notInspected?: ReadonlyArray<string>;
  /** What the tree reads covered and what they did not, listed right after the first two gaps. */
  readonly coverage?: ReadonlyArray<string>;
}): NightshiftScene {
  const ambiguous: string[] = [];
  const unplaced: string[] = [];
  const objects: NightshiftSceneObject[] = [];
  const used = new Set<string>();
  const usable = usableUniqueIds(input.results);
  let trackedByPath = false;
  for (const result of input.results) {
    for (const instance of result.instances) {
      const path = instance.path || result.row.fullPath;
      if (result.ambiguous) {
        ambiguous.push(
          `${path} (${instance.uniqueId ?? "no id"}) is one of ${result.instances.length} instances at this path; check it is the right one`,
        );
      }
      const position = positionOf(instance.properties);
      if (!position) {
        unplaced.push(
          `${path}: Studio reported no CFrame, Position or WorldPivot, so it is left out`,
        );
        continue;
      }
      const size = sizeOf(instance.properties);
      const explicit = instance.attributes?.[input.mapping.attribute];
      const role = isRole(explicit) ? explicit : result.role;
      const uniqueId =
        instance.uniqueId !== undefined && usable.has(instance.uniqueId) ? instance.uniqueId : null;
      if (uniqueId === null) trackedByPath = true;
      const stable = uniqueId ?? path;
      let id = boundedId(stable);
      for (let n = 2; used.has(id); n++) id = boundedId(`${stable}#${n}`);
      used.add(id);
      objects.push({
        id,
        name: (instance.name || result.row.name).slice(0, 256),
        role,
        position: [position[0], position[2]],
        elevation: position[1],
        ...(size ? { size: [size[0], size[2]] as const } : {}),
        instancePath: path.slice(0, 4000),
        basis: "observed",
        roleInferred: !isRole(explicit),
      });
    }
  }
  const gaps = [
    "No walkable graph captured: route times are straight-line lower bounds",
    `Read from the ${input.dataModel} data model`,
    ...(input.coverage ?? []),
    ...(trackedByPath ? [NO_UNIQUE_ID_GAP] : []),
    ...ambiguous,
    ...unplaced,
    ...(input.notInspected ?? []),
    ...(input.skippedByCap > 0
      ? [`${input.skippedByCap} matching instances were not inspected (capture limit)`]
      : []),
    ...(input.unexplored > 0
      ? [`${input.unexplored} instances below the search depth were not explored`]
      : []),
  ].map((gap) => gap.slice(0, 4000));
  return {
    schemaVersion: NIGHTSHIFT_SCHEMA_VERSION,
    id: input.sceneId,
    venue: input.venue.slice(0, 256),
    source: "studio-native",
    sample: false,
    units: "studs",
    speed: input.speed,
    capturedAt: input.capturedAt,
    place: { ...input.place, dataModel: input.dataModel },
    objects: objects.slice(0, 5000),
    edges: [],
    // The first two lines always stay; detail lines are cut to fit the schema.
    gaps: gaps.slice(0, 100),
  };
}
