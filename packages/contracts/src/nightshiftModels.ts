import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId } from "./baseSchemas.ts";

/** Every limit of the sandbox and the models library, shared by the server and the inspector. */
export const NIGHTSHIFT_MODEL_LIMITS = {
  name: 80,
  prompt: 1000,
  change: 300,
  artDirection: 600,
  sentPrompt: 2000,
  rawReply: 2048,
  dailyCap: 30,
  concurrentJobs: 2,
  models: 50,
  versionsShown: 20,
  attributes: 30,
} as const;

const Id = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(128));
const Name = Schema.String.check(Schema.isMaxLength(256));
const StudioText = Schema.String.check(Schema.isMaxLength(1024));
const Text = Schema.String.check(Schema.isMaxLength(4000));
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const VersionNumber = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const Pixels = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 16384 }));
// Plain text on one line: no control characters or line separators.
const PlainText = (max: number) =>
  Schema.String.check(
    Schema.isMaxLength(max),
    Schema.isPattern(/^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]*$/),
  );
const Prompt = (max: number) => Schema.String.check(Schema.isMaxLength(max));

/** The scratch place Nightshift may build in, by the same identity a game binding keeps. */
export const NightshiftSandbox = Schema.Struct({
  studioId: Name,
  name: Name,
  file: Schema.optionalKey(StudioText),
  placeId: Schema.optionalKey(Name),
  designatedAt: IsoDateTime,
});
export type NightshiftSandbox = typeof NightshiftSandbox.Type;

export const NightshiftModelKind = Schema.Literals(["procedural", "mesh"]);
export type NightshiftModelKind = typeof NightshiftModelKind.Type;

export const NightshiftModelState = Schema.Literals(["generating", "ready", "failed", "unknown"]);
export type NightshiftModelState = typeof NightshiftModelState.Type;

const Side = Schema.Finite.check(Schema.isBetween({ minimum: 0.05, maximum: 2048 }));
export const NightshiftModelSize = Schema.Struct({ x: Side, y: Side, z: Side });
export type NightshiftModelSize = typeof NightshiftModelSize.Type;
const MaxTriangles = Schema.Int.check(Schema.isBetween({ minimum: 12, maximum: 20000 }));

/** `models/<id>/model.json`. */
export const NightshiftModel = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  id: Id,
  name: PlainText(NIGHTSHIFT_MODEL_LIMITS.name).check(Schema.isNonEmpty()),
  kind: NightshiftModelKind,
  createdAt: IsoDateTime,
  currentVersion: VersionNumber,
});
export type NightshiftModel = typeof NightshiftModel.Type;

/** One angled picture of a version, named by Nightshift. */
export const NightshiftModelView = Schema.Struct({
  name: Schema.Literals(["north-east", "south-east", "south-west", "north-west"]),
  file: Schema.String.check(Schema.isPattern(/^[a-z-]{1,32}\.(png|jpg)$/)),
  width: Pixels,
  height: Pixels,
});
export type NightshiftModelView = typeof NightshiftModelView.Type;

/** `models/<id>/versions/<n>/version.json`; never rewritten once `ready`. */
export const NightshiftModelVersion = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  modelId: Id,
  version: VersionNumber,
  basePrompt: Prompt(NIGHTSHIFT_MODEL_LIMITS.prompt),
  changes: Schema.Array(Prompt(NIGHTSHIFT_MODEL_LIMITS.change)).check(Schema.isMaxLength(200)),
  // Exactly what was sent to Studio.
  prompt: Prompt(NIGHTSHIFT_MODEL_LIMITS.sentPrompt),
  parameters: Schema.Struct({
    size: Schema.optionalKey(NightshiftModelSize),
    maxTriangles: Schema.optionalKey(MaxTriangles),
  }),
  tool: Schema.Literals(["generate_procedural_model", "generate_mesh", "generate_texture"]),
  textureOnly: Schema.optionalKey(Schema.Literal(true)),
  textureText: Schema.optionalKey(Prompt(NIGHTSHIFT_MODEL_LIMITS.change)),
  jobId: Schema.optionalKey(Id),
  state: NightshiftModelState,
  error: Schema.optionalKey(Text),
  // Only ever taken from Studio's reply; plain text, never a file name.
  instancePath: Schema.optionalKey(StudioText),
  // The generation Studio tagged the instance with, when it was found by it.
  generationId: Schema.optionalKey(Id),
  // Its own spot in the sandbox, assigned once and never reused; or why it could not be moved.
  pad: Schema.optionalKey(Count),
  padNote: Schema.optionalKey(Text),
  rawReply: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2048))),
  generatedBy: Schema.Literals(["user", "agent"]),
  studioId: Name,
  startedAt: IsoDateTime,
  finishedAt: Schema.optionalKey(IsoDateTime),
  views: Schema.Array(NightshiftModelView).check(Schema.isMaxLength(4)),
  viewsNote: Schema.optionalKey(Text),
  // The generated instance's own attributes (not `RBX_`), as Studio reported them: plain text.
  attributes: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: PlainText(100), value: PlainText(200) })).check(
      Schema.isMaxLength(NIGHTSHIFT_MODEL_LIMITS.attributes),
    ),
  ),
});
export type NightshiftModelVersion = typeof NightshiftModelVersion.Type;

