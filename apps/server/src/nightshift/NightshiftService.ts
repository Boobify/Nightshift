import {
  NIGHTSHIFT_SCHEMA_VERSION,
  NightshiftChangeRecord,
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftError,
  NightshiftOverrides,
  NightshiftProjectConfig,
  NightshiftScene,
  type NightshiftCommand,
  type NightshiftCommandResult,
  type NightshiftProblem,
  type NightshiftProjectState,
  type ProjectId,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { applySceneChange } from "@t3tools/shared/nightshift/change";
import { runChecks } from "@t3tools/shared/nightshift/checks";
import { ZOO_SAMPLE_FIXTURE, sceneFromFixture } from "@t3tools/shared/nightshift/fixture";
import { recommend } from "@t3tools/shared/nightshift/recommend";
import { sceneRevision } from "@t3tools/shared/nightshift/revision";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ProjectService from "../project/ProjectService.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";

const FILE_ID = /^[A-Za-z0-9._-]{1,128}$/;
const SAMPLE_SCENE_ID = "zoo-sample";
const MAX_RUNS = 100;
const MAX_CHANGES = 50;
const MAX_PROBLEMS = 100;
const FIXTURE_RESTORE_BOUNDARY =
  "Restores use the inverse change stored in .nightshift/changes/. Git does not track this folder's media, and a Roblox place file is not restored by Git.";

const isNightshiftError = Schema.is(NightshiftError);
const fail = (reason: NightshiftError["reason"], detail: string) =>
  Effect.fail(new NightshiftError({ reason, detail: detail.slice(0, 500) }));
const requireFileId = (id: string) =>
  FILE_ID.test(id) ? Effect.void : fail("invalid-id", `'${id.slice(0, 64)}' is not a valid id.`);

/** Passes Nightshift errors through and reports anything else as storage, logging the cause. */
const orStorage =
  (detail: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catchIf(
        (cause): cause is Exclude<E, NightshiftError> => !isNightshiftError(cause),
        (cause) =>
          Effect.logWarning("Nightshift storage failed", cause).pipe(
            Effect.andThen(fail("storage", detail)),
          ),
      ),
    );

interface Read<A> {
  readonly value?: A;
  readonly problem?: NightshiftProblem;
}

const decodeText = <A>(schema: Schema.Decoder<A>, path: string, text: string): Read<A> => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { problem: { path, reason: "Not valid JSON." } };
  }
  const decoded = Schema.decodeUnknownExit(schema)(json);
  if (Exit.isSuccess(decoded)) return { value: decoded.value };
  const reason = String(decoded.cause).split("\n")[0] ?? "Does not match the expected shape.";
  return { problem: { path, reason: reason.slice(0, 200) } };
};

const newestRunFirst = (a: NightshiftCheckRun, b: NightshiftCheckRun) =>
  b.finishedAt.localeCompare(a.finishedAt) || b.id.localeCompare(a.id);
const newestChangeFirst = (a: NightshiftChangeRecord, b: NightshiftChangeRecord) =>
  b.change.createdAt.localeCompare(a.change.createdAt) || b.change.id.localeCompare(a.change.id);

export class NightshiftService extends Context.Service<
  NightshiftService,
  {
    /** The current snapshot, then a fresh one after every command for the project. */
    readonly subscribe: (
      projectId: ProjectId,
    ) => Stream.Stream<NightshiftProjectState, NightshiftError>;
    readonly execute: (
      command: NightshiftCommand,
    ) => Effect.Effect<NightshiftCommandResult, NightshiftError>;
  }
