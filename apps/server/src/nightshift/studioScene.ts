import {
  NIGHTSHIFT_SCHEMA_VERSION,
  NightshiftObjectRole,
  type NightshiftScene,
  type NightshiftSceneObject,
  type NightshiftScenePlace,
} from "@t3tools/contracts";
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
});
export type StudioInstance = typeof StudioInstance.Type;

export const StudioInspectResult = Schema.Union([
  Schema.Struct({ matches: Schema.Array(StudioInstance) }),
  StudioInstance,
]);

const MappingRule = Schema.Struct({
  role: NightshiftObjectRole,
  nameContains: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty())),
  className: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty())),
});

/** `.nightshift/mapping.json`: how instance names and classes become map roles. */
export const NightshiftRoleMapping = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  // An attribute holding a role name overrides the matchers; the role is then not inferred.
  attribute: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(100)),
  rules: Schema.Array(MappingRule).check(Schema.isMaxLength(200)),
});
export type NightshiftRoleMapping = typeof NightshiftRoleMapping.Type;

export const DEFAULT_MAPPING: NightshiftRoleMapping = {
  schemaVersion: 1,
  attribute: "NightshiftRole",
  rules: [
    { role: "jewel", nameContains: "jewel" },
    { role: "vent", nameContains: "vent" },
    { role: "vent", nameContains: "grille" },
    { role: "spawn", nameContains: "spawn" },
    { role: "van", nameContains: "van" },
    { role: "door", nameContains: "door" },
    { role: "guard-point", nameContains: "guard" },
    { role: "hazard", nameContains: "tiger" },
    { role: "hazard", nameContains: "hazard" },
  ],
};

export const matchRole = (
  row: Pick<StudioTreeRow, "name" | "className">,
  mapping: NightshiftRoleMapping,
): NightshiftObjectRole | null => {
  const name = row.name.toLowerCase();
  const rule = mapping.rules.find(
    (rule) =>
      (rule.nameContains !== undefined || rule.className !== undefined) &&
      (rule.nameContains === undefined || name.includes(rule.nameContains.toLowerCase())) &&
      (rule.className === undefined || rule.className === row.className),
  );
  return rule?.role ?? null;
};

const isRole = Schema.is(NightshiftObjectRole);

// Studio writes vectors as "x, y, z"; a Model has a pivot instead of a CFrame.
const positionOf = (instance: StudioInstance) => {
  for (const key of ["CFrame.Position", "WorldPivot.Position"]) {
    const value = instance.properties[key];
    if (typeof value !== "string") continue;
    const parts = value.split(",").map((part) => Number(part.trim()));
    if (parts.length === 3 && parts.every(Number.isFinite))
      return parts as [number, number, number];
  }
  return null;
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
}): NightshiftScene {
  const ambiguous: string[] = [];
  const unplaced: string[] = [];
  const objects: NightshiftSceneObject[] = [];
  const used = new Set<string>();
  for (const result of input.results) {
    for (const instance of result.instances) {
      const path = instance.path || result.row.fullPath;
      if (result.ambiguous) {
        ambiguous.push(
          `${path} (${instance.uniqueId ?? "no id"}) is one of ${result.instances.length} instances at this path; check it is the right one`,
        );
      }
      const position = positionOf(instance);
      if (!position) {
        unplaced.push(`${path}: no position could be read, so it is left out`);
        continue;
      }
      const explicit = instance.attributes?.[input.mapping.attribute];
      const role = isRole(explicit) ? explicit : result.role;
      let id = boundedId(instance.uniqueId || path);
      for (let n = 2; used.has(id); n++) id = boundedId(`${instance.uniqueId || path}#${n}`);
      used.add(id);
      objects.push({
        id,
        name: (instance.name || result.row.name).slice(0, 256),
        role,
        position: [position[0], position[2]],
        elevation: position[1],
        instancePath: path.slice(0, 4000),
        basis: "observed",
        roleInferred: !isRole(explicit),
      });
    }
  }
  const gaps = [
    "No walkable graph captured: route times are straight-line lower bounds",
    `Read from the ${input.dataModel} data model`,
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
