import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type NightshiftScene,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as NightshiftService from "../../../nightshift/NightshiftService.ts";
import { enabled, layerTest, setup } from "../../../nightshift/NightshiftService.testkit.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as NightshiftHandlers from "./handlers.ts";
import { NightshiftToolkit } from "./tools.ts";

// liveThreadShell puts every thread in this project.
const PROJECT_ID = ProjectId.make("project:mcp-test");
const ALPHA = ThreadId.make("thread-alpha");
const BETA = ThreadId.make("thread-beta");

const handlers = McpToolAccess.HandlersLayer.layer(NightshiftHandlers.layer).pipe(
  Layer.provideMerge(liveThreadsLayer),
);

// Params go in undecoded, as a model sends them; the toolkit decodes them as the server does.
const caller =
  (service: NightshiftService.NightshiftService["Service"], threadId = ALPHA) =>
  (name: "nightshift_status" | "nightshift_submit", params: object) =>
    Effect.gen(function* () {
      const toolkit = yield* NightshiftToolkit;
      const results = yield* toolkit
        .handle(name, params as never)
        .pipe(Stream.unwrap, Stream.runCollect, Effect.orDie);
      return results.at(-1)?.result;
    }).pipe(
      Effect.provideService(NightshiftService.NightshiftService, service),
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment:nightshift"),
        requestNamespace: "provider:nightshift",
        thread: {
          threadId,
          providerSessionId: "provider:nightshift",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      }),
      Effect.provide(handlers),
    );

const loadedProject = Effect.fn("NightshiftToolkitTest.loadedProject")(function* (name: string) {
  const project = yield* setup(name, { projectId: PROJECT_ID });
  yield* project.execute({ type: "enable", projectId: PROJECT_ID, name: "After Hours" });
  const state = enabled(yield* project.execute({ type: "loadSample", projectId: PROJECT_ID }));
  return { ...project, state, call: caller(project.service), beta: caller(project.service, BETA) };
});

const studioScene = (objects: NightshiftScene["objects"]): NightshiftScene => ({
  schemaVersion: 1,
  id: "studio-agent-capture",
  venue: "Heist",
  source: "studio-native",
  sample: true,
  units: "studs",
  speed: 16,
  capturedAt: "2026-12-12T00:00:00.000Z",
  place: { placeId: "123", placeName: "Heist" },
  objects,
  edges: [],
  gaps: [],
});
const object = (id: string, role: NightshiftScene["objects"][number]["role"], x: number) => ({
  id,
  name: id,
  role,
  position: [x, 0] as const,
  elevation: 0,
  basis: "observed" as const,
});

