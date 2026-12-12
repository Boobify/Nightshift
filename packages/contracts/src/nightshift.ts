import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, ThreadId } from "./baseSchemas.ts";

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
const MAX_IMPORT_CHARS = 8_000_000;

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
  // True when a name matcher guessed the role; absent means it was not inferred.
  roleInferred: Schema.optionalKey(Schema.Boolean),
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
  file: Schema.optionalKey(Text),
  dataModel: Schema.optionalKey(Schema.Literals(["Edit", "Server", "Client"])),
  // How many instances the capture listed, matched or not.
  instancesSeen: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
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
  designGoal: Schema.Struct({
    text: Text,
    ref: Schema.optionalKey(Text),
    // Where the goal came from; a sample's target is not the user's design goal.
    source: Schema.optionalKey(Schema.Literals(["sample", "user", "design-reference"])),
  }),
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
  // An agent reported this result; nothing in Nightshift measured it.
  recordedBy: Schema.optionalKey(Schema.Literal("agent")),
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

export const NightshiftFocus = Schema.Literals([
  "demo-tonight",
  "full-rebuild",
  "fix-a-bug",
  "explore",
]);
export type NightshiftFocus = typeof NightshiftFocus.Type;

const StudioText = Schema.String.check(Schema.isMaxLength(1024));

/** One open Studio session as `list_roblox_studios` reports it. */
export const NightshiftStudioSession = Schema.Struct({
  id: Name,
  name: Name,
  file: Schema.optionalKey(StudioText),
  placeId: Schema.optionalKey(Name),
  universeId: Schema.optionalKey(Name),
  mode: Name,
  state: Schema.optionalKey(Name),
  persistedToCloud: Schema.optionalKey(Schema.Boolean),
});
export type NightshiftStudioSession = typeof NightshiftStudioSession.Type;

export const NightshiftStudioBinding = Schema.Struct({
  studioId: Name,
  name: Name,
  file: Schema.optionalKey(StudioText),
  placeId: Schema.optionalKey(Name),
  boundAt: IsoDateTime,
});
export type NightshiftStudioBinding = typeof NightshiftStudioBinding.Type;

export const NightshiftStudioCapability = Schema.Literals([
  "reading",
  "selection",
  "script inspection",
  "screenshots",
  "play control",
  "multiplayer",
  "device and network simulation",
  "profiling",
  "saving",
  "undo",
]);
export type NightshiftStudioCapability = typeof NightshiftStudioCapability.Type;

export const NightshiftCapabilityRow = Schema.Struct({
  capability: NightshiftStudioCapability,
  // `unknown` until a connection has listed the tools.
  support: Schema.Literals(["native", "agent", "manual", "unsupported", "unknown"]),
  tools: Schema.Array(Name).check(Schema.isMaxLength(MAX_LINES)),
  verified: Schema.Boolean,
  note: Text,
});
export type NightshiftCapabilityRow = typeof NightshiftCapabilityRow.Type;

export const NightshiftStudioState = Schema.Struct({
  status: Schema.Literals(["not-configured", "disconnected", "connected"]),
  detectedCommand: Schema.optionalKey(StudioText),
  lastError: Schema.optionalKey(Text),
  studios: Schema.Array(NightshiftStudioSession).check(Schema.isMaxLength(MAX_LINES)),
  binding: Schema.optionalKey(NightshiftStudioBinding),
  // `unknown` while a binding exists but no connection can check it.
  bindingStatus: Schema.Literals(["none", "ok", "stale", "mismatch", "unknown"]),
  capabilities: Schema.Array(NightshiftCapabilityRow).check(Schema.isMaxLength(MAX_LINES)),
  liveVerified: Schema.Boolean,
  liveVerifiedAt: Schema.optionalKey(IsoDateTime),
});
export type NightshiftStudioState = typeof NightshiftStudioState.Type;

/** Advisory: which thread agents agreed may change the bound place. Nothing enforces it. */
export const NightshiftStudioLease = Schema.Struct({
  threadId: ThreadId,
  threadTitle: Name,
  acquiredAt: IsoDateTime,
  expiresAt: IsoDateTime,
});
export type NightshiftStudioLease = typeof NightshiftStudioLease.Type;

