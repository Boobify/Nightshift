import {
  canonicalJsonDigest,
  NIGHTSHIFT_SCHEMA_VERSION,
  NightshiftChangeRecord,
  NightshiftCheckRun,
  NightshiftError,
  NightshiftProjectConfig,
  NightshiftScene,
  type NightshiftCommand,
  type NightshiftCommandResult,
  type NightshiftGetScenarioInput,
  type NightshiftPlaytestLogBatch,
  type NightshiftPlaytestLogInput,
  type NightshiftScenario,
  type NightshiftStudioBinding,
  type NightshiftProjectState,
  type NightshiftSubmission,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { applySceneChange } from "@t3tools/shared/nightshift/change";
import { canonicalRuleId, runChecks } from "@t3tools/shared/nightshift/checks";
import { ZOO_SAMPLE_FIXTURE, sceneFromFixture } from "@t3tools/shared/nightshift/fixture";
import { fiveJewelSampleScene } from "@t3tools/shared/nightshift/fiveJewel";
import { recommend } from "@t3tools/shared/nightshift/recommend";
import { sceneRevision } from "@t3tools/shared/nightshift/revision";
import { decodeSceneImport, sceneProblem } from "@t3tools/shared/nightshift/sceneImport";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import * as ProjectService from "../project/ProjectService.ts";
import * as NightshiftStore from "./NightshiftStore.ts";
import * as NightshiftStudio from "./NightshiftStudio.ts";
import { MAPPING_FILE, runStudioCommand } from "./studioCommands.ts";
import { NightshiftRoleMapping } from "./studioScene.ts";
import { FILE_ID, fail, orStorage, requireFileId, type Read } from "./NightshiftStore.ts";
import {
  activeScene,
  changeLease,
  exportProject,
  readLease,
  readOverrides,
  readRules,
  samePlace,
  storeProposal,
  storeScene,
} from "./nightshiftRecords.ts";
import {
  changeRules,
  importDesignReference,
  installSampleRules,
  latestByCheck,
  readProjectExtras,
  recordInvalidation,
  recordObservation,
  setBaseline,
  storeObservation,
} from "./nightshiftChecks.ts";
import {
  appendPlaytestEvents,
  readPlaytest,
  readPlaytestSummaries,
  readScenario,
  runPlaytestCommand,
} from "./nightshiftPlaytests.ts";
import { lineEvent, logLines, newConsoleLines, readEvents } from "./playtestLog.ts";

const SAMPLE_SCENE_ID = "zoo-sample";
const FIVE_JEWEL_SCENE_ID = "five-jewel-sample";
const MAX_RUNS = 100;
const MAX_CHANGES = 50;
const MAX_PROBLEMS = 100;
const LOG_BATCH = 200;
const CONSOLE_POLL = "2 seconds";
// The newest lines of one console read; older ones were stored by an earlier read.
const MAX_CONSOLE_LINES = 2000;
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
    /** `threadTitle` names the thread a `studioLease` acquire is for. */
    readonly execute: (
      command: NightshiftCommand,
      options?: { readonly threadTitle?: string },
    ) => Effect.Effect<NightshiftCommandResult, NightshiftError>;
    readonly status: (
      projectId: ProjectId,
    ) => Effect.Effect<NightshiftProjectState, NightshiftError>;
    /** Stores what an agent hands back. Each kind stores its own record and nothing else. */
    /** One playtest's record, then its log from `fromIndex` in batches, until the session ends. */
    readonly playtestLog: (
      input: NightshiftPlaytestLogInput,
    ) => Stream.Stream<NightshiftPlaytestLogBatch, NightshiftError>;
    readonly getScenario: (
      input: NightshiftGetScenarioInput,
    ) => Effect.Effect<NightshiftScenario, NightshiftError>;
    readonly submit: (
      projectId: ProjectId,
      submission: NightshiftSubmission,
      caller: { readonly threadId: ThreadId; readonly threadTitle: string },
    ) => Effect.Effect<
      { readonly state: NightshiftProjectState; readonly message: string },
      NightshiftError
    >;
  }