>()("t3/nightshift/NightshiftService") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const projects = yield* ProjectService.ProjectService;
  const random = yield* SecureRandom.SecureRandom;
  const lock = yield* KeyedLock.make<ProjectId>();
  // Only touched while holding the project's lock.
  const signals = new Map<ProjectId, PubSub.PubSub<void>>();

  const signalFor = Effect.fnUntraced(function* (projectId: ProjectId) {
    const existing = signals.get(projectId);
    if (existing) return existing;
    // Snapshots are re-read in full, so a slow subscriber needs only the newest signal.
    const created = yield* PubSub.sliding<void>(1);
    signals.set(projectId, created);
    return created;
  });

  const rootOf = Effect.fn("NightshiftService.rootOf")(function* (projectId: ProjectId) {
    const project = yield* projects
      .getById(projectId)
      .pipe(orStorage("Could not read the project."));
    if (Option.isNone(project)) {
      return yield* fail("project-not-found", `Project ${projectId} was not found.`);
    }
    return project.value.workspaceRoot;
  });

  // Resolves a path under .nightshift/ and refuses one that a link leads out of the workspace.
  const resolve = Effect.fn("NightshiftService.resolve")(
    function* (root: string, relativePath: string) {
      const target = yield* workspacePaths.resolveRelativePathWithinRoot({
        workspaceRoot: root,
        relativePath: `.nightshift/${relativePath}`,
      });
      const realRoot = yield* fs.realPath(root);
      let existing = target.absolutePath;
      while (!(yield* fs.exists(existing))) existing = path.dirname(existing);
      if ((yield* fs.realPath(existing)) !== path.join(realRoot, path.relative(root, existing))) {
        return yield* fail("storage", `.nightshift/${relativePath} leads outside the workspace.`);
      }
      return target.absolutePath;
    },
    (effect, _root, relativePath) =>
      orStorage(`Could not resolve .nightshift/${relativePath}.`)(effect),
  );

  const readJson = Effect.fn("NightshiftService.readJson")(
    function* <A>(root: string, relativePath: string, schema: Schema.Decoder<A>) {
      const filePath = yield* resolve(root, relativePath);
      if (!(yield* fs.exists(filePath))) return {} as Read<A>;
      return decodeText(schema, `.nightshift/${relativePath}`, yield* fs.readFileString(filePath));
    },
    (effect, _root, relativePath) =>
      orStorage(`Could not read .nightshift/${relativePath}.`)(effect),
  );

  const readAll = Effect.fn("NightshiftService.readAll")(
    function* <A>(root: string, directory: string, schema: Schema.Decoder<A>) {
      const directoryPath = yield* resolve(root, directory);
      if (!(yield* fs.exists(directoryPath))) return [] as Array<Read<A>>;
      const names = (yield* fs.readDirectory(directoryPath)).filter(
        (name) => name.endsWith(".json") && FILE_ID.test(name.slice(0, -5)),
      );
      // shortcut: every run file is read per snapshot; page or index runs once projects keep thousands.
      return yield* Effect.forEach(
        names,
        (name) => readJson(root, `${directory}/${name}`, schema),
        {
          concurrency: 8,
        },
      );
    },
    (effect, _root, directory) => orStorage(`Could not list .nightshift/${directory}.`)(effect),
  );

  const writeText = Effect.fn("NightshiftService.writeText")(
    function* (root: string, relativePath: string, contents: string) {
      const filePath = yield* resolve(root, relativePath);
      yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
      // The folders may have just been created, so check again before the write follows them.
      yield* resolve(root, relativePath);
      yield* writeFileStringAtomically({ filePath, contents }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
    },
    (effect, _root, relativePath) =>
      orStorage(`Could not write .nightshift/${relativePath}.`)(effect),
  );
  const writeJson = (root: string, relativePath: string, value: unknown) =>
    writeText(root, relativePath, `${JSON.stringify(value, null, 2)}\n`);

  const readScene = (root: string, sceneId: string) =>
    requireFileId(sceneId).pipe(
      Effect.andThen(readJson(root, `scenes/${sceneId}.json`, NightshiftScene)),
    );

  const readState = Effect.fn("NightshiftService.readState")(function* (projectId: ProjectId) {
    const root = yield* rootOf(projectId);
    const config = yield* readJson(root, "project.json", NightshiftProjectConfig);
    const project = config.value;
    if (!project?.enabled) return { enabled: false } as const;

    const activeSceneId = project.activeSceneId;
    const [rules, overrides, scene, runs, changes] = yield* Effect.all(
      [
        readJson(root, "rules.json", Schema.Array(NightshiftCheckRule)),
        readJson(root, "overrides.json", NightshiftOverrides),
        activeSceneId !== undefined && FILE_ID.test(activeSceneId)
          ? readScene(root, activeSceneId)
          : Effect.succeed({} as Read<NightshiftScene>),
        readAll(root, "runs", NightshiftCheckRun),
        readAll(root, "changes", NightshiftChangeRecord),
      ],
      { concurrency: "unbounded" },
    );
    const problems = [rules, overrides, scene, ...runs, ...changes]
      .flatMap((read) => (read.problem ? [read.problem] : []))
      .slice(0, MAX_PROBLEMS);
    const values = <A>(reads: ReadonlyArray<Read<A>>) =>
      reads.flatMap((read) => (read.value ? [read.value] : []));
    const allRuns = values(runs).sort(newestRunFirst);
    const allChanges = values(changes).sort(newestChangeFirst);
    const revision = scene.value ? sceneRevision(scene.value) : null;
    const { recommendations, hiddenCount } = recommend({
      focus: project.focus,
      scene: scene.value ?? null,
      sceneRevision: revision,
      rules: rules.value ?? [],
      runs: allRuns,
      changes: allChanges,
      overrides: overrides.value ?? {},
      problems,
      now: DateTime.formatIso(yield* DateTime.now),
    });
    return {
      enabled: true,
      project,
      scene: scene.value ?? null,
      sceneRevision: revision,
      rules: rules.value ?? [],
      runs: allRuns.slice(0, MAX_RUNS),
      changes: allChanges.slice(0, MAX_CHANGES),
      recommendations,
      hiddenRecommendationCount: hiddenCount,
      overrides: overrides.value ?? {},
      restoreBoundary: !scene.value
        ? "Nothing to restore yet."
        : scene.value.source === "fixture"
          ? FIXTURE_RESTORE_BOUNDARY
          : "Nightshift cannot restore changes to this scene yet.",
      problems,
    } satisfies NightshiftProjectState;
  });

  const measure = Effect.fn("NightshiftService.measure")(function* (
    root: string,
    sceneId: string | undefined,
    now: string,
  ) {
    if (sceneId === undefined) return;
    const scene = yield* readScene(root, sceneId);
    if (scene.problem) return yield* fail("storage", "The active scene could not be read.");
    if (!scene.value) return;
    const rules = yield* readJson(root, "rules.json", Schema.Array(NightshiftCheckRule));
    if (rules.problem) return yield* fail("storage", "The check rules could not be read.");
    const batch = yield* random.uuidV4();
    let count = 0;
    const runs = runChecks(scene.value, rules.value ?? [], {
      now,
      newId: () => `${batch}-${++count}`,
    });
    yield* Effect.forEach(runs, (run) => writeJson(root, `runs/${run.id}.json`, run), {
      discard: true,
    });
  });

  const readChange = Effect.fn("NightshiftService.readChange")(function* (
    root: string,
    changeId: string,
  ) {
    const record = yield* readJson(root, `changes/${changeId}.json`, NightshiftChangeRecord);
    if (record.problem) return yield* fail("storage", `Change '${changeId}' could not be read.`);
    if (!record.value) return yield* fail("unknown-change", `Change '${changeId}' does not exist.`);
    const scene = yield* readScene(root, record.value.change.sceneId);
    if (!scene.value) {
      return yield* fail(
        "stale-change",
        "The scene for this change could not be read. Refresh and re-plan.",
      );
    }
    if (scene.value.source !== "fixture") {
      return yield* fail(
        "not-a-fixture",
        "Changes to a real place need a verified checkpoint, which Nightshift cannot take yet.",
      );
    }
    return { record: record.value, scene: scene.value };
  });

  // Writes the scene, then the record; if the record cannot be written the scene goes back.
  const commitChange = Effect.fn("NightshiftService.commitChange")(function* (
    root: string,
    before: NightshiftScene,
    after: NightshiftScene,
    record: NightshiftChangeRecord,
  ) {
    const scenePath = `scenes/${before.id}.json`;
    yield* writeJson(root, scenePath, after);
    yield* writeJson(root, `changes/${record.change.id}.json`, record).pipe(
      Effect.catch(() =>
        writeJson(root, scenePath, before).pipe(
          Effect.ignore({ log: true }),
          Effect.andThen(
            fail("storage", "Could not record the change, so the scene was put back."),
          ),
        ),
      ),
    );
  });

  const applyChange = (scene: NightshiftScene, change: NightshiftChangeRecord["change"]) => {
    const applied = applySceneChange(scene, change);
    return Result.isSuccess(applied)
      ? Effect.succeed(applied.success)
      : fail("stale-change", `${applied.failure.reason} Refresh and re-plan the change.`);
  };

  const run = Effect.fn("NightshiftService.run")(function* (
    root: string,
    command: NightshiftCommand,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const config = yield* readJson(root, "project.json", NightshiftProjectConfig);
    if (command.type === "enable") {
      if (config.problem) {
        return yield* fail("storage", ".nightshift/project.json could not be read. Fix it first.");
      }
      const gitignore = yield* resolve(root, ".gitignore");
      if (!(yield* fs.exists(gitignore).pipe(orStorage("Could not read .nightshift/.")))) {
        yield* writeText(root, ".gitignore", "media/\ncache/\n");
      }
      return yield* writeJson(
        root,
        "project.json",
        config.value
          ? { ...config.value, enabled: true, updatedAt: now }
          : {
              schemaVersion: NIGHTSHIFT_SCHEMA_VERSION,
              enabled: true,
              name: command.name,
              focus: "explore",
              createdAt: now,
              updatedAt: now,
            },
      );
    }
    const project = config.value;
    if (command.type === "disable") {
      if (!project) return;
      return yield* writeJson(root, "project.json", { ...project, enabled: false, updatedAt: now });
    }
    if (!project?.enabled) {
      return yield* fail("not-enabled", "Nightshift is not enabled for this project.");
    }

    switch (command.type) {
      case "setFocus":
        return yield* writeJson(root, "project.json", {
          ...project,
          focus: command.focus,
          updatedAt: now,
        });
      case "loadSample": {
        const existing = yield* readScene(root, SAMPLE_SCENE_ID);
        if ((existing.value || existing.problem) && !command.reset) return;
        const sample = Result.getOrThrow(
          sceneFromFixture(ZOO_SAMPLE_FIXTURE, {
            sceneId: SAMPLE_SCENE_ID,
            capturedAt: existing.value?.capturedAt ?? now,
          }),
        );
        yield* writeJson(root, `scenes/${SAMPLE_SCENE_ID}.json`, sample.scene);
        yield* writeJson(root, "rules.json", sample.rules);
        if (sample.proposedChange) {
          yield* writeJson(root, `changes/${sample.proposedChange.id}.json`, {
            change: sample.proposedChange,
            status: "proposed",
          } satisfies NightshiftChangeRecord);
        }
        yield* writeJson(root, "project.json", {
          ...project,
          activeSceneId: SAMPLE_SCENE_ID,
          updatedAt: now,
        });
        return yield* measure(root, SAMPLE_SCENE_ID, now);
      }
      case "runChecks":
        return yield* measure(root, project.activeSceneId, now);
      case "applyChange": {
        const { record, scene } = yield* readChange(root, command.changeId);
        if (command.expectedRevision !== sceneRevision(scene)) {
          return yield* fail(
            "stale-change",
            "The scene changed since you looked at it. Refresh and re-plan the change.",
          );
        }
        const applied = yield* applyChange(scene, record.change);
        return yield* commitChange(root, scene, applied.scene, {
          change: record.change,
          status: "applied",
          inverse: applied.inverse,
          appliedAt: now,
        });
      }
      case "revertChange": {
        const { record, scene } = yield* readChange(root, command.changeId);
        if (record.status !== "applied" || !record.inverse) {
          return yield* fail(
            "stale-change",
            "Only an applied change with a stored undo can be reverted. Refresh and re-plan.",
          );
        }
        const restored = yield* applyChange(scene, record.inverse);
        return yield* commitChange(root, scene, restored.scene, {
          ...record,
          status: "reverted",
          revertedAt: now,
          restoreVerified: sceneRevision(restored.scene) === record.change.baseRevision,
        });
      }
      case "setRecommendationOverride": {
        const current = yield* readJson(root, "overrides.json", NightshiftOverrides);
        if (current.problem) {
          return yield* fail(
            "storage",
            ".nightshift/overrides.json could not be read. Fix it first.",
          );
        }
        const { [command.key]: _previous, ...rest } = current.value ?? {};
        return yield* writeJson(
          root,
          "overrides.json",
          command.state === "clear"
            ? rest
            : {
                ...rest,
                [command.key]: {
                  state: command.state,
                  ...(command.until === undefined ? {} : { until: command.until }),
                  updatedAt: now,
                },
              },
        );
      }
    }
  });

  const execute: NightshiftService["Service"]["execute"] = Effect.fn("NightshiftService.execute")(
    function* (command) {
      yield* Effect.annotateCurrentSpan({ "nightshift.command": command.type });
      if (command.type === "applyChange" || command.type === "revertChange") {
        yield* requireFileId(command.changeId);
      }
      return yield* lock.withLock(
        command.projectId,
        Effect.gen(function* () {
          const root = yield* rootOf(command.projectId);
          const signal = yield* signalFor(command.projectId);
          yield* run(root, command).pipe(Effect.ensuring(PubSub.publish(signal, undefined)));
          return { state: yield* readState(command.projectId) };
        }),
      );
    },
  );

  const subscribe: NightshiftService["Service"]["subscribe"] = (projectId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const read = lock.withLock(projectId, readState(projectId));
        // Subscribe before reading so a command that lands in between still signals.
        const subscription = yield* PubSub.subscribe(
          yield* lock.withLock(projectId, signalFor(projectId)),
        );
        return Stream.concat(
          Stream.fromEffect(read),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => read)),
        );
      }),
    );

  return NightshiftService.of({ subscribe, execute });
});

export const layer = Layer.effect(NightshiftService, make);
