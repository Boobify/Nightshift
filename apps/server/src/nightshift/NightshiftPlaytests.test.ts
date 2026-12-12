import { describe, expect, it } from "@effect/vitest";
import type { NightshiftPlaytest, NightshiftScenario } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { enabled, layerTest, setup, startService } from "./NightshiftService.testkit.ts";

const FAKE = new URL("./testing/fakeStudioMcp.mjs", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1",
);

const SCENARIO: NightshiftScenario = {
  id: "zoo-crossing",
  name: "Zoo crossing",
  venue: "Zoo",
  role: "thief",
  startConditions: ["One thief, one guard"],
  steps: [
    { id: "quiet", instruction: "Cross quietly", expected: "Unheard" },
    { id: "noisy", instruction: "Cross noisily" },
  ],
  stopConditions: ["The jewel is taken"],
  assertions: [
    { id: "vent", text: "The vent stays passable", ruleId: "vent-continuity" },
    { id: "sight", text: "The guard post sees the bridge", ruleId: "guard-sightline" },
    { id: "feel", text: "The feint felt fair" },
  ],
};

const minuteLater = TestClock.adjust("1 minute");

const prepared = Effect.fn("NightshiftPlaytestsTest.prepared")(function* (name: string) {
  const project = yield* setup(name);
  const { projectId } = project;
  yield* project.execute({ type: "enable", projectId, name: "Heist" });
  yield* project.execute({ type: "loadSample", projectId });
  yield* project.execute({ type: "saveScenario", projectId, scenario: SCENARIO });
  const start = Effect.gen(function* () {
    yield* minuteLater;
    const state = enabled(
      yield* project.execute({
        type: "startPlaytest",
        projectId,
        scenarioId: SCENARIO.id,
        environmentDetail: { device: "Phone", network: "4G" },
      }),
    );
    return state.playtests[0]!.id;
  });
  const record = (playtestId: string) =>
    project
      .readText(`playtests/${playtestId}.json`)
      .pipe(Effect.map((text) => JSON.parse(text) as NightshiftPlaytest));
  return { ...project, start, record };
});

