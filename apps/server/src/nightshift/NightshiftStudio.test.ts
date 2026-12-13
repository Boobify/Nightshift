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
import * as Schedule from "effect/Schedule";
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

// Replies in the exact shapes the live Studio MCP server returns.
const instance = (path: string, uniqueId: string, position: string) => ({
  path,
  name: path.split(".").at(-1),
  className: "Part",
  uniqueId,
  children: { immediateChildren: [], totalDescendants: 0, childrenCount: 0 },
  properties: { "CFrame.Position": position, Anchored: true, Transparency: 0 },
});
const studioState = (mode: string, available: string, focused: string) =>
  [
    `- Current Studio Mode: ${mode}`,
    `- Available DataModels: ${available}`,
    `- Focused DataModel in the viewport: ${focused}`,
  ].join("\n");
const EDIT_STATE = studioState("Edit", "Edit", "Edit");
const PLAY_STATE = studioState("Play", "Client, Server", "Client");

const S1 = "6f1c2b9e-0d3a-4c55-9a1e-111111111111";
const S2 = "6f1c2b9e-0d3a-4c55-9a1e-222222222222";
const HEIST_FILE = {
  file: "Heist.rbxl",
  id: S1,
  mode: "Edit",
  name: "Heist",
  persistedToCloud: false,
  state: EDIT_STATE,
};
const HEIST_CLOUD = {
  id: S2,
  mode: "Play",
  name: "Heist",
  placeId: 123,
  persistedToCloud: true,
  state: PLAY_STATE,
};
const tree = (rows: ReadonlyArray<readonly [string, string]>) => [
  { parentName: "Game", fullPath: "Workspace", name: "Workspace", className: "Workspace" },
  ...rows.map(([name, className]) => ({
    parentName: "Workspace",
    fullPath: `Workspace.${name}`,
    name,
    className,
  })),
];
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
  states: { [S1]: EDIT_STATE, [S2]: PLAY_STATE },
  trees: {
    [S1]: [
      ...tree([
        ["Camera", "Camera"],
        ["Spawn", "SpawnLocation"],
        ["Jewel", "Part"],
        ["Door", "Part"],
        ["Baseplate", "Part"],
      ]),
      {
        parentName: "Workspace",
        fullPath: "Workspace.GuardPost",
        name: "GuardPost",
        className: "Model",
        childSummary: "2 children (2 Part)",
        unexploredChildCount: 2,
      },
    ],
    [S2]: tree([["Jewel", "Part"]]),
  },
  instances: {
    [S1]: {
      "Workspace.Spawn": instance("Workspace.Spawn", "RBX-S", "0, 3, 0"),
      "Workspace.Jewel": instance("Workspace.Jewel", "RBX-J", "200, 1, 300"),
      "Workspace.Door": {
        matches: [
          instance("Workspace.Door", "RBX-D1", "10, 0, 10"),
          instance("Workspace.Door", "RBX-D2", "20, 0, 20"),
        ],
        count: 2,
        totalFound: 2,
        note: "Multiple instances found with path 'Workspace.Door'. All 2 matches are included below.",
      },
      "Workspace.GuardPost": {
        path: "Workspace.GuardPost",
        name: "GuardPost",
        className: "Model",
        uniqueId: "00000000-0000-0000-0000-000000000000",
        children: { immediateChildren: [], totalDescendants: 2, childrenCount: 2 },
        properties: { "WorldPivot.Position": "5, 0, 5" },
      },
    },
    [S2]: { "Workspace.Jewel": instance("Workspace.Jewel", "RBX-PLAY", "1, 0, 1") },
  },
};

