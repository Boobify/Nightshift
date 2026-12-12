import { describe, expect, it } from "@effect/vitest";
import { ThreadId, type NightshiftPlaytest, type NightshiftScenario } from "@t3tools/contracts";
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

const prepared = Effect.fn("NightshiftPlaytestsTest.prepared")(function* (
  name: string,
  fileSystem?: FileSystem.FileSystem,
) {
  const project = yield* setup(name, fileSystem ? { fileSystem } : {});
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
          outcome: "done",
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

        // A skipped step was not observed: every assertion passing is still not a pass.
        const skipped = yield* start;
        for (const assertionId of ["vent", "sight", "feel"]) {
          yield* execute({
            type: "setAssertionOutcome",
            projectId,
            playtestId: skipped,
            assertionId,
            outcome: "pass",
          });
        }
        for (const stepId of ["quiet", "noisy"]) {
          yield* execute({
            type: "setStepOutcome",
            projectId,
            playtestId: skipped,
            stepId,
            outcome: "skipped",
          });
        }
        yield* execute({ type: "finishPlaytest", projectId, playtestId: skipped });
        expect((yield* record(skipped)).status).toBe("incomplete");
      }),
    );

    it.effect("takes log lines only while running, and marks evidence added afterwards", () =>
      Effect.gen(function* () {
        const { projectId, execute, failure, start, record, service } = yield* prepared("ended");
        const playtestId = yield* start;
        const caller = { threadId: ThreadId.make("thread-agent"), threadTitle: "Agent" };
        yield* service.submit(
          projectId,
          { kind: "playtest-log", playtestId, log: "from agent" },
          caller,
        );
        yield* execute({ type: "cancelPlaytest", projectId, playtestId });
        expect(
          yield* failure({ type: "recordPlaytestEvent", projectId, playtestId, text: "late" }),
        ).toMatchObject({ reason: "invalid-input" });
        const refused = yield* service
          .submit(projectId, { kind: "playtest-log", playtestId, log: "late" }, caller)
          .pipe(Effect.flip);
        expect(refused.reason).toBe("invalid-input");
        yield* execute({
          type: "attachPlaytestEvidence",
          projectId,
          playtestId,
          evidence: { kind: "note", ref: "Clip found later" },
        });
        expect(yield* record(playtestId)).toMatchObject({
          evidence: [{ kind: "note", ref: "Clip found later" }],
          addedAfterRun: [0],
        });
        const log = yield* service
          .playtestLog({ projectId, playtestId, fromIndex: 0 })
          .pipe(Stream.runCollect);
        expect(log.flatMap((batch) => batch.events).map((e) => [e.side, e.text])).toEqual([
          ["agent", "from agent"],
        ]);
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

  describe("the log file", () => {
    it.effect("counts complete lines only, and keeps a partial last line apart", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { projectId, execute, start, file, readText, service } = yield* prepared("partial");
        const playtestId = yield* start;
        yield* execute({ type: "recordPlaytestEvent", projectId, playtestId, text: "one\ntwo" });
        // A crash between the append and the record write leaves half a line.
        yield* fs.writeFileString(file(`playtests/${playtestId}.log.jsonl`), '{"t":12', {
          flag: "a",
        });
        const [first] = yield* service
          .playtestLog({ projectId, playtestId, fromIndex: 0 })
          .pipe(Stream.take(1), Stream.runCollect);
        expect(first!.playtest?.eventCount).toBe(2);
        expect(first!.events.map((e) => e.text)).toEqual(["one", "two"]);

        yield* execute({ type: "recordPlaytestEvent", projectId, playtestId, text: "three" });
        const lines = (yield* readText(`playtests/${playtestId}.log.jsonl`)).split("\n");
        expect(lines[2]).toBe('{"t":12');
        const cancelled = enabled(
          yield* execute({ type: "cancelPlaytest", projectId, playtestId }),
        );
        // The listed count is the file's, as the stream serves it, not the record's.
        expect(cancelled.playtests[0]?.events).toBe(4);
        const all = yield* service.playtestLog({ projectId, playtestId, fromIndex: 0 }).pipe(
          Stream.flatMap((batch) => Stream.fromIterable(batch.events)),
          Stream.runCollect,
        );
        expect(all.map((e) => e.text)).toEqual([
          "one",
          "two",
          "This log line could not be read.",
          "three",
        ]);
      }),
    );

    it.effect("serves a large log one 200-event byte range at a time", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const isLog = (path: string) => path.endsWith(".log.jsonl");
        let wholeReads = 0;
        const ranges: number[] = [];
        const spy = FileSystem.FileSystem.of({
          ...fs,
          readFile: (path) => {
            if (isLog(path)) wholeReads++;
            return fs.readFile(path);
          },
          readFileString: (path, encoding) => {
            if (isLog(path)) wholeReads++;
            return fs.readFileString(path, encoding);
          },
          stream: (path, options) => {
            const bytes = options?.bytesToRead;
            // Every range Nightshift reads is given in bytes; anything else counts as unbounded.
            if (isLog(path)) ranges.push(typeof bytes === "number" ? bytes : Infinity);
            return fs.stream(path, options);
          },
        });
        const { projectId, execute, start, readText, service } = yield* prepared("large", spy);
        const playtestId = yield* start;
        const lines = Array.from({ length: 20_000 }, (_, i) => `line ${i} ${"x".repeat(100)}`);
        yield* execute({
          type: "recordPlaytestEvent",
          projectId,
          playtestId,
          text: lines.join("\n"),
        });
        yield* execute({ type: "cancelPlaytest", projectId, playtestId });
        const stored = yield* readText(`playtests/${playtestId}.log.jsonl`);
        const firstBatchBytes = new TextEncoder().encode(
          stored.split("\n").slice(0, 200).join("\n") + "\n",
        ).length;

        ranges.length = 0;
        const [first] = yield* service
          .playtestLog({ projectId, playtestId, fromIndex: 0 })
          .pipe(Stream.take(1), Stream.runCollect);
        expect(first!.events).toHaveLength(200);
        // The index was already built, so only the first batch's bytes were read.
        expect(ranges).toEqual([firstBatchBytes]);

        ranges.length = 0;
        const batches = yield* service
          .playtestLog({ projectId, playtestId, fromIndex: 0 })
          .pipe(Stream.runCollect);
        expect(batches).toHaveLength(100);
        expect(Math.max(...ranges)).toBeLessThan(firstBatchBytes * 1.1);
        expect(wholeReads).toBe(0);
      }),
    );
  });

  describe("console capture", () => {
    const S1 = "6f1c2b9e-0d3a-4c55-9a1e-111111111111";
    const S2 = "6f1c2b9e-0d3a-4c55-9a1e-222222222222";
    const HEIST = { id: S1, name: "Heist", file: "Heist.rbxl", mode: "Edit" };
    const VAULT = { id: S2, name: "Vault", file: "Vault.rbxl", mode: "Edit" };
    const TOOLS = ["list_roblox_studios", "get_console_output"];

    // A project bound to the fake's Heist session, with a running session whose first read is in.
    const capturing = Effect.fn("NightshiftPlaytestsTest.capturing")(function* (name: string) {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const project = yield* prepared(name);
      const { projectId, execute, service } = project;
      const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "nightshift-console-" });
      const scenarioFile = path.join(scratch, "scenario.json");
      const log = path.join(scratch, "log.jsonl");
      const writeScenario = (changes: Record<string, unknown>) =>
        fs.writeFileString(
          scenarioFile,
          JSON.stringify({
            log,
            tools: TOOLS,
            studios: [HEIST, VAULT],
            console: { [S1]: "boot" },
            ...changes,
          }),
        );
      yield* writeScenario({});
      const connect = execute({
        type: "connectStudio",
        projectId,
        command: { command: process.execPath, args: [FAKE, scenarioFile] },
      });
      yield* connect;
      yield* execute({ type: "bindStudio", projectId, studioId: S1 });
      const playtestId = yield* project.start;
      const eventsAfter = (fromIndex: number) =>
        service.playtestLog({ projectId, playtestId, fromIndex }).pipe(
          Stream.flatMap((batch) => Stream.fromIterable(batch.events)),
          Stream.take(1),
          Stream.runCollect,
          Effect.map((events) => events[0]!),
          Effect.forkScoped,
        );
      expect((yield* Fiber.join(yield* eventsAfter(0))).text).toBe("boot");
      // Requests to the fake are answered in order: after a session refresh, every read is logged.
      const consoleReads = execute({ type: "refreshStudios", projectId }).pipe(
        Effect.andThen(fs.readFileString(log)),
        Effect.map(
          (text) =>
            text
              .trim()
              .split("\n")
              .filter((line) => line.includes('"get_console_output"')).length,
        ),
      );
      return { ...project, playtestId, writeScenario, connect, eventsAfter, consoleReads };
    });

    it.effect("reads the console every 2 s, once per line, until disconnected", () =>
      Effect.gen(function* () {
        const { projectId, execute, record, playtestId, writeScenario, eventsAfter, consoleReads } =
          yield* capturing("console");
        expect((yield* record(playtestId)).source).toBe("studio-native");

        // The next read repeats the console; only the new line is stored.
        yield* writeScenario({ console: { [S1]: "boot\n[Client] hello\nError: nil jewel" } });
        const second = yield* eventsAfter(1);
        yield* TestClock.adjust("2 seconds");
        expect(yield* Fiber.join(second)).toMatchObject({ side: "client", text: "[Client] hello" });
        expect((yield* record(playtestId)).eventCount).toBe(3);
        expect(yield* consoleReads).toBe(2);

        const stopped = yield* eventsAfter(3);
        yield* execute({ type: "disconnectStudio", projectId });
        yield* TestClock.adjust("2 seconds");
        expect(yield* Fiber.join(stopped)).toMatchObject({
          side: "manual",
          level: "warning",
          text: expect.stringContaining("Console capture stopped"),
        });
      }),
    );

    it.effect("is manual when the server has no console tool", () =>
      Effect.gen(function* () {
        const { projectId, execute, start, record, writeScenario, connect } =
          yield* capturing("no-tool");
        yield* writeScenario({ tools: ["list_roblox_studios"] });
        yield* connect;
        const state = enabled(yield* execute({ type: "bindStudio", projectId, studioId: S1 }));
        expect(state.studio.consoleCapture).toBe(false);
        // The capturing session still runs; a second one cannot start, so cancel it first.
        yield* execute({ type: "cancelPlaytest", projectId, playtestId: state.playtests[0]!.id });
        expect((yield* record(yield* start)).source).toBe("manual");
      }),
    );

    it.effect("does not read the console for a caller without host access, and says so", () =>
      Effect.gen(function* () {
        const { projectId, execute, service, record, playtestId } = yield* capturing("no-host");
        yield* execute({ type: "cancelPlaytest", projectId, playtestId });
        yield* minuteLater;
        const { state } = yield* service.execute(
          {
            type: "startPlaytest",
            projectId,
            scenarioId: SCENARIO.id,
            environmentDetail: { device: "Phone" },
          },
          { hostAccess: false },
        );
        const started = enabled(state).playtests[0]!.id;
        expect((yield* record(started)).source).toBe("manual");
        const log = yield* service
          .playtestLog({ projectId, playtestId: started, fromIndex: 0 })
          .pipe(Stream.take(1), Stream.runCollect);
        expect(log[0]!.events).toEqual([
          expect.objectContaining({
            side: "manual",
            level: "warning",
            text: expect.stringContaining("Studio's console is not read for this session"),
          }),
        ]);
      }),
    );

    it.effect("stops when the project is bound to another session", () =>
      Effect.gen(function* () {
        const { projectId, execute, eventsAfter, consoleReads } = yield* capturing("rebind");
        const stopped = yield* eventsAfter(1);
        yield* execute({ type: "bindStudio", projectId, studioId: S2 });
        yield* TestClock.adjust("2 seconds");
        expect((yield* Fiber.join(stopped)).text).toBe(
          "Console capture stopped: the Studio binding changed.",
        );
        yield* TestClock.adjust("10 seconds");
        expect(yield* consoleReads).toBe(1);
      }),
    );

    it.effect("stops within 30 s when the bound session opens another place", () =>
      Effect.gen(function* () {
        const { writeScenario, eventsAfter } = yield* capturing("swap");
        yield* writeScenario({ studios: [{ ...HEIST, name: "Heist v2" }, VAULT] });
        const stopped = yield* eventsAfter(1);
        yield* TestClock.adjust("30 seconds");
        expect((yield* Fiber.join(stopped)).text).toBe(
          "Console capture stopped: The Studio session now has a different place open.",
        );
      }),
    );

    it.effect("stops on finish and on cancel", () =>
      Effect.gen(function* () {
        for (const type of ["finishPlaytest", "cancelPlaytest"] as const) {
          const { projectId, execute, playtestId, consoleReads } = yield* capturing(type);
          yield* execute({ type, projectId, playtestId });
          yield* TestClock.adjust("10 seconds");
          expect(yield* consoleReads).toBe(1);
        }
        // Ended without a stop, as another process would: the next read finds it and stops.
        const fs = yield* FileSystem.FileSystem;
        const { playtestId, readText, file, consoleReads } = yield* capturing("ended-elsewhere");
        const record = JSON.parse(yield* readText(`playtests/${playtestId}.json`));
        yield* fs.writeFileString(
          file(`playtests/${playtestId}.json`),
          JSON.stringify({ ...record, status: "incomplete", finishedAt: record.startedAt }),
        );
        // Each count waits on a round trip to the fake, which lets the pull reach its next sleep.
        const counts = [];
        for (let tick = 0; tick < 3; tick++) {
          yield* TestClock.adjust("2 seconds");
          counts.push(yield* consoleReads);
        }
        expect(counts).toEqual([2, 2, 2]);
      }),
    );

    it.effect("stops once the log is full, saying so", () =>
      Effect.gen(function* () {
        const { projectId, execute, record, playtestId, readText, writeScenario, eventsAfter } =
          yield* capturing("full");
        // The console's first line is in; pasted lines fill the rest, and the next read overflows.
        const lines = Array.from({ length: 19_999 }, (_, i) => `line ${i}`).join("\n");
        yield* execute({ type: "recordPlaytestEvent", projectId, playtestId, text: lines });
        yield* writeScenario({ console: { [S1]: "boot\nnew" } });
        const last = yield* eventsAfter(20_000);
        yield* TestClock.adjust("2 seconds");
        expect((yield* Fiber.join(last)).text).toBe(
          "Console capture stopped: the log reached 20000 events.",
        );
        expect(yield* record(playtestId)).toMatchObject({ logTruncated: true });
        const stored = (yield* readText(`playtests/${playtestId}.log.jsonl`)).trim().split("\n");
        expect(stored).toHaveLength(20_001);
      }),
    );
  });
});
