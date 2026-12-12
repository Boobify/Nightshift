import {
  NightshiftPlaytest,
  NightshiftScenario,
  type NightshiftCommand,
  type NightshiftEnvironmentDetail,
  type NightshiftPlaytestEvent,
  type NightshiftPlaytestSummary,
  type NightshiftProjectConfig,
  type NightshiftScenarioSummary,
} from "@t3tools/contracts";
import { sceneRevision } from "@t3tools/shared/nightshift/revision";
import * as Effect from "effect/Effect";

import type * as NightshiftStore from "./NightshiftStore.ts";
import { fail, FILE_ID, orStorage, requireFileId, type Read } from "./NightshiftStore.ts";
import { recordObservation } from "./nightshiftChecks.ts";
import { activeScene } from "./nightshiftRecords.ts";
import { MAX_PLAYTEST_EVENTS, type LogIndex } from "./playtestLog.ts";

type Store = Effect.Success<typeof NightshiftStore.make>;
type PlaytestCommand = Extract<
  NightshiftCommand,
  {
    type:
      | "saveScenario"
      | "deleteScenario"
      | "startPlaytest"
      | "recordPlaytestEvent"
      | "setStepOutcome"
      | "setAssertionOutcome"
      | "attachPlaytestEvidence"
      | "finishPlaytest"
      | "cancelPlaytest";
  }
>;
/** What this process knows of its sessions: those it started, and where their log lines are. */
export interface Sessions {
  readonly live: Set<string>;
  readonly log: LogIndex;
}
type PlaytestEventInput = Omit<NightshiftPlaytestEvent, "t" | "at">;

const MAX_LISTED = 50;
const MAX_EVIDENCE = 100;

const values = <A>(reads: ReadonlyArray<Read<A>>) =>
  reads.flatMap((read) => (read.value ? [read.value] : []));

const scenarioPath = (id: string) => `scenarios/${id}.json`;
const playtestPath = (id: string) => `playtests/${id}.json`;

/** The run's environment name, from the detail a person gave when starting. */
const environmentLabel = (detail: NightshiftEnvironmentDetail) =>
  [detail.device, detail.network, detail.build].filter(Boolean).join(" · ") || "Playtest";

/**
 * How a finished session ends: any failure fails it, a pass needs every step marked and every
 * assertion passing, and anything less is incomplete, never a pass.
 */
function finishStatus(playtest: NightshiftPlaytest): NightshiftPlaytest["status"] {
  if (
    playtest.steps.some((step) => step.outcome === "failed") ||
    playtest.assertions.some((assertion) => assertion.outcome === "fail")
  ) {
    return "failed";
  }
  const marked = new Set(playtest.steps.map((step) => step.stepId));
  const passed = new Set(
    playtest.assertions.filter((a) => a.outcome === "pass").map((a) => a.assertionId),
  );
  return playtest.scenario.steps.every((step) => marked.has(step.id)) &&
    playtest.scenario.assertions.every((assertion) => passed.has(assertion.id))
    ? "passed"
    : "incomplete";
}

const summaryOf = (playtest: NightshiftPlaytest): NightshiftPlaytestSummary => ({
  id: playtest.id,
  scenarioId: playtest.scenario.id,
  name: playtest.scenario.name,
  status: playtest.status,
  startedAt: playtest.startedAt,
  ...(playtest.finishedAt === undefined ? {} : { finishedAt: playtest.finishedAt }),
  sceneRevision: playtest.sceneRevision,
  environmentDetail: playtest.environmentDetail,
  source: playtest.source,
  stepsMarked: playtest.steps.length,
  stepsFailed: playtest.steps.filter((step) => step.outcome === "failed").length,
  assertionsPassed: playtest.assertions.filter((a) => a.outcome === "pass").length,
  assertionsFailed: playtest.assertions.filter((a) => a.outcome === "fail").length,
  events: playtest.eventCount,
});

/**
 * A session still `running` that this server process did not start was cut off by a restart: it
 * is stored as incomplete, with everything recorded so far, and is never read as passed.
 */
const settle = Effect.fn("NightshiftPlaytests.settle")(function* (
  store: Store,
  root: string,
  playtest: NightshiftPlaytest,
  live: ReadonlySet<string>,
  now: string,
) {
  if (playtest.status !== "running" || live.has(playtest.id)) return playtest;
  const settled: NightshiftPlaytest = { ...playtest, status: "incomplete", finishedAt: now };
  yield* store.writeJson(root, playtestPath(playtest.id), settled);
  return settled;
});