export const NightshiftProjectConfig = Schema.Struct({
  schemaVersion: Schema.Literal(NIGHTSHIFT_SCHEMA_VERSION),
  enabled: Schema.Boolean,
  name: Name,
  focus: NightshiftFocus,
  activeSceneId: Schema.optionalKey(Id),
  studioBinding: Schema.optionalKey(NightshiftStudioBinding),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type NightshiftProjectConfig = typeof NightshiftProjectConfig.Type;

export const NightshiftChangeRecord = Schema.Struct({
  change: NightshiftSceneChange,
  status: Schema.Literals(["proposed", "applied", "reverted"]),
  // The tested restore path, stored when the change is applied.
  inverse: Schema.optionalKey(NightshiftSceneChange),
  appliedAt: Schema.optionalKey(IsoDateTime),
  revertedAt: Schema.optionalKey(IsoDateTime),
  restoreVerified: Schema.optionalKey(Schema.Boolean),
});
export type NightshiftChangeRecord = typeof NightshiftChangeRecord.Type;

export const NightshiftRecommendationOverride = Schema.Struct({
  state: Schema.Literals(["pinned", "snoozed", "dismissed"]),
  until: Schema.optionalKey(IsoDateTime),
  updatedAt: IsoDateTime,
});
export type NightshiftRecommendationOverride = typeof NightshiftRecommendationOverride.Type;

const RecommendationKey = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(512));

export const NightshiftRecommendationTier = Schema.Literals([
  "data-loss",
  "goal-blocker",
  "regression",
  "untested-change",
  "polish",
]);
export type NightshiftRecommendationTier = typeof NightshiftRecommendationTier.Type;

export const NightshiftRecommendation = Schema.Struct({
  key: RecommendationKey,
  tier: NightshiftRecommendationTier,
  title: Text,
  reason: Text,
  runIds: Schema.Array(Id).check(Schema.isMaxLength(MAX_LINES)),
  changeIds: Schema.Array(Id).check(Schema.isMaxLength(MAX_LINES)),
  effort: Schema.Literals(["small", "medium", "large", "unknown"]),
  prerequisite: Schema.optionalKey(Text),
  nextExperiment: Text,
  wouldChange: Text,
  action: Schema.Struct({
    kind: Schema.Literals([
      "plan-fix",
      "run-checks",
      "record-observation",
      "load-sample",
      "review-change",
      "open-studio",
      "set-target",
    ]),
    ruleId: Schema.optionalKey(Id),
    subjectId: Schema.optionalKey(Id),
    changeId: Schema.optionalKey(Id),
  }),
  override: Schema.optionalKey(Schema.Literal("pinned")),
});
export type NightshiftRecommendation = typeof NightshiftRecommendation.Type;

export const NightshiftProblem = Schema.Struct({ path: Text, reason: Text });
export type NightshiftProblem = typeof NightshiftProblem.Type;

export const NightshiftOverrides = Schema.Record(
  RecommendationKey,
  NightshiftRecommendationOverride,
);
export type NightshiftOverrides = typeof NightshiftOverrides.Type;

export const NightshiftProjectState = Schema.Union([
  Schema.Struct({ enabled: Schema.Literal(false) }),
  Schema.Struct({
    enabled: Schema.Literal(true),
    project: NightshiftProjectConfig,
    scene: Schema.NullOr(NightshiftScene),
    sceneRevision: Schema.NullOr(Id),
    rules: Schema.Array(NightshiftCheckRule),
    runs: Schema.Array(NightshiftCheckRun),
    changes: Schema.Array(NightshiftChangeRecord),
    recommendations: Schema.Array(NightshiftRecommendation),
    hiddenRecommendationCount: Schema.Number,
    // Older servers did not send the hidden items themselves.
    hiddenRecommendations: Schema.Array(NightshiftRecommendation).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
    ),
    overrides: NightshiftOverrides,
    restoreBoundary: Text,
    problems: Schema.Array(NightshiftProblem).check(Schema.isMaxLength(MAX_LINES)),
    // Older servers had no Studio connection.
    studio: NightshiftStudioState.pipe(
      Schema.withDecodingDefault(
        Effect.succeed({
          status: "not-configured",
          studios: [],
          bindingStatus: "none",
          capabilities: [],
          liveVerified: false,
        } as const),
      ),
    ),
    // Older servers had no lease.
    lease: Schema.NullOr(NightshiftStudioLease).pipe(
      Schema.withDecodingDefault(Effect.succeed(null)),
    ),
  }),
]);
export type NightshiftProjectState = typeof NightshiftProjectState.Type;

