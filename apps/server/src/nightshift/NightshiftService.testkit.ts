// oxlint-disable effecttsgo/node-builtin-import -- Node's own retrying rm runs on real timers, which a TestClock-driven Effect retry cannot.
import * as NodeFSP from "node:fs/promises";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EventId,
  ProjectId,
  type NightshiftCommand,
  type NightshiftProjectState,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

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

/** A real ProjectService over in-memory SQLite, for services that read project roots. */
export const layerTest = RuntimeLayer.layerProjectService.pipe(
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
export const startService = Layer.build(
  NightshiftService.layer.pipe(
    Layer.provide(
      Layer.effect(
        NightshiftStudio.NightshiftStudio,
        NightshiftStudio.make({ launcherPath: null }),
      ),
    ),
  ),
).pipe(Effect.map((context) => Context.get(context, NightshiftService.NightshiftService)));

export const enabled = (state: NightshiftProjectState) => {
  if (!state.enabled) throw new Error("Expected Nightshift to be enabled");
  return state;
};

// A temp workspace registered as a real project, with a service over it.
export const setup = Effect.fn("NightshiftServiceTest.setup")(function* (
  name: string,
  options: { readonly fileSystem?: FileSystem.FileSystem; readonly projectId?: ProjectId } = {},
) {
  const { fileSystem } = options;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectory({ prefix: "t3code-nightshift-" });
  // On Windows, on-access antivirus scanning can still hold a file the test just read or wrote as
  // the tree is removed (EBUSY). Node retries only that removal, on real timers (the tests run on
  // a TestClock); a failure after the last attempt fails the test.
  yield* Effect.addFinalizer(() =>
    Effect.promise(() =>
      NodeFSP.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
    ),
  );
  const projectId = options.projectId ?? ProjectId.make(`project-${name}`);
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