/** One session, its event count taken from its log file, which is written first. */
export const readPlaytest = Effect.fn("NightshiftPlaytests.readPlaytest")(function* (
  store: Store,
  root: string,
  playtestId: string,
  sessions: Sessions,
  now: string,
) {
  yield* requireFileId(playtestId);
  const read = yield* store.readJson(
    root,
    playtestPath(playtestId),
    NightshiftPlaytest,
    (p) => p.id,
  );
  if (read.problem) return yield* fail("storage", `Playtest '${playtestId}' could not be read.`);
  if (!read.value) return yield* fail("invalid-input", `There is no playtest '${playtestId}'.`);
  const playtest = yield* settle(store, root, read.value, sessions.live, now);
  const log = yield* sessions.log.sync(store, root, playtestId);
  return { ...playtest, eventCount: log.ends.length };
});

export const readScenario = Effect.fn("NightshiftPlaytests.readScenario")(function* (
  store: Store,
  root: string,
  scenarioId: string,
) {
  yield* requireFileId(scenarioId);
  const read = yield* store.readJson(
    root,
    scenarioPath(scenarioId),
    NightshiftScenario,
    (s) => s.id,
  );
  if (read.problem) return yield* fail("storage", `Scenario '${scenarioId}' could not be read.`);
  if (!read.value) return yield* fail("invalid-input", `There is no scenario '${scenarioId}'.`);
  return read.value;
});

/** Summaries for the snapshot, newest first; full records are read one at a time. */
export const readPlaytestSummaries = Effect.fn("NightshiftPlaytests.readSummaries")(function* (
  store: Store,
  root: string,
  sessions: Sessions,
  now: string,
) {
  const [scenarioReads, playtestReads] = yield* Effect.all(
    [
      store.readAll(root, "scenarios", NightshiftScenario, (s) => s.id),
      store.readAll(root, "playtests", NightshiftPlaytest, (p) => p.id),
    ],
    { concurrency: "unbounded" },
  );
  const playtests = yield* Effect.forEach(values(playtestReads), (playtest) =>
    settle(store, root, playtest, sessions.live, now),
  );
  const listed = playtests
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id))
    .slice(0, MAX_LISTED);
  // The log file is the count, as in `readPlaytest`; only the listed sessions are synced.
  const counted = yield* Effect.forEach(listed, (playtest) =>
    sessions.log
      .sync(store, root, playtest.id)
      .pipe(Effect.map((log) => ({ ...playtest, eventCount: log.ends.length }))),
  );
  return {
    reads: [...scenarioReads, ...playtestReads],
    // Every session's status, beyond the listed 50, for evidence that links to one.
    statuses: new Map(
      playtests.map((p) => [p.id, { status: p.status, sceneRevision: p.sceneRevision }]),
    ),
    // Scenarios carry no time, so they are listed by name.
    scenarios: values(scenarioReads)
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .slice(0, MAX_LISTED)
      .map((s): NightshiftScenarioSummary => ({
        id: s.id,
        name: s.name,
        venue: s.venue,
        role: s.role,
        steps: s.steps.length,
        assertions: s.assertions.length,
      })),
    playtests: counted.map(summaryOf),
  };
});

/** Appends events to a session's log and counts them; past 20 000 the rest are dropped and noted. */
export const appendPlaytestEvents = Effect.fn("NightshiftPlaytests.appendEvents")(function* (
  store: Store,
  root: string,
  sessions: Sessions,
  playtest: NightshiftPlaytest,
  events: ReadonlyArray<PlaytestEventInput>,
  now: string,
  options: {
    readonly source?: NightshiftPlaytest["source"];
    /** The one notice that console capture stopped at the cap, kept past it. */
    readonly pastCap?: boolean;
  } = {},
) {
  const { source } = options;
  const t = Math.max(0, Date.parse(now) - Date.parse(playtest.startedAt));
  const log = yield* sessions.log.sync(store, root, playtest.id);
  const room = options.pastCap ? events.length : Math.max(0, MAX_PLAYTEST_EVENTS - log.ends.length);
  const kept = events.slice(0, room).map((event) => ({ ...event, t, at: now }));
  yield* sessions.log.append(store, log, kept);
  const updated: NightshiftPlaytest = {
    ...playtest,
    eventCount: log.ends.length + kept.length,
    ...(kept.length < events.length ? { logTruncated: true as const } : {}),
    ...(source === undefined ? {} : { source }),
  };
  yield* store.writeJson(root, playtestPath(playtest.id), updated);
  return { stored: kept.length, dropped: events.length - kept.length };
});

