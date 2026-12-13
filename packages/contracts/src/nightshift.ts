import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, ThreadId } from "./baseSchemas.ts";
import { NightshiftModelCommands, NightshiftModelsState } from "./nightshiftModels.ts";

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
const MAX_LATEST = 400;
const MAX_PATH_POINTS = 600;
const MAX_DESIGN_CHARS = 512 * 1024;
// 4 MiB of bytes as base64.
const MAX_MEDIA_BASE64_CHARS = Math.ceil((4 * 1024 * 1024) / 3) * 4;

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

// `static`: Nightshift found the call in the scripts; it shows the call exists, not that it runs.
export const NightshiftRunMethod = Schema.Literals(["simulated", "measured", "manual", "static"]);
export type NightshiftRunMethod = typeof NightshiftRunMethod.Type;

// What a person or an agent may claim; `pathfinding` is only ever Nightshift's own measurement.
export const NightshiftReportedEstimateKind = Schema.Literals([
  "straight-line-lower-bound",
  "navigable-estimate",
  "human-recording",
]);

// `pathfinding`: Roblox's path solver in the bound place, through Nightshift's fixed script.
export const NightshiftEstimateKind = Schema.Literals([
  ...NightshiftReportedEstimateKind.literals,
  "pathfinding",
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

export const NightshiftCheckKind = Schema.Literals([
  "earliest-pickup",
  "pair-escape",
  "route-alternatives",
  "vent-continuity",
  "vent-crawl-both-ways",
  "grille-closure-during-use",
  "no-trapped-thief",
  "guard-sightline",
  "objective-coverage",
  "hazard-tells",
  "escape-options",
  "first-session-milestone",
  "mode-regression",
  "performance",
  "launch-readiness",
]);
export type NightshiftCheckKind = typeof NightshiftCheckKind.Type;

export const NightshiftDependency = Schema.Literals(["geometry", "scripts", "tunables"]);
export type NightshiftDependency = typeof NightshiftDependency.Type;

// `walls`: the path script saw the place's parts change; only pathfinding results follow it.
export const NightshiftStaleCause = Schema.Literals([...NightshiftDependency.literals, "walls"]);
export type NightshiftStaleCause = typeof NightshiftStaleCause.Type;

export const NightshiftGameMode = Schema.Literals([
  "practice",
  "ranked",
  "role-swap",
  "elo",
  "loadouts",
  "reconnect",
  "timeout",
  "rematch",
  "round-reset",
]);
export type NightshiftGameMode = typeof NightshiftGameMode.Type;

export const NightshiftPerformanceMetric = Schema.Literals([
  "frame-time",
  "instance-count",
  "initial-transfer",
  "loading-phase",
  "touch-reach",
  "input-coverage",
]);
export type NightshiftPerformanceMetric = typeof NightshiftPerformanceMetric.Type;

export const NightshiftCheckParams = Schema.Struct({
  minimumSeconds: Schema.optionalKey(NonNegative),
  maximumSeconds: Schema.optionalKey(NonNegative),
  maxGapPercent: Schema.optionalKey(NonNegative),
  milestoneSeconds: Schema.optionalKey(NonNegative),
  mode: Schema.optionalKey(NightshiftGameMode),
  metric: Schema.optionalKey(NightshiftPerformanceMetric),
  // A launch readiness item's id; the items are data in the shared package.
  launchItem: Schema.optionalKey(Id),
});
export type NightshiftCheckParams = typeof NightshiftCheckParams.Type;

export const NightshiftCheckRule = Schema.Struct({
  id: Id,
  kind: NightshiftCheckKind,
  title: Name,
  designGoal: Schema.Struct({
    text: Text,
    // `design:<first 12 hex of the sha256>#<anchor>` for an imported design reference.
    ref: Schema.optionalKey(Text),
    // Where the goal came from; a sample's target is not the user's design goal.
    source: Schema.optionalKey(Schema.Literals(["sample", "user", "design-reference"])),
  }),
  params: NightshiftCheckParams,
  enabled: Schema.Boolean,
});
export type NightshiftCheckRule = typeof NightshiftCheckRule.Type;

export const NightshiftCheckTarget = Schema.Struct({
  op: Schema.Literals([">=", "<=", "between"]),
  value: Schema.Finite,
  // The upper bound of a `between` target.
  max: Schema.optionalKey(Schema.Finite),
}).check(
  Schema.makeFilter(
    (target) =>
      target.op !== "between" || target.max !== undefined || "A between target needs max.",
  ),
);
export type NightshiftCheckTarget = typeof NightshiftCheckTarget.Type;

export const NightshiftEnvironmentDetail = Schema.Struct({
  device: Schema.optionalKey(Name),
  network: Schema.optionalKey(Name),
  build: Schema.optionalKey(Name),
  emulator: Schema.optionalKey(Schema.Boolean),
  view: Schema.optionalKey(Schema.Literals(["Edit", "Server", "Client"])),
});
export type NightshiftEnvironmentDetail = typeof NightshiftEnvironmentDetail.Type;

export const NightshiftEvidence = Schema.Struct({
  kind: Schema.Literals(["media", "note", "run", "thread", "playtest"]),
  ref: Text,
});
export type NightshiftEvidence = typeof NightshiftEvidence.Type;

const NightshiftDistribution = Schema.Struct({
  p50: Schema.Finite,
  p95: Schema.Finite,
  p99: Schema.Finite,
  samples: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});

const NightshiftDenominator = Schema.Struct({ value: Schema.Finite, label: Name });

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
  method: NightshiftRunMethod,
  estimateKind: Schema.optionalKey(NightshiftEstimateKind),
  value: Schema.optionalKey(Schema.Finite),
  units: Schema.optionalKey(Name),
  target: Schema.optionalKey(NightshiftCheckTarget),
  // What a static code check read: the file list, sizes and times, or Studio's matches.
  scriptsDigest: Schema.optionalKey(Id),
  route: Schema.optionalKey(Schema.Array(Id).check(Schema.isMaxLength(MAX_OBJECTS))),
  // A pathfinding result: the waypoints Roblox returned, the walk speed and the parts digest.
  path: Schema.optionalKey(
    Schema.Array(Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite])).check(
      Schema.isMaxLength(MAX_PATH_POINTS),
    ),
  ),
  walkSpeed: Schema.optionalKey(Positive),
  geometryDigest: Schema.optionalKey(Id),
  environment: Name,
  source: NightshiftDataSource,
  sample: Schema.Boolean,
  startedAt: IsoDateTime,
  finishedAt: IsoDateTime,
  summary: Text,
  missing: Schema.Array(Text).check(Schema.isMaxLength(MAX_LINES)),
  // Who recorded it: Nightshift's rule, a person, or an agent. Older runs have none.
  recordedBy: Schema.optionalKey(Schema.Literals(["rule", "user", "agent"])),
  environmentDetail: Schema.optionalKey(NightshiftEnvironmentDetail),
  // Which instance of a check, such as a pickup order `east->west`.
  variant: Schema.optionalKey(Name),
  distribution: Schema.optionalKey(NightshiftDistribution),
  denominator: Schema.optionalKey(NightshiftDenominator),
  evidence: Schema.optionalKey(
    Schema.Array(NightshiftEvidence).check(Schema.isMaxLength(MAX_LINES)),
  ),
  // A person passed a manual check without evidence and said so.
  noEvidenceAcknowledged: Schema.optionalKey(Schema.Literal(true)),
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
  // Studio listed it without a place name (still starting, or a test client): never bound or read.
  unnamed: Schema.optionalKey(Schema.Literal(true)),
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
  // The connected server lists a console-output read tool, so playtests can capture it natively.
  consoleCapture: Schema.optionalKey(Schema.Boolean),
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
  // A playtest round won by less than this many seconds is a close call; 2 s when absent.
  closeCallSeconds: Schema.optionalKey(NonNegative),
  // The owner let Nightshift run its fixed path-measuring script in the bound game place.
  allowPathScript: Schema.optionalKey(Schema.Boolean),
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
      "open-playtest",
      "open-demo",
      "open-checks",
    ]),
    ruleId: Schema.optionalKey(Id),
    subjectId: Schema.optionalKey(Id),
    changeId: Schema.optionalKey(Id),
    playtestId: Schema.optionalKey(Id),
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