type Request = { method: string; params?: { name?: string; arguments?: Record<string, unknown> } };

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
          [S1, "Heist", "Heist.rbxl", undefined],
          [S2, "Heist", undefined, "123"],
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

        const bound = yield* run({ type: "bindStudio", projectId, studioId: S1 });
        expect(bound.studio.bindingStatus).toBe("ok");
        expect(bound.project.studioBinding).toMatchObject({
          studioId: S1,
          name: "Heist",
          file: "Heist.rbxl",
        });

        // A state reply alone does not verify reading, even when it is read successfully.
        yield* writeScenario({ states: { [S1]: studioState("Edit", "", "") } });
        expect(yield* failure({ type: "captureScene", projectId })).toMatchObject({
          reason: "studio-failed",
        });
        const stateOnly = yield* snapshot();
        expect(stateOnly.studio.liveVerified).toBe(true);
        expect(
          stateOnly.studio.capabilities.find((row) => row.capability === "reading")?.verified,
        ).toBe(false);
        expect(yield* fs.exists(file("scenes"))).toBe(false);
        yield* writeScenario();

        const captured = yield* run({ type: "captureScene", projectId, maxObjects: 3 });
        const scene = captured.scene!;
        expect(scene).toMatchObject({
          id: "studio-Heist",
          source: "studio-native",
          sample: false,
          edges: [],
          place: { studioId: S1, placeName: "Heist", dataModel: "Edit", instancesSeen: 7 },
        });
        // A new capture is measured once, against the default rules it created.
        expect(captured.rules.map((rule) => rule.id)).toEqual([
          "earliest-pickup",
          "vent-continuity",
          "guard-sightline",
        ]);
        expect(
          captured.runs.filter((r) => r.sceneRevision === captured.sceneRevision).length,
        ).toBeGreaterThan(0);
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
        // Reading the mode alone does not verify reading; the tree and instances do.
        expect(
          captured.studio.capabilities.find((row) => row.capability === "reading")?.tools,
        ).toContain("search_game_tree");
        expect(
          captured.studio.capabilities.find((row) => row.capability === "reading")?.verified,
        ).toBe(true);
        expect(yield* fs.exists(file("mapping.json"))).toBe(true);

        // Later captures keep each earlier one in history, even with the same geometry.
        const full = yield* run({ type: "captureScene", projectId });
        expect(full.scene?.objects.map((o) => o.id)).toContain("Workspace.GuardPost");
        expect(full.scene?.gaps).toContain(
          "Some instances have no usable unique id; they are tracked by path and will not survive a rename",
        );
        yield* run({ type: "captureScene", projectId });
        yield* run({ type: "captureScene", projectId });
        const history = yield* fs.readDirectory(file("scenes/history"));
        expect(history).toHaveLength(3);
        const revisionOf = (name: string) => name.slice(name.lastIndexOf("-") + 1);
        // The second and third captures read the same geometry and are both kept.
        expect(new Set(history.map(revisionOf)).size).toBe(2);
        const sceneText = yield* fs.readFileString(file("scenes/studio-Heist.json"));

        // The bound session ends; the other "Heist" is never used in its place.
        yield* writeScenario({ studios: [HEIST_CLOUD] });
        expect(yield* failure({ type: "captureScene", projectId })).toMatchObject({
          reason: "binding-stale",
          detail: "The bound Studio session ended. Rebind to continue.",
        });
        expect((yield* snapshot()).studio.bindingStatus).toBe("stale");

        // The same session id now has a different place open.
        yield* writeScenario({
          studios: [{ ...HEIST_FILE, name: "Gallery.rbxl", file: "Gallery.rbxl" }, HEIST_CLOUD],
        });
        expect(yield* failure({ type: "captureScene", projectId })).toMatchObject({
          reason: "binding-mismatch",
          detail: "The Studio session now has a different place open.",
        });
        expect(yield* fs.readFileString(file("scenes/studio-Heist.json"))).toBe(sceneText);

        // The place changes while it is being read: the capture is refused and nothing is written.
        yield* writeScenario({
          swapStudiosAfter: {
            tool: "inspect_instance",
            studios: [{ ...HEIST_FILE, name: "Gallery.rbxl", file: "Gallery.rbxl" }, HEIST_CLOUD],
          },
        });
        yield* run({ type: "connectStudio", projectId });
        expect(yield* failure({ type: "captureScene", projectId })).toMatchObject({
          reason: "binding-mismatch",
        });
        expect(yield* fs.readFileString(file("scenes/studio-Heist.json"))).toBe(sceneText);
        expect(yield* fs.readDirectory(file("scenes/history"))).toHaveLength(3);

        // Disconnect stops a capture that is still running in the same project.
        yield* writeScenario({ hangOn: "inspect_instance" });
        yield* run({ type: "connectStudio", projectId });
        const inspectCalls = fs.readFileString(log).pipe(
          Effect.map(
            (text) =>
              text
                .trim()
                .split("\n")
                .filter((line) => line.includes('"inspect_instance"')).length,
          ),
        );
        const before = yield* inspectCalls;
        const running = yield* failure({ type: "captureScene", projectId }).pipe(Effect.forkChild);
        // The fake is another process: its request log is the only sign the capture is under way.
        yield* inspectCalls.pipe(
          Effect.repeat({
            until: (count) => count > before,
            schedule: Schedule.spaced("20 millis"),
          }),
          Effect.timeout("10 seconds"),
        );
        const disconnected = yield* run({ type: "disconnectStudio", projectId });
        expect(disconnected.studio.status).toBe("disconnected");
        // A disconnect forgets what was verified: the next connection earns it again.
        expect(disconnected.studio.liveVerified).toBe(false);
        expect(disconnected.studio.capabilities.some((row) => row.verified)).toBe(false);
        const stopped = yield* Fiber.join(running);
        expect(stopped.reason).toBe("studio-failed");
        expect(stopped.detail).toContain(
          "Capture stopped while inspecting instances, after reading 0 of 4 instances. Nothing was written.",
        );
        expect(yield* fs.readFileString(file("scenes/studio-Heist.json"))).toBe(sceneText);

        // A playing place is read through its Server data model.
        yield* writeScenario();
        yield* run({ type: "connectStudio", projectId });
        yield* run({ type: "bindStudio", projectId, studioId: S2 });
        const played = yield* run({ type: "captureScene", projectId });
        expect(played.scene?.place).toMatchObject({
          studioId: S2,
          placeId: "123",
          dataModel: "Server",
        });
        expect(played.scene?.objects.map((o) => o.id)).toEqual(["RBX-PLAY"]);
        const searches = (yield* fs.readFileString(log))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Request)
          .filter((request) => request.params?.name === "search_game_tree");
        expect(searches.at(-1)?.params?.arguments).toMatchObject({
          studio_id: S2,
          datamodel_type: "Server",
        });
        yield* run({ type: "bindStudio", projectId, studioId: S1 });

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
        expect(yield* fs.readDirectory(file("scenes/history"))).toHaveLength(3);
        const after = yield* snapshot();
        expect(after.studio.status).toBe("disconnected");
        expect(after.studio.lastError).toMatch(/exited|closed/);

        // Another command must earn its own verification, even when it fails to start.
        yield* writeScenario();
        expect((yield* run({ type: "connectStudio", projectId })).studio.liveVerified).toBe(true);
        yield* failure({
          type: "connectStudio",
          projectId,
          command: { command: process.execPath, args: [path.join(scratch, "missing.mjs")] },
        });
        expect((yield* snapshot()).studio.liveVerified).toBe(false);

        // Nightshift never sent a tool outside its read-only allowlist.
        const calls = (yield* fs.readFileString(log))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Request)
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

    it.effect(
      "reads a large place opened from a file, beside sessions that are still starting",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "nightshift-large-" });
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "nightshift-large-fake-" });
          const scenarioFile = path.join(scratch, "scenario.json");
          const log = path.join(scratch, "log.jsonl");
          const writeScenario = (changes: Record<string, unknown> = {}) =>
            fs.writeFileString(scenarioFile, JSON.stringify({ ...LARGE, log, ...changes }));
          yield* writeScenario();
          const projectId = ProjectId.make("project-large");
          yield* registerProject(projectId, root);
          const service = yield* Layer.build(
            NightshiftService.layer.pipe(
              Layer.provide(
                Layer.effect(
                  NightshiftStudio.NightshiftStudio,
                  NightshiftStudio.make({ launcherPath: path.join(scratch, "no-mcp.bat") }),
                ),
              ),
            ),
          ).pipe(
            Effect.map((context) => Context.get(context, NightshiftService.NightshiftService)),
          );
          const run = (command: NightshiftCommand) =>
            service.execute(command).pipe(Effect.map((result) => enabled(result.state)));
          const failure = (command: NightshiftCommand) =>
            service.execute(command).pipe(Effect.flip);
          const searches = () =>
            fs.readFileString(log).pipe(
              Effect.map((text) =>
                text
                  .trim()
                  .split("\n")
                  .map((line) => JSON.parse(line) as Request)
                  .filter((request) => request.params?.name === "search_game_tree")
                  .map(
                    (request) => request.params?.arguments as { path: string; max_depth: number },
                  ),
              ),
            );

          yield* run({ type: "enable", projectId, name: "After Hours" });
          // Sessions without a name neither fail the list nor can be bound.
          const connected = yield* run({
            type: "connectStudio",
            projectId,
            command: { command: process.execPath, args: [FAKE, scenarioFile] },
          });
          expect(connected.studio.studios.map((s) => [s.name, s.mode, s.unnamed, s.file])).toEqual([
            [NightshiftStudio.UNNAMED_SESSION, "", true, undefined],
            [NightshiftStudio.UNNAMED_SESSION, "", true, undefined],
            [NightshiftStudio.UNNAMED_SESSION, "", true, undefined],
            [PLACE_FILE, "Edit", undefined, PLACE_FILE],
          ]);
          expect(
            yield* failure({ type: "bindStudio", projectId, studioId: STARTING }),
          ).toMatchObject({
            reason: "binding-stale",
            detail: expect.stringContaining("has no place name yet"),
          });
          const bound = yield* run({ type: "bindStudio", projectId, studioId: LOCAL });
          expect(bound.studio.bindingStatus).toBe("ok");

          // Studio cuts the deep read with a note: the tree is read again by subtree.
          const scene = (yield* run({ type: "captureScene", projectId })).scene!;
          expect(scene.place).toEqual({
            studioId: LOCAL,
            placeName: PLACE_FILE,
            file: PLACE_FILE,
            dataModel: "Edit",
            instancesSeen: LARGE_TREE.length,
          });
          expect((yield* searches()).map((read) => [read.path, read.max_depth])).toEqual([
            ["Workspace", 10],
            ["Workspace", 1],
            [AUTHORING, 10],
            [AUTHORING, 1],
            [ROUTES, 10],
            [SAVANNA, 10],
            [GORGE, 10],
            [GORGE, 1],
            [`${GORGE}.Tiger`, 10],
          ]);
          expect(scene.objects.map((o) => [o.name, o.role, o.position, o.elevation])).toEqual([
            ["Staff door", "door", [-63.5, 175.5], 12],
            ["Vent", "vent", [1, 1], 0],
            ["Vent", "vent", [2, 2], 0],
            ["VanBay_Tickets", "van", [5, 5], 0],
            ["Tiger", "hazard", [10, 20], 0],
          ]);
          expect(new Set(scene.objects.map((o) => o.id)).size).toBe(5);
          expect(scene.gaps).toEqual(
            expect.arrayContaining([
              "Studio lists at most 5,000 instances per read, so Workspace was read again by subtree in 9 reads",
              `2 paths are shared by more than one instance ("${ROUTES}.Vent", "${SAVANNA}.Acacia"); each instance is kept apart by Studio's unique id, or by #2, #3 in the order Studio lists them`,
              `2 instances matched a rule but hold more than its maxDescendants, so they were taken for containers and skipped ("${GORGE}", "${ROUTES}.GuardTower")`,
            ]),
          );

          // Studio's own error text is the reason.
          yield* writeScenario({
            errorOn: "search_game_tree",
            errorText:
              "Network action GameTreeTool.explore sent to DMN_ID_PLAYSERVER failed - Target is not reachable",
          });
          expect((yield* failure({ type: "captureScene", projectId })).detail).toContain(
            "Capture stopped while listing instances, after reading 0 of 0 instances. Nothing was written. Network action GameTreeTool.explore sent to DMN_ID_PLAYSERVER failed - Target is not reachable",
          );
          // A reply it cannot read says what Studio sent.
          yield* writeScenario({ raw: { search_game_tree: "<html>502 Bad Gateway</html>" } });
          expect((yield* failure({ type: "captureScene", projectId })).detail).toContain(
            `Studio's reply to search_game_tree could not be read: it held no JSON. Try again; if it keeps happening, the Studio MCP server has changed what it sends. Studio sent: "<html>502 Bad Gateway</html>"`,
          );
          yield* writeScenario({ raw: { list_roblox_studios: '{"sessions":[]}' } });
          expect((yield* failure({ type: "refreshStudios", projectId })).detail).toContain(
            `list_roblox_studios could not be read: its JSON did not have the fields Nightshift reads.`,
          );
        }).pipe(Effect.scoped, TestClock.withLive),
    );
  });
});