it.layer(layerTest)("Nightshift MCP tools", (it) => {
  describe("nightshift_status", () => {
    it.effect("refuses both tools while the thread's project has not enabled Nightshift", () =>
      Effect.gen(function* () {
        const { service } = yield* setup("mcp-off", { projectId: PROJECT_ID });
        const call = caller(service);
        for (const result of [
          yield* call("nightshift_status", {}),
          yield* call("nightshift_submit", { kind: "lease", action: "acquire" }),
        ]) {
          expect(result).toMatchObject({
            code: "invalid_request",
            message: expect.stringContaining("not enabled"),
          });
        }
      }),
    );

    it.effect("summarizes the project in a bounded shape", () =>
      Effect.gen(function* () {
        const { call, state } = yield* loadedProject("mcp-status");
        const status = (yield* call("nightshift_status", {})) as Record<string, unknown>;
        expect(status).toMatchObject({
          project: "After Hours",
          focus: "full-rebuild",
          scene: {
            id: "zoo-sample",
            revision: state.sceneRevision,
            source: "fixture",
            sample: true,
            objectCount: 5,
          },
          studio: { status: "not-configured", binding: null },
          lease: null,
        });
        expect(status.recommendations).toEqual(
          state.recommendations.slice(0, 5).map((r) => ({
            key: r.key,
            tier: r.tier,
            title: r.title,
            action: r.action.kind,
          })),
        );
        expect(status.checks).toContainEqual(
          expect.objectContaining({
            ruleId: "earliest-pickup",
            subjectId: "east",
            state: "fail",
            target: ">= 25",
            method: "simulated",
            estimateKind: "navigable-estimate",
          }),
        );
        expect(status).not.toHaveProperty("objects");
        const withObjects = (yield* call("nightshift_status", { sceneObjects: true })) as {
          objects: unknown[];
        };
        expect(withObjects.objects).toContainEqual({
          id: "east",
          role: "jewel",
          position: [60, 60],
        });
      }),
    );

    it.effect("stays under 6000 characters and says what it left out", () =>
      Effect.gen(function* () {
        const { call } = yield* loadedProject("mcp-cap");
        const many = Array.from({ length: 400 }, (_, i) => object(`waypoint-${i}`, "waypoint", i));
        expect(
          yield* call("nightshift_submit", {
            kind: "scene",
            scene: studioScene([object("spawn", "spawn", 0), ...many]),
          }),
        ).toMatchObject({ message: expect.stringContaining("Stored scene") });
        const status = yield* call("nightshift_status", { sceneObjects: true });
        expect(JSON.stringify(status).length).toBeLessThanOrEqual(6000);
        expect(status).toMatchObject({
          scene: { objectCount: 401 },
          omitted: { objects: expect.any(Number) },
        });
        const { objects, omitted } = status as { objects: unknown[]; omitted: { objects: number } };
        expect(objects.length + omitted.objects).toBe(401);
      }),
    );
  });

  describe("nightshift_submit", () => {
    it.effect("stores an agent's scene as data, refusing a wrong place, reused ids or excess", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { call, file, readText } = yield* loadedProject("mcp-scene");
        const scene = studioScene([object("spawn", "spawn", 0), object("jewel", "jewel", 100)]);

        const duplicate = studioScene([object("spawn", "spawn", 0), object("spawn", "jewel", 1)]);
        expect(yield* call("nightshift_submit", { kind: "scene", scene: duplicate })).toMatchObject(
          { code: "invalid_request", message: expect.stringContaining('"spawn" is used twice') },
        );
        const excess = studioScene(
          Array.from({ length: 5001 }, (_, i) => object(`o${i}`, "waypoint", i)),
        );
        expect(yield* call("nightshift_submit", { kind: "scene", scene: excess })).toMatchObject({
          message: expect.stringContaining('at most 5000\n  at ["scene"]["objects"]'),
        });
        expect(yield* call("nightshift_submit", { kind: "scene" })).toMatchObject({
          message: "kind scene needs `scene`.",
        });

        const config = JSON.parse(yield* readText("project.json"));
        yield* fs.writeFileString(
          file("project.json"),
          JSON.stringify({
            ...config,
            studioBinding: {
              studioId: "s-1",
              name: "Gallery",
              placeId: "999",
              boundAt: config.createdAt,
            },
          }),
        );
        expect(yield* call("nightshift_submit", { kind: "scene", scene })).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining('bound to "Gallery" (place 999)'),
        });
        expect(yield* fs.exists(file("scenes/studio-agent-capture.json"))).toBe(false);

        yield* fs.writeFileString(
          file("project.json"),
          JSON.stringify({
            ...config,
            studioBinding: {
              studioId: "s-1",
              name: "Heist",
              placeId: "123",
              boundAt: config.createdAt,
            },
          }),
        );
        expect(yield* call("nightshift_submit", { kind: "scene", scene })).toMatchObject({
          message: expect.stringMatching(/^Stored scene "studio-agent-capture" at revision \w{8}/),
        });
        const stored = JSON.parse(yield* readText("scenes/studio-agent-capture.json"));
        expect(stored).toMatchObject({ source: "studio-agent", sample: false });
      }),
    );

    it.effect("stores observations and proposals only for the current revision", () =>
      Effect.gen(function* () {
        const { call, state, readText } = yield* loadedProject("mcp-records");
        const revision = state.sceneRevision!;
        const observation = {
          sceneRevision: revision,
          ruleId: "vent-continuity",
          state: "pass",
          method: "manual",
          estimateKind: "human-recording",
          environment: "Studio Play mode",
          summary: "Crawled the vent both ways.",
        };

        expect(
          yield* call("nightshift_submit", {
            kind: "observation",
            observation: { ...observation, sceneRevision: "0123456789abcdef" },
          }),
        ).toMatchObject({ message: expect.stringContaining("measure again at the current") });
        expect(
          yield* call("nightshift_submit", {
            kind: "observation",
            observation: { ...observation, ruleId: "jump-height" },
          }),
        ).toMatchObject({ message: expect.stringContaining('There is no rule "jump-height"') });
        expect(
          yield* call("nightshift_submit", {
            kind: "observation",
            observation: {
              ...observation,
              ruleId: "earliest-pickup",
              subjectId: "east",
              value: 12,
              units: "s",
              method: "measured",
            },
          }),
        ).toMatchObject({ message: expect.stringContaining('state "pass" contradicts value 12') });

        const stored = (yield* call("nightshift_submit", { kind: "observation", observation })) as {
          message: string;
        };
        const runId = /^Stored run (\S+) /.exec(stored.message)![1]!;
        expect(JSON.parse(yield* readText(`runs/${runId}.json`))).toMatchObject({
          ruleId: "vent-continuity",
          sceneRevision: revision,
          state: "pass",
          source: "studio-agent",
          sample: true,
        });

        const change = {
          id: "agent.move-vent",
          sceneId: "zoo-sample",
          baseRevision: revision,
          title: "Move the vent",
          rationale: "Shorter crawl",
          proposedBy: "user",
          createdAt: "2026-12-12T00:00:00.000Z",
          ops: [{ type: "move", objectId: "vent", from: [0, 80], to: [0, 90] }],
        };
        expect(
          yield* call("nightshift_submit", {
            kind: "proposal",
            change: { ...change, baseRevision: "0123456789abcdef" },
          }),
        ).toMatchObject({ code: "invalid_request", message: expect.stringContaining("revision") });
        expect(
          yield* call("nightshift_submit", {
            kind: "proposal",
            change: { ...change, ops: [{ ...change.ops[0], from: [5, 5] }] },
          }),
        ).toMatchObject({ message: expect.stringContaining("is no longer at (5, 5)") });
        expect(yield* call("nightshift_submit", { kind: "proposal", change })).toMatchObject({
          message: expect.stringContaining('Stored proposal "agent.move-vent"'),
        });
        expect(JSON.parse(yield* readText("changes/agent.move-vent.json"))).toMatchObject({
          status: "proposed",
          change: { proposedBy: "agent" },
        });
      }),
    );

    it.effect("acquires the Studio lease for the calling thread and names the holder", () =>
      Effect.gen(function* () {
        const { call, beta, service } = yield* loadedProject("mcp-lease");
        expect(
          yield* call("nightshift_submit", { kind: "lease", action: "acquire" }),
        ).toMatchObject({ message: expect.stringContaining("You hold the Studio lease until") });
        expect(
          yield* beta("nightshift_submit", { kind: "lease", action: "acquire" }),
        ).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining('held by "thread-alpha" (thread thread-alpha)'),
        });
        expect(yield* beta("nightshift_status", {})).toMatchObject({
          lease: { threadId: ALPHA, threadTitle: "thread-alpha" },
        });
        yield* call("nightshift_submit", { kind: "lease", action: "release" });
        expect(enabled(yield* service.status(PROJECT_ID)).lease).toBeNull();
      }),
    );
  });
});
