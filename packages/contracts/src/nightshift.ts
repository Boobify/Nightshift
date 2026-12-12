import * as Schema from "effect/Schema";

import { IsoDateTime } from "./baseSchemas.ts";

export const NIGHTSHIFT_SCHEMA_VERSION = 1;

const Id = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(128));
const Name = Schema.String.check(Schema.isMaxLength(256));
const Text = Schema.String.check(Schema.isMaxLength(4000));
const NonNegative = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const Positive = Schema.Finite.check(Schema.isGreaterThan(0));
const Point = Schema.Tuple([Schema.Finite, Schema.Finite]);
const MAX_OBJECTS = 5000;
const MAX_EDGES = 20000;
const MAX_OPS = 500;
const MAX_LINES = 100;

export const NightshiftEvidenceBasis = Schema.Literals([
  "design-goal",
  "user-report",
  "observed",
  "proposed",
  "verified",
]);
export type NightshiftEvidenceBasis = typeof NightshiftEvidenceBasis.Type;

export const NightshiftResultMethod = Schema.Literals(["simulated", "measured", "manual"]);
export type NightshiftResultMethod = typeof NightshiftResultMethod.Type;

export const NightshiftEstimateKind = Schema.Literals([
  "straight-line-lower-bound",
  "navigable-estimate",
  "human-recording",
]);
export type NightshiftEstimateKind = typeof NightshiftEstimateKind.Type;

export const NightshiftCheckState = Schema.Literals([
  "pass",
  "fail",
  "unknown",
  "blocked",
  "stale",
]);
export type NightshiftCheckState = typeof NightshiftCheckState.Type;

export const NightshiftDataSource = Schema.Literals([
  "fixture",
  "studio-native",
  "studio-agent",
  "manual-import",
]);
export type NightshiftDataSource = typeof NightshiftDataSource.Type;

export const NightshiftObjectRole = Schema.Literals([
  "spawn",
  "jewel",
  "waypoint",
  "vent",
  "obstruction",
  "van",
  "door",
  "hazard",
  "guard-point",
]);
export type NightshiftObjectRole = typeof NightshiftObjectRole.Type;

export const NightshiftSceneObject = Schema.Struct({
  id: Id,
  name: Name,
  role: NightshiftObjectRole,
  position: Point,
  elevation: Schema.NullOr(Schema.Finite),
  size: Schema.optionalKey(Schema.Tuple([NonNegative, NonNegative])),
  instancePath: Schema.optionalKey(Text),
  pickupSeconds: Schema.optionalKey(NonNegative),
  basis: NightshiftEvidenceBasis,
});
export type NightshiftSceneObject = typeof NightshiftSceneObject.Type;

export const NightshiftSceneEdge = Schema.Struct({
  from: Id,
  to: Id,
  kind: Schema.Literals(["walk", "vent", "door"]),
  inferred: Schema.Boolean,
});
export type NightshiftSceneEdge = typeof NightshiftSceneEdge.Type;

export const NightshiftScenePlace = Schema.Struct({
  studioId: Schema.optionalKey(Id),
  placeId: Schema.optionalKey(Id),
  placeName: Schema.optionalKey(Name),
});
export type NightshiftScenePlace = typeof NightshiftScenePlace.Type;

export const NightshiftScene = Schema.Struct({
  schemaVersion: Schema.Literal(NIGHTSHIFT_SCHEMA_VERSION),
  id: Id,
  venue: Name,
  source: NightshiftDataSource,
  sample: Schema.Boolean,
  units: Schema.Literal("studs"),
  speed: Positive,
  capturedAt: IsoDateTime,
  place: Schema.optionalKey(NightshiftScenePlace),
  objects: Schema.Array(NightshiftSceneObject).check(Schema.isMaxLength(MAX_OBJECTS)),
  edges: Schema.Array(NightshiftSceneEdge).check(Schema.isMaxLength(MAX_EDGES)),
  gaps: Schema.Array(Text).check(Schema.isMaxLength(MAX_LINES)),
});
export type NightshiftScene = typeof NightshiftScene.Type;