export const NightshiftDesignReference = Schema.Struct({
  // The first 12 hex characters of the sha256.
  id: Id,
  name: Name,
  sha256: Id,
  importedAt: IsoDateTime,
  sections: Schema.Array(
    Schema.Struct({
      anchor: Name,
      title: Name,
      level: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 })),
      line: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    }),
  ).check(Schema.isMaxLength(2000)),
});
export type NightshiftDesignReference = typeof NightshiftDesignReference.Type;

export const NightshiftInvalidation = Schema.Struct({
  id: Id,
  dependency: NightshiftStaleCause,
  reason: Text,
  at: IsoDateTime,
  by: Schema.Literals(["user", "agent", "scene-change", "path-script"]),
  // A scene change records the revision it produced; staleness by geometry follows revisions.
  revision: Schema.optionalKey(Id),
});
export type NightshiftInvalidation = typeof NightshiftInvalidation.Type;

export const NightshiftBaseline = Schema.Struct({
  id: Id,
  name: Name,
  createdAt: IsoDateTime,
  // The scene the runs belong to and its revision when the baseline was set.
  sceneId: Schema.optionalKey(Id),
  sceneRevision: Schema.optionalKey(Id),
  // Copies of the runs: runs never change, and the snapshot keeps only the newest.
  runs: Schema.Array(NightshiftCheckRun).check(Schema.isMaxLength(MAX_LATEST)),
});
export type NightshiftBaseline = typeof NightshiftBaseline.Type;

const MAX_PLAYTEST_LINES = 200;
const MAX_PLAYTEST_LOG_CHARS = 1_000_000;
const PlaytestLines = Schema.Array(Text).check(Schema.isMaxLength(MAX_PLAYTEST_LINES));