/** What the inspector and agents see of the sandbox and the library. */
export const NightshiftModelsState = Schema.Struct({
  sandbox: Schema.NullOr(NightshiftSandbox),
  // Checked against the last session list, as the game binding is.
  sandboxStatus: Schema.Literals(["none", "ok", "stale", "mismatch", "unknown"]),
  sandboxMode: Schema.optionalKey(Name),
  // The absolute `.nightshift/models` folder on the server's machine.
  folder: Schema.String,
  artDirection: Prompt(NIGHTSHIFT_MODEL_LIMITS.artDirection),
  generationsToday: Count,
  dailyCap: Count,
  // Jobs this server process is polling, across projects.
  running: Count,
  // Newest first; each with its newest versions, newest first.
  models: Schema.Array(
    Schema.Struct({
      model: NightshiftModel,
      versions: Schema.Array(NightshiftModelVersion).check(
        Schema.isMaxLength(NIGHTSHIFT_MODEL_LIMITS.versionsShown),
      ),
      versionCount: Count,
    }),
  ).check(Schema.isMaxLength(NIGHTSHIFT_MODEL_LIMITS.models)),
});
export type NightshiftModelsState = typeof NightshiftModelsState.Type;

const command = <const Type extends string, Fields extends Schema.Struct.Fields>(
  type: Type,
  fields: Fields,
) => Schema.Struct({ type: Schema.Literal(type), projectId: ProjectId, ...fields });

// `expectedPrompt` is the prompt the owner was shown; the server refuses if its own differs.
const ExpectedPrompt = Prompt(NIGHTSHIFT_MODEL_LIMITS.sentPrompt);

export const NightshiftModelCommands = [
  command("designateSandbox", { studioId: Name }),
  command("clearSandbox", {}),
  command("setArtDirection", { text: Prompt(NIGHTSHIFT_MODEL_LIMITS.artDirection) }),
  command("generateModel", {
    name: PlainText(NIGHTSHIFT_MODEL_LIMITS.name).check(Schema.isNonEmpty()),
    kind: NightshiftModelKind,
    prompt: Prompt(NIGHTSHIFT_MODEL_LIMITS.prompt).check(Schema.isNonEmpty()),
    size: Schema.optionalKey(NightshiftModelSize),
    maxTriangles: Schema.optionalKey(MaxTriangles),
    expectedPrompt: ExpectedPrompt,
  }),
  command("changeModel", {
    modelId: Id,
    change: Prompt(NIGHTSHIFT_MODEL_LIMITS.change).check(Schema.isNonEmpty()),
    expectedPrompt: ExpectedPrompt,
  }),
  command("retextureModel", {
    modelId: Id,
    version: VersionNumber,
    text: Prompt(NIGHTSHIFT_MODEL_LIMITS.change).check(Schema.isNonEmpty()),
    expectedPrompt: ExpectedPrompt,
  }),
  command("useModelVersion", { modelId: Id, version: VersionNumber }),
  // Moves every found version without a spot to its own, then takes its pictures again.
  command("arrangeModels", {}),
  // Takes one version's pictures again where it stands, replacing its pictures and note.
  command("retakeModelPictures", { modelId: Id, version: VersionNumber }),
] as const;
