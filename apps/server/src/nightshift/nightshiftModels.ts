import {
  NIGHTSHIFT_MODEL_LIMITS,
  NightshiftModel,
  NightshiftModelVersion,
  NightshiftProjectConfig,
  NightshiftSandbox,
  type NightshiftCommand,
  type NightshiftError,
  type NightshiftModelsState,
  type NightshiftModelView,
  type ProjectId,
} from "@t3tools/contracts";
import type * as KeyedLock from "@t3tools/shared/KeyedLock";
import {
  EXECUTE_LUAU,
  GENERATION_NAME,
  padPosition,
} from "@t3tools/shared/nightshift/fixedScripts";
import { composeModelPrompt, isSamePlace } from "@t3tools/shared/nightshift/models";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import type * as NightshiftStore from "./NightshiftStore.ts";
import { FILE_ID, fail, orStorage, requireFileId, type Read } from "./NightshiftStore.ts";
import type { NightshiftStudio } from "./NightshiftStudio.ts";
import { prepareTarget } from "./nightshiftMedia.ts";
import { appendLog } from "./nightshiftPaths.ts";
import {
  NO_BOUNDS,
  asBinding,
  generationFrom,
  instancePathFrom,
  jobIdFrom,
  jobStatusFrom,
  type SandboxGuard,
} from "./studioSandbox.ts";

type Store = Effect.Success<typeof NightshiftStore.make>;
type ModelCommand = Extract<
  NightshiftCommand,
  {
    type:
      | "designateSandbox"
      | "clearSandbox"
      | "setArtDirection"
      | "generateModel"
      | "changeModel"
      | "retextureModel"
      | "useModelVersion"
      | "arrangeModels"
      | "retakeModelPictures";
  }
>;

const SANDBOX_FILE = "sandbox.json";
const STYLE_FILE = "style.json";
const GENERATION_FILE = "generation.json";
const LOG_FILE = "sandbox-log.jsonl";
const PADS_FILE = "pads.json";
const MODELS = "models";
const VERSION_DIR = /^[1-9][0-9]{0,5}$/;
export const INTERRUPTED = "Generation was interrupted. Check the sandbox place in Studio.";
const NOT_MOVED = "Could not move this version to its own spot";
const NO_SANDBOX = "Mark a sandbox place in the Studio tab first.";
// `wait_job_finished` waits at most this long per call (Studio caps outside clients at 45 s);
// shorter than the 10 s request timeout, so a poll never drops the connection.
const WAIT_SECONDS = 5;
const POLL_GAP = "2 seconds";
// About 30 minutes of polls before Nightshift stops waiting.
const MAX_POLLS = 250;
const LOG_ARGUMENT_CHARS = 2000;

const StyleFile = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  artDirection: Schema.String.check(Schema.isMaxLength(NIGHTSHIFT_MODEL_LIMITS.artDirection)),
});
const GenerationFile = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  dailyCap: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })),
  day: Schema.String.check(Schema.isMaxLength(10)),
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

// The next pad to hand out; it only grows, so no two versions ever share a spot.
const PadsFile = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  next: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

const modelPath = (modelId: string) => `${MODELS}/${modelId}/model.json`;
const versionFolder = (modelId: string, version: number) =>
  `${MODELS}/${modelId}/versions/${version}`;
const versionPath = (modelId: string, version: number) =>
  `${versionFolder(modelId, version)}/version.json`;

// Each logged string argument is capped, so a long prompt cannot grow the log without bound.
const loggedArguments = (args: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(args).map(([key, value]) => [
      key,
      typeof value === "string" ? value.slice(0, LOG_ARGUMENT_CHARS) : value,
    ]),
  );

/** A sandbox log line's result: what Studio answered, or the refusal before anything was sent. */
const outcome = <A extends { readonly studioId: string }>(
  guard: SandboxGuard,
  result: Exit.Exit<A, NightshiftError>,
  describe: (value: A) => { readonly result: string; readonly summary: string },
) =>
  Exit.isSuccess(result)
    ? { session: result.value.studioId, ...describe(result.value) }
    : {
        result: "refused",
        session: guard.sandbox.studioId,
        summary: result.cause.toString().slice(0, 300),
      };