/** A reusable playtest: what to set up, what to do, and what must hold. */
export const NightshiftScenario = Schema.Struct({
  id: Id,
  name: Name.check(Schema.isNonEmpty()),
  venue: Name,
  role: Schema.Literals(["thief", "guard"]),
  seed: Schema.optionalKey(Name),
  device: Schema.optionalKey(Name),
  network: Schema.optionalKey(Name),
  startConditions: PlaytestLines,
  steps: Schema.Array(
    Schema.Struct({
      id: Id,
      instruction: Text.check(Schema.isNonEmpty()),
      expected: Schema.optionalKey(Text),
    }),
  ).check(Schema.isMaxLength(MAX_PLAYTEST_LINES)),
  stopConditions: PlaytestLines,
  assertions: Schema.Array(
    Schema.Struct({
      id: Id,
      text: Text.check(Schema.isNonEmpty()),
      ruleId: Schema.optionalKey(Id),
    }),
  ).check(Schema.isMaxLength(MAX_PLAYTEST_LINES)),
});
export type NightshiftScenario = typeof NightshiftScenario.Type;

export const NightshiftPlaytestStatus = Schema.Literals([
  "running",
  "passed",
  "failed",
  "cancelled",
  "incomplete",
]);
export type NightshiftPlaytestStatus = typeof NightshiftPlaytestStatus.Type;

const Note = Schema.optionalKey(Text);

/** What a session's `[NS]` markers showed, worked out when it ended; see `playtestSignals.ts`. */
export const NightshiftPlaytestSignals = Schema.Struct({
  markers: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ignored: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  capped: Schema.optionalKey(Schema.Literal(true)),
  firstRoundSeconds: Schema.optionalKey(NonNegative),
  // `log-times`: Studio console read times, to within one 2 s read, not the game's own clock.
  firstRoundBasis: Schema.optionalKey(Schema.Literals(["markers", "log-times"])),
  rounds: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  wins: Schema.Record(Name, Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).check(
    Schema.isMaxProperties(20),
  ),
  closeCalls: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  // The longest stretch a player stood still inside a round, past the threshold.
  stuck: Schema.optionalKey(
    Schema.Struct({ player: Name, round: Schema.Finite, seconds: NonNegative }),
  ),
  outOfBounds: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  // The measured runs the first round time wrote when the session ended, or why not.
  checkRuns: Schema.optionalKey(
    Schema.Array(Schema.Struct({ ruleId: Id, runId: Schema.optionalKey(Id), problem: Note })).check(
      Schema.isMaxLength(MAX_LINES),
    ),
  ),
});
export type NightshiftPlaytestSignals = typeof NightshiftPlaytestSignals.Type;

/** One session of a scenario. It keeps its own copy of the scenario as it was played. */
export const NightshiftPlaytest = Schema.Struct({
  id: Id,
  scenario: NightshiftScenario,
  sceneId: Schema.NullOr(Id),
  sceneRevision: Schema.NullOr(Id),
  environmentDetail: NightshiftEnvironmentDetail,
  status: NightshiftPlaytestStatus,
  startedAt: IsoDateTime,
  finishedAt: Schema.optionalKey(IsoDateTime),
  steps: Schema.Array(
    Schema.Struct({
      stepId: Id,
      outcome: Schema.Literals(["done", "failed", "skipped"]),
      note: Note,
      at: IsoDateTime,
    }),
  ).check(Schema.isMaxLength(MAX_PLAYTEST_LINES)),
  assertions: Schema.Array(
    Schema.Struct({
      assertionId: Id,
      outcome: Schema.Literals(["pass", "fail"]),
      note: Note,
      at: IsoDateTime,
    }),
  ).check(Schema.isMaxLength(MAX_PLAYTEST_LINES)),
  evidence: Schema.Array(NightshiftEvidence).check(Schema.isMaxLength(MAX_LINES)),
  // Evidence attached once the session had ended, by its index in `evidence`.
  addedAfterRun: Schema.optionalKey(
    Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).check(
      Schema.isMaxLength(MAX_LINES),
    ),
  ),
  source: Schema.Literals(["manual", "studio-native", "studio-agent"]),
  eventCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  logTruncated: Schema.optionalKey(Schema.Literal(true)),
  // What linking an assertion to its rule wrote when the session ended: a run, or why not.
  checkRuns: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ assertionId: Id, ruleId: Id, runId: Schema.optionalKey(Id), problem: Note }),
    ).check(Schema.isMaxLength(MAX_PLAYTEST_LINES)),
  ),
  signals: Schema.optionalKey(NightshiftPlaytestSignals),
});
export type NightshiftPlaytest = typeof NightshiftPlaytest.Type;

/** One line of a playtest log. Its text is untrusted data, shown as plain text only. */
export const NightshiftPlaytestEvent = Schema.Struct({
  // Milliseconds from the session's start.
  t: NonNegative,
  at: IsoDateTime,
  // `agent`: lines an agent handed back; older logs have none.
  side: Schema.Literals(["server", "client", "manual", "agent"]),
  level: Schema.Literals(["info", "warning", "error"]),
  text: Text,
  // The side was guessed from the data model Studio reported, not read from the line.
  sideInferred: Schema.optionalKey(Schema.Literal(true)),
  // Read from Studio's console after the session's first read, so `t` is when it was printed,
  // to within one read. Pasted and agent lines carry the time they were submitted instead.
  captured: Schema.optionalKey(Schema.Literal(true)),
});
export type NightshiftPlaytestEvent = typeof NightshiftPlaytestEvent.Type;

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const NightshiftScenarioSummary = Schema.Struct({
  id: Id,
  name: Name,
  venue: Name,
  role: Schema.Literals(["thief", "guard"]),
  steps: Count,
  assertions: Count,
});
export type NightshiftScenarioSummary = typeof NightshiftScenarioSummary.Type;