it.layer(layerTest)("Nightshift playtests", (it) => {
  describe("a guided session", () => {
    it.effect("keeps a cancelled run's data and writes only its failures as results", () =>
      Effect.gen(function* () {
        const { projectId, execute, failure, start, record, readText, service } =
          yield* prepared("cancel");
        const playtestId = yield* start;
        expect(
          yield* failure({
            type: "startPlaytest",
            projectId,
            scenarioId: SCENARIO.id,
            environmentDetail: {},
          }),
        ).toMatchObject({
          reason: "invalid-input",
          detail: expect.stringContaining("still running"),
        });

        yield* minuteLater;
        yield* execute({
          type: "recordPlaytestEvent",
          projectId,
          playtestId,
          text: "spawned\n\nheard a step",
        });
        yield* execute({
          type: "setStepOutcome",
          projectId,
          playtestId,
          stepId: "quiet",
          outcome: "done",
        });
        yield* execute({
          type: "setAssertionOutcome",
          projectId,
          playtestId,
          assertionId: "vent",
          outcome: "fail",
          note: "Stuck at the grille",
        });
        yield* execute({
          type: "setAssertionOutcome",
          projectId,
          playtestId,
          assertionId: "sight",
          outcome: "pass",
        });
        yield* execute({
          type: "attachPlaytestEvidence",
          projectId,
          playtestId,
          evidence: { kind: "note", ref: "Grille closed on me" },
        });

        // The log stream starts with the record and the events so far.
        const [first] = yield* service
          .playtestLog({ projectId, playtestId, fromIndex: 0 })
          .pipe(Stream.take(1), Stream.runCollect);
        expect(first).toMatchObject({ fromIndex: 0, running: true, playtest: { id: playtestId } });
        expect(first!.events.map((e) => [e.t, e.side, e.text])).toEqual([
          [60_000, "manual", "spawned"],
          [60_000, "manual", "heard a step"],
        ]);

        const state = enabled(yield* execute({ type: "cancelPlaytest", projectId, playtestId }));
        const cancelled = yield* record(playtestId);
        expect(cancelled).toMatchObject({
          status: "cancelled",
          eventCount: 2,
          steps: [{ stepId: "quiet", outcome: "done" }],
          evidence: [{ kind: "note", ref: "Grille closed on me" }],
        });
        // Only the failure became a result; the pass of a cancelled run is not one.
        expect(cancelled.checkRuns).toHaveLength(1);
        const run = state.runs.find((r) => r.id === cancelled.checkRuns![0]!.runId)!;
        expect(run).toMatchObject({
          ruleId: "vent-continuity",
          state: "fail",
          method: "manual",
          recordedBy: "user",
          environment: "Phone · 4G",
          evidence: [
            { kind: "playtest", ref: playtestId },
            { kind: "note", ref: "Grille closed on me" },
          ],
        });
        expect(
          state.runs.some((r) => r.ruleId === "guard-sightline" && r.recordedBy === "user"),
        ).toBe(false);
        expect(state.recommendations.find((r) => r.action.kind === "open-playtest")).toMatchObject({
          tier: "goal-blocker",
          action: { playtestId },
        });
        expect(
          (yield* readText(`playtests/${playtestId}.log.jsonl`)).trim().split("\n"),
        ).toHaveLength(2);
        expect(
          yield* failure({
            type: "setStepOutcome",
            projectId,
            playtestId,
            stepId: "noisy",
            outcome: "done",
          }),
        ).toMatchObject({ reason: "invalid-input" });

        // The stream of an ended session sends its tail and ends.
        const ended = yield* service
          .playtestLog({ projectId, playtestId, fromIndex: 1 })
          .pipe(Stream.runCollect);
        expect(ended.map((b) => [b.fromIndex, b.events.length, b.running])).toEqual([
          [1, 1, false],
        ]);
      }),
    );

    it.effect("finishes with a failed assertion as a failing manual run, after a pass", () =>
      Effect.gen(function* () {
        const { projectId, execute, start, record } = yield* prepared("finish");
        const passing = yield* start;
        for (const assertionId of ["vent", "sight", "feel"]) {
          yield* execute({
            type: "setAssertionOutcome",
            projectId,
            playtestId: passing,
            assertionId,
            outcome: "pass",
          });
        }
        yield* execute({
          type: "setStepOutcome",
          projectId,
          playtestId: passing,
          stepId: "quiet",
          outcome: "done",
        });
        yield* execute({
          type: "setStepOutcome",
          projectId,
          playtestId: passing,
          stepId: "noisy",
          outcome: "skipped",
        });
        yield* execute({ type: "finishPlaytest", projectId, playtestId: passing });
        expect((yield* record(passing)).status).toBe("passed");

        const failing = yield* start;
        yield* execute({
          type: "setAssertionOutcome",
          projectId,
          playtestId: failing,
          assertionId: "vent",
          outcome: "fail",
        });
        const state = enabled(
          yield* execute({ type: "finishPlaytest", projectId, playtestId: failing }),
        );
        const finished = yield* record(failing);
        expect(finished.status).toBe("failed");
        const run = state.runs.find((r) => r.id === finished.checkRuns![0]!.runId)!;
        expect(run).toMatchObject({
          state: "fail",
          method: "manual",
          sceneRevision: finished.sceneRevision,
        });
        expect(state.playtests.map((p) => [p.id, p.status, p.assertionsFailed])).toEqual([
          [failing, "failed", 1],
          [passing, "passed", 0],
        ]);
        // The rule passed in the session before, so this failure is a regression.
        expect(state.recommendations.find((r) => r.action.kind === "open-playtest")).toMatchObject({
          tier: "regression",
          action: { playtestId: failing },
        });

        // Unmarked steps make a session incomplete, never passed.
        const unmarked = yield* start;
        yield* execute({ type: "finishPlaytest", projectId, playtestId: unmarked });
        expect((yield* record(unmarked)).status).toBe("incomplete");
      }),
    );

    it.effect("turns a session left running across a restart into incomplete", () =>
      Effect.gen(function* () {
        const { projectId, start, record, snapshot, execute } = yield* prepared("restart");
        const playtestId = yield* start;
        yield* execute({
          type: "setStepOutcome",
          projectId,
          playtestId,
          stepId: "quiet",
          outcome: "done",
        });
        const restarted = yield* startService;
        const state = enabled(yield* snapshot(restarted));
        expect(state.playtests[0]).toMatchObject({
          id: playtestId,
          status: "incomplete",
          stepsMarked: 1,
        });
        expect(yield* record(playtestId)).toMatchObject({
          status: "incomplete",
          steps: [{ stepId: "quiet", outcome: "done" }],
        });
      }),
    );

    it.effect("caps a log at 20000 events, says so, and sends it in batches of 200", () =>
      Effect.gen(function* () {
        const { projectId, execute, start, record, readText, service } = yield* prepared("cap");
        const playtestId = yield* start;
        const lines = Array.from({ length: 20_001 }, (_, i) => `line ${i}`).join("\n");
        yield* execute({ type: "recordPlaytestEvent", projectId, playtestId, text: lines });
        yield* execute({ type: "recordPlaytestEvent", projectId, playtestId, text: "one more" });
        expect(yield* record(playtestId)).toMatchObject({ eventCount: 20_000, logTruncated: true });
        const stored = (yield* readText(`playtests/${playtestId}.log.jsonl`)).trim().split("\n");
        expect(stored).toHaveLength(20_000);
        expect(JSON.parse(stored.at(-1)!).text).toBe("line 19999");

        yield* execute({ type: "cancelPlaytest", projectId, playtestId });
        const batches = yield* service
          .playtestLog({ projectId, playtestId, fromIndex: 0 })
          .pipe(Stream.runCollect);
        expect(batches).toHaveLength(100);
        expect(batches.every((b) => b.events.length === 200)).toBe(true);
        expect(batches[0]!.playtest?.logTruncated).toBe(true);
        expect(batches.filter((b) => b.playtest).length).toBe(1);
        expect(batches.map((b) => b.running).lastIndexOf(true)).toBe(98);
      }),
    );

    it.effect("moves a deleted scenario to the trash", () =>
      Effect.gen(function* () {
        const { projectId, execute, failure, service, file } = yield* prepared("trash");
        const fs = yield* FileSystem.FileSystem;
        expect(yield* service.getScenario({ projectId, scenarioId: SCENARIO.id })).toEqual(
          SCENARIO,
        );
        const state = enabled(
          yield* execute({ type: "deleteScenario", projectId, scenarioId: SCENARIO.id }),
        );
        expect(state.scenarios).toEqual([]);
        expect(yield* fs.readDirectory(file("trash"))).toHaveLength(1);
        expect(
          yield* failure({
            type: "startPlaytest",
            projectId,
            scenarioId: SCENARIO.id,
            environmentDetail: {},
          }),
        ).toMatchObject({ reason: "invalid-input" });
      }),
    );
  });

  describe("console capture", () => {
    it.effect(
      "pulls the bound session's console every 2 s, once per line, until disconnected",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { projectId, execute, start, record, service } = yield* prepared("console");
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "nightshift-console-" });
          const scenarioFile = path.join(scratch, "scenario.json");
          const log = path.join(scratch, "log.jsonl");
          const studioId = "6f1c2b9e-0d3a-4c55-9a1e-111111111111";
          const writeScenario = (tools: ReadonlyArray<string>, console: string) =>
            fs.writeFileString(
              scenarioFile,
              JSON.stringify({
                log,
                tools,
                studios: [{ id: studioId, name: "Heist", file: "Heist.rbxl", mode: "Edit" }],
                console: { [studioId]: console },
              }),
            );
          const connect = execute({
            type: "connectStudio",
            projectId,
            command: { command: process.execPath, args: [FAKE, scenarioFile] },
          });

          // Without the tool, the session is manual.
          yield* writeScenario(["list_roblox_studios"], "");
          yield* connect;
          const bound = enabled(yield* execute({ type: "bindStudio", projectId, studioId }));
          expect(bound.studio.consoleCapture).toBe(false);
          const manual = yield* start;
          expect((yield* record(manual)).source).toBe("manual");
          yield* execute({ type: "cancelPlaytest", projectId, playtestId: manual });

          yield* writeScenario(
            ["list_roblox_studios", "get_console_output"],
            "boot\n[Client] hello",
          );
          yield* connect;
          const playtestId = yield* start;
          expect((yield* record(playtestId)).source).toBe("studio-native");
          const eventsAfter = (fromIndex: number) =>
            service.playtestLog({ projectId, playtestId, fromIndex }).pipe(
              Stream.flatMap((batch) => Stream.fromIterable(batch.events)),
              Stream.take(1),
              Stream.runCollect,
              Effect.forkScoped,
            );
          const firstPull = yield* eventsAfter(0);
          expect((yield* Fiber.join(firstPull))[0]).toMatchObject({
            side: "server",
            sideInferred: true,
            text: "boot",
          });

          // The next read repeats the console; only the new line is stored.
          yield* writeScenario(
            ["list_roblox_studios", "get_console_output"],
            "boot\n[Client] hello\nError: nil jewel",
          );
          const secondPull = yield* eventsAfter(2);
          yield* TestClock.adjust("2 seconds");
          expect((yield* Fiber.join(secondPull))[0]).toMatchObject({
            level: "error",
            text: "Error: nil jewel",
          });
          expect((yield* record(playtestId)).eventCount).toBe(3);

          // A disconnect stops the capture, and the log says so.
          const stopped = yield* eventsAfter(3);
          yield* execute({ type: "disconnectStudio", projectId });
          yield* TestClock.adjust("2 seconds");
          expect((yield* Fiber.join(stopped))[0]).toMatchObject({
            side: "manual",
            level: "warning",
            text: expect.stringContaining("Console capture stopped"),
          });
          const calls = (yield* fs.readFileString(log))
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as { params?: { name?: string; arguments?: unknown } })
            .filter((message) => message.params?.name === "get_console_output");
          expect(calls.map((call) => call.params?.arguments)).toEqual([
            { studio_id: studioId },
            { studio_id: studioId },
          ]);
        }),
    );
  });
});
