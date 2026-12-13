import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  EventId,
  NightshiftSceneViews,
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
import * as Schema from "effect/Schema";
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
import { NOT_DRAWING, decodePicture, imageInfo } from "./studioViews.ts";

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
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-nightshift-views-" }),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const enabled = (state: NightshiftProjectState) => {
  if (!state.enabled) throw new Error("Expected Nightshift to be enabled");
  return state;
};

const studioState = (mode: string, available: string) =>
  [`- Current Studio Mode: ${mode}`, `- Available DataModels: ${available}`].join("\n");
const EDIT_STATE = studioState("Edit", "Edit");
const PLAY_STATE = studioState("Play", "Client, Server");
const S1 = "6f1c2b9e-0d3a-4c55-9a1e-111111111111";
const HEIST = { file: "Heist.rbxl", id: S1, mode: "Edit", name: "Heist", state: EDIT_STATE };
const part = (path: string, uniqueId: string, position: string) => ({
  path,
  name: path.split(".").at(-1),
  className: "Part",
  uniqueId,
  properties: { "CFrame.Position": position },
});
const instances = (jewelAt: string) => ({
  "Workspace.Spawn": part("Workspace.Spawn", "RBX-S", "0, 3, 0"),
  "Workspace.Jewel": part("Workspace.Jewel", "RBX-J", jewelAt),
  "Workspace.Camera": {
    path: "Workspace.Camera",
    name: "Camera",
    className: "Camera",
    properties: { FieldOfView: 60 },
  },
});
const SCENARIO = {
  tools: [
    "list_roblox_studios",
    "get_studio_state",
    "search_game_tree",
    "inspect_instance",
    "screen_capture",
  ],
  studios: [HEIST],
  states: { [S1]: EDIT_STATE },
  trees: {
    [S1]: [
      { fullPath: "Workspace", name: "Workspace", className: "Workspace" },
      { fullPath: "Workspace.Spawn", name: "Spawn", className: "SpawnLocation" },
      { fullPath: "Workspace.Jewel", name: "Jewel", className: "Part" },
    ],
  },
  instances: { [S1]: instances("100, 1, 40") },
};
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const VIEW_FILES = ["top", "north-east", "south-east", "south-west", "north-west"];
// Studio's reply, live, when its window is hidden behind other windows.
const HIDDEN_STUDIO_ERROR =
  "Screen capture failed: the screenshot did not complete within 15000 ms. The Studio viewport may not be rendering (for example when the window is minimized or hidden), or another screenshot request outside screen_capture may have replaced this one";
const decodeManifest = Schema.decodeUnknownSync(Schema.fromJsonString(NightshiftSceneViews));

type Request = { method: string; params?: { name?: string; arguments?: Record<string, unknown> } };