export const NightshiftPlaytestSummary = Schema.Struct({
  id: Id,
  scenarioId: Id,
  name: Name,
  status: NightshiftPlaytestStatus,
  startedAt: IsoDateTime,
  finishedAt: Schema.optionalKey(IsoDateTime),
  sceneRevision: Schema.NullOr(Id),
  environmentDetail: NightshiftEnvironmentDetail,
  source: Schema.Literals(["manual", "studio-native", "studio-agent"]),
  stepsMarked: Count,
  stepsFailed: Count,
  assertionsPassed: Count,
  assertionsFailed: Count,
  events: Count,
  signals: Schema.optionalKey(NightshiftPlaytestSignals),
});
export type NightshiftPlaytestSummary = typeof NightshiftPlaytestSummary.Type;

export const NightshiftPlaytestLogInput = Schema.Struct({
  projectId: ProjectId,
  playtestId: Id,
  fromIndex: Count,
});
export type NightshiftPlaytestLogInput = typeof NightshiftPlaytestLogInput.Type;

/** At most 200 events from `fromIndex`; the record comes with the first batch and when it changes. */
export const NightshiftPlaytestLogBatch = Schema.Struct({
  playtest: Schema.optionalKey(NightshiftPlaytest),
  fromIndex: Count,
  events: Schema.Array(NightshiftPlaytestEvent).check(Schema.isMaxLength(200)),
  // False on the last batch: the session ended and its whole tail was sent.
  running: Schema.Boolean,
});
export type NightshiftPlaytestLogBatch = typeof NightshiftPlaytestLogBatch.Type;

export const NightshiftGetScenarioInput = Schema.Struct({ projectId: ProjectId, scenarioId: Id });
export type NightshiftGetScenarioInput = typeof NightshiftGetScenarioInput.Type;

/** What a piece of media shows: only `actual-gameplay` can prove a gameplay claim. */
export const NightshiftMediaTruth = Schema.Literals([
  "actual-gameplay",
  "simulation",
  "draft-copy",
  "concept",
]);
export type NightshiftMediaTruth = typeof NightshiftMediaTruth.Type;

export const NightshiftMediaKind = Schema.Literals(["screenshot", "clip", "other"]);
export type NightshiftMediaKind = typeof NightshiftMediaKind.Type;

const NightshiftMediaMarker = Schema.Struct({
  label: Name.check(Schema.isNonEmpty()),
  atSeconds: Schema.optionalKey(NonNegative),
});

/** One file in `.nightshift/media/`, stored as `<id>.<ext>`; `name` is the file it came from. */
export const NightshiftMediaItem = Schema.Struct({
  id: Id,
  file: Name,
  name: Name,
  kind: NightshiftMediaKind,
  truth: NightshiftMediaTruth,
  capturedAt: Schema.optionalKey(IsoDateTime),
  importedAt: IsoDateTime,
  sizeBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  sha256: Id,
  sceneRevision: Schema.optionalKey(Id),
  note: Schema.optionalKey(Text),
  markers: Schema.Array(NightshiftMediaMarker).check(Schema.isMaxLength(MAX_LINES)),
});
export type NightshiftMediaItem = typeof NightshiftMediaItem.Type;

export const NightshiftDemoEvidence = Schema.Struct({
  kind: Schema.Literals(["run", "playtest", "media"]),
  ref: Id,
});
export type NightshiftDemoEvidence = typeof NightshiftDemoEvidence.Type;

export const NightshiftChecklistItem = Schema.Struct({
  id: Id,
  label: Name.check(Schema.isNonEmpty()),
  // The smallest capture that would give this item evidence.
  nextCapture: Text,
  // Media must be labelled actual gameplay to count; false for items such as written reset steps.
  gameplay: Schema.Boolean,
  evidence: Schema.Array(NightshiftDemoEvidence).check(Schema.isMaxLength(20)),
  // The person's own tick; it never makes an item ready.
  ticked: Schema.optionalKey(Schema.Boolean),
});
export type NightshiftChecklistItem = typeof NightshiftChecklistItem.Type;

export const NightshiftChecklistStatus = Schema.Literals([
  "ready",
  "missing",
  "stale",
  "did-not-pass",
  "not-gameplay",
]);
export type NightshiftChecklistStatus = typeof NightshiftChecklistStatus.Type;

export const NightshiftRunSheet = Schema.Struct({
  rows: Schema.Array(
    Schema.Struct({
      seconds: NonNegative,
      startingState: Text,
      inputs: Text,
      audienceSees: Text,
      otherPlayer: Text,
      recovery: Text,
    }),
  ).check(Schema.isMaxLength(MAX_LINES)),
  resetSteps: Text,
  fallbackMediaId: Schema.optionalKey(Id),
});
export type NightshiftRunSheet = typeof NightshiftRunSheet.Type;

const MAX_DEMO_ITEMS = 50;
const MAX_DEMO_MEDIA = 500;

