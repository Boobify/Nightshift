import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  EventId,
  ProjectId,
  type NightshiftCommand,
  type NightshiftProjectState,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as NightshiftService from "./NightshiftService.ts";
import * as NightshiftStudio from "./NightshiftStudio.ts";

const FAKE = new URL("./testing/fakeStudioMcp.mjs", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1",
);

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
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-nightshift-studio-" }),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const registerProject = Effect.fn("NightshiftStudioTest.registerProject")(function* (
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

const enabled = (state: NightshiftProjectState) => {
  if (!state.enabled) throw new Error("Expected Nightshift to be enabled");
  return state;
};

const instance = (path: string, uniqueId: string, position: string) => ({
  name: path.split(".").at(-1),
  className: "Part",
  path,
  uniqueId,
  properties: { "CFrame.Position": position },
  attributes: {},
  children: {},
});

const HEIST_FILE = { id: "s-1", name: "Heist", file: "C:/places/Heist.rbxl", mode: "Edit" };
const HEIST_CLOUD = { id: "s-2", name: "Heist", placeId: 123, mode: "Edit" };
const SCENARIO = {
  tools: [
    "list_roblox_studios",
    "get_studio_state",
    "search_game_tree",
    "inspect_instance",
    "execute_luau",
    "start_stop_play",
    "save_place",
    "screen_capture",
  ],
  studios: [HEIST_FILE, HEIST_CLOUD],
  state: { mode: "Edit", availableDatamodelTypes: ["Edit"] },
  trees: {
    "s-1": [
      { name: "Spawn", className: "SpawnLocation", fullPath: "Workspace.Spawn" },
      { name: "Jewel", className: "Part", fullPath: "Workspace.Jewel" },
      { name: "Door", className: "Part", fullPath: "Workspace.Door" },
      { name: "Baseplate", className: "Part", fullPath: "Workspace.Baseplate" },
      {
        name: "GuardPost",
        className: "Model",
        fullPath: "Workspace.GuardPost",
        unexploredChildCount: 2,
      },
    ],
  },
  instances: {
    "s-1": {
      "Workspace.Spawn": instance("Workspace.Spawn", "RBX-S", "0, 3, 0"),
      "Workspace.Jewel": instance("Workspace.Jewel", "RBX-J", "200, 1, 300"),
      "Workspace.Door": {
        matches: [
          instance("Workspace.Door", "RBX-D1", "10, 0, 10"),
          instance("Workspace.Door", "RBX-D2", "20, 0, 20"),
        ],
      },
      "Workspace.GuardPost": instance("Workspace.GuardPost", "RBX-G", "5, 0, 5"),
    },
  },
};

