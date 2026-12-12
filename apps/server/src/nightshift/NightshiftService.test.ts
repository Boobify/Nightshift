import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  EventId,
  ProjectId,
  type NightshiftCommand,
  type NightshiftProjectState,
} from "@t3tools/contracts";
import { effectiveState } from "@t3tools/shared/nightshift/checks";
import { ZOO_SAMPLE_FIXTURE } from "@t3tools/shared/nightshift/fixture";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as NightshiftService from "./NightshiftService.ts";
import * as NightshiftStudio from "./NightshiftStudio.ts";

const PICKUP_RULE = "zoo-sample:earliest-pickup";
const CHANGE_ID = "zoo-sample.proposed-move";

const layerTest = RuntimeLayer.layerProjectService.pipe(
  Layer.provide(
    ProjectEnrichmentService.layer.pipe(
      Layer.provide(RepositoryIdentityResolver.layer),
      Layer.provide(ProjectFaviconResolver.layer.pipe(Layer.provide(T3ProjectFileLoader.layer))),
    ),
  ),
  Layer.provideMerge(ProjectStore.layer),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-nightshift-test-" }),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const registerProject = Effect.fn("NightshiftServiceTest.registerProject")(function* (
  projectId: ProjectId,
  workspaceRoot: string,
) {
  const at = "2026-12-12T00:00:00.000Z";
  yield* (yield* ProjectStore.ProjectStoreV2).apply({
    aggregateKind: "project",
    aggregateId: projectId,
    sequence: 1,
    occurredAt: at,
    eventId: EventId.make(`project:${projectId}`),
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "project.created",
    payload: {
      projectId,
      title: "Heist",
      workspaceRoot,
      defaultModelSelection: null,
      scripts: [],
      createdAt: at,
      updatedAt: at,
    },
  });
});

// A fresh instance each call, as a server restart builds one.
const startService = Layer.build(
  NightshiftService.layer.pipe(
    Layer.provide(
      Layer.effect(
        NightshiftStudio.NightshiftStudio,
        NightshiftStudio.make({ launcherPath: null }),
      ),
    ),
  ),
).pipe(Effect.map((context) => Context.get(context, NightshiftService.NightshiftService)));

const enabled = (state: NightshiftProjectState) => {
  if (!state.enabled) throw new Error("Expected Nightshift to be enabled");
  return state;
};

// A temp workspace registered as a real project, with a service over it.
const setup = Effect.fn("NightshiftServiceTest.setup")(function* (
  name: string,
  fileSystem?: FileSystem.FileSystem,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-nightshift-" });
  const projectId = ProjectId.make(`project-${name}`);
  yield* registerProject(projectId, root);
  const service = yield* fileSystem
    ? startService.pipe(Effect.provideService(FileSystem.FileSystem, fileSystem))
    : startService;
  const file = (relative: string) => path.join(root, ".nightshift", relative);
  return {
    root,
    projectId,
    service,
    file,
    readText: (relative: string) => fs.readFileString(file(relative)),
    execute: (command: NightshiftCommand) =>
      service.execute(command).pipe(Effect.map((result) => result.state)),
    failure: (command: NightshiftCommand) => service.execute(command).pipe(Effect.flip),
    snapshot: (from = service) =>
      from.subscribe(projectId).pipe(Stream.runHead, Effect.map(Option.getOrThrow)),
  };
});