const requireRunning = (playtest: NightshiftPlaytest) =>
  playtest.status === "running"
    ? Effect.void
    : fail(
        "invalid-input",
        `This playtest is ${playtest.status}; only a running session takes outcomes.`,
      );

/**
 * Each assertion linked to a rule becomes a manual check run with this playtest as its evidence,
 * through the same validation as a person's own observation. One that cannot be stored says why.
 */
const writeCheckRuns = Effect.fn("NightshiftPlaytests.writeCheckRuns")(function* (
  store: Store,
  root: string,
  project: NightshiftProjectConfig,
  playtest: NightshiftPlaytest,
  include: (outcome: "pass" | "fail") => boolean,
  ids: { readonly newId: Effect.Effect<string>; readonly now: string },
) {
  const results: NonNullable<NightshiftPlaytest["checkRuns"]>[number][] = [];
  for (const assertion of playtest.scenario.assertions) {
    const outcome = playtest.assertions.find((a) => a.assertionId === assertion.id);
    if (assertion.ruleId === undefined || !outcome || !include(outcome.outcome)) continue;
    const ruleId = assertion.ruleId;
    const stored = yield* Effect.gen(function* () {
      const current = yield* activeScene(store, root, project);
      if (playtest.sceneId === null || playtest.sceneRevision === null) {
        return yield* fail("invalid-input", "No scene was loaded when this session started.");
      }
      if (current.scene.id !== playtest.sceneId) {
        return yield* fail("invalid-input", "The active scene changed during this session.");
      }
      const note = outcome.note ? ` (${outcome.note})` : "";
      return yield* recordObservation(
        store,
        root,
        { scene: current.scene, revision: playtest.sceneRevision },
        {
          ruleId,
          state: outcome.outcome,
          method: "manual",
          estimateKind: "human-recording",
          environment: environmentLabel(playtest.environmentDetail),
          ...(Object.keys(playtest.environmentDetail).length === 0
            ? {}
            : { environmentDetail: playtest.environmentDetail }),
          summary: `Playtest "${playtest.scenario.name}": ${assertion.text}${note}`.slice(0, 4000),
          evidence: [{ kind: "playtest" as const, ref: playtest.id }, ...playtest.evidence].slice(
            0,
            MAX_EVIDENCE,
          ),
        },
        { runId: yield* ids.newId, now: ids.now },
      );
    }).pipe(
      Effect.map((run) => ({ runId: run.id })),
      Effect.catchIf(
        (error) => error.reason === "invalid-input" || error.reason === "no-scene",
        (error) => Effect.succeed({ problem: error.detail }),
      ),
    );
    results.push({ assertionId: assertion.id, ruleId, ...stored });
  }
  return results;
});