it.layer(layerTest)("NightshiftStudio", (it) => {
  describe("a read-only Studio connection", () => {
    it.effect("connects, binds, captures and refuses stale or swapped bindings", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "nightshift-studio-" });
        const other = yield* fs.makeTempDirectoryScoped({ prefix: "nightshift-studio-other-" });
        const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "nightshift-studio-fake-" });
        const scenarioFile = path.join(scratch, "scenario.json");
        const log = path.join(scratch, "log.jsonl");
        const writeScenario = (changes: Record<string, unknown> = {}) =>
          fs.writeFileString(scenarioFile, JSON.stringify({ ...SCENARIO, log, ...changes }));
        yield* writeScenario();

        const projectId = ProjectId.make("project-studio");
        const otherId = ProjectId.make("project-studio-other");
        yield* registerProject(projectId, root);
        yield* registerProject(otherId, other);
        const service = yield* Layer.build(
          NightshiftService.layer.pipe(
            Layer.provide(
              Layer.effect(
                NightshiftStudio.NightshiftStudio,
                // The official launcher is never looked for here, only a temp path that does not exist.
                NightshiftStudio.make({ launcherPath: path.join(scratch, "no-mcp.bat") }),
              ),
            ),
          ),
        ).pipe(Effect.map((context) => Context.get(context, NightshiftService.NightshiftService)));
        const run = (command: NightshiftCommand) =>
          service.execute(command).pipe(Effect.map((result) => enabled(result.state)));
        const failure = (command: NightshiftCommand) => service.execute(command).pipe(Effect.flip);
        const snapshot = () =>
          service
            .subscribe(projectId)
            .pipe(Stream.runHead, Effect.map(Option.getOrThrow), Effect.map(enabled));
        const file = (relative: string) => path.join(root, ".nightshift", relative);

        const first = yield* run({ type: "enable", projectId, name: "Heist" });
        yield* run({ type: "enable", projectId: otherId, name: "Other" });
        expect(first.studio).toMatchObject({
          status: "not-configured",
          bindingStatus: "none",
          liveVerified: false,
        });
        expect(first.studio.capabilities).toHaveLength(10);
        expect(first.studio.capabilities.every((row) => row.support === "unknown")).toBe(true);
        expect(first.studio.detectedCommand).toBeUndefined();
        expect(yield* failure({ type: "captureScene", projectId })).toMatchObject({
          reason: "binding-stale",
        });

        // Another project's subscriber hears about the shared connection.
        const watcher = yield* service.subscribe(otherId).pipe(
          Stream.map(enabled),
          Stream.takeUntil((state) => state.studio.status === "connected"),
          Stream.runCollect,
          Effect.forkScoped,
        );
        const connected = yield* run({
          type: "connectStudio",
          projectId,
          command: { command: process.execPath, args: [FAKE, scenarioFile] },
        });
        const heard = yield* Fiber.join(watcher);
        expect(heard.at(-1)?.studio.status).toBe("connected");

        expect(connected.studio.status).toBe("connected");
        expect(connected.studio.liveVerified).toBe(true);
        expect(connected.studio.studios.map((s) => [s.id, s.name, s.file, s.placeId])).toEqual([
          ["s-1", "Heist", "C:/places/Heist.rbxl", undefined],
          ["s-2", "Heist", undefined, "123"],
        ]);
        const rows = Object.fromEntries(
          connected.studio.capabilities.map((row) => [row.capability, row]),
        );
        expect(rows.reading).toMatchObject({ support: "native", verified: false });
        expect(rows.selection?.support).toBe("unsupported");
        expect(rows.undo?.support).toBe("unsupported");
        expect(rows["play control"]).toMatchObject({
          support: "agent",
          tools: ["start_stop_play"],
        });
        expect(rows.saving).toMatchObject({ support: "agent", tools: ["save_place"] });
        expect(rows.multiplayer?.support).toBe("manual");

        const bound = yield* run({ type: "bindStudio", projectId, studioId: "s-1" });
        expect(bound.studio.bindingStatus).toBe("ok");
        expect(bound.project.studioBinding).toMatchObject({
          studioId: "s-1",
          name: "Heist",
          file: "C:/places/Heist.rbxl",
        });

        const captured = yield* run({ type: "captureScene", projectId, maxObjects: 3 });
        const scene = captured.scene!;
        expect(scene).toMatchObject({
          id: "studio-Heist",
          source: "studio-native",
          sample: false,
          edges: [],
          place: { studioId: "s-1", placeName: "Heist", dataModel: "Edit" },
        });
        expect(scene.objects.map((o) => [o.id, o.role, o.position, o.elevation])).toEqual([
          ["RBX-S", "spawn", [0, 0], 3],
          ["RBX-J", "jewel", [200, 300], 1],
          ["RBX-D1", "door", [10, 10], 0],
          ["RBX-D2", "door", [20, 20], 0],
        ]);
        expect(scene.gaps).toContain(
          "No walkable graph captured: route times are straight-line lower bounds",
        );
        expect(scene.gaps).toContain("1 matching instances were not inspected (capture limit)");
        expect(scene.gaps.filter((gap) => gap.includes("is one of 2 instances"))).toHaveLength(2);
        expect(captured.project.activeSceneId).toBe("studio-Heist");
        expect(
          captured.studio.capabilities.find((row) => row.capability === "reading")?.verified,
        ).toBe(true);
        expect(yield* fs.exists(file("mapping.json"))).toBe(true);

        // A second capture keeps the first in history.
        yield* run({ type: "captureScene", projectId });
        expect(yield* fs.readDirectory(file("scenes/history"))).toHaveLength(1);
        const sceneText = yield* fs.readFileString(file("scenes/studio-Heist.json"));

        // The bound session ends; the other "Heist" is never used in its place.
        yield* writeScenario({ studios: [HEIST_CLOUD] });
        expect(yield* failure({ type: "captureScene", projectId })).toMatchObject({
          reason: "binding-stale",
          detail: "The bound Studio session ended. Rebind to continue.",
        });
        expect((yield* snapshot()).studio.bindingStatus).toBe("stale");

        // The same session id now has a different place open.
        yield* writeScenario({ studios: [{ ...HEIST_FILE, name: "Gallery" }, HEIST_CLOUD] });
        expect(yield* failure({ type: "captureScene", projectId })).toMatchObject({
          reason: "binding-mismatch",
          detail: "The Studio session now has a different place open.",
        });
        expect(yield* fs.readFileString(file("scenes/studio-Heist.json"))).toBe(sceneText);

        // The process exits mid-capture: nothing is written and the connection says why.
        yield* writeScenario({ exitOn: { tool: "inspect_instance", after: 1 } });
        yield* run({ type: "connectStudio", projectId });
        const broken = yield* failure({ type: "captureScene", projectId });
        expect(broken.reason).toBe("studio-failed");
        // Reported as the exit itself, not as a request that later timed out.
        expect(broken.detail).toMatch(/exited|closed its output/);
        expect(broken.detail).toContain(
          "Capture stopped while inspecting instances, after reading 1 of 4 instances. Nothing was written.",
        );
        expect(yield* fs.readFileString(file("scenes/studio-Heist.json"))).toBe(sceneText);
        expect(yield* fs.readDirectory(file("scenes/history"))).toHaveLength(1);
        const after = yield* snapshot();
        expect(after.studio.status).toBe("disconnected");
        expect(after.studio.lastError).toMatch(/exited|closed/);

        // Nightshift never sent a tool outside its read-only allowlist.
        const calls = (yield* fs.readFileString(log))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { method: string; params?: { name?: string } })
          .filter((request) => request.method === "tools/call")
          .map((request) => request.params?.name);
        expect(new Set(calls)).toEqual(
          new Set([
            "list_roblox_studios",
            "get_studio_state",
            "search_game_tree",
            "inspect_instance",
          ]),
        );
      }).pipe(Effect.scoped, TestClock.withLive),
    );
  });
});
