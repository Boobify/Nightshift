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
  type NightshiftProjectState,
  type ProjectId,
} from "@t3tools/contracts";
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
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ProjectService from "../project/ProjectService.ts";
import * as NightshiftStore from "./NightshiftStore.ts";
import * as NightshiftStudio from "./NightshiftStudio.ts";
import { MAPPING_FILE, runStudioCommand } from "./studioCommands.ts";
import { NightshiftRoleMapping } from "./studioScene.ts";
import { FILE_ID, fail, orStorage, requireFileId, type Read } from "./NightshiftStore.ts";

const SAMPLE_SCENE_ID = "zoo-sample";
const MAX_RUNS = 100;
const MAX_CHANGES = 50;
const MAX_PROBLEMS = 100;
const FIXTURE_RESTORE_BOUNDARY =
  "Restores use the inverse change stored in .nightshift/changes/. Git does not track this folder's media, and a Roblox place file is not restored by Git.";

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
  const store = yield* NightshiftStore.make;
  const { resolve, readJson, readAll, writeText, writeJson, readScene } = store;
  const studio = yield* NightshiftStudio.NightshiftStudio;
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

  const readState = Effect.fn("NightshiftService.readState")(function* (projectId: ProjectId) {
    const root = yield* rootOf(projectId);
    yield* resolve(root, ".");
    const config = yield* readJson(root, "project.json", NightshiftProjectConfig);
    const project = config.value;
    if (!project?.enabled) return { enabled: false } as const;

    const activeSceneId = project.activeSceneId;
    const [rules, overrides, mapping, scene, runs, changes] = yield* Effect.all(
      [
        readJson(root, "rules.json", Schema.Array(NightshiftCheckRule)),
        readJson(root, "overrides.json", NightshiftOverrides),
        readJson(root, MAPPING_FILE, NightshiftRoleMapping),
        activeSceneId !== undefined && FILE_ID.test(activeSceneId)
          ? readScene(root, activeSceneId)
          : Effect.succeed({} as Read<NightshiftScene>),
        readAll(root, "runs", NightshiftCheckRun, (run) => run.id),
        readAll(root, "changes", NightshiftChangeRecord, (record) => record.change.id),
      ],
      { concurrency: "unbounded" },
    );
    const problems = [rules, overrides, mapping, scene, ...runs, ...changes]
      .flatMap((read) => (read.problem ? [read.problem] : []))
      .slice(0, MAX_PROBLEMS);
    const values = <A>(reads: ReadonlyArray<Read<A>>) =>
      reads.flatMap((read) => (read.value ? [read.value] : []));
    const allRuns = values(runs).sort(newestRunFirst);
    const allChanges = values(changes).sort(newestChangeFirst);
    const revision = scene.value ? sceneRevision(scene.value) : null;
    const { recommendations, hidden, hiddenCount } = recommend({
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
      hiddenRecommendations: hidden,
      overrides: overrides.value ?? {},
      restoreBoundary: !scene.value
        ? "Nothing to restore yet."
        : scene.value.source === "fixture"
          ? FIXTURE_RESTORE_BOUNDARY
          : "Nightshift cannot restore changes to this scene yet.",
      problems,
      studio: yield* studio.describe(project.studioBinding),
    } satisfies NightshiftProjectState;
  });

  const measure = Effect.fn("NightshiftService.measure")(function* (
    root: string,
    sceneId: string | undefined,
    now: string,
  ) {
    if (sceneId === undefined)
      return yield* fail("no-scene", "Load a scene before running checks.");
    const scene = yield* readScene(root, sceneId);
    if (scene.problem) return yield* fail("storage", "The active scene could not be read.");
    if (!scene.value) return yield* fail("no-scene", "The active scene no longer exists.");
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
    const record = yield* readJson(
      root,
      `changes/${changeId}.json`,
      NightshiftChangeRecord,
      (value) => value.change.id,
    );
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
        "Nightshift does not write to real places in this build. Ask an agent with Studio access, in a thread, with a verified checkpoint.",
      );
    }
    return { record: record.value, scene: scene.value };
  });

  // Writes the scene, then the record; if the record cannot be written the scene goes back.
  // Paths come from the ids the files were read by, never from their contents.
  const commitChange = Effect.fn("NightshiftService.commitChange")(function* (
    root: string,
    changeId: string,
    before: NightshiftScene,
    after: NightshiftScene,
    record: NightshiftChangeRecord,
  ) {
    const scenePath = `scenes/${record.change.sceneId}.json`;
    yield* writeJson(root, scenePath, after);
    yield* writeJson(root, `changes/${changeId}.json`, record).pipe(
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
    if (config.problem) {
      return yield* fail("storage", `project.json could not be read: ${config.problem.reason}`);
    }
    if (command.type === "enable") {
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
              focus: "full-rebuild",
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
        return yield* commitChange(root, command.changeId, scene, applied.scene, {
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
        return yield* commitChange(root, command.changeId, scene, restored.scene, {
          ...record,
          status: "reverted",
          revertedAt: now,
          restoreVerified: sceneRevision(restored.scene) === record.change.baseRevision,
        });
      }
      case "connectStudio":
      case "refreshStudios":
      case "bindStudio":
      case "unbindStudio":
      case "captureScene":
        return yield* runStudioCommand(store, studio, root, project, command, now);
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
      // Outside the project lock, so it can stop a capture running under that lock.
      if (command.type === "disconnectStudio") {
        yield* rootOf(command.projectId);
        yield* studio.disconnect;
        return { state: yield* lock.withLock(command.projectId, readState(command.projectId)) };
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
        // The Studio connection is shared, so its changes reach every subscribed project.
        const studioChanges = yield* studio.subscribeChanges;
        return Stream.concat(
          Stream.fromEffect(read),
          Stream.merge(
            Stream.fromSubscription(subscription),
            Stream.fromSubscription(studioChanges),
          ).pipe(Stream.mapEffect(() => read)),
        );
      }),
    );

  return NightshiftService.of({ subscribe, execute });
});

export const layer = Layer.effect(NightshiftService, make);