it.layer(layerTest)("NightshiftService", (it) => {
  describe("the fixture loop on disk", () => {
    it.effect("enables, measures, applies, re-measures, reverts and survives a restart", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const {
          root,
          projectId: PROJECT_ID,
          service,
          file,
          execute,
          failure,
          snapshot,
        } = yield* setup("loop");
        const readJson = (relative: string) =>
          fs.readFileString(file(relative)).pipe(Effect.map((text): unknown => JSON.parse(text)));
        const minuteLater = TestClock.adjust("1 minute");

        // 1. Opt-in: nothing exists until enabled.
        expect(yield* snapshot()).toEqual({ enabled: false });
        expect(yield* fs.exists(path.join(root, ".nightshift"))).toBe(false);
        expect((yield* failure({ type: "runChecks", projectId: PROJECT_ID })).reason).toBe(
          "not-enabled",
        );
        const fresh = enabled(
          yield* execute({ type: "enable", projectId: PROJECT_ID, name: "Heist" }),
        );
        expect(fresh.scene).toBeNull();
        expect(fresh.project.focus).toBe("full-rebuild");
        expect(fresh.recommendations[0]?.key).toBe("setup:no-scene");
        expect(yield* fs.readFileString(file(".gitignore"))).toBe("media/\ncache/\n");
        expect((yield* failure({ type: "runChecks", projectId: PROJECT_ID })).reason).toBe(
          "no-scene",
        );

        // 2. The sample's east jewel misses the goal, measured from geometry.
        yield* minuteLater;
        const loaded = enabled(yield* execute({ type: "loadSample", projectId: PROJECT_ID }));
        expect(loaded.recommendations[0]).toMatchObject({
          key: `check:${PICKUP_RULE}:east`,
          tier: "goal-blocker",
          title: "The east jewel is reachable in 12.4 s. Your goal is at least 25 s.",
        });
        expect(
          loaded.runs
            .filter((run) => !run.ruleId.endsWith("earliest-pickup"))
            .map((run) => [run.ruleId, run.state]),
        ).toEqual(
          expect.arrayContaining([
            ["zoo-sample:vent-continuity", "unknown"],
            ["zoo-sample:guard-sightline", "unknown"],
          ]),
        );
        const originalScene = yield* fs.readFileString(file("scenes/zoo-sample.json"));
        const originalRuns = loaded.runs;

        // 3. A change planned against an old revision is refused; the right one applies.
        yield* minuteLater;
        const stale = yield* failure({
          type: "applyChange",
          projectId: PROJECT_ID,
          changeId: CHANGE_ID,
          expectedRevision: "not-the-revision",
        });
        expect(stale.reason).toBe("stale-change");
        expect(yield* fs.readFileString(file("scenes/zoo-sample.json"))).toBe(originalScene);

        const firstSnapshot = yield* Deferred.make<void>();
        const pushed = yield* service.subscribe(PROJECT_ID).pipe(
          Stream.tap(() => Deferred.succeed(firstSnapshot, undefined)),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Deferred.await(firstSnapshot);
        const applied = enabled(
          yield* execute({
            type: "applyChange",
            projectId: PROJECT_ID,
            changeId: CHANGE_ID,
            expectedRevision: loaded.sceneRevision!,
          }),
        );
        expect(enabled((yield* Fiber.join(pushed))[1]!)).toEqual(applied);
        expect(applied.sceneRevision).not.toBe(loaded.sceneRevision);
        expect(originalRuns.map((run) => effectiveState(run, applied.sceneRevision!))).toEqual(
          originalRuns.map(() => "stale"),
        );
        expect(applied.recommendations[0]).toMatchObject({
          tier: "untested-change",
          key: `change:${CHANGE_ID}:untested`,
        });

        // 4. Re-measuring passes from the moved geometry; history is untouched.
        yield* minuteLater;
        const measured = enabled(yield* execute({ type: "runChecks", projectId: PROJECT_ID }));
        const pickup = measured.runs.find(
          (run) => run.ruleId === PICKUP_RULE && run.sceneRevision === measured.sceneRevision,
        );
        const [spawn, bridge] = [
          ZOO_SAMPLE_FIXTURE.points.spawn!,
          ZOO_SAMPLE_FIXTURE.points.bridge!,
        ];
        const [x, z] = ZOO_SAMPLE_FIXTURE.proposedMove!.to;
        expect(pickup?.state).toBe("pass");
        expect(pickup?.value).toBeCloseTo(
          (Math.hypot(bridge[0] - spawn[0], bridge[1] - spawn[1]) +
            Math.hypot(x - bridge[0], z - bridge[1])) /
            ZOO_SAMPLE_FIXTURE.speed +
            ZOO_SAMPLE_FIXTURE.pickupSeconds,
          10,
        );
        for (const run of originalRuns) {
          expect(yield* readJson(`runs/${run.id}.json`)).toEqual(run);
        }

        // 5. Reverting restores the original scene through the stored inverse.
        yield* minuteLater;
        const reverted = enabled(
          yield* execute({ type: "revertChange", projectId: PROJECT_ID, changeId: CHANGE_ID }),
        );
        expect(reverted.changes.find((r) => r.change.id === CHANGE_ID)).toMatchObject({
          status: "reverted",
          restoreVerified: true,
        });
        expect(yield* readJson("scenes/zoo-sample.json")).toEqual(JSON.parse(originalScene));

        // 6. A restart reads the same state back from disk.
        const restarted = yield* startService;
        expect(yield* snapshot(restarted)).toEqual(reverted);

        // 7. Corrupt records are reported, never fatal, never rewritten.
        yield* fs.writeFileString(file(`runs/${originalRuns[0]!.id}.json`), "{");
        yield* fs.writeFileString(file("scenes/zoo-sample.json"), '{"id": 1}');
        const damaged = enabled(yield* snapshot());
        expect(damaged.problems.map((problem) => problem.path).sort()).toEqual([
          `.nightshift/runs/${originalRuns[0]!.id}.json`,
          ".nightshift/scenes/zoo-sample.json",
        ]);
        expect(damaged.recommendations[0]?.tier).toBe("data-loss");
        expect(yield* fs.readFileString(file("scenes/zoo-sample.json"))).toBe('{"id": 1}');

        // 8. Bad input is refused before anything touches the disk.
        const unknownProject = ProjectId.make("project-missing");
        expect((yield* failure({ type: "runChecks", projectId: unknownProject })).reason).toBe(
          "project-not-found",
        );
        expect(
          (yield* failure({ type: "revertChange", projectId: PROJECT_ID, changeId: "../x" }))
            .reason,
        ).toBe("invalid-id");
      }),
    );

    it.effect("writes only by the ids it read by, refusing records named differently inside", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, projectId, file, readText, execute, failure, snapshot } =
          yield* setup("tamper");
        yield* execute({ type: "enable", projectId, name: "Heist" });
        const loaded = enabled(yield* execute({ type: "loadSample", projectId }));
        const runId = loaded.runs[0]!.id;
        const runBefore = yield* readText(`runs/${runId}.json`);
        const record = JSON.parse(yield* readText(`changes/${CHANGE_ID}.json`));
        const planted = { ...record, change: { ...record.change, id: `../runs/${runId}` } };
        yield* fs.writeFileString(file("changes/foo.json"), JSON.stringify(planted));

        const refused = yield* failure({
          type: "applyChange",
          projectId,
          changeId: "foo",
          expectedRevision: loaded.sceneRevision!,
        });
        expect(refused.reason).toBe("storage");

        const scene = JSON.parse(yield* readText("scenes/zoo-sample.json"));
        yield* fs.writeFileString(
          file("scenes/zoo-sample.json"),
          JSON.stringify({ ...scene, id: "../../x" }),
        );
        expect(
          (yield* failure({
            type: "applyChange",
            projectId,
            changeId: CHANGE_ID,
            expectedRevision: loaded.sceneRevision!,
          })).reason,
        ).toBe("stale-change");

        expect(yield* readText(`runs/${runId}.json`)).toBe(runBefore);
        expect(yield* fs.exists(path.join(root, "x.json"))).toBe(false);
        expect(yield* fs.exists(file("x.json"))).toBe(false);
        expect(JSON.parse(yield* readText(`changes/${CHANGE_ID}.json`)).status).toBe("proposed");
        expect(
          enabled(yield* snapshot())
            .problems.map((problem) => problem.path)
            .sort(),
        ).toEqual([".nightshift/changes/foo.json", ".nightshift/scenes/zoo-sample.json"]);
      }),
    );

    it.effect("reports unreadable files and a corrupt project.json without overwriting", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { projectId, file, readText, execute, failure, snapshot } = yield* setup("damaged");
        yield* execute({ type: "enable", projectId, name: "Heist" });
        yield* execute({ type: "loadSample", projectId });

        // A folder where a run file belongs cannot be read; the snapshot still arrives.
        yield* fs.makeDirectory(file("runs/unreadable.json"));
        expect(enabled(yield* snapshot()).problems).toEqual([
          { path: ".nightshift/runs/unreadable.json", reason: "Could not be read." },
        ]);

        yield* fs.writeFileString(file("project.json"), "{");
        expect(yield* snapshot()).toEqual({ enabled: false });
        for (const command of [
          { type: "runChecks", projectId },
          { type: "enable", projectId, name: "Other" },
        ] as const) {
          const error = yield* failure(command);
          expect(error.reason).toBe("storage");
          expect(error.detail).toMatch(/^project\.json could not be read: /);
        }
        expect(yield* readText("project.json")).toBe("{");
      }),
    );

    it.effect("pins, snoozes, dismisses and clears, and keeps data across disable", () =>
      Effect.gen(function* () {
        const { projectId, execute, snapshot } = yield* setup("overrides");
        yield* execute({ type: "enable", projectId, name: "Heist" });
        const loaded = enabled(yield* execute({ type: "loadSample", projectId }));
        const [pickup, guard, vent] = loaded.recommendations.map((r) => r.key);
        const override = (key: string, state: "pinned" | "snoozed" | "dismissed" | "clear") =>
          execute({
            type: "setRecommendationOverride",
            projectId,
            key: key!,
            state,
            ...(state === "snoozed" ? { until: "2027-01-01T00:00:00.000Z" } : {}),
          }).pipe(Effect.map(enabled));

        expect((yield* override(vent!, "pinned")).recommendations[0]).toMatchObject({
          key: vent,
          override: "pinned",
        });
        yield* override(pickup!, "snoozed");
        const hidden = yield* override(guard!, "dismissed");
        expect(hidden.hiddenRecommendationCount).toBe(2);
        expect(hidden.hiddenRecommendations.map((r) => r.key)).toEqual([guard, pickup].sort());
        expect(hidden.recommendations.map((r) => r.key)).toEqual([vent]);

        yield* override(vent!, "clear");
        yield* override(pickup!, "clear");
        const cleared = yield* override(guard!, "clear");
        expect(cleared.overrides).toEqual({});
        expect(cleared.hiddenRecommendations).toEqual([]);
        expect(cleared.recommendations.map((r) => r.key)).toEqual([pickup, guard, vent]);

        yield* override(vent!, "pinned");
        const before = enabled(yield* snapshot());
        expect(yield* execute({ type: "disable", projectId })).toEqual({ enabled: false });
        const after = enabled(yield* execute({ type: "enable", projectId, name: "Ignored" }));
        expect({ ...after, project: { ...after.project, updatedAt: "" } }).toEqual({
          ...before,
          project: { ...before.project, updatedAt: "" },
        });
      }),
    );

    it.effect("puts the scene back when the change record cannot be written", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        let failRecordWrites = false;
        const flaky = FileSystem.FileSystem.of({
          ...fs,
          rename: (from, to) =>
            failRecordWrites && to.includes("changes")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "Unknown",
                    module: "FileSystem",
                    method: "rename",
                    pathOrDescriptor: to,
                  }),
                )
              : fs.rename(from, to),
        });
        const { projectId, readText, execute, failure } = yield* setup("rollback", flaky);
        yield* execute({ type: "enable", projectId, name: "Heist" });
        const loaded = enabled(yield* execute({ type: "loadSample", projectId }));
        const sceneBefore = yield* readText("scenes/zoo-sample.json");
        const recordBefore = yield* readText(`changes/${CHANGE_ID}.json`);

        failRecordWrites = true;
        const error = yield* failure({
          type: "applyChange",
          projectId,
          changeId: CHANGE_ID,
          expectedRevision: loaded.sceneRevision!,
        });
        expect(error.reason).toBe("storage");
        expect(yield* readText("scenes/zoo-sample.json")).toBe(sceneBefore);
        expect(yield* readText(`changes/${CHANGE_ID}.json`)).toBe(recordBefore);
      }),
    );
  });
});
