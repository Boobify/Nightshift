import {
  canonicalJsonDigest,
  NIGHTSHIFT_SCHEMA_VERSION,
  NightshiftChangeRecord,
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
import {
  effectiveState,
  latestPerCheck,
  newestFirst,
  pathEligible,
  pathLegs,
  runChecks,
  runsByCheck,
  values,
} from "@t3tools/shared/nightshift/checks";
import { ZOO_SAMPLE_FIXTURE, sceneFromFixture } from "@t3tools/shared/nightshift/fixture";
import { fiveJewelSampleScene } from "@t3tools/shared/nightshift/fiveJewel";
import { isGameplayRun } from "@t3tools/shared/nightshift/demo";
import { recommend } from "@t3tools/shared/nightshift/recommend";
import { sceneRevision } from "@t3tools/shared/nightshift/revision";
import { decodeSceneImport, sceneProblem } from "@t3tools/shared/nightshift/sceneImport";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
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
  importProjectExport,
  readLease,
  newestOverrides,
  readOverrides,
  readRules,
  readSceneSummaries,
  samePlace,
  storeProposal,
  storeScene,
} from "./nightshiftRecords.ts";
import {
  changeRules,
  importDesignReference,
  installSampleRules,
  readInvalidations,
  readProjectExtras,
  recordInvalidation,
  recordObservation,
  setBaseline,
  storeObservation,
} from "./nightshiftChecks.ts";
import {
  appendPlaytestEvents,
  readPlaytest,
  requireRunning,
  readPlaytestSummaries,
  readScenario,
  runPlaytestCommand,
} from "./nightshiftPlaytests.ts";
import { lineEvent, logLines } from "./playtestLog.ts";
import { lastRuleBatch, readRunIndex, readRuns, writeRuns } from "./nightshiftRuns.ts";
import * as PlaytestLive from "./playtestLive.ts";
import {
  commitImport,
  discardStaged,
  ensureIgnored,
  readMediaIndex,
  runMediaCommand,
  stageImport,
} from "./nightshiftMedia.ts";
import { exportHandoff, readDemo, saveDemo } from "./nightshiftDemo.ts";
import { readScripts } from "./nightshiftScripts.ts";
import { readContextLog, readMemory, runMemoryCommand, submitMemory } from "./nightshiftMemory.ts";
import { readLatestViews, runCaptureViews } from "./studioViews.ts";
import * as NightshiftModels from "./nightshiftModels.ts";
import { checkMapChanges, measurePaths, readMapCheck } from "./nightshiftPaths.ts";

const SAMPLE_SCENE_ID = "zoo-sample";
const FIVE_JEWEL_SCENE_ID = "five-jewel-sample";
const MAX_RUNS = 100;
const MAX_LATEST = 400;
const MAX_COMPARISONS = 10;
const MAX_RECOMMENDATIONS = 100;
const MAX_DESIGN_VERSIONS = 20;
const MAX_INVALIDATIONS = 50;
const MAX_CHANGES = 50;
const MAX_PROBLEMS = 100;
const FIXTURE_RESTORE_BOUNDARY =
  "Restores use the inverse change stored in .nightshift/changes/. Git does not track this folder's media, and a Roblox place file is not restored by Git.";

const newestChangeFirst = (a: NightshiftChangeRecord, b: NightshiftChangeRecord) =>
  b.change.createdAt.localeCompare(a.change.createdAt) || b.change.id.localeCompare(a.change.id);