export const NightshiftDemoState = Schema.Struct({
  checklist: Schema.Array(
    Schema.Struct({ item: NightshiftChecklistItem, status: NightshiftChecklistStatus }),
  ).check(Schema.isMaxLength(MAX_DEMO_ITEMS)),
  runSheet: NightshiftRunSheet,
  drafts: Text,
  // Library items the person picked for the handoff besides those the demo references.
  include: Schema.Array(Id).check(Schema.isMaxLength(MAX_DEMO_MEDIA)),
});
export type NightshiftDemoState = typeof NightshiftDemoState.Type;

const MAX_MEMORY_CHARS = 2000;
const MemoryText = Schema.String.check(Schema.isMaxLength(MAX_MEMORY_CHARS));
const MemoryEvidence = Schema.Array(NightshiftEvidence).check(Schema.isMaxLength(20));

export const NightshiftMemoryKind = Schema.Literals([
  "decision",
  "rejected-approach",
  "open-question",
  "test-recipe",
  "last-good-build",
  "next-action",
  "fact",
]);
export type NightshiftMemoryKind = typeof NightshiftMemoryKind.Type;

/** One project note in `.nightshift/memory/<id>.json`. Forgetting blanks the text and keeps the id. */
export const NightshiftMemoryEntry = Schema.Struct({
  id: Id,
  kind: NightshiftMemoryKind,
  text: MemoryText,
  provenance: Schema.Struct({
    by: Schema.Literals(["user", "agent"]),
    threadId: Schema.optionalKey(ThreadId),
    evidence: MemoryEvidence,
    createdAt: IsoDateTime,
    updatedAt: IsoDateTime,
  }),
  // An agent only proposes a next action or a last good build; the user accepts or discards it.
  status: Schema.Literals(["active", "proposed", "forgotten"]),
});
export type NightshiftMemoryEntry = typeof NightshiftMemoryEntry.Type;

/** `ns:<kind>/<id>@<scene revision or time>`, as the inspector quotes a selection. */
const ContextReference = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(600));

/** What was added to a thread's composer from the inspector, in `.nightshift/context-log.json`. */
export const NightshiftContextLogEntry = Schema.Struct({
  reference: ContextReference,
  label: Name,
  threadId: ThreadId,
  at: IsoDateTime,
});
export type NightshiftContextLogEntry = typeof NightshiftContextLogEntry.Type;

const emptyList = <S extends Schema.Top>(schema: S) =>
  Schema.Array(schema).pipe(Schema.withDecodingDefault(Effect.succeed([])));

const MAX_COMPARISONS = 10;
const MAX_RECOMMENDATIONS = 100;

/**
 * The runs a change's before/after table compares, by id: the latest per check at its base
 * revision and at the revision it produced. The runs travel once, in `runs`, `latestByCheck` or
 * `evidenceRuns`.
 */
export const NightshiftChangeEvidence = Schema.Struct({
  changeId: Id,
  before: Schema.Array(Id).check(Schema.isMaxLength(MAX_LATEST)),
  after: Schema.Array(Id).check(Schema.isMaxLength(MAX_LATEST)),
});
export type NightshiftChangeEvidence = typeof NightshiftChangeEvidence.Type;

const MAX_SCENES = 20;

/** A scene on record, as the scene picker lists it. */
export const NightshiftSceneSummary = Schema.Struct({
  id: Id,
  venue: Name,
  source: NightshiftDataSource,
  sample: Schema.Boolean,
});
export type NightshiftSceneSummary = typeof NightshiftSceneSummary.Type;

const Vector3 = Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite]);
const Pixels = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 16384 }));

/** The top view, and four angled views from the corners; north is world -Z, east is world +X. */
export const NightshiftViewName = Schema.Literals([
  "top",
  "north-east",
  "south-east",
  "south-west",
  "north-west",
]);
export type NightshiftViewName = typeof NightshiftViewName.Type;

/** One picture Studio took with its temporary capture camera. */
export const NightshiftSceneView = Schema.Struct({
  name: NightshiftViewName,
  // Named by Nightshift, never by the tool's reply.
  file: Schema.String.check(Schema.isPattern(/^[a-z-]{1,32}\.(png|jpg)$/)),
  cameraPosition: Vector3,
  lookAt: Vector3,
  // Vertical, in degrees, as Roblox's Camera.FieldOfView.
  fieldOfView: Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 120 })),
  width: Pixels,
  height: Pixels,
  sizeBytes: Count,
});
export type NightshiftSceneView = typeof NightshiftSceneView.Type;

/** A numbered mark for one gameplay object, at its world position when the pictures were taken. */
export const NightshiftViewLabel = Schema.Struct({
  number: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  objectId: Id,
  name: Name,
  role: NightshiftObjectRole,
  position: Vector3,
});
export type NightshiftViewLabel = typeof NightshiftViewLabel.Type;

