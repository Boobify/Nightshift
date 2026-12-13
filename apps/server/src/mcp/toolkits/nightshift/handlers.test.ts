import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type NightshiftScene,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { latestMemory } from "@t3tools/shared/nightshift/memory";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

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
          // Whether the owner allowed the path script, which agents can neither turn on nor run.
          studio: { status: "not-configured", binding: null, pathScript: false },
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

    it.effect("lists the newest pictures' paths, staleness and labels", () =>
      Effect.gen(function* () {
        const { call, state, file } = yield* loadedProject("mcp-views");
        const fs = yield* FileSystem.FileSystem;
        const write = (revision: string) =>
          Effect.gen(function* () {
            const folder = file(`scenes/zoo-sample/views/${revision}`);
            yield* fs.makeDirectory(folder, { recursive: true });
            yield* fs.writeFileString(
              `${folder}/views.json`,
              JSON.stringify({
                schemaVersion: 1,
                sceneId: "zoo-sample",
                sceneRevision: revision,
                capturedAt: "2026-12-12T00:00:00.000Z",
                studioId: "s-1",
                projection: "computed",
                fieldOfViewSource: "assumed",
                topDown: "screen-up is world -Z (north), screen-right is world +X (east)",
                views: [
                  {
                    name: "top",
                    file: "top.jpg",
                    cameraPosition: [0, 100, 1],
                    lookAt: [0, 0, 0],
                    fieldOfView: 70,
                    width: 8,
                    height: 4,
                    sizeBytes: 10,
                  },
                ],
                labels: [
                  {
                    number: 7,
                    objectId: "east",
                    name: "the east jewel",
                    role: "jewel",
                    position: [60, 0, 60],
                  },
                ],
              }),
            );
            return folder;
          });
        const folder = yield* write(state.sceneRevision!);
        const status = (yield* call("nightshift_status", {})) as {
          views: { stale: boolean; files: string[]; labels: unknown[]; note: string };
        };
        expect(status.views.stale).toBe(false);
        expect(status.views.files).toHaveLength(1);
        expect(status.views.files[0]).toMatch(/top\.jpg$/);
        expect(status.views.files[0]!.startsWith(folder.slice(0, 20))).toBe(true);
        expect(status.views.labels).toEqual([
          { n: 7, id: "east", name: "the east jewel", role: "jewel", at: [60, 0, 60] },
        ]);
        expect(status.views.note).toContain("computed");
        // Pictures of an older revision are newer on record but stale against the scene.
        yield* fs.remove(folder, { recursive: true });
        yield* write("older-revision");
        const stale = (yield* call("nightshift_status", {})) as { views: { stale: boolean } };
        expect(stale.views.stale).toBe(true);
      }),
    );

    it.effect("lists the sandbox and each model's current version, path and pictures", () =>
      Effect.gen(function* () {
        const { call, file } = yield* loadedProject("mcp-models");
        const fs = yield* FileSystem.FileSystem;
        const empty = (yield* call("nightshift_status", {})) as {
          sandbox: string | null;
          models: unknown[];
        };
        expect(empty).toMatchObject({ sandbox: null, models: [] });
        yield* fs.writeFileString(
          file("sandbox.json"),
          JSON.stringify({
            studioId: "s-2",
            name: "Scratch",
            designatedAt: "2026-12-12T00:00:00.000Z",
          }),
        );
        yield* fs.makeDirectory(file("models/m-1/versions/1"), { recursive: true });
        yield* fs.writeFileString(
          file("models/m-1/model.json"),
          JSON.stringify({
            schemaVersion: 1,
            id: "m-1",
            name: "Guard booth",
            kind: "procedural",
            createdAt: "2026-12-12T00:00:00.000Z",
            currentVersion: 1,
          }),
        );
        yield* fs.writeFileString(
          file("models/m-1/versions/1/version.json"),
          JSON.stringify({
            schemaVersion: 1,
            modelId: "m-1",
            version: 1,
            basePrompt: "A guard booth",
            changes: [],
            prompt: "A guard booth",
            parameters: {},
            tool: "generate_procedural_model",
            state: "ready",
            instancePath: "Workspace.Booth",
            generatedBy: "user",
            studioId: "s-2",
            startedAt: "2026-12-12T00:00:00.000Z",
            views: [{ name: "north-east", file: "north-east.jpg", width: 8, height: 4 }],
          }),
        );
        const status = (yield* call("nightshift_status", {})) as {
          sandbox: string;
          models: Array<{ views: string[] }>;
        };
        expect(status.sandbox).toBe("Scratch");
        expect(status.models).toMatchObject([
          {
            id: "m-1",
            name: "Guard booth",
            kind: "procedural",
            version: 1,
            state: "ready",
            path: "Workspace.Booth",
          },
        ]);
        expect(status.models[0]!.views[0]).toMatch(/m-1.versions.1.views.north-east\.jpg$/);
      }),
    );

    it.effect("stays under 6000 characters and says what it left out", () =>
      Effect.gen(function* () {
        const { call } = yield* loadedProject("mcp-cap");
        // Every jewel gets its own pickup check, so the checks list overflows too. The snapshot
        // holds the newest 100 runs, so this stays below that to count every check.
        const many = Array.from({ length: 60 }, (_, i) => object(`jewel-${i}`, "jewel", i));
        expect(
          yield* call("nightshift_submit", {
            kind: "scene",
            scene: studioScene([object("spawn", "spawn", 0), ...many]),
          }),
        ).toMatchObject({ message: expect.stringContaining("Stored scene") });
        const status = yield* call("nightshift_status", { sceneObjects: true });
        expect(JSON.stringify(status).length).toBeLessThanOrEqual(6000);
        expect(status).toMatchObject({
          scene: { objectCount: 61 },
          omitted: { objects: expect.any(Number), checks: expect.any(Number) },
        });
        const { objects, checks, omitted } = status as {
          objects: unknown[];
          checks: unknown[];
          omitted: { objects: number; checks: number };
        };
        expect(objects.length + omitted.objects).toBe(61);
        expect(omitted.checks).toBeGreaterThan(0);
        // 60 pickups plus the vent and guard checks.
        expect(checks.length + omitted.checks).toBe(62);
      }),
    );
  });

  describe("nightshift_submit", () => {
    it.effect("stores an agent's scene as data, refusing a wrong place, reused ids or excess", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { call, file, readText } = yield* loadedProject("mcp-scene");
        const scene = studioScene([
          object("spawn", "spawn", 0),
          { ...object("jewel", "jewel", 100), basis: "verified" },
        ]);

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
        // Without a place id, the name alone is not enough: the file must match too.
        const unsaved = {
          studioId: "s-1",
          name: "Heist",
          file: "Heist.rbxl",
          boundAt: config.createdAt,
        };
        yield* fs.writeFileString(
          file("project.json"),
          JSON.stringify({ ...config, studioBinding: unsaved }),
        );
        expect(
          yield* call("nightshift_submit", {
            kind: "scene",
            scene: { ...scene, place: { placeName: "Heist", file: "Other.rbxl" } },
          }),
        ).toMatchObject({ message: expect.stringContaining('bound to "Heist"') });
        expect(yield* fs.exists(file("scenes/studio-agent-capture.json"))).toBe(false);
        // An unsaved place has neither id nor file: only the bound session can send it.
        const { file: _file, ...unsavedNoFile } = unsaved;
        yield* fs.writeFileString(
          file("project.json"),
          JSON.stringify({ ...config, studioBinding: unsavedNoFile }),
        );
        expect(
          yield* call("nightshift_submit", {
            kind: "scene",
            scene: { ...scene, place: { placeName: "Heist", studioId: "s-2" } },
          }),
        ).toMatchObject({ message: expect.stringContaining('bound to "Heist" (session s-1)') });
        expect(
          yield* call("nightshift_submit", {
            kind: "scene",
            scene: { ...scene, place: { placeName: "Heist", studioId: "s-1" } },
          }),
        ).toMatchObject({ message: expect.stringMatching(/^Stored scene/) });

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
        // An agent's capture is observed, whatever basis it claimed.
        expect(stored.objects.map((o: { basis: string }) => o.basis)).toEqual([
          "observed",
          "observed",
        ]);
      }),
    );

    it.effect("stores observations and proposals only for the current revision", () =>
      Effect.gen(function* () {
        const { call, state, readText, file } = yield* loadedProject("mcp-records");
        const revision = state.sceneRevision!;
        const fs = yield* FileSystem.FileSystem;
        const observation = {
          sceneRevision: revision,
          ruleId: "vent-continuity",
          state: "pass",
          method: "measured",
          environment: "Studio Play mode",
          summary: "Crawled the vent both ways with the character controller.",
        };
        const pickup = {
          ...observation,
          ruleId: "earliest-pickup",
          subjectId: "east",
          state: "fail",
          value: 12,
          units: "s",
        };
        const { value: _value, ...noValue } = pickup;
        const refusals: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
          [{ ...observation, sceneRevision: "0123456789abcdef" }, "measure again at the current"],
          [{ ...observation, ruleId: "jump-height" }, 'There is no rule "jump-height"'],
          [{ ...observation, method: "manual" }, 'Agents submit method "measured" or "simulated"'],
          [
            { ...observation, estimateKind: "human-recording" },
            '"human-recording" are for a person',
          ],
          [{ ...pickup, state: "pass" }, 'state "pass" contradicts value 12'],
          [noValue, "needs the measured value in seconds"],
          [{ ...pickup, units: "ms" }, "needs the measured value in seconds"],
          [{ ...observation, summary: "  " }, 'A pass for "vent-continuity" needs a summary'],
          [
            { ...pickup, state: "pass", value: 30, estimateKind: "straight-line-lower-bound" },
            "A straight-line lower bound cannot prove a pass",
          ],
        ];
        for (const [refused, reason] of refusals) {
          expect(
            yield* call("nightshift_submit", { kind: "observation", observation: refused }),
            reason,
          ).toMatchObject({ code: "invalid_request", message: expect.stringContaining(reason) });
        }
        // Only Nightshift's own path script measures with Roblox pathfinding; no agent claims it.
        const claimed = yield* call("nightshift_submit", {
          kind: "observation",
          observation: { ...pickup, estimateKind: "pathfinding" },
        }).pipe(Effect.orElseSucceed(() => "refused"));
        expect(JSON.stringify(claimed)).not.toContain("Stored run");

        // Later than the sample's own runs, so it is the newest result for the rule.
        yield* TestClock.adjust("1 minute");
        const stored = (yield* call("nightshift_submit", { kind: "observation", observation })) as {
          message: string;
        };
        const runId = /^Stored run (\S+) /.exec(stored.message)![1]!;
        expect(JSON.parse(yield* readText(`runs/${runId}.json`))).toMatchObject({
          ruleId: "vent-continuity",
          sceneRevision: revision,
          state: "pass",
          method: "measured",
          source: "studio-agent",
          recordedBy: "agent",
          sample: true,
        });
        // Wherever the result is described, it says an agent reported it.
        const status = (yield* call("nightshift_status", {})) as { checks: unknown[] };
        expect(status.checks).toContainEqual(
          expect.objectContaining({
            ruleId: "vent-continuity",
            state: "pass",
            reportedBy: "agent",
          }),
        );

        // A rule the user turned off takes no results.
        const rules = JSON.parse(yield* readText("rules.json")) as Array<{ id: string }>;
        yield* fs.writeFileString(
          file("rules.json"),
          JSON.stringify(
            rules.map((r) => (r.id === "vent-continuity" ? { ...r, enabled: false } : r)),
          ),
        );
        expect(
          yield* call("nightshift_submit", { kind: "observation", observation }),
        ).toMatchObject({ message: expect.stringContaining('"vent-continuity" is turned off') });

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

    it.effect("records an agent's invalidation, after which dependent checks read stale", () =>
      Effect.gen(function* () {
        const { call } = yield* loadedProject("mcp-invalidate");
        expect(
          yield* call("nightshift_submit", { kind: "invalidate", dependency: "scripts" }),
        ).toMatchObject({ message: expect.stringContaining("kind invalidate needs") });
        yield* TestClock.adjust("1 minute");
        expect(
          yield* call("nightshift_submit", {
            kind: "invalidate",
            dependency: "scripts",
            reason: "Rewrote the grille script",
          }),
        ).toMatchObject({ message: expect.stringContaining("Recorded that scripts changed") });
        const status = (yield* call("nightshift_status", {})) as {
          checks: Array<{ ruleId: string; state: string }>;
        };
        expect(status.checks.find((c) => c.ruleId === "vent-continuity")?.state).toBe("stale");
        expect(status.checks.find((c) => c.ruleId === "earliest-pickup")?.state).toBe("fail");
      }),
    );

    it.effect("keeps agent notes and shows the most relevant memory within 1500 characters", () =>
      Effect.gen(function* () {
        const { call, execute } = yield* loadedProject("mcp-memory");
        expect(yield* call("nightshift_submit", { kind: "memory" })).toMatchObject({
          message: expect.stringContaining("kind memory needs"),
        });
        for (let i = 0; i < 12; i++) {
          yield* TestClock.adjust("1 minute");
          yield* call("nightshift_submit", {
            kind: "memory",
            memory: { kind: "decision", text: `Decision ${i}: ${"keep it simple ".repeat(20)}` },
          });
        }
        yield* call("nightshift_submit", {
          kind: "memory",
          memory: { kind: "next-action", text: "Record the east pickup" },
        });
        yield* execute({
          type: "addMemory",
          projectId: PROJECT_ID,
          kind: "open-question",
          text: "Does the vent need a grille?",
        });
        const status = (yield* call("nightshift_status", {})) as {
          memory: Array<{ kind: string; text: string; by: string }>;
          omitted?: { memory?: number };
        };
        // The agent's next action is only proposed, so it is not in the excerpt yet.
        expect(status.memory.map((e) => e.kind).slice(0, 2)).toEqual(["open-question", "decision"]);
        expect(status.memory[1]?.text).toMatch(/^Decision 11:/);
        expect(JSON.stringify(status.memory).length).toBeLessThanOrEqual(1500);
        expect(status.memory.length + (status.omitted?.memory ?? 0)).toBe(13);
      }),
    );

    it.effect("caps an agent's notes at 50, so they never push out the user's next action", () =>
      Effect.gen(function* () {
        const { call, execute } = yield* loadedProject("mcp-memory-flood");
        yield* execute({
          type: "addMemory",
          projectId: PROJECT_ID,
          kind: "next-action",
          text: "Record the east pickup",
        });
        const results: Array<{ message?: string }> = [];
        for (let i = 0; i < 60; i++) {
          yield* TestClock.adjust("1 minute");
          results.push(
            (yield* call("nightshift_submit", {
              kind: "memory",
              memory: { kind: "decision", text: `Agent decision ${i}` },
            })) as { message?: string },
          );
        }
        expect(results.filter((r) => r.message?.startsWith("Stored memory"))).toHaveLength(50);
        expect(results.at(-1)).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining("at most 50 memory entries"),
        });
        const state = enabled(
          yield* execute({ type: "setFocus", projectId: PROJECT_ID, focus: "explore" }),
        );
        expect(latestMemory(state.memory, "next-action")?.text).toBe("Record the east pickup");
        const status = (yield* call("nightshift_status", {})) as {
          memory: Array<{ kind: string; text: string }>;
        };
        expect(status.memory[0]).toMatchObject({
          kind: "next-action",
          text: "Record the east pickup",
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