const command = <const Type extends string, Fields extends Schema.Struct.Fields>(
  type: Type,
  fields: Fields,
) => Schema.Struct({ type: Schema.Literal(type), projectId: ProjectId, ...fields });

export const NightshiftCommand = Schema.Union([
  command("enable", { name: Name }),
  command("disable", {}),
  command("setFocus", { focus: NightshiftFocus }),
  command("loadSample", { reset: Schema.optionalKey(Schema.Boolean) }),
  command("runChecks", {}),
  command("applyChange", { changeId: Id, expectedRevision: Id }),
  command("revertChange", { changeId: Id }),
  command("setRecommendationOverride", {
    key: RecommendationKey,
    state: Schema.Literals(["pinned", "snoozed", "dismissed", "clear"]),
    until: Schema.optionalKey(IsoDateTime),
  }),
  command("connectStudio", {
    command: Schema.optionalKey(
      Schema.Struct({
        command: StudioText.check(Schema.isNonEmpty()),
        args: Schema.Array(StudioText).check(Schema.isMaxLength(32)),
      }),
    ),
  }),
  command("disconnectStudio", {}),
  command("refreshStudios", {}),
  command("bindStudio", { studioId: Name }),
  command("unbindStudio", {}),
  command("captureScene", {
    rootPath: Schema.optionalKey(StudioText.check(Schema.isNonEmpty())),
    maxObjects: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(300)),
    ),
  }),
  command("importScene", { json: Schema.String.check(Schema.isMaxLength(MAX_IMPORT_CHARS)) }),
  command("exportProject", {}),
  // From a client, `release` clears any holder: the person outranks an agent's claim.
  command("studioLease", { action: Schema.Literals(["acquire", "release"]), threadId: ThreadId }),
]);
export type NightshiftCommand = typeof NightshiftCommand.Type;

export const NightshiftCommandResult = Schema.Struct({
  state: NightshiftProjectState,
  // `exportProject` only: the export's path relative to the workspace root.
  exportPath: Schema.optionalKey(Text),
});
export type NightshiftCommandResult = typeof NightshiftCommandResult.Type;

export const NightshiftSubscribeInput = Schema.Struct({ projectId: ProjectId });
export type NightshiftSubscribeInput = typeof NightshiftSubscribeInput.Type;

export class NightshiftError extends Schema.TaggedError<NightshiftError>()("NightshiftError", {
  reason: Schema.Literals([
    "project-not-found",
    "not-enabled",
    "stale-change",
    "unknown-change",
    "invalid-id",
    "not-a-fixture",
    "no-scene",
    "storage",
    "studio-not-connected",
    "binding-stale",
    "binding-mismatch",
    "studio-failed",
    "tool-not-allowed",
    "invalid-import",
    "wrong-place",
    "stale-scene",
    "lease-held",
  ]),
  detail: Schema.String.check(Schema.isMaxLength(500)),
}) {
  override get message(): string {
    return this.detail;
  }
}

/** A check result an agent observed, for the scene revision it observed. */
export const NightshiftObservation = Schema.Struct({
  sceneRevision: Id,
  ruleId: Id,
  subjectId: Schema.optionalKey(Id),
  state: Schema.Literals(["pass", "fail", "unknown", "blocked"]),
  method: NightshiftResultMethod,
  estimateKind: Schema.optionalKey(NightshiftEstimateKind),
  value: Schema.optionalKey(Schema.Finite),
  units: Schema.optionalKey(Name),
  environment: Name,
  summary: Text,
  missing: Schema.optionalKey(Schema.Array(Text).check(Schema.isMaxLength(MAX_LINES))),
});
export type NightshiftObservation = typeof NightshiftObservation.Type;

/** What an agent may hand back. Each kind only ever stores its own record. */
export const NightshiftSubmission = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("scene"), scene: NightshiftScene }),
  Schema.Struct({ kind: Schema.Literal("observation"), observation: NightshiftObservation }),
  Schema.Struct({ kind: Schema.Literal("proposal"), change: NightshiftSceneChange }),
  Schema.Struct({ kind: Schema.Literal("lease"), action: Schema.Literals(["acquire", "release"]) }),
]);
export type NightshiftSubmission = typeof NightshiftSubmission.Type;