>()("t3/nightshift/NightshiftService") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const store = yield* NightshiftStore.make;
  const { resolve, readJson, readAll, writeText, writeJson, readScene } = store;
  const newId = () => random.uuidV4();
  const studio = yield* NightshiftStudio.NightshiftStudio;
  const projects = yield* ProjectService.ProjectService;
  const lock = yield* KeyedLock.make<ProjectId>();
  const layerScope = yield* Effect.scope;
  // Only touched while holding the project's lock.
  const signals = new Map<ProjectId, PubSub.PubSub<void>>();
  // Log appends from Studio wake only log readers, so a busy console never re-sends snapshots.
  const logSignals = new Map<ProjectId, PubSub.PubSub<void>>();
  // Sessions started by this process; a `running` one missing here was cut off by a restart.
  const livePlaytests = new Set<string>();
  const consolePulls = new Map<string, Fiber.Fiber<void>>();

  const signalIn = (map: Map<ProjectId, PubSub.PubSub<void>>) =>
    Effect.fnUntraced(function* (projectId: ProjectId) {
      const existing = map.get(projectId);
      if (existing) return existing;
      // Readers re-read from disk, so a slow subscriber needs only the newest signal.
      const created = yield* PubSub.sliding<void>(1);
      map.set(projectId, created);
      return created;
    });
  const signalFor = signalIn(signals);
  const logSignalFor = signalIn(logSignals);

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
    const now = DateTime.formatIso(yield* DateTime.now);
    const [rules, overrides, mapping, scene, runs, changes, lease, extras, playtests] =
      yield* Effect.all(
        [
          readRules(store, root),
          readOverrides(store, root),
          readJson(root, MAPPING_FILE, NightshiftRoleMapping),
          activeSceneId !== undefined && FILE_ID.test(activeSceneId)
            ? readScene(root, activeSceneId)
            : Effect.succeed({} as Read<NightshiftScene>),
          readAll(root, "runs", NightshiftCheckRun, (run) => run.id),
          readAll(root, "changes", NightshiftChangeRecord, (record) => record.change.id),
          readLease(store, root),
          readProjectExtras(store, root),
          readPlaytestSummaries(store, root, livePlaytests, now),
        ],
        { concurrency: "unbounded" },
      );
    const problems = [
      rules,
      overrides,
      mapping,
      scene,
      ...runs,
      ...changes,
      ...extras.reads,
      ...playtests.reads,
    ]
      .flatMap((read) => (read.problem ? [read.problem] : []))
      .slice(0, MAX_PROBLEMS);
    const values = <A>(reads: ReadonlyArray<Read<A>>) =>
      reads.flatMap((read) => (read.value ? [read.value] : []));
    // Runs recorded under a `<sceneId>:` rule id still belong to that rule.
    const allRuns = values(runs)
      .map((run) => ({ ...run, ruleId: canonicalRuleId(run.ruleId) }))
      .sort(newestRunFirst);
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
      now,
      invalidations: extras.invalidations,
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
      lease,
      latestByCheck: latestByCheck(allRuns, scene.value?.id ?? null),
      designReferences: extras.designReferences,
      invalidations: extras.invalidations,
      baselines: extras.baselines,
      briefAvailable: extras.briefAvailable,
      scenarios: playtests.scenarios,
      playtests: playtests.playtests,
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
    const rules = yield* readRules(store, root);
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

  // Applying a change moves geometry: results that depend on it are stale from now on.
  // A record of the move, with the revision it produced; staleness itself follows the revision.
  const sceneChanged = (root: string, reason: string, scene: NightshiftScene, now: string) =>
    newId().pipe(
      Effect.flatMap((id) =>
        recordInvalidation(store, root, {
          id,
          dependency: "geometry",
          reason,
          at: now,
          by: "scene-change",
          revision: sceneRevision(scene),
        }),
      ),
    );

  const enabledProject = Effect.fn("NightshiftService.enabledProject")(function* (root: string) {
    const config = yield* readJson(root, "project.json", NightshiftProjectConfig);
    if (config.problem) {
      return yield* fail("storage", `project.json could not be read: ${config.problem.reason}`);
    }
    if (!config.value?.enabled) {
      return yield* fail("not-enabled", "Nightshift is not enabled for this project.");
    }
    return config.value;
  });

  const stopConsolePull = (playtestId: string) =>
    Effect.suspend(() => {
      const fiber = consolePulls.get(playtestId);
      consolePulls.delete(playtestId);
      return fiber ? Fiber.interrupt(fiber) : Effect.void;
    });

  // Appends under the project's lock and wakes only the session's log readers.
  const appendFromStudio = (
    projectId: ProjectId,
    root: string,
    playtestId: string,
    events: Parameters<typeof appendPlaytestEvents>[3],
  ) =>
    lock.withLock(
      projectId,
      Effect.gen(function* () {
        const now = DateTime.formatIso(yield* DateTime.now);
        const playtest = yield* readPlaytest(store, root, playtestId, livePlaytests, now);
        if (playtest.status !== "running") return;
        yield* appendPlaytestEvents(store, root, playtest, events, now);
        yield* PubSub.publish(yield* logSignalFor(projectId), undefined);
      }),
    );

  /**
   * Reads the bound session's console every 2 s while the session records, storing only lines
   * the previous read did not have. Any failure (disconnect, rebinding, a refused read) stops it
   * and says so in the log.
   */
  const pullConsole = Effect.fn("NightshiftService.pullConsole")(
    function* (
      projectId: ProjectId,
      root: string,
      playtestId: string,
      binding: NightshiftStudioBinding,
    ) {
      let previous: ReadonlyArray<string> = [];
      let verify = true;
      while (true) {
        const read = yield* studio.consoleOutput(binding, { verify });
        verify = false;
        const lines = logLines(read.text).slice(-MAX_CONSOLE_LINES);
        const fresh = newConsoleLines(previous, lines);
        previous = lines;
        if (fresh.length > 0) {
          yield* appendFromStudio(
            projectId,
            root,
            playtestId,
            fresh.map((line) => lineEvent(line, read.side, true)),
          );
        }
        yield* Effect.sleep(CONSOLE_POLL);
      }
    },
    (effect, projectId, root, playtestId) =>
      effect.pipe(
        Effect.catch((error) =>
          appendFromStudio(projectId, root, playtestId, [
            {
              side: "manual",
              level: "warning",
              text: `Console capture stopped: ${error.detail}`.slice(0, 4000),
            },
          ]).pipe(Effect.ignore({ log: true })),
        ),
        Effect.ensuring(Effect.sync(() => consolePulls.delete(playtestId))),
      ),
  );
  const startConsolePull = (
    projectId: ProjectId,
    root: string,
    playtestId: string,
    binding: NightshiftStudioBinding,
  ) =>
    pullConsole(projectId, root, playtestId, binding).pipe(
      Effect.forkIn(layerScope),
      Effect.tap((fiber) => Effect.sync(() => consolePulls.set(playtestId, fiber))),
    );

  const run = Effect.fn("NightshiftService.run")(function* (
    root: string,
    command: NightshiftCommand,
    options: { readonly threadTitle?: string } | undefined,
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
        if (command.sample === "five-jewel") {
          const existing = yield* readScene(root, FIVE_JEWEL_SCENE_ID);
          if (!(existing.value || existing.problem) || command.reset) {
            const scene = fiveJewelSampleScene({
              sceneId: FIVE_JEWEL_SCENE_ID,
              capturedAt: existing.value?.capturedAt ?? now,
            });
            yield* writeJson(root, `scenes/${FIVE_JEWEL_SCENE_ID}.json`, scene);
          }
          yield* installSampleRules(store, root, "five-jewel");
          yield* writeJson(root, "project.json", {
            ...project,
            activeSceneId: FIVE_JEWEL_SCENE_ID,
            updatedAt: now,
          });
          return yield* measure(root, FIVE_JEWEL_SCENE_ID, now);
        }
        const existing = yield* readScene(root, SAMPLE_SCENE_ID);
        if ((existing.value || existing.problem) && !command.reset) return;
        const sample = Result.getOrThrow(
          sceneFromFixture(ZOO_SAMPLE_FIXTURE, {
            sceneId: SAMPLE_SCENE_ID,
            capturedAt: existing.value?.capturedAt ?? now,
          }),
        );
        yield* writeJson(root, `scenes/${SAMPLE_SCENE_ID}.json`, sample.scene);
        // Merged, so a rule the user changed keeps their version.
        yield* installSampleRules(store, root, "zoo");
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
        yield* commitChange(root, command.changeId, scene, applied.scene, {
          change: record.change,
          status: "applied",
          inverse: applied.inverse,
          appliedAt: now,
        });
        return yield* sceneChanged(root, `Applied "${record.change.title}"`, applied.scene, now);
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
        yield* commitChange(root, command.changeId, scene, restored.scene, {
          ...record,
          status: "reverted",
          revertedAt: now,
          restoreVerified: sceneRevision(restored.scene) === record.change.baseRevision,
        });
        return yield* sceneChanged(root, `Restored "${record.change.title}"`, restored.scene, now);
      }
      case "connectStudio":
      case "refreshStudios":
      case "bindStudio":
      case "unbindStudio":
        return yield* runStudioCommand(store, studio, root, project, command, now);
      case "captureScene": {
        const sceneId = yield* runStudioCommand(store, studio, root, project, command, now);
        // A new scene is measured once, so it never sits without checks.
        if (typeof sceneId === "string") yield* measure(root, sceneId, now);
        return;
      }
      case "importScene": {
        const imported = decodeSceneImport(command.json, {
          fixtureSceneId: "imported",
          capturedAt: now,
        });
        if (Result.isFailure(imported)) return yield* fail("invalid-import", imported.failure);
        const { scene, rules, proposedChange } = imported.success;
        yield* storeScene(store, root, project, scene, { now, rules, proposedChange });
        return yield* measure(root, scene.id, now);
      }
      case "exportProject":
        return { exportPath: yield* exportProject(store, root, project, now) };
      case "studioLease":
        return yield* changeLease(store, root, {
          action: command.action,
          threadId: command.threadId,
          threadTitle: options?.threadTitle ?? command.threadId,
          force: true,
        });
      case "importDesignReference":
        return yield* importDesignReference(store, root, command, now);
      case "recordObservation": {
        const current = yield* activeScene(store, root, project);
        yield* recordObservation(store, root, current, command.observation, {
          runId: yield* newId(),
          now,
        });
        return;
      }
      case "invalidate":
        return yield* recordInvalidation(store, root, {
          id: yield* newId(),
          dependency: command.dependency,
          reason: command.reason,
          at: now,
          by: "user",
        });
      case "setBaseline":
        return yield* setBaseline(store, root, project, command, { id: yield* newId(), now });
      case "updateRule":
      case "addRule":
      case "removeRule":
        return yield* changeRules(store, root, command);
      case "installSuite":
        yield* changeRules(store, root, command);
        // The new rules are measured at once, so none sits without a result.
        if (project.activeSceneId !== undefined) yield* measure(root, project.activeSceneId, now);
        return;
      case "startPlaytest": {
        const binding = project.studioBinding;
        const studioState = yield* studio.describe(binding);
        const native =
          binding !== undefined &&
          studioState.bindingStatus === "ok" &&
          studioState.consoleCapture === true;
        const started = yield* runPlaytestCommand(store, root, project, command, {
          now,
          newId: newId(),
          live: livePlaytests,
          native,
        });
        if (native && started && binding) {
          yield* startConsolePull(command.projectId, root, started.id, binding);
        }
        return;
      }
      case "finishPlaytest":
      case "cancelPlaytest":
        yield* stopConsolePull(command.playtestId);
        yield* runPlaytestCommand(store, root, project, command, {
          now,
          newId: newId(),
          live: livePlaytests,
          native: false,
        });
        return;
      case "saveScenario":
      case "deleteScenario":
      case "recordPlaytestEvent":
      case "setStepOutcome":
      case "setAssertionOutcome":
      case "attachPlaytestEvidence":
        yield* runPlaytestCommand(store, root, project, command, {
          now,
          newId: newId(),
          live: livePlaytests,
          native: false,
        });
        return;
      case "setRecommendationOverride": {
        const current = yield* readOverrides(store, root);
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

  /** Runs `body` under the project's lock, tells subscribers, and returns the fresh state. */
  const withProject = <A>(
    projectId: ProjectId,
    body: (root: string) => Effect.Effect<A, NightshiftError>,
  ) =>
    lock.withLock(
      projectId,
      Effect.gen(function* () {
        const root = yield* rootOf(projectId);
        const signal = yield* signalFor(projectId);
        const result = yield* body(root).pipe(Effect.ensuring(PubSub.publish(signal, undefined)));
        return { result, state: yield* readState(projectId) };
      }),
    );

  const execute: NightshiftService["Service"]["execute"] = Effect.fn("NightshiftService.execute")(
    function* (command, options) {
      yield* Effect.annotateCurrentSpan({ "nightshift.command": command.type });
      if (command.type === "applyChange" || command.type === "revertChange") {
        yield* requireFileId(command.changeId);
      }
      // Outside the project lock, so it can stop a capture running under that lock.
      if (command.type === "disconnectStudio") {
        yield* enabledProject(yield* rootOf(command.projectId));
        yield* studio.disconnect;
        const { state } = yield* withProject(command.projectId, () => Effect.void);
        return { state };
      }
      const { result, state } = yield* withProject(command.projectId, (root) =>
        run(root, command, options),
      );
      return typeof result === "object" && "exportPath" in result
        ? { state, exportPath: result.exportPath }
        : { state };
    },
  );

  const status: NightshiftService["Service"]["status"] = (projectId) =>
    lock.withLock(projectId, readState(projectId));

  const submit: NightshiftService["Service"]["submit"] = Effect.fn("NightshiftService.submit")(
    function* (projectId, submission, caller) {
      yield* Effect.annotateCurrentSpan({ "nightshift.submission": submission.kind });
      const { result: message, state } = yield* withProject(projectId, (root) =>
        Effect.gen(function* () {
          const project = yield* enabledProject(root);
          const now = DateTime.formatIso(yield* DateTime.now);
          switch (submission.kind) {
            case "scene": {
              const binding = project.studioBinding;
              if (binding && !samePlace(binding, submission.scene.place)) {
                return yield* fail(
                  "wrong-place",
                  `This project is bound to "${binding.name}" (${binding.placeId === undefined ? `session ${binding.studioId}` : `place ${binding.placeId}`}). Capture that place and set scene.place to it.`,
                );
              }
              const problem = sceneProblem(submission.scene);
              if (problem)
                return yield* fail("invalid-import", `${problem}. Fix it and send again.`);
              // An agent's capture is what it observed, whatever basis it claims.
              const scene = {
                ...submission.scene,
                source: "studio-agent" as const,
                sample: false,
                objects: submission.scene.objects.map((o) => ({
                  ...o,
                  basis: "observed" as const,
                })),
              };
              yield* storeScene(store, root, project, scene, { now });
              yield* measure(root, scene.id, now);
              return `Stored scene "${scene.id}" at revision ${sceneRevision(scene).slice(0, 8)} and ran the checks.`;
            }
            case "observation": {
              const run = yield* storeObservation(store, root, project, submission.observation, {
                runId: yield* newId(),
                now,
              });
              return `Stored run ${run.id} for rule "${run.ruleId}".`;
            }
            case "proposal": {
              const change = yield* storeProposal(store, root, project, submission.change);
              return `Stored proposal "${change.id}". It is not applied: the user reviews it in the Changes tab.`;
            }
            case "invalidate": {
              yield* recordInvalidation(store, root, {
                id: yield* newId(),
                dependency: submission.dependency,
                reason: `${caller.threadTitle}: ${submission.reason}`,
                at: now,
                by: "agent",
              });
              return `Recorded that ${submission.dependency} changed. Results that depend on it are stale until measured again.`;
            }
            case "playtest-log": {
              const playtest = yield* readPlaytest(
                store,
                root,
                submission.playtestId,
                livePlaytests,
                now,
              );
              const { stored, dropped } = yield* appendPlaytestEvents(
                store,
                root,
                playtest,
                logLines(submission.log).map((line) => lineEvent(line, "manual", false)),
                now,
                playtest.source === "manual" ? "studio-agent" : playtest.source,
              );
              return dropped > 0
                ? `Stored ${stored} lines; ${dropped} more were dropped: a playtest log holds at most 20000 events.`
                : `Stored ${stored} lines in playtest "${playtest.id}".`;
            }
            case "lease": {
              yield* changeLease(store, root, {
                ...caller,
                action: submission.action,
                force: false,
              });
              if (submission.action === "release") return "Released the Studio lease.";
              const lease = yield* readLease(store, root);
              return `You hold the Studio lease until ${lease?.expiresAt}. Acquire again to renew it; release it when done.`;
            }
          }
        }),
      );
      return { state, message };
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

  const playtestLog: NightshiftService["Service"]["playtestLog"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const { projectId, playtestId } = input;
        const root = yield* rootOf(projectId);
        yield* requireFileId(playtestId);
        const commands = yield* PubSub.subscribe(
          yield* lock.withLock(projectId, signalFor(projectId)),
        );
        const appends = yield* PubSub.subscribe(
          yield* lock.withLock(projectId, logSignalFor(projectId)),
        );
        let index = input.fromIndex;
        let sentRecord: string | null = null;
        const pull = lock.withLock(
          projectId,
          Effect.gen(function* () {
            yield* enabledProject(root);
            const now = DateTime.formatIso(yield* DateTime.now);
            const playtest = yield* readPlaytest(store, root, playtestId, livePlaytests, now);
            const events = yield* readEvents(store, root, playtestId, index, playtest.startedAt);
            const record = canonicalJsonDigest(playtest);
            const batches: NightshiftPlaytestLogBatch[] = [];
            for (let i = 0; i === 0 || i < events.length; i += LOG_BATCH) {
              const chunk = events.slice(i, i + LOG_BATCH);
              const withRecord = i === 0 && record !== sentRecord;
              if (chunk.length === 0 && !withRecord) break;
              batches.push({
                ...(withRecord ? { playtest } : {}),
                fromIndex: index + i,
                events: chunk,
                running: true,
              });
            }
            sentRecord = record;
            index += events.length;
            // The session ended and its tail is read: the last batch says so, and the stream ends.
            if (playtest.status !== "running") {
              const last = batches.pop() ?? { fromIndex: index, events: [], running: true };
              batches.push({ ...last, running: false });
            }
            return batches;
          }),
        );
        return Stream.concat(
          Stream.make(undefined),
          Stream.merge(Stream.fromSubscription(commands), Stream.fromSubscription(appends)),
        ).pipe(
          Stream.mapEffect(() => pull),
          Stream.flatMap((batches) => Stream.fromIterable(batches)),
          Stream.takeUntil((batch) => !batch.running),
        );
      }),
    );

  const getScenario: NightshiftService["Service"]["getScenario"] = (input) =>
    lock.withLock(
      input.projectId,
      Effect.gen(function* () {
        const root = yield* rootOf(input.projectId);
        yield* enabledProject(root);
        return yield* readScenario(store, root, input.scenarioId);
      }),
    );

  return NightshiftService.of({ subscribe, execute, status, submit, playtestLog, getScenario });
});

export const layer = Layer.effect(NightshiftService, make);