/** `views.json`: the pictures of one scene revision, and its labels. */
export const NightshiftSceneViews = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  sceneId: Id,
  sceneRevision: Id,
  capturedAt: IsoDateTime,
  studioId: Id,
  // Label positions are projected from the cameras, never read from Studio's pixels.
  projection: Schema.Literal("computed"),
  fieldOfViewSource: Schema.Literals(["studio", "assumed"]),
  topDown: Schema.Literal("screen-up is world -Z (north), screen-right is world +X (east)"),
  views: Schema.Array(NightshiftSceneView).check(Schema.isMaxLength(5)),
  labels: Schema.Array(NightshiftViewLabel).check(Schema.isMaxLength(MAX_OBJECTS)),
});
export type NightshiftSceneViews = typeof NightshiftSceneViews.Type;

/** `.nightshift/path-digest.json`: what the path script last saw of the place's parts. */
export const NightshiftMapCheck = Schema.Struct({
  digest: Id,
  parts: Count,
  checkedAt: IsoDateTime,
});
export type NightshiftMapCheck = typeof NightshiftMapCheck.Type;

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
    // At most 100 each; `recommendationsOmitted` counts the visible ones left out, and
    // `hiddenRecommendationCount` counts every hidden one.
    recommendations: Schema.Array(NightshiftRecommendation).check(
      Schema.isMaxLength(MAX_RECOMMENDATIONS),
    ),
    recommendationsOmitted: Count.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
    hiddenRecommendationCount: Schema.Number,
    // Older servers did not send the hidden items themselves.
    hiddenRecommendations: Schema.Array(NightshiftRecommendation)
      .check(Schema.isMaxLength(MAX_RECOMMENDATIONS))
      .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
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
    // The newest run per rule, subject, variant and environment; older servers sent none.
    latestByCheck: emptyList(NightshiftCheckRun),
    designReferences: emptyList(NightshiftDesignReference),
    invalidations: emptyList(NightshiftInvalidation),
    baselines: emptyList(NightshiftBaseline),
    // The workspace root holds After-Hours-Full-Revamp.md, which may be imported.
    briefAvailable: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
    // Newest first, at most 50 each; full records are read on demand.
    scenarios: emptyList(NightshiftScenarioSummary),
    playtests: emptyList(NightshiftPlaytestSummary),
    // Newest first, metadata only: bytes are served through the app's asset route.
    media: emptyList(NightshiftMediaItem),
    // The absolute `.nightshift/media` folder on the server's machine.
    mediaFolder: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
    demo: NightshiftDemoState.pipe(
      Schema.withDecodingDefault(
        Effect.succeed({
          checklist: [],
          runSheet: { rows: [], resetSteps: "" },
          drafts: "",
          include: [],
        }),
      ),
    ),
    // Newest first, at most 300 and about 200 KB; `memoryOmitted` counts the older ones left out.
    memory: emptyList(NightshiftMemoryEntry),
    memoryOmitted: Count.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
    // Newest first, at most 50 of the 200 kept.
    contextLog: emptyList(NightshiftContextLogEntry),
    // Per applied or reverted change among the newest 10: the runs its comparison needs.
    changeEvidence: Schema.Array(NightshiftChangeEvidence)
      .check(Schema.isMaxLength(MAX_COMPARISONS))
      .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
    // The runs `changeEvidence` names that `runs` and `latestByCheck` do not already carry.
    evidenceRuns: Schema.Array(NightshiftCheckRun)
      .check(Schema.isMaxLength(MAX_COMPARISONS * 2 * MAX_LATEST))
      .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
    // The scenes that can be made active, at most 20; older servers sent none.
    scenes: Schema.Array(NightshiftSceneSummary)
      .check(Schema.isMaxLength(MAX_SCENES))
      .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
    // The active scene's newest pictures and the absolute folder holding them; older servers sent none.
    views: Schema.NullOr(
      Schema.Struct({ folder: Schema.String, manifest: NightshiftSceneViews }),
    ).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
    // The sandbox place and the models library; older servers sent none.
    models: Schema.optionalKey(NightshiftModelsState),
    // The parts digest the path script last reported, and when.
    mapCheck: Schema.optionalKey(NightshiftMapCheck),
  }),
]);
export type NightshiftProjectState = typeof NightshiftProjectState.Type;

/** What a person records for a check they observed themselves. */
export const NightshiftUserObservation = Schema.Struct({
  ruleId: Id,
  subjectId: Schema.optionalKey(Id),
  variant: Schema.optionalKey(Name),
  state: Schema.Literals(["pass", "fail", "unknown", "blocked"]),
  method: NightshiftResultMethod,
  estimateKind: Schema.optionalKey(NightshiftReportedEstimateKind),
  value: Schema.optionalKey(Schema.Finite),
  units: Schema.optionalKey(Name),
  environment: Name.check(Schema.isNonEmpty()),
  environmentDetail: Schema.optionalKey(NightshiftEnvironmentDetail),
  distribution: Schema.optionalKey(NightshiftDistribution),
  denominator: Schema.optionalKey(NightshiftDenominator),
  summary: Text,
  evidence: Schema.optionalKey(
    Schema.Array(NightshiftEvidence).check(Schema.isMaxLength(MAX_LINES)),
  ),
  noEvidenceAcknowledged: Schema.optionalKey(Schema.Boolean),
});
export type NightshiftUserObservation = typeof NightshiftUserObservation.Type;

const command = <const Type extends string, Fields extends Schema.Struct.Fields>(
  type: Type,
  fields: Fields,
) => Schema.Struct({ type: Schema.Literal(type), projectId: ProjectId, ...fields });