describe("picture headers", () => {
  it("reads a JPEG's and a PNG's size and refuses anything else", () => {
    const jpeg = decodePicture(
      "/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAEAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAB//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ALoAfAr/2Q==",
    );
    expect(jpeg).toMatchObject({ extension: "jpg", width: 8, height: 4 });
    const png = decodePicture(PNG);
    expect(png).toMatchObject({ extension: "png", width: 1, height: 1 });
    expect(decodePicture(Buffer.from("GIF89a\x01\x00\x01\x00").toString("base64"))).toEqual({
      error: "The picture was not a PNG or JPEG.",
    });
    expect(decodePicture("not base64!")).toEqual({ error: "The picture was not valid base64." });
    expect(decodePicture("A".repeat(3 * 1024 * 1024))).toEqual({
      error: "The picture was larger than 1.5 MiB.",
    });
    // A JPEG that ends before any frame header has no size to read.
    expect(imageInfo(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
    // A PNG claiming a zero-wide image is refused.
    const zero = Uint8Array.from(Buffer.from(PNG, "base64"));
    zero.set([0, 0, 0, 0], 16);
    expect(imageInfo(zero)).toBeNull();
  });
});

it.layer(layerTest)("Capture views", (it) => {
  it.effect("stores five pictures with a manifest, and refuses what it cannot capture", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "nightshift-views-" });
      const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "nightshift-views-fake-" });
      const scenarioFile = path.join(scratch, "scenario.json");
      const log = path.join(scratch, "log.jsonl");
      const writeScenario = (changes: Record<string, unknown> = {}) =>
        fs.writeFileString(scenarioFile, JSON.stringify({ ...SCENARIO, log, ...changes }));
      yield* writeScenario();

      const projectId = ProjectId.make("project-views");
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
          workspaceRoot: root,
          defaultModelSelection: null,
          scripts: [],
          createdAt: at,
          updatedAt: at,
        },
      });
      const service = yield* Layer.build(
        NightshiftService.layer.pipe(
          Layer.provide(
            Layer.effect(
              NightshiftStudio.NightshiftStudio,
              NightshiftStudio.make({
                launcherPath: path.join(scratch, "no-mcp.bat"),
                requestTimeout: "3 seconds",
                pictureTimeout: "1 second",
              }),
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
      const captureViews = { type: "captureViews", projectId } as const;
      const connect = {
        type: "connectStudio",
        projectId,
        command: { command: process.execPath, args: [FAKE, scenarioFile] },
      } as const;
      const viewCalls = () =>
        fs.readFileString(log).pipe(
          Effect.map((text) =>
            text
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line) as Request)
              .filter((request) => request.params?.name === "screen_capture"),
          ),
        );

      // A sample has no Studio place to take pictures of.
      yield* run({ type: "enable", projectId, name: "Heist" });
      yield* run({ type: "loadSample", projectId });
      expect(yield* failure(captureViews)).toMatchObject({
        reason: "no-scene",
        detail: "Pictures need a place captured from Studio.",
      });

      yield* run(connect);
      yield* run({ type: "bindStudio", projectId, studioId: S1 });
      const captured = yield* run({ type: "captureScene", projectId });
      const sceneId = captured.scene!.id;
      expect(captured.views).toBeNull();

      // Not bound.
      yield* run({ type: "unbindStudio", projectId });
      expect(yield* failure(captureViews)).toMatchObject({ reason: "binding-stale" });
      yield* run({ type: "bindStudio", projectId, studioId: S1 });

      // Play mode is refused before any picture is taken.
      yield* writeScenario({ states: { [S1]: PLAY_STATE } });
      const playing = yield* failure(captureViews);
      expect(playing.reason).toBe("studio-failed");
      expect(playing.detail).toContain("Pictures are taken only in Edit mode");
      expect(yield* viewCalls()).toEqual([]);
      expect(yield* fs.exists(file(`scenes/${sceneId}`))).toBe(false);

      // A Studio MCP server without the tool.
      yield* writeScenario({ tools: SCENARIO.tools.filter((tool) => tool !== "screen_capture") });
      yield* run(connect);
      expect(yield* failure(captureViews)).toMatchObject({ reason: "tool-not-allowed" });

      // A minimized Studio answers with blank frames: nothing is stored.
      yield* writeScenario({ image: "blank" });
      yield* run(connect);
      expect(yield* failure(captureViews)).toMatchObject({
        reason: "studio-failed",
        detail: NOT_DRAWING,
      });
      expect(yield* fs.exists(file(`scenes/${sceneId}/views`))).toBe(false);

      // A Studio hidden behind other windows answers with its own error, and one that never
      // answers runs out of its picture time: each fails at the first view, nothing is stored,
      // and the connection and binding stay.
      for (const scenario of [
        { errorOn: "screen_capture", errorText: HIDDEN_STUDIO_ERROR },
        { hangOn: "screen_capture" },
      ]) {
        yield* writeScenario(scenario);
        const before = (yield* viewCalls()).length;
        expect(yield* failure(captureViews)).toMatchObject({
          reason: "studio-failed",
          detail: NOT_DRAWING,
        });
        expect((yield* viewCalls()).length).toBe(before + 1);
        expect(yield* fs.exists(file(`scenes/${sceneId}/views`))).toBe(false);
        expect((yield* snapshot()).studio).toMatchObject({
          status: "connected",
          bindingStatus: "ok",
        });
      }
      // Any other tool that does not answer still drops the connection.
      yield* writeScenario({ hangOn: "get_studio_state" });
      expect((yield* failure(captureViews)).detail).toBe(
        "No reply to get_studio_state within 3000 ms.",
      );
      expect((yield* snapshot()).studio.status).toBe("disconnected");

      // A scene stored without the place's file, bound with one, is still the bound place: its
      // session and name match.
      const sceneFile = file(`scenes/${sceneId}.json`);
      const stored = JSON.parse(yield* fs.readFileString(sceneFile));
      expect(stored.place.file).toBe("Heist.rbxl");
      const { file: _file, instancesSeen: _seen, ...placeWithoutFile } = stored.place;
      yield* fs.writeFileString(sceneFile, JSON.stringify({ ...stored, place: placeWithoutFile }));

      // Five JPEG pictures, the field of view read from Studio's camera.
      yield* writeScenario();
      yield* run(connect);
      const pictured = yield* run(captureViews);
      const revision = pictured.sceneRevision!;
      const folder = file(`scenes/${sceneId}/views/${revision}`);
      expect([...(yield* fs.readDirectory(folder))].sort()).toEqual(
        [...VIEW_FILES.map((name) => `${name}.jpg`), "views.json"].sort(),
      );
      const manifest = decodeManifest(yield* fs.readFileString(path.join(folder, "views.json")));
      expect(manifest).toMatchObject({
        sceneId,
        sceneRevision: revision,
        studioId: S1,
        projection: "computed",
        fieldOfViewSource: "studio",
        topDown: "screen-up is world -Z (north), screen-right is world +X (east)",
      });
      expect(manifest.views.map((view) => [view.name, view.file, view.width, view.height])).toEqual(
        VIEW_FILES.map((name) => [name, `${name}.jpg`, 8, 4]),
      );
      expect(manifest.views.every((view) => view.fieldOfView === 60)).toBe(true);
      expect(
        manifest.labels.map((label) => [label.number, label.objectId, label.position]),
      ).toEqual([
        [1, "RBX-S", [0, 3, 0]],
        [2, "RBX-J", [100, 1, 40]],
      ]);
      expect(pictured.views).toEqual({ folder, manifest });
      expect(yield* fs.readFile(path.join(folder, "top.jpg"))).toHaveLength(
        manifest.views[0]!.sizeBytes,
      );

      // Each camera is sent as numbers; the top one sits above the centre, nudged to +Z.
      const calls = (yield* viewCalls()).slice(-5);
      expect(calls.map((call) => call.params?.arguments?.capture_id)).toEqual(
        VIEW_FILES.map((name) => `nightshift-${name}`),
      );
      const top = calls[0]!.params!.arguments as {
        camera_position: number[];
        look_at_position: number[];
      };
      expect(top.look_at_position).toEqual([50, 2, 20]);
      expect(top.camera_position[0]).toBe(50);
      expect(top.camera_position[1]).toBeGreaterThan(2);
      expect(top.camera_position[2]).toBeGreaterThan(20);
      expect(manifest.views[0]!.cameraPosition).toEqual(top.camera_position);

      // A PNG reply, and no readable camera: the field of view is assumed. The revision's
      // pictures are replaced, not mixed.
      yield* writeScenario({
        image: "png",
        instances: {
          [S1]: { ...SCENARIO.instances[S1], "Workspace.Camera": undefined },
        },
      });
      const again = yield* run(captureViews);
      expect([...(yield* fs.readDirectory(folder))].sort()).toEqual(
        [...VIEW_FILES.map((name) => `${name}.png`), "views.json"].sort(),
      );
      expect(again.views?.manifest).toMatchObject({ fieldOfViewSource: "assumed" });
      expect(again.views?.manifest.views[0]).toMatchObject({ fieldOfView: 70, width: 1 });

      // The geometry changes: the pictures are stale, and numbers stay with their objects.
      yield* writeScenario({ instances: { [S1]: instances("120, 1, 40") } });
      const moved = yield* run({ type: "captureScene", projectId });
      expect(moved.sceneRevision).not.toBe(revision);
      expect(moved.views?.manifest.sceneRevision).toBe(revision);
      const repictured = yield* run(captureViews);
      expect(repictured.views?.manifest.sceneRevision).toBe(repictured.sceneRevision);
      expect(
        repictured.views?.manifest.labels.map((label) => [label.number, label.objectId]),
      ).toEqual([
        [1, "RBX-S"],
        [2, "RBX-J"],
      ]);

      // Only the newest five revisions are kept.
      const viewsRoot = file(`scenes/${sceneId}/views`);
      for (const [index, old] of ["old-1", "old-2", "old-3", "old-4", "old-5"].entries()) {
        yield* fs.makeDirectory(path.join(viewsRoot, old));
        yield* fs.writeFileString(
          path.join(viewsRoot, old, "views.json"),
          JSON.stringify({
            ...manifest,
            sceneRevision: old,
            capturedAt: `2020-01-0${index + 1}T00:00:00.000Z`,
          }),
        );
      }
      yield* writeScenario({ instances: { [S1]: instances("140, 1, 40") } });
      yield* run({ type: "captureScene", projectId });
      yield* run(captureViews);
      expect((yield* fs.readDirectory(viewsRoot)).length).toBe(5);
      expect(yield* fs.exists(path.join(viewsRoot, "old-1"))).toBe(false);
      expect(yield* fs.exists(path.join(viewsRoot, "old-3"))).toBe(false);
      expect(yield* fs.exists(path.join(viewsRoot, "old-4"))).toBe(true);
      expect((yield* snapshot()).views?.manifest.labels).toHaveLength(2);

      // Nightshift sent nothing outside its read-only allowlist.
      const sent = (yield* fs.readFileString(log))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Request)
        .filter((request) => request.method === "tools/call")
        .map((request) => request.params?.name);
      expect(new Set(sent)).toEqual(
        new Set([
          "list_roblox_studios",
          "get_studio_state",
          "search_game_tree",
          "inspect_instance",
          "screen_capture",
        ]),
      );
    }).pipe(Effect.scoped, TestClock.withLive),
  );
});