export class NightshiftService extends Context.Service<
  NightshiftService,
  {
    /** The current snapshot, then a fresh one after every command for the project. */
    readonly subscribe: (
      projectId: ProjectId,
    ) => Stream.Stream<NightshiftProjectState, NightshiftError>;
    /**
     * `threadTitle` names the thread a `studioLease` acquire is for. `hostAccess: false` says the
     * caller may not drive programs on the host, so a playtest does not read Studio's console.
     */
    readonly execute: (
      command: NightshiftCommand,
      options?: { readonly threadTitle?: string; readonly hostAccess?: boolean },
    ) => Effect.Effect<NightshiftCommandResult, NightshiftError>;
    readonly status: (
      projectId: ProjectId,
    ) => Effect.Effect<NightshiftProjectState, NightshiftError>;
    /** One playtest's record, then its log from `fromIndex` in batches, until the session ends. */
    readonly playtestLog: (
      input: NightshiftPlaytestLogInput,
    ) => Stream.Stream<NightshiftPlaytestLogBatch, NightshiftError>;
    readonly getScenario: (
      input: NightshiftGetScenarioInput,
    ) => Effect.Effect<NightshiftScenario, NightshiftError>;
    /** Stores what an agent hands back. Each kind stores its own record and nothing else. */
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
  const random = yield* SecureRandom.SecureRandom;
  const store = yield* NightshiftStore.make;
  const { resolve, readJson, readAll, writeJson, readScene } = store;
  const newId = () => random.uuidV4();
  const studio = yield* NightshiftStudio.NightshiftStudio;
  const projects = yield* ProjectService.ProjectService;
  const lock = yield* KeyedLock.make<ProjectId>();
  // Only touched while holding the project's lock.
  const signals = new Map<ProjectId, PubSub.PubSub<void>>();

  const signalFor = Effect.fnUntraced(function* (projectId: ProjectId) {
    const existing = signals.get(projectId);
    if (existing) return existing;
    // Readers re-read from disk, so a slow subscriber needs only the newest signal.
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
    const now = DateTime.formatIso(yield* DateTime.now);
    const [
      rules,
      overrides,
      mapping,
      scene,
      runIndex,
      changes,
      lease,
      extras,
      playtests,
      media,
      memory,
      contextLog,
      scenes,
      views,
      models,
      mapCheck,
    ] = yield* Effect.all(
      [
        readRules(store, root),
        readOverrides(store, root),
        readJson(root, MAPPING_FILE, NightshiftRoleMapping),
        activeSceneId !== undefined && FILE_ID.test(activeSceneId)
          ? readScene(root, activeSceneId)
          : Effect.succeed({} as Read<NightshiftScene>),
        readRunIndex(store, root),
        readAll(root, "changes", NightshiftChangeRecord, (record) => record.change.id),
        readLease(store, root),
        readProjectExtras(store, root),
        readPlaytestSummaries(store, root, sessions, now),
        readMediaIndex(store, root),
        readMemory(store, root),
        readContextLog(store, root),
        readSceneSummaries(store, root),
        readLatestViews(store, root, activeSceneId),
        library.read(root, now),
        readMapCheck(store, root),
      ],
      { concurrency: "unbounded" },
    );

    const allChanges = values(changes).sort(newestChangeFirst);
    const revision = scene.value ? sceneRevision(scene.value) : null;
    const sceneId = scene.value?.id ?? null;
    const mediaItems = [...(media.value ?? [])].sort(
      (a, b) => b.importedAt.localeCompare(a.importedAt) || b.id.localeCompare(a.id),
    );
    const staleness = { rules: rules.value ?? [], invalidations: extras.invalidations };

    // Which runs the snapshot sends is decided on the index; only those files are read.
    const { entries } = runIndex;
    const checks = [...runsByCheck(entries, sceneId, revision, staleness).values()];
    const latestIds = checks.slice(0, MAX_LATEST).map((group) => group[0]!.id);
    // Each check's newest two runs: what a regression is judged on.
    const judgedIds = checks.flatMap((group) => group.slice(0, 2).map((entry) => entry.id));
    const evidenceIds = allChanges
      .filter((record) => record.inverse !== undefined)
      .slice(0, MAX_COMPARISONS)
      .map((record) => {
        const at = (revisionAt: string) =>
          latestPerCheck(
            entries.filter((entry) => entry.sceneRevision === revisionAt),
            record.change.sceneId,
            revisionAt,
            staleness,
          )
            .slice(0, MAX_LATEST)
            .map((entry) => entry.id);
        return {
          changeId: record.change.id,
          before: at(record.change.baseRevision),
          after: at(record.inverse!.baseRevision),
        };
      });
    const newestIds = entries.slice(0, MAX_RUNS).map((entry) => entry.id);
    const loaded = yield* readRuns(store, root, [
      ...newestIds,
      ...latestIds,
      ...judgedIds,
      ...evidenceIds.flatMap((evidence) => [...evidence.before, ...evidence.after]),
    ]);
    const runsById = new Map(values(loaded).map((run) => [run.id, run]));
    const runsOf = (ids: ReadonlyArray<string>) => ids.flatMap((id) => runsById.get(id) ?? []);

    const entriesById = new Map(entries.map((entry) => [entry.id, entry]));
    const demo = yield* readDemo(
      store,
      root,
      {
        runState: (id) => {
          const entry = entriesById.get(id);
          if (!entry) return undefined;
          return revision === null ? "stale" : effectiveState(entry, revision, staleness);
        },
        runIsGameplay: (id) => {
          const entry = entriesById.get(id);
          return entry !== undefined && isGameplayRun(entry);
        },
        playtest: (id) => playtests.statuses.get(id),
        currentRevision: revision,
      },
      mediaItems,
    );
    const problems = [
      rules,
      overrides,
      mapping,
      scene,
      ...runIndex.problems.map((problem) => ({ problem })),
      ...loaded,
      ...changes,
      ...extras.reads,
      ...playtests.reads,
      media,
      ...demo.reads,
      ...memory.reads,
      contextLog.read,
      ...scenes.reads,
      ...views.reads,
      ...models.reads,
      mapCheck,
    ]
      .flatMap((read) => (read.problem ? [read.problem] : []))
      // The active scene is also read for the picker; one problem per file.
      .filter((problem, i, all) => all.findIndex((p) => p.path === problem.path) === i)
      .slice(0, MAX_PROBLEMS);
    const { recommendations, hidden, hiddenCount } = recommend({
      focus: project.focus,
      scene: scene.value ?? null,
      sceneRevision: revision,
      rules: rules.value ?? [],
      runs: runsOf(judgedIds),
      changes: allChanges,
      overrides: overrides.value ?? {},
      problems,
      now,
      invalidations: extras.invalidations,
      demo: demo.demo.checklist,
      playtests: playtests.playtests,
    });
    // The newest runs, and every run a recommendation cites, so its evidence can be shown.
    const cited = new Set(
      [
        ...recommendations.slice(0, MAX_RECOMMENDATIONS),
        ...hidden.slice(0, MAX_RECOMMENDATIONS),
      ].flatMap((r) => r.runIds),
    );
    const sentRunIds = [...new Set([...newestIds, ...cited])];
    const carried = new Set([...sentRunIds, ...latestIds]);
    return {
      enabled: true,
      project,
      scene: scene.value ?? null,
      sceneRevision: revision,
      rules: rules.value ?? [],
      runs: runsOf(sentRunIds).sort(newestFirst),
      changes: allChanges.slice(0, MAX_CHANGES),
      recommendations: recommendations.slice(0, MAX_RECOMMENDATIONS),
      recommendationsOmitted: Math.max(0, recommendations.length - MAX_RECOMMENDATIONS),
      hiddenRecommendationCount: hiddenCount,
      hiddenRecommendations: hidden.slice(0, MAX_RECOMMENDATIONS),
      overrides: overrides.value ?? {},
      restoreBoundary: !scene.value
        ? "Nothing to restore yet."
        : scene.value.source === "fixture"
          ? FIXTURE_RESTORE_BOUNDARY
          : "Nightshift cannot restore changes to this scene yet.",
      problems,
      studio: yield* studio.describe(project.studioBinding),
      lease,
      latestByCheck: runsOf(latestIds),
      designReferences: [...extras.designReferences]
        .sort((a, b) => b.importedAt.localeCompare(a.importedAt) || a.id.localeCompare(b.id))
        .slice(0, MAX_DESIGN_VERSIONS),
      // The newest of each dependency decides staleness; the rest is history, kept short.
      invalidations: extras.invalidations.filter(
        (entry, i, all) =>
          i < MAX_INVALIDATIONS ||
          all.findIndex((other) => other.dependency === entry.dependency) === i,
      ),
      baselines: extras.baselines,
      briefAvailable: extras.briefAvailable,
      scenarios: playtests.scenarios,
      playtests: playtests.playtests,
      media: mediaItems,
      mediaFolder: store.path.join(root, ".nightshift", "media"),
      demo: demo.demo,
      memory: memory.entries,
      memoryOmitted: memory.omitted,
      contextLog: contextLog.entries,
      changeEvidence: evidenceIds,
      evidenceRuns: runsOf([
        ...new Set(evidenceIds.flatMap((evidence) => [...evidence.before, ...evidence.after])),
      ]).filter((run) => !carried.has(run.id)),
      scenes: scenes.scenes,
      views: views.views,
      ...(models.state === undefined ? {} : { models: models.state }),
      ...(mapCheck.value === undefined ? {} : { mapCheck: mapCheck.value }),
    } satisfies NightshiftProjectState;
  });

  const measure = Effect.fn("NightshiftService.measure")(function* (
    root: string,
    sceneId: string | undefined,
    now: string,
    // The Studio place launch checks may search when the project has no Luau files on disk.
    studioBinding?: NightshiftStudioBinding,
    // The project and caller, for the path script on a Studio capture; absent, it never runs.
    pathScript?: { readonly project: NightshiftProjectConfig; readonly hostAccess: boolean },
  ) {
    if (sceneId === undefined)
      return yield* fail("no-scene", "Load a scene before running checks.");
    const scene = yield* readScene(root, sceneId);
    if (scene.problem) return yield* fail("storage", "The active scene could not be read.");
    if (!scene.value) return yield* fail("no-scene", "The active scene no longer exists.");
    const rules = yield* readRules(store, root);
    if (rules.problem) return yield* fail("storage", "The check rules could not be read.");
    // Nothing a computed result depends on changed: the last batch still stands, so none is added.
    const revision = sceneRevision(scene.value);
    const enabled = (rules.value ?? []).filter((rule) => rule.enabled);
    const searchable =
      studioBinding !== undefined && (yield* studio.describe(studioBinding)).bindingStatus === "ok";
    const scripts = enabled.some((rule) => rule.kind === "launch-readiness")
      ? yield* readScripts(
          store,
          root,
          searchable ? (patterns) => studio.grepScripts(studioBinding, patterns) : null,
        )
      : undefined;
    // Launch results follow the scripts read, so what was read is part of the batch key.
    const keyed = scripts
      ? [enabled, scripts.digest ?? scripts.problem ?? scripts.source]
      : enabled;
    const legs =
      pathScript?.project.allowPathScript === true && pathEligible(scene.value)
        ? pathLegs(scene.value, enabled)
        : [];
    // Measured with pathfinding is a different batch from straight lines, at the same revision.
    const rulesDigest = canonicalJsonDigest(legs.length > 0 ? [keyed, "pathfinding"] : keyed);
    const last = lastRuleBatch(yield* readRunIndex(store, root), sceneId);
    if (last && last.sceneRevision === revision && last.rulesDigest === rulesDigest) {
      const { invalidations } = yield* readInvalidations(store, root);
      if (!invalidations.some((entry) => Date.parse(entry.at) > Date.parse(last.at))) {
        return { alreadyMeasured: true as const };
      }
    }
    const paths =
      legs.length > 0 && pathScript
        ? yield* measurePaths(store, studio, root, pathScript.project, scene.value, legs, {
            hostAccess: pathScript.hostAccess,
            now,
            newId: newId(),
          })
        : undefined;
    const batch = yield* random.uuidV4();
    let count = 0;
    const runs = runChecks(scene.value, rules.value ?? [], {
      now,
      newId: () => `${batch}-${++count}`,
      ...(scripts ? { scripts } : {}),
      ...(paths ? { paths } : {}),
    });
    yield* writeRuns(store, root, runs, {
      sceneId,
      sceneRevision: revision,
      // A batch the script could not measure is not the one asked for, so the next run retries.
      rulesDigest:
        paths && "unavailable" in paths
          ? canonicalJsonDigest([keyed, "pathfinding-unavailable"])
          : rulesDigest,
      at: now,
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

  const live = yield* PlaytestLive.make({
    store,
    studio,
    lock,
    signalFor,
    rootOf,
    enabledProject,
    scope: yield* Effect.scope,
  });
  const { sessions } = live;
  const library = NightshiftModels.make({
    store,
    studio,
    lock,
    signalFor,
    scope: yield* Effect.scope,
  });

  // Searching Studio drives a program on the host, which only a caller with host access may.
  const hostStudio = (
    project: NightshiftProjectConfig,
    options: { readonly hostAccess?: boolean } | undefined,
  ) => (options?.hostAccess === true ? project.studioBinding : undefined);
  const pathScriptFor = (
    project: NightshiftProjectConfig,
    options: { readonly hostAccess?: boolean } | undefined,
  ) => ({ project, hostAccess: options?.hostAccess === true });

  const run = Effect.fn("NightshiftService.run")(function* (
    root: string,
    command: NightshiftCommand,
    options: { readonly threadTitle?: string; readonly hostAccess?: boolean } | undefined,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const config = yield* readJson(root, "project.json", NightshiftProjectConfig);
    if (config.problem) {
      return yield* fail("storage", `project.json could not be read: ${config.problem.reason}`);
    }
    if (command.type === "enable") {
      yield* ensureIgnored(store, root);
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
    // Projects enabled before a line was added get it with their next command.
    yield* ensureIgnored(store, root);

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
        if (existing.problem && !command.reset) {
          return yield* fail(
            "storage",
            `${existing.problem.path} could not be read. Fix it first.`,
          );
        }
        // Loading the sample again only makes it the active scene; its records stay as they are.
        if (existing.value && !command.reset) {
          yield* writeJson(root, "project.json", {
            ...project,
            activeSceneId: SAMPLE_SCENE_ID,
            updatedAt: now,
          });
          return yield* measure(root, SAMPLE_SCENE_ID, now);
        }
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
        return yield* measure(
          root,
          project.activeSceneId,
          now,
          hostStudio(project, options),
          pathScriptFor(project, options),
        );
      case "setActiveScene": {
        const scene = yield* readScene(root, command.sceneId);
        if (scene.problem) {
          return yield* fail("storage", `${scene.problem.path} could not be read. Fix it first.`);
        }
        if (!scene.value) return yield* fail("no-scene", `There is no scene "${command.sceneId}".`);
        return yield* writeJson(root, "project.json", {
          ...project,
          activeSceneId: command.sceneId,
          updatedAt: now,
        });
      }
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
        if (typeof sceneId === "string") {
          yield* measure(
            root,
            sceneId,
            now,
            hostStudio(project, options),
            pathScriptFor(project, options),
          );
        }
        return;
      }
      case "captureViews":
        return yield* runCaptureViews(store, studio, root, project, now);
      case "setPathScript": {
        const { allowPathScript: _previous, ...rest } = project;
        return yield* writeJson(root, "project.json", {
          ...rest,
          ...(command.allow ? { allowPathScript: true } : {}),
          updatedAt: now,
        });
      }
      case "checkMapChanges":
        return yield* checkMapChanges(store, studio, root, project, { now, newId: newId() });
      case "designateSandbox":
      case "clearSandbox":
      case "setArtDirection":
      case "generateModel":
      case "changeModel":
      case "retextureModel":
      case "useModelVersion":
      case "arrangeModels":
      case "retakeModelPictures":
        return yield* library.run(root, command.projectId, project, command, now, newId());
      case "importScene": {
        const imported = decodeSceneImport(command.json, {
          fixtureSceneId: "imported",
          capturedAt: now,
        });
        if (Result.isFailure(imported)) return yield* fail("invalid-import", imported.failure);
        if ("export" in imported.success) {
          return yield* importProjectExport(store, root, project, imported.success.export, now);
        }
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
        if (project.activeSceneId !== undefined) {
          yield* measure(
            root,
            project.activeSceneId,
            now,
            hostStudio(project, options),
            pathScriptFor(project, options),
          );
        }
        return;
      case "startPlaytest": {
        const binding = project.studioBinding;
        const studioState = yield* studio.describe(binding);
        const capturable =
          binding !== undefined &&
          studioState.bindingStatus === "ok" &&
          studioState.consoleCapture === true;
        const native = capturable && options?.hostAccess !== false;
        const started = yield* runPlaytestCommand(store, root, project, command, {
          now,
          newId: newId(),
          sessions,
          native,
        });
        if (native && started && binding) {
          yield* live.startConsolePull(command.projectId, root, started.id, binding);
        } else if (capturable && started) {
          yield* appendPlaytestEvents(
            store,
            root,
            sessions,
            started,
            [
              {
                side: "manual",
                level: "warning",
                text: "Studio's console is not read for this session: this client may not run programs on the host. Paste the log instead.",
              },
            ],
            now,
          );
        }
        return;
      }
      case "finishPlaytest":
      case "cancelPlaytest":
        yield* live.stopConsolePull(command.playtestId);
        yield* runPlaytestCommand(store, root, project, command, {
          now,
          newId: newId(),
          sessions,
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
          sessions,
          native: false,
        });
        return;
      case "importMedia":
      case "exportHandoff":
        // `execute` runs these in two phases, so their copies never hold the project lock.
        return yield* fail("invalid-input", `${command.type} cannot run under the project lock.`);
      case "saveMediaBytes":
      case "updateMedia":
      case "removeMedia":
        return yield* runMediaCommand(store, root, project, command, { now, newId: newId() });
      case "addMemory":
      case "updateMemory":
      case "forgetMemory":
      case "recordContext":
        return yield* runMemoryCommand(store, root, command, { now, newId: newId() });
      case "saveDemo":
        return yield* saveDemo(store, root, command);
      case "setRecommendationOverride": {
        const current = yield* readOverrides(store, root);
        // A note about overrides left out still has the file's value; only an unreadable one stops.
        if (current.problem && !current.value) {
          return yield* fail(
            "storage",
            ".nightshift/overrides.json could not be read. Fix it first.",
          );
        }
        const { [command.key]: _previous, ...rest } = current.value ?? {};
        const next =
          command.state === "clear"
            ? rest
            : {
                ...rest,
                [command.key]: {
                  state: command.state,
                  ...(command.until === undefined ? {} : { until: command.until }),
                  updatedAt: now,
                },
              };
        return yield* writeJson(root, "overrides.json", newestOverrides(next).kept);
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
      // Copies run without the project lock; only reading and recording take it.
      if (command.type === "importMedia") {
        const root = yield* rootOf(command.projectId);
        yield* enabledProject(root);
        const staged = yield* stageImport(store, root, command, newId());
        // Once the index holds the item its file stays, whatever fails after that.
        let committed = false;
        const { state } = yield* withProject(command.projectId, (root) =>
          enabledProject(root).pipe(
            Effect.andThen(
              Effect.flatMap(DateTime.now, (now) =>
                commitImport(store, root, command, staged, DateTime.formatIso(now)),
              ),
            ),
            Effect.tap(() =>
              Effect.sync(() => {
                committed = true;
              }),
            ),
          ),
        ).pipe(
          Effect.onError(() => (committed ? Effect.void : discardStaged(store, root, staged))),
        );
        return { state, mediaId: staged.id };
      }
      if (command.type === "exportHandoff") {
        const { state } = yield* withProject(command.projectId, (root) =>
          enabledProject(root).pipe(Effect.andThen(ensureIgnored(store, root))),
        );
        if (!state.enabled) return yield* fail("not-enabled", "Nightshift is not enabled.");
        const root = yield* rootOf(command.projectId);
        const exportPath = yield* exportHandoff(store, root, state, {
          now: DateTime.formatIso(yield* DateTime.now),
          suffix: (yield* newId()).slice(0, 8),
        });
        return { state, exportPath };
      }
      const { result, state } = yield* withProject(command.projectId, (root) =>
        run(root, command, options),
      );
      // An export's path or a new media item's id.
      return { state, ...(typeof result === "object" && result !== null ? result : {}) };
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
                sessions,
                now,
              );
              yield* requireRunning(playtest);
              const { stored, dropped } = yield* appendPlaytestEvents(
                store,
                root,
                sessions,
                playtest,
                logLines(submission.log).map((line) => lineEvent(line, "agent", false)),
                now,
                { source: playtest.source === "manual" ? "studio-agent" : playtest.source },
              );
              return dropped > 0
                ? `Stored ${stored} lines; ${dropped} more were dropped: a playtest log holds at most 20000 events.`
                : `Stored ${stored} lines in playtest "${playtest.id}".`;
            }
            case "memory":
              return yield* submitMemory(store, root, submission.memory, {
                now,
                newId: newId(),
                threadId: caller.threadId,
              });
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

  const getScenario: NightshiftService["Service"]["getScenario"] = (input) =>
    lock.withLock(
      input.projectId,
      Effect.gen(function* () {
        const root = yield* rootOf(input.projectId);
        yield* enabledProject(root);
        return yield* readScenario(store, root, input.scenarioId);
      }),
    );

  return NightshiftService.of({
    subscribe,
    execute,
    status,
    submit,
    playtestLog: live.playtestLog,
    getScenario,
  });
});

export const layer = Layer.effect(NightshiftService, make);