export const NightshiftCommand = Schema.Union([
  command("enable", { name: Name }),
  command("disable", {}),
  command("setFocus", { focus: NightshiftFocus }),
  command("loadSample", {
    reset: Schema.optionalKey(Schema.Boolean),
    sample: Schema.optionalKey(Schema.Literals(["zoo", "five-jewel"])),
  }),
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
  // Pictures of the active scene from Studio's temporary capture camera; nothing is written there.
  command("captureViews", {}),
  // Turning it on needs the same scope as binding; turning it off is open to every writer.
  command("setPathScript", { allow: Schema.Boolean }),
  // Runs the fixed path script with no pairs: reads the parts digest, so walls changes show.
  command("checkMapChanges", {}),
  command("setActiveScene", { sceneId: Id }),
  command("importScene", { json: Schema.String.check(Schema.isMaxLength(MAX_IMPORT_CHARS)) }),
  command("exportProject", {}),
  // From a client, `release` clears any holder: the person outranks an agent's claim.
  command("studioLease", { action: Schema.Literals(["acquire", "release"]), threadId: ThreadId }),
  // `fromWorkspace` reads After-Hours-Full-Revamp.md from the workspace root instead of `markdown`.
  command("importDesignReference", {
    name: Name,
    markdown: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(MAX_DESIGN_CHARS))),
    fromWorkspace: Schema.optionalKey(Schema.Literal(true)),
  }),
  command("recordObservation", { observation: NightshiftUserObservation }),
  command("invalidate", {
    dependency: NightshiftDependency,
    reason: Text.check(Schema.isNonEmpty()),
  }),
  command("setBaseline", {
    name: Name.check(Schema.isNonEmpty()),
    runIds: Schema.Array(Id).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_LATEST)),
  }),
  command("updateRule", {
    id: Id,
    enabled: Schema.optionalKey(Schema.Boolean),
    params: Schema.optionalKey(NightshiftCheckParams),
    // An empty string clears the reference.
    designGoalRef: Schema.optionalKey(Text),
  }),
  command("addRule", {
    id: Id,
    kind: NightshiftCheckKind,
    title: Name.check(Schema.isNonEmpty()),
    params: Schema.optionalKey(NightshiftCheckParams),
  }),
  command("removeRule", { id: Id }),
  command("installSuite", { suite: Schema.Literal("after-hours") }),
  command("saveScenario", { scenario: NightshiftScenario }),
  command("deleteScenario", { scenarioId: Id }),
  command("startPlaytest", { scenarioId: Id, environmentDetail: NightshiftEnvironmentDetail }),
  // Each non-empty line of `text` is one manual event, such as a pasted log.
  command("recordPlaytestEvent", {
    playtestId: Id,
    text: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(MAX_PLAYTEST_LOG_CHARS)),
    level: Schema.optionalKey(Schema.Literals(["info", "warning", "error"])),
  }),
  command("setStepOutcome", {
    playtestId: Id,
    stepId: Id,
    outcome: Schema.Literals(["done", "failed", "skipped"]),
    note: Note,
  }),
  command("setAssertionOutcome", {
    playtestId: Id,
    assertionId: Id,
    outcome: Schema.Literals(["pass", "fail"]),
    note: Note,
  }),
  command("attachPlaytestEvidence", { playtestId: Id, evidence: NightshiftEvidence }),
  command("finishPlaytest", { playtestId: Id }),
  command("cancelPlaytest", { playtestId: Id }),
  // Copies a file already on the server's machine; its bytes never travel through the RPC.
  command("importMedia", {
    sourcePath: StudioText.check(Schema.isNonEmpty()),
    truth: NightshiftMediaTruth,
    kind: NightshiftMediaKind,
    capturedAt: Schema.optionalKey(IsoDateTime),
    note: Schema.optionalKey(Text),
  }),
  // A small image made in the browser, such as the plan screenshot.
  command("saveMediaBytes", {
    name: Name.check(Schema.isNonEmpty()),
    base64: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(MAX_MEDIA_BASE64_CHARS)),
    truth: NightshiftMediaTruth,
  }),
  // An empty note clears it.
  command("updateMedia", {
    mediaId: Id,
    truth: Schema.optionalKey(NightshiftMediaTruth),
    kind: Schema.optionalKey(NightshiftMediaKind),
    capturedAt: Schema.optionalKey(IsoDateTime),
    note: Schema.optionalKey(Text),
    markers: Schema.optionalKey(
      Schema.Array(NightshiftMediaMarker).check(Schema.isMaxLength(MAX_LINES)),
    ),
  }),
  command("removeMedia", { mediaId: Id }),
  command("saveDemo", {
    checklist: Schema.optionalKey(
      Schema.Array(NightshiftChecklistItem).check(Schema.isMaxLength(MAX_DEMO_ITEMS)),
    ),
    runSheet: Schema.optionalKey(NightshiftRunSheet),
    drafts: Schema.optionalKey(Text),
    include: Schema.optionalKey(Schema.Array(Id).check(Schema.isMaxLength(MAX_DEMO_MEDIA))),
  }),
  command("exportHandoff", {}),
  command("addMemory", {
    kind: NightshiftMemoryKind,
    text: MemoryText.check(Schema.isNonEmpty()),
    evidence: Schema.optionalKey(MemoryEvidence),
  }),
  // `accept` turns an agent's proposed entry into an active one.
  command("updateMemory", {
    memoryId: Id,
    kind: Schema.optionalKey(NightshiftMemoryKind),
    text: Schema.optionalKey(MemoryText.check(Schema.isNonEmpty())),
    evidence: Schema.optionalKey(MemoryEvidence),
    accept: Schema.optionalKey(Schema.Literal(true)),
  }),
  command("forgetMemory", { memoryId: Id }),
  command("recordContext", {
    entries: Schema.Array(
      Schema.Struct({ reference: ContextReference, label: Name, threadId: ThreadId }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
  }),
  ...NightshiftModelCommands,
]);
export type NightshiftCommand = typeof NightshiftCommand.Type;