/** Scenario and playtest commands for one enabled project. Returns the session it started, if any. */
export const runPlaytestCommand = Effect.fn("NightshiftPlaytests.run")(function* (
  store: Store,
  root: string,
  project: NightshiftProjectConfig,
  command: PlaytestCommand,
  context: {
    readonly now: string;
    readonly newId: Effect.Effect<string>;
    readonly sessions: Sessions;
    /** Whether Studio's console will be read natively for a session started now. */
    readonly native: boolean;
  },
) {
  const { now, sessions } = context;
  const { live } = sessions;
  switch (command.type) {
    case "saveScenario": {
      const { scenario } = command;
      yield* requireFileId(scenario.id);
      const ids = [...scenario.steps.map((s) => s.id), ...scenario.assertions.map((a) => a.id)];
      if (new Set(ids).size !== ids.length) {
        return yield* fail("invalid-input", "Every step and assertion needs its own id.");
      }
      yield* store.writeJson(root, scenarioPath(scenario.id), scenario);
      return null;
    }
    case "deleteScenario": {
      yield* requireFileId(command.scenarioId);
      const from = yield* store.resolve(root, scenarioPath(command.scenarioId));
      if (!(yield* store.fs.exists(from).pipe(Effect.orElseSucceed(() => false)))) {
        return yield* fail("invalid-input", `There is no scenario '${command.scenarioId}'.`);
      }
      const text = yield* store.fs
        .readFileString(from)
        .pipe(orStorage("The scenario could not be read."));
      // Kept in the trash, so a deleted scenario can be put back by hand.
      const stamp = now.replace(/[^0-9A-Za-z]/g, "");
      yield* store.writeText(root, `trash/scenario-${command.scenarioId}-${stamp}.json`, text);
      yield* store.remove(root, scenarioPath(command.scenarioId));
      return null;
    }
    case "startPlaytest": {
      const running = (yield* readPlaytestSummaries(store, root, sessions, now)).playtests.find(
        (p) => p.status === "running",
      );
      if (running) {
        return yield* fail(
          "invalid-input",
          `"${running.name}" is still running. Finish or cancel it before starting another.`,
        );
      }
      const scenario = yield* readScenario(store, root, command.scenarioId);
      const scene =
        project.activeSceneId !== undefined && FILE_ID.test(project.activeSceneId)
          ? (yield* store.readScene(root, project.activeSceneId)).value
          : undefined;
      const playtest: NightshiftPlaytest = {
        id: yield* context.newId,
        scenario,
        sceneId: scene?.id ?? null,
        sceneRevision: scene ? sceneRevision(scene) : null,
        environmentDetail: command.environmentDetail,
        status: "running",
        startedAt: now,
        steps: [],
        assertions: [],
        evidence: [],
        source: context.native ? "studio-native" : "manual",
        eventCount: 0,
      };
      yield* store.writeJson(root, playtestPath(playtest.id), playtest);
      live.add(playtest.id);
      return playtest;
    }
    case "recordPlaytestEvent": {
      const playtest = yield* readPlaytest(store, root, command.playtestId, sessions, now);
      const lines = command.text
        .split(/\r?\n/)
        .map((line) => line.trimEnd().slice(0, 4000))
        .filter((line) => line.trim() !== "");
      yield* appendPlaytestEvents(
        store,
        root,
        sessions,
        playtest,
        lines.map((text) => ({ side: "manual" as const, level: command.level ?? "info", text })),
        now,
      );
      return null;
    }
    case "setStepOutcome":
    case "setAssertionOutcome": {
      const playtest = yield* readPlaytest(store, root, command.playtestId, sessions, now);
      yield* requireRunning(playtest);
      const note = command.note?.trim() ? { note: command.note.trim() } : {};
      let updated: NightshiftPlaytest;
      if (command.type === "setStepOutcome") {
        if (!playtest.scenario.steps.some((step) => step.id === command.stepId)) {
          return yield* fail("invalid-input", `This scenario has no step '${command.stepId}'.`);
        }
        updated = {
          ...playtest,
          steps: [
            ...playtest.steps.filter((step) => step.stepId !== command.stepId),
            { stepId: command.stepId, outcome: command.outcome, ...note, at: now },
          ],
        };
      } else {
        if (!playtest.scenario.assertions.some((a) => a.id === command.assertionId)) {
          return yield* fail(
            "invalid-input",
            `This scenario has no assertion '${command.assertionId}'.`,
          );
        }
        updated = {
          ...playtest,
          assertions: [
            ...playtest.assertions.filter((a) => a.assertionId !== command.assertionId),
            { assertionId: command.assertionId, outcome: command.outcome, ...note, at: now },
          ],
        };
      }
      yield* store.writeJson(root, playtestPath(playtest.id), updated);
      return null;
    }
    case "attachPlaytestEvidence": {
      const playtest = yield* readPlaytest(store, root, command.playtestId, sessions, now);
      if (playtest.evidence.length >= MAX_EVIDENCE) {
        return yield* fail("invalid-input", "A playtest holds at most 100 evidence items.");
      }
      yield* store.writeJson(root, playtestPath(playtest.id), {
        ...playtest,
        evidence: [...playtest.evidence, command.evidence],
      } satisfies NightshiftPlaytest);
      return null;
    }
    case "finishPlaytest":
    case "cancelPlaytest": {
      const playtest = yield* readPlaytest(store, root, command.playtestId, sessions, now);
      yield* requireRunning(playtest);
      const finishing = command.type === "finishPlaytest";
      // A cancelled run is clearly not a pass: only its failures are written as results.
      const checkRuns = yield* writeCheckRuns(
        store,
        root,
        project,
        playtest,
        (outcome) => finishing || outcome === "fail",
        context,
      );
      yield* store.writeJson(root, playtestPath(playtest.id), {
        ...playtest,
        status: finishing ? finishStatus(playtest) : "cancelled",
        finishedAt: now,
        ...(checkRuns.length === 0 ? {} : { checkRuns }),
      } satisfies NightshiftPlaytest);
      live.delete(playtest.id);
      return null;
    }
  }
});