// The live reply to list_roblox_studios while a local server test was starting.
const STARTING = "cb0442bd-0000-4000-8000-000000000001";
const LOCAL = "714bd644-0000-4000-8000-000000000004";
const PLACE_FILE = "AfterHours-Revamp.rbxl";
const LARGE_STUDIOS = [
  { id: STARTING, name: null },
  { id: "d4f15ec8-0000-4000-8000-000000000002", name: null },
  { id: "e7ba9929-0000-4000-8000-000000000003", name: null },
  {
    file: PLACE_FILE,
    id: LOCAL,
    mode: "Edit",
    name: PLACE_FILE,
    persistedToCloud: false,
    state: EDIT_STATE,
  },
];
const AUTHORING = "Workspace.Authoring";
const ROUTES = `${AUTHORING}.01  •  Routes`;
const SAVANNA = `${AUTHORING}.Savanna   •   acacia walk`;
const GORGE = `${AUTHORING}.05  •  Tiger gorge & two escape banks`;
const treeRow = (fullPath: string, className: string) => ({
  parentName: fullPath.split(".").at(-2) ?? PLACE_FILE,
  fullPath,
  name: fullPath.split(".").at(-1)!,
  className,
});
const LARGE_TREE = [
  treeRow("Workspace", "Workspace"),
  treeRow("Workspace.Camera", "Camera"),
  treeRow(AUTHORING, "Folder"),
  treeRow(ROUTES, "Folder"),
  treeRow(`${ROUTES}.Staff door`, "Model"),
  treeRow(`${ROUTES}.Staff door.Jamb`, "Part"),
  treeRow(`${ROUTES}.Staff door.Panel`, "Part"),
  // Two siblings with one full path.
  treeRow(`${ROUTES}.Vent`, "Part"),
  treeRow(`${ROUTES}.Vent`, "Part"),
  treeRow(`${ROUTES}.VanBay_Tickets`, "Part"),
  treeRow(`${ROUTES}.GuardTower`, "Model"),
  treeRow(SAVANNA, "Model"),
  treeRow(`${SAVANNA}.Acacia`, "Part"),
  treeRow(`${SAVANNA}.Acacia`, "Part"),
  treeRow(GORGE, "Model"),
  treeRow(`${GORGE}.Tiger`, "Model"),
  ...["Body", "Head", "Tail"].map((part) => treeRow(`${GORGE}.Tiger.${part}`, "Part")),
  ...Array.from({ length: 105 }, (_, i) => treeRow(`${GORGE}.Rock${i}`, "Part")),
];
const GORGE_SUBTREE = LARGE_TREE.filter((row) => row.fullPath.startsWith(GORGE)).length;
const LARGE = {
  tools: ["list_roblox_studios", "get_studio_state", "search_game_tree", "inspect_instance"],
  studios: LARGE_STUDIOS,
  states: { [LOCAL]: EDIT_STATE },
  trees: { [LOCAL]: LARGE_TREE },
  // Studio's own limit cuts the place and the gorge's subtree, but not one level of the gorge.
  treeLimit: GORGE_SUBTREE - 1,
  instances: {
    [LOCAL]: {
      // A Model as inspect_instance returns it: a pivot, no Position or Size.
      [`${ROUTES}.Staff door`]: {
        path: `${ROUTES}.Staff door`,
        name: "Staff door",
        className: "Model",
        uniqueId: "773ec0fe-0000-4000-8000-000000000010",
        children: {
          immediateChildren: [
            { path: `${ROUTES}.Staff door.Jamb`, className: "Part" },
            { path: `${ROUTES}.Staff door.Panel`, className: "Part" },
          ],
          totalDescendants: 2,
          childrenCount: 2,
        },
        properties: {
          "WorldPivot.Rotation": "0.98, 0, 0.14, 0, 1, 0, -0.14, 0, 0.98",
          "WorldPivot.Position": "-63.5, 12, 175.5",
          LevelOfDetail: "Enum.ModelLevelOfDetail.Automatic",
        },
      },
      [`${ROUTES}.Vent`]: {
        matches: [
          instance(`${ROUTES}.Vent`, "RBX-V1", "1, 0, 1"),
          instance(`${ROUTES}.Vent`, "RBX-V2", "2, 0, 2"),
        ],
        count: 2,
        totalFound: 2,
      },
      [`${ROUTES}.VanBay_Tickets`]: instance(`${ROUTES}.VanBay_Tickets`, "RBX-VAN", "5, 0, 5"),
      // The tree shows no children, but Studio counts them when inspected.
      [`${ROUTES}.GuardTower`]: {
        ...instance(`${ROUTES}.GuardTower`, "RBX-G", "9, 0, 9"),
        className: "Model",
        children: { immediateChildren: [], totalDescendants: 250, childrenCount: 40 },
      },
      [`${GORGE}.Tiger`]: {
        path: `${GORGE}.Tiger`,
        name: "Tiger",
        className: "Model",
        uniqueId: "RBX-T",
        children: { immediateChildren: [], totalDescendants: 3, childrenCount: 3 },
        properties: { "WorldPivot.Position": "10, 0, 20" },
      },
    },
  },
};