const NightshiftMoveOp = Schema.Struct({
  type: Schema.Literal("move"),
  objectId: Id,
  from: Point,
  to: Point,
});

export const NightshiftSceneOp = Schema.Union([NightshiftMoveOp]);
export type NightshiftSceneOp = typeof NightshiftSceneOp.Type;

export const NightshiftSceneChange = Schema.Struct({
  id: Id,
  sceneId: Id,
  baseRevision: Id,
  title: Name,
  rationale: Text,
  proposedBy: Schema.Literals(["fixture", "user", "agent"]),
  createdAt: IsoDateTime,
  ops: Schema.Array(NightshiftSceneOp).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_OPS)),
});
export type NightshiftSceneChange = typeof NightshiftSceneChange.Type;

export const NightshiftCheckRule = Schema.Struct({
  id: Id,
  kind: Schema.Literals(["earliest-pickup", "vent-continuity", "guard-sightline"]),
  title: Name,
  designGoal: Schema.Struct({ text: Text, ref: Schema.optionalKey(Text) }),
  params: Schema.Struct({ minimumSeconds: Schema.optionalKey(NonNegative) }),
  enabled: Schema.Boolean,
});
export type NightshiftCheckRule = typeof NightshiftCheckRule.Type;

export const NightshiftCheckTarget = Schema.Struct({
  op: Schema.Literals([">=", "<="]),
  value: Schema.Finite,
});
export type NightshiftCheckTarget = typeof NightshiftCheckTarget.Type;

export const NightshiftCheckRun = Schema.Struct({
  id: Id,
  ruleId: Id,
  sceneId: Id,
  sceneRevision: Id,
  subjectId: Schema.optionalKey(Id),
  // Staleness is derived from the revision, so it is never recorded.
  state: NightshiftCheckState.check(
    Schema.makeFilter((state) => state !== "stale" || "A run is never recorded as stale."),
  ),
  method: NightshiftResultMethod,
  estimateKind: Schema.optionalKey(NightshiftEstimateKind),
  value: Schema.optionalKey(Schema.Finite),
  units: Schema.optionalKey(Name),
  target: Schema.optionalKey(NightshiftCheckTarget),
  route: Schema.optionalKey(Schema.Array(Id).check(Schema.isMaxLength(MAX_OBJECTS))),
  environment: Name,
  source: NightshiftDataSource,
  sample: Schema.Boolean,
  startedAt: IsoDateTime,
  finishedAt: IsoDateTime,
  summary: Text,
  missing: Schema.Array(Text).check(Schema.isMaxLength(MAX_LINES)),
});
export type NightshiftCheckRun = typeof NightshiftCheckRun.Type;

export const NightshiftFixtureImport = Schema.Struct({
  kind: Schema.Literal("synthetic-fixture"),
  venue: Name,
  units: Schema.Literal("studs"),
  speed: Positive,
  pickupSeconds: NonNegative,
  minimumSeconds: NonNegative,
  points: Schema.Record(Id, Point).check(Schema.isMaxProperties(MAX_OBJECTS)),
  edges: Schema.Array(Schema.Tuple([Id, Id])).check(Schema.isMaxLength(MAX_EDGES)),
  obstruction: Schema.optionalKey(
    Schema.Struct({
      x: Schema.Finite,
      z: Schema.Finite,
      width: NonNegative,
      depth: NonNegative,
    }),
  ),
  proposedMove: Schema.optionalKey(Schema.Struct({ id: Id, from: Point, to: Point })),
});
export type NightshiftFixtureImport = typeof NightshiftFixtureImport.Type;

export class NightshiftInvalidFixture extends Schema.TaggedError<NightshiftInvalidFixture>()(
  "NightshiftInvalidFixture",
  { reason: Text },
) {
  override get message(): string {
    return `Invalid Nightshift fixture: ${this.reason}`;
  }
}

export class NightshiftStaleChange extends Schema.TaggedError<NightshiftStaleChange>()(
  "NightshiftStaleChange",
  { changeId: Id, reason: Text },
) {
  override get message(): string {
    return `Change '${this.changeId}' is stale: ${this.reason}`;
  }
}