/**
 * The sandbox and the models library: designating the sandbox, every write to it (each one
 * checked and logged), the generation jobs this process polls, and their pictures.
 */
export const make = (deps: {
  readonly store: Store;
  readonly studio: NightshiftStudio["Service"];
  readonly lock: KeyedLock.KeyedLock<ProjectId>;
  readonly signalFor: (projectId: ProjectId) => Effect.Effect<PubSub.PubSub<void>>;
  readonly scope: Scope.Scope;
}) => {
  const { store, studio, lock } = deps;
  // Jobs polled by this process; a `generating` version missing here was cut off by a restart.
  const running = new Set<string>();
  const keyOf = (root: string, modelId: string, version: number) =>
    JSON.stringify([root, modelId, version]);

  const readSandbox = (root: string) => store.readJson(root, SANDBOX_FILE, NightshiftSandbox);
  const readArtDirection = (root: string) =>
    store
      .readJson(root, STYLE_FILE, StyleFile)
      .pipe(Effect.map((read) => ({ text: read.value?.artDirection ?? "", read })));
  const readGeneration = (root: string, today: string) =>
    store.readJson(root, GENERATION_FILE, GenerationFile).pipe(
      Effect.map((read) => ({
        read,
        dailyCap: read.value?.dailyCap ?? NIGHTSHIFT_MODEL_LIMITS.dailyCap,
        today: read.value?.day === today ? read.value.count : 0,
      })),
    );

  /** The sandbox and game as they are on disk now; every write is checked against these. */
  const currentGuard = Effect.fn("NightshiftModels.currentGuard")(function* (root: string) {
    const sandbox = yield* readSandbox(root);
    if (!sandbox.value) return yield* fail("binding-stale", NO_SANDBOX);
    const project = yield* store.readJson(root, "project.json", NightshiftProjectConfig);
    if (!project.value) {
      return yield* fail("storage", "project.json could not be read, so nothing is written.");
    }
    return { sandbox: sandbox.value, game: project.value.studioBinding } satisfies SandboxGuard;
  });

  /** One sandbox write, appended to the log with its result whether it was sent or refused. */
  const sandboxCall = Effect.fn("NightshiftModels.sandboxCall")(function* (
    root: string,
    guard: SandboxGuard,
    tool: string,
    args: Record<string, unknown>,
  ) {
    const result = yield* Effect.exit(studio.sandboxWrite(guard, tool, args));
    yield* logSandbox(
      root,
      tool,
      args,
      outcome(guard, result, (value) => ({
        result: value.ok ? "ok" : "error",
        summary: value.text.slice(0, 300),
      })),
    );
    return yield* result;
  });

  const logSandbox = Effect.fn("NightshiftModels.logSandbox")(function* (
    root: string,
    tool: string,
    args: Record<string, unknown>,
    entry: ReturnType<typeof outcome>,
  ) {
    const at = DateTime.formatIso(yield* DateTime.now);
    yield* appendLog(store, root, LOG_FILE, {
      at,
      tool,
      arguments: loggedArguments(args),
      ...entry,
    });
  });

  /** Hands out the next pad; called under the project lock. */
  const reservePad = Effect.fn("NightshiftModels.reservePad")(function* (root: string) {
    const read = yield* store.readJson(root, PADS_FILE, PadsFile);
    if (read.problem) {
      return yield* fail("storage", `.nightshift/${PADS_FILE} could not be read. Fix it first.`);
    }
    const slot = read.value?.next ?? 0;
    yield* store.writeJson(root, PADS_FILE, {
      schemaVersion: 1,
      next: slot + 1,
    } satisfies typeof PadsFile.Type);
    return slot;
  });

  /**
   * Moves one generated model, found by its name and generation id, to pad `slot` with the fixed
   * arrange script, logged in the sandbox log. The version's patch: its pad, or why not. A
   * refusal by the sandbox guard fails.
   */
  const arrange = Effect.fn("NightshiftModels.arrange")(function* (
    root: string,
    guard: SandboxGuard,
    target: { readonly path: string; readonly generationId: string },
    slot: number,
  ) {
    const name = target.path.slice("Workspace.".length);
    if (!target.path.startsWith("Workspace.") || !GENERATION_NAME.test(name)) {
      return { padNote: `${NOT_MOVED}: its name cannot be sent to Studio` };
    }
    const payload = { name, generationId: target.generationId, ...padPosition(slot) };
    const result = yield* Effect.exit(studio.sandboxArrange(guard, payload));
    yield* logSandbox(
      root,
      EXECUTE_LUAU,
      { script: "arrange", ...payload },
      outcome(guard, result, (value) =>
        value.ok
          ? {
              result: value.reply.found ? "ok" : "not-found",
              summary: JSON.stringify(value.reply).slice(0, 300),
            }
          : { result: "error", summary: value.text.slice(0, 300) },
      ),
    );
    const sent = yield* result;
    if (!sent.ok) return { padNote: `${NOT_MOVED}: ${sent.text}`.slice(0, 500) };
    if (!sent.reply.found) {
      return {
        padNote: `${NOT_MOVED}: Studio found no model named ${name} with this generation id in Workspace`,
      };
    }
    return { pad: slot };
  });

  const readVersion = (root: string, modelId: string, version: number) =>
    store.readJson(root, versionPath(modelId, version), NightshiftModelVersion).pipe(
      Effect.map((read) =>
        read.value && (read.value.modelId !== modelId || read.value.version !== version)
          ? {
              problem: {
                path: `.nightshift/${versionPath(modelId, version)}`,
                reason: "Its model or version does not match its folder.",
              },
            }
          : read,
      ),
    );

  const readModel = (root: string, modelId: string) =>
    store.readJson(root, modelPath(modelId), NightshiftModel).pipe(
      Effect.map((read): Read<NightshiftModel> =>
        read.value && read.value.id !== modelId
          ? {
              problem: {
                path: `.nightshift/${modelPath(modelId)}`,
                reason: "Its id does not match its folder.",
              },
            }
          : read,
      ),
    );

  /** A model's version numbers, newest first. */
  const versionNumbers = Effect.fn("NightshiftModels.versionNumbers")(function* (
    root: string,
    modelId: string,
  ) {
    const folder = yield* store.resolve(root, `${MODELS}/${modelId}/versions`);
    if (!(yield* store.fs.exists(folder))) return [];
    return (yield* store.fs.readDirectory(folder))
      .filter((name) => VERSION_DIR.test(name))
      .map(Number)
      .sort((a, b) => b - a);
  }, orStorage("Could not list a model's versions."));

  // A job this process is not polling can never finish: it was cut off by a restart.
  const derive = (root: string, version: NightshiftModelVersion): NightshiftModelVersion =>
    version.state === "generating" && !running.has(keyOf(root, version.modelId, version.version))
      ? { ...version, state: "unknown", error: INTERRUPTED }
      : version;

  /** The models part of the snapshot, with any damaged file as a problem. */
  const read = Effect.fn("NightshiftModels.read")(
    function* (root: string, now: string) {
      const [sandbox, art, generation] = yield* Effect.all([
        readSandbox(root),
        readArtDirection(root),
        readGeneration(root, now.slice(0, 10)),
      ]);
      const folder = yield* store.resolve(root, MODELS);
      const ids = (yield* store.fs.exists(folder))
        ? (yield* store.fs.readDirectory(folder)).filter((name) => FILE_ID.test(name))
        : [];
      const modelReads = yield* Effect.forEach(ids, (id) => readModel(root, id), {
        concurrency: 8,
      });
      const models = modelReads
        .flatMap((entry) => (entry.value ? [entry.value] : []))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
        .slice(0, NIGHTSHIFT_MODEL_LIMITS.models);
      const withVersions = yield* Effect.forEach(
        models,
        (model) =>
          Effect.gen(function* () {
            const numbers = yield* versionNumbers(root, model.id);
            const reads = yield* Effect.forEach(
              numbers.slice(0, NIGHTSHIFT_MODEL_LIMITS.versionsShown),
              (number) => readVersion(root, model.id, number),
            );
            return {
              entry: {
                model,
                versions: reads.flatMap((entry) =>
                  entry.value ? [derive(root, entry.value)] : [],
                ),
                versionCount: numbers.length,
              },
              reads,
            };
          }),
        { concurrency: 4 },
      );
      const designated = sandbox.value ?? null;
      const studioState = designated ? yield* studio.describe(asBinding(designated)) : undefined;
      const mode = designated
        ? studioState?.studios.find((session) => session.id === designated.studioId)?.mode
        : undefined;
      const state: NightshiftModelsState = {
        sandbox: designated,
        sandboxStatus: studioState?.bindingStatus ?? "none",
        ...(mode === undefined ? {} : { sandboxMode: mode }),
        folder,
        artDirection: art.text,
        generationsToday: generation.today,
        dailyCap: generation.dailyCap,
        running: running.size,
        models: withVersions.map(({ entry }) => entry),
      };
      return {
        state,
        reads: [
          sandbox,
          art.read,
          generation.read,
          ...modelReads,
          ...withVersions.flatMap(({ reads }) => reads),
        ],
      };
    },
    (effect) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Nightshift could not list the models", cause).pipe(
            Effect.as({
              state: undefined,
              reads: [{ problem: { path: ".nightshift/models/", reason: "Could not be listed." } }],
            }),
          ),
        ),
      ),
  );

  /** Writes a finished job's record under the project lock, unless it already finished. */
  const finish = Effect.fn("NightshiftModels.finish")(function* (
    root: string,
    projectId: ProjectId,
    modelId: string,
    version: number,
    patch: Partial<NightshiftModelVersion>,
  ) {
    yield* lock.withLock(
      projectId,
      Effect.gen(function* () {
        const current = (yield* readVersion(root, modelId, version)).value;
        if (!current || current.state !== "generating") return;
        const finishedAt = DateTime.formatIso(yield* DateTime.now);
        yield* store.writeJson(root, versionPath(modelId, version), {
          ...current,
          ...patch,
          finishedAt,
        } satisfies NightshiftModelVersion);
        // A new version that came out well becomes the one in use.
        const model = (yield* readModel(root, modelId)).value;
        if (patch.state === "ready" && model && model.currentVersion < version) {
          yield* store.writeJson(root, modelPath(modelId), { ...model, currentVersion: version });
        }
        yield* PubSub.publish(yield* deps.signalFor(projectId), undefined);
      }),
    );
  });

  /**
   * Pictures of a completed job's instance, stored in its version folder; a note when there are
   * none. A path worked out from a generation is kept only once Studio confirmed its id.
   * `strict` fails on a refusal or a lost connection instead of noting it.
   */
  const pictures = Effect.fn("NightshiftModels.pictures")(function* (
    root: string,
    guard: SandboxGuard,
    modelId: string,
    version: number,
    target: { readonly path: string; readonly generationId?: string } | undefined,
    strict = false,
  ) {
    if (target === undefined) return { views: [], viewsNote: NO_BOUNDS };
    const taken = yield* studio.sandboxPictures(guard, target.path, target.generationId).pipe(
      Effect.catch((error) =>
        strict
          ? Effect.fail(error)
          : Effect.succeed({
              found: target.generationId === undefined,
              shots: [],
              note:
                target.generationId === undefined
                  ? `No pictures: ${error.detail}`.slice(0, 500)
                  : NO_BOUNDS,
              attributes: [],
            }),
      ),
    );
    if (taken.shots.length > 0) {
      yield* store.fs
        .remove(yield* store.resolve(root, `${versionFolder(modelId, version)}/views`), {
          recursive: true,
          force: true,
        })
        .pipe(orStorage("Could not replace the earlier pictures."));
    }
    const views: NightshiftModelView[] = [];
    for (const shot of taken.shots) {
      if (shot.name === "top") continue;
      const file = `${shot.name}.${shot.extension}`;
      const target = yield* prepareTarget(
        store,
        root,
        `${versionFolder(modelId, version)}/views/${file}`,
      );
      yield* store.fs
        .writeFile(target, shot.bytes)
        .pipe(orStorage("A picture could not be saved."));
      views.push({ name: shot.name, file, width: shot.width, height: shot.height });
    }
    return {
      views,
      ...(taken.found ? { instancePath: target.path } : {}),
      ...(taken.note === undefined ? {} : { viewsNote: taken.note }),
      ...(taken.attributes.length === 0 ? {} : { attributes: taken.attributes }),
    };
  });

  const complete = Effect.fn("NightshiftModels.complete")(function* (
    root: string,
    projectId: ProjectId,
    guard: SandboxGuard,
    modelId: string,
    version: number,
    reply: string,
  ) {
    const named = instancePathFrom(reply);
    const generated = named === undefined ? generationFrom(reply) : undefined;
    // Before the pictures, so they are taken around the model at its own spot.
    const placed = generated
      ? yield* lock.withLock(projectId, reservePad(root)).pipe(
          Effect.flatMap((slot) =>
            arrange(root, guard, { path: generated.path, generationId: generated.id }, slot),
          ),
          Effect.catch((error) =>
            Effect.succeed({ padNote: `${NOT_MOVED}: ${error.detail}`.slice(0, 500) }),
          ),
        )
      : {};
    const taken = yield* pictures(
      root,
      guard,
      modelId,
      version,
      named !== undefined
        ? { path: named }
        : generated && { path: generated.path, generationId: generated.id },
    );
    yield* finish(root, projectId, modelId, version, {
      state: "ready",
      rawReply: reply.slice(0, NIGHTSHIFT_MODEL_LIMITS.rawReply),
      ...taken,
      ...placed,
      ...(generated && taken.instancePath !== undefined ? { generationId: generated.id } : {}),
    });
  });

  /** Polls one job until Studio says it ended; anything it cannot read ends it as `unknown`. */
  const poll = Effect.fn("NightshiftModels.poll")(
    function* (
      root: string,
      projectId: ProjectId,
      modelId: string,
      version: number,
      jobId: string | null,
      firstReply: string,
    ) {
      if (jobId === null) {
        return yield* complete(
          root,
          projectId,
          yield* currentGuard(root),
          modelId,
          version,
          firstReply,
        );
      }
      for (let attempt = 0; attempt < MAX_POLLS; attempt++) {
        const guard = yield* currentGuard(root);
        const reply = yield* sandboxCall(root, guard, "wait_job_finished", {
          jobId,
          timeout: WAIT_SECONDS,
        });
        const end = (patch: Partial<NightshiftModelVersion>) =>
          finish(root, projectId, modelId, version, {
            rawReply: reply.text.slice(0, NIGHTSHIFT_MODEL_LIMITS.rawReply),
            ...patch,
          });
        if (!reply.ok) {
          return yield* end({
            state: "unknown",
            error: `Studio could not report the job: ${reply.text}`.slice(0, 500),
          });
        }
        const status = jobStatusFrom(reply.text);
        if (status === "running") {
          yield* Effect.sleep(POLL_GAP);
          continue;
        }
        if (status === "completed") {
          return yield* complete(root, projectId, guard, modelId, version, reply.text);
        }
        return yield* end(
          status === "unknown"
            ? {
                state: "unknown",
                error: "Studio's reply could not be read. Check the sandbox place in Studio.",
              }
            : {
                state: "failed",
                error: `Studio reported the job ${status}: ${reply.text}`.slice(0, 500),
              },
        );
      }
      return yield* finish(root, projectId, modelId, version, {
        state: "unknown",
        error:
          "Nightshift stopped waiting after about 30 minutes. Check the sandbox place in Studio.",
      });
    },
    (effect, root, projectId, modelId, version) =>
      effect.pipe(
        Effect.catch((error: NightshiftError) =>
          finish(root, projectId, modelId, version, {
            state: "unknown",
            error: `Nightshift stopped checking the job: ${error.detail}`.slice(0, 500),
          }),
        ),
        Effect.ignore({ log: true }),
        Effect.ensuring(Effect.sync(() => running.delete(keyOf(root, modelId, version)))),
      ),
  );

  /**
   * Sends one generation to the sandbox and records it as a new version. A refusal writes
   * nothing; once sent, the version records what Studio answered and a job is polled.
   */
  const generate = Effect.fn("NightshiftModels.generate")(function* (
    root: string,
    projectId: ProjectId,
    now: string,
    model: NightshiftModel & { readonly isNew: boolean },
    version: Omit<
      NightshiftModelVersion,
      "schemaVersion" | "state" | "studioId" | "startedAt" | "views" | "generatedBy"
    >,
    args: Record<string, unknown>,
  ) {
    if (version.prompt.length > NIGHTSHIFT_MODEL_LIMITS.sentPrompt) {
      return yield* fail(
        "invalid-input",
        `The prompt is ${version.prompt.length} characters; at most ${NIGHTSHIFT_MODEL_LIMITS.sentPrompt} can be sent. Shorten the prompt, the changes or the art direction.`,
      );
    }
    const guard = yield* currentGuard(root);
    if (running.size >= NIGHTSHIFT_MODEL_LIMITS.concurrentJobs) {
      return yield* fail(
        "invalid-input",
        `${NIGHTSHIFT_MODEL_LIMITS.concurrentJobs} generations are already running. Wait for one to finish.`,
      );
    }
    const today = now.slice(0, 10);
    const generation = yield* readGeneration(root, today);
    if (generation.read.problem) {
      return yield* fail(
        "storage",
        `.nightshift/${GENERATION_FILE} could not be read. Fix it first.`,
      );
    }
    if (generation.today >= generation.dailyCap) {
      return yield* fail(
        "invalid-input",
        `All ${generation.dailyCap} generations for today are used. The count starts again at midnight UTC.`,
      );
    }
    const key = keyOf(root, model.id, version.version);
    running.add(key);
    let polling = false;
    yield* Effect.gen(function* () {
      const reply = yield* sandboxCall(root, guard, version.tool, args);
      // Counted once sent: Studio may have started work even if it answered with an error.
      yield* store.writeJson(root, GENERATION_FILE, {
        schemaVersion: 1,
        dailyCap: generation.dailyCap,
        day: today,
        count: generation.today + 1,
      } satisfies typeof GenerationFile.Type);
      const { isNew, ...stored } = model;
      if (isNew) yield* store.writeJson(root, modelPath(model.id), stored);
      const jobId = reply.ok ? jobIdFrom(reply.text) : undefined;
      // A reply without a job id but with an instance path or a generation finished at once.
      const done =
        reply.ok &&
        jobId === undefined &&
        (instancePathFrom(reply.text) !== undefined || generationFrom(reply.text) !== undefined);
      const record: { -readonly [K in keyof NightshiftModelVersion]: NightshiftModelVersion[K] } = {
        schemaVersion: 1,
        ...version,
        ...(jobId === undefined ? {} : { jobId }),
        state: !reply.ok ? "failed" : jobId !== undefined || done ? "generating" : "unknown",
        ...(!reply.ok
          ? { error: reply.text.slice(0, 500) }
          : jobId === undefined && !done
            ? {
                error:
                  "Studio's reply did not include a job id. Check the sandbox place in Studio.",
              }
            : {}),
        rawReply: reply.text.slice(0, NIGHTSHIFT_MODEL_LIMITS.rawReply),
        generatedBy: "user",
        studioId: reply.studioId,
        startedAt: now,
        views: [],
      };
      if (record.state !== "generating") record.finishedAt = now;
      yield* store.writeJson(root, versionPath(model.id, version.version), record);
      if (record.state === "generating") {
        polling = true;
        yield* poll(root, projectId, model.id, version.version, jobId ?? null, reply.text).pipe(
          Effect.forkIn(deps.scope),
        );
      }
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (!polling) running.delete(key);
        }),
      ),
    );
  });

  const nextVersion = (root: string, modelId: string) =>
    versionNumbers(root, modelId).pipe(Effect.map((numbers) => (numbers[0] ?? 0) + 1));

  const requireModel = Effect.fn("NightshiftModels.requireModel")(function* (
    root: string,
    modelId: string,
  ) {
    yield* requireFileId(modelId);
    const found = yield* readModel(root, modelId);
    if (found.problem) return yield* fail("storage", `${found.problem.path} could not be read.`);
    if (!found.value) return yield* fail("invalid-input", "That model is not in the library.");
    return found.value;
  });

  const requireVersion = Effect.fn("NightshiftModels.requireVersion")(function* (
    root: string,
    modelId: string,
    version: number,
  ) {
    const found = yield* readVersion(root, modelId, version);
    if (found.problem) return yield* fail("storage", `${found.problem.path} could not be read.`);
    if (!found.value) return yield* fail("invalid-input", `Version ${version} does not exist.`);
    return derive(root, found.value);
  });

  const checkShown = (prompt: string, expected: string) =>
    prompt === expected
      ? Effect.void
      : fail(
          "invalid-input",
          "The prompt changed since it was shown (the art direction or the model was edited). Review it and send again.",
        );

  /**
   * `Give every version its own spot`: each ready version found by its generation and without a
   * pad is moved to the next one and its pictures are taken again. Runs under the project lock.
   */
  const arrangeAll = Effect.fn("NightshiftModels.arrangeAll")(function* (root: string) {
    const guard = yield* currentGuard(root);
    const folder = yield* store.resolve(root, MODELS);
    const ids = (yield* store.fs.exists(folder).pipe(orStorage("Could not list the models.")))
      ? (yield* store.fs
          .readDirectory(folder)
          .pipe(orStorage("Could not list the models."))).filter((name) => FILE_ID.test(name))
      : [];
    for (const modelId of ids) {
      for (const number of yield* versionNumbers(root, modelId)) {
        const version = (yield* readVersion(root, modelId, number)).value;
        if (!version || version.state !== "ready" || version.pad !== undefined) continue;
        // Versions made before ids were stored still carry the generation in Studio's reply.
        const generation = generationFrom(version.rawReply ?? "");
        const generationId =
          version.generationId ??
          (generation?.path === version.instancePath ? generation?.id : undefined);
        if (version.instancePath === undefined || generationId === undefined) continue;
        const target = { path: version.instancePath, generationId };
        const placed = yield* arrange(root, guard, target, yield* reservePad(root));
        const taken = "pad" in placed ? yield* pictures(root, guard, modelId, number, target) : {};
        const { padNote: _note, viewsNote, ...rest } = version;
        yield* store.writeJson(root, versionPath(modelId, number), {
          ...rest,
          ...("pad" in placed || viewsNote === undefined ? {} : { viewsNote }),
          generationId,
          ...taken,
          ...placed,
        } satisfies NightshiftModelVersion);
      }
    }
  });

  const run = Effect.fn("NightshiftModels.run")(function* (
    root: string,
    projectId: ProjectId,
    project: NightshiftProjectConfig,
    command: ModelCommand,
    now: string,
    newId: Effect.Effect<string>,
  ) {
    switch (command.type) {
      case "designateSandbox": {
        const session = yield* studio.session(command.studioId);
        if (
          project.studioBinding &&
          isSamePlace({ ...session, studioId: session.id }, project.studioBinding)
        ) {
          return yield* fail(
            "wrong-place",
            "That is the bound game place. Mark a scratch place as the sandbox, not your game.",
          );
        }
        return yield* store.writeJson(root, SANDBOX_FILE, {
          studioId: session.id,
          name: session.name,
          ...(session.file === undefined ? {} : { file: session.file }),
          ...(session.placeId === undefined ? {} : { placeId: session.placeId }),
          designatedAt: now,
        } satisfies NightshiftSandbox);
      }
      case "clearSandbox":
        return yield* store.remove(root, SANDBOX_FILE);
      case "setArtDirection":
        return yield* store.writeJson(root, STYLE_FILE, {
          schemaVersion: 1,
          artDirection: command.text.trim(),
        } satisfies typeof StyleFile.Type);
      case "useModelVersion": {
        const model = yield* requireModel(root, command.modelId);
        const version = yield* requireVersion(root, model.id, command.version);
        if (version.state !== "ready") {
          return yield* fail("invalid-input", "Only a ready version can be used.");
        }
        return yield* store.writeJson(root, modelPath(model.id), {
          ...model,
          currentVersion: version.version,
        } satisfies NightshiftModel);
      }
      case "generateModel": {
        const name = command.name.trim();
        if (name.length === 0) return yield* fail("invalid-input", "Give the model a name.");
        const id = yield* newId;
        const art = yield* readArtDirection(root);
        const prompt = composeModelPrompt(command.prompt, [], art.text);
        yield* checkShown(prompt, command.expectedPrompt);
        const parameters =
          command.kind === "mesh"
            ? {
                ...(command.size === undefined ? {} : { size: command.size }),
                ...(command.maxTriangles === undefined
                  ? {}
                  : { maxTriangles: command.maxTriangles }),
              }
            : {};
        return yield* generate(
          root,
          projectId,
          now,
          {
            schemaVersion: 1,
            id,
            name,
            kind: command.kind,
            createdAt: now,
            currentVersion: 1,
            isNew: true,
          },
          {
            modelId: id,
            version: 1,
            basePrompt: command.prompt.trim(),
            changes: [],
            prompt,
            parameters,
            tool: command.kind === "mesh" ? "generate_mesh" : "generate_procedural_model",
          },
          generateArgs(command.kind, prompt, parameters),
        );
      }
      case "changeModel": {
        const model = yield* requireModel(root, command.modelId);
        const base = yield* requireVersion(root, model.id, model.currentVersion);
        const changes = [...base.changes, command.change.trim()];
        const art = yield* readArtDirection(root);
        const prompt = composeModelPrompt(base.basePrompt, changes, art.text);
        yield* checkShown(prompt, command.expectedPrompt);
        return yield* generate(
          root,
          projectId,
          now,
          { ...model, isNew: false },
          {
            modelId: model.id,
            version: yield* nextVersion(root, model.id),
            basePrompt: base.basePrompt,
            changes,
            prompt,
            parameters: base.parameters,
            tool: model.kind === "mesh" ? "generate_mesh" : "generate_procedural_model",
          },
          generateArgs(model.kind, prompt, base.parameters),
        );
      }
      case "arrangeModels":
        return yield* arrangeAll(root);
      case "retakeModelPictures": {
        const model = yield* requireModel(root, command.modelId);
        const version = yield* requireVersion(root, model.id, command.version);
        if (version.state !== "ready" || version.instancePath === undefined) {
          return yield* fail(
            "invalid-input",
            "Pictures can be taken again only of a ready version whose instance path Studio confirmed.",
          );
        }
        const guard = yield* currentGuard(root);
        const { generationId } = version;
        const taken = yield* pictures(
          root,
          guard,
          model.id,
          version.version,
          { path: version.instancePath, ...(generationId === undefined ? {} : { generationId }) },
          true,
        );
        // No new pictures: the version keeps the ones it has, and the reason is the error.
        if (taken.views.length === 0) {
          return yield* fail("studio-failed", taken.viewsNote ?? NO_BOUNDS);
        }
        const { viewsNote: _note, ...rest } = version;
        return yield* store.writeJson(root, versionPath(model.id, version.version), {
          ...rest,
          ...taken,
        } satisfies NightshiftModelVersion);
      }
      case "retextureModel": {
        const model = yield* requireModel(root, command.modelId);
        if (model.kind !== "mesh") {
          return yield* fail("invalid-input", "Only a mesh can be re-textured.");
        }
        const source = yield* requireVersion(root, model.id, command.version);
        if (source.state !== "ready" || source.instancePath === undefined) {
          return yield* fail(
            "invalid-input",
            "Re-texture needs a ready version whose instance path Studio reported.",
          );
        }
        const text = command.text.trim();
        const art = yield* readArtDirection(root);
        const prompt = composeModelPrompt(text, [], art.text);
        yield* checkShown(prompt, command.expectedPrompt);
        return yield* generate(
          root,
          projectId,
          now,
          { ...model, isNew: false },
          {
            modelId: model.id,
            version: yield* nextVersion(root, model.id),
            basePrompt: source.basePrompt,
            changes: source.changes,
            prompt,
            parameters: source.parameters,
            tool: "generate_texture",
            textureOnly: true,
            textureText: text,
          },
          { instance_path: source.instancePath, textPrompt: prompt, async: true },
        );
      }
    }
  });

  return { read, run };
};

const generateArgs = (
  kind: NightshiftModel["kind"],
  prompt: string,
  parameters: NightshiftModelVersion["parameters"],
): Record<string, unknown> =>
  kind === "mesh" ? { textPrompt: prompt, async: true, ...parameters } : { prompt, async: true };