export const NightshiftCommandResult = Schema.Struct({
  state: NightshiftProjectState,
  // `exportProject` and `exportHandoff`: the export's path relative to the workspace root.
  exportPath: Schema.optionalKey(Text),
  // `importMedia` and `saveMediaBytes`: the new item's id.
  mediaId: Schema.optionalKey(Id),
  // Checks were not run again: nothing they depend on changed since the last measure.
  alreadyMeasured: Schema.optionalKey(Schema.Literal(true)),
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
    "invalid-input",
    "update-refused",
    "update-failed",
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
  estimateKind: Schema.optionalKey(NightshiftReportedEstimateKind),
  value: Schema.optionalKey(Schema.Finite),
  units: Schema.optionalKey(Name),
  environment: Name,
  summary: Text,
  missing: Schema.optionalKey(Schema.Array(Text).check(Schema.isMaxLength(MAX_LINES))),
  variant: Schema.optionalKey(Name),
  environmentDetail: Schema.optionalKey(NightshiftEnvironmentDetail),
});
export type NightshiftObservation = typeof NightshiftObservation.Type;

/** An agent's note; with `memoryId` it updates one of the agent's own entries. */
export const NightshiftAgentMemory = Schema.Struct({
  kind: NightshiftMemoryKind,
  text: MemoryText.check(Schema.isNonEmpty()),
  evidence: Schema.optionalKey(MemoryEvidence),
  memoryId: Schema.optionalKey(Id),
});
export type NightshiftAgentMemory = typeof NightshiftAgentMemory.Type;

/** What an agent may hand back. Each kind only ever stores its own record. */
export const NightshiftSubmission = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("scene"), scene: NightshiftScene }),
  Schema.Struct({ kind: Schema.Literal("observation"), observation: NightshiftObservation }),
  Schema.Struct({ kind: Schema.Literal("proposal"), change: NightshiftSceneChange }),
  Schema.Struct({ kind: Schema.Literal("lease"), action: Schema.Literals(["acquire", "release"]) }),
  Schema.Struct({
    kind: Schema.Literal("invalidate"),
    dependency: NightshiftDependency,
    reason: Text.check(Schema.isNonEmpty()),
  }),
  Schema.Struct({
    kind: Schema.Literal("playtest-log"),
    playtestId: Id,
    log: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(MAX_PLAYTEST_LOG_CHARS)),
  }),
  Schema.Struct({ kind: Schema.Literal("memory"), memory: NightshiftAgentMemory }),
]);
export type NightshiftSubmission = typeof NightshiftSubmission.Type;

const CommitCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
// Untrusted text from the remote: plain text, cut to a line.
const CommitSubject = Schema.String.check(Schema.isMaxLength(120));

/** Whether the checkout Nightshift runs from has new commits on its `origin` remote. */
export const NightshiftSourceUpdateState = Schema.Union([
  Schema.Struct({ state: Schema.Literal("unavailable") }),
  Schema.Struct({ state: Schema.Literal("check-failed") }),
  Schema.Struct({ state: Schema.Literal("up-to-date") }),
  Schema.Struct({
    state: Schema.Literal("available"),
    count: CommitCount,
    newestSubject: CommitSubject,
    remoteSha: Schema.String.check(Schema.isMaxLength(64)),
  }),
  Schema.Struct({
    state: Schema.Literal("blocked"),
    reason: Schema.Literals(["uncommitted-changes", "local-commits", "diverged"]),
    count: CommitCount,
    newestSubject: CommitSubject,
  }),
  Schema.Struct({ state: Schema.Literal("applied") }),
]);
export type NightshiftSourceUpdateState = typeof NightshiftSourceUpdateState.Type;

export const NightshiftSourceUpdateStatus = Schema.Struct({
  update: NightshiftSourceUpdateState,
  busy: Schema.Literals(["idle", "checking", "applying"]),
  /** The last check that reached `origin`. */
  lastCheckedAt: Schema.NullOr(IsoDateTime),
});
export type NightshiftSourceUpdateStatus = typeof NightshiftSourceUpdateStatus.Type;

export const NightshiftSourceUpdateInput = Schema.Struct({
  action: Schema.Literals(["check", "apply"]),
});
export type NightshiftSourceUpdateInput = typeof NightshiftSourceUpdateInput.Type;
