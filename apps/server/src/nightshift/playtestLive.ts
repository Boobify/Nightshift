import {
  canonicalJsonDigest,
  NightshiftProjectConfig,
  type NightshiftError,
  type NightshiftPlaytest,
  type NightshiftPlaytestLogBatch,
  type NightshiftPlaytestLogInput,
  type NightshiftStudioBinding,
  type ProjectId,
} from "@t3tools/contracts";
import type * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type * as NightshiftStore from "./NightshiftStore.ts";
import { requireFileId } from "./NightshiftStore.ts";
import type { NightshiftStudio } from "./NightshiftStudio.ts";
import { appendPlaytestEvents, readPlaytest, type Sessions } from "./nightshiftPlaytests.ts";
import { lineEvent, logLines, makeLogIndex, newConsoleLines } from "./playtestLog.ts";

type Store = Effect.Success<typeof NightshiftStore.make>;

const LOG_BATCH = 200;
const CONSOLE_POLL = "2 seconds";
// How often the bound session's identity is checked against a fresh list of sessions.
const REVERIFY_MS = 30_000;
// The newest lines of one console read; older ones were stored by an earlier read.
const MAX_CONSOLE_LINES = 2000;

const stopped = (reason: string) => ({
  side: "manual" as const,
  level: "warning" as const,
  text: `Console capture stopped: ${reason}`.slice(0, 4000),
});

/**
 * What is live about playtests: the console capture of a recording session, and each session's
 * log stream. Studio appends wake only log readers, so a busy console never re-sends snapshots.
 */
export const make = Effect.fn("NightshiftPlaytestLive.make")(function* (deps: {
  readonly store: Store;
  readonly studio: NightshiftStudio["Service"];
  readonly lock: KeyedLock.KeyedLock<ProjectId>;
  /** The project's command signal; it wakes log readers too. */
  readonly signalFor: (projectId: ProjectId) => Effect.Effect<PubSub.PubSub<void>>;
  readonly rootOf: (projectId: ProjectId) => Effect.Effect<string, NightshiftError>;
  readonly enabledProject: (
    root: string,
  ) => Effect.Effect<NightshiftProjectConfig, NightshiftError>;
  readonly scope: Scope.Scope;
}) {
  const { store, studio, lock } = deps;
  // Sessions started by this process; a `running` one missing here was cut off by a restart.
  const sessions: Sessions = { live: new Set(), log: yield* makeLogIndex };
  const logSignals = new Map<ProjectId, PubSub.PubSub<void>>();
  const pulls = new Map<string, Fiber.Fiber<void>>();

  // Only called while holding the project's lock.
  const logSignalFor = Effect.fnUntraced(function* (projectId: ProjectId) {
    const existing = logSignals.get(projectId);
    if (existing) return existing;
    const created = yield* PubSub.sliding<void>(1);
    logSignals.set(projectId, created);
    return created;
  });

  /** Appends while the session runs; says whether capture must stop: the session ended or the log is full. */
  const appendFromStudio = (
    projectId: ProjectId,
    root: string,
    playtestId: string,
    events: Parameters<typeof appendPlaytestEvents>[4],
  ) =>
    lock.withLock(
      projectId,
      Effect.gen(function* () {
        const now = DateTime.formatIso(yield* DateTime.now);
        const playtest = yield* readPlaytest(store, root, playtestId, sessions, now);
        if (playtest.status !== "running") return true;
        if (events.length === 0) return false;
        const { dropped } = yield* appendPlaytestEvents(
          store,
          root,
          sessions,
          playtest,
          events,
          now,
        );
        const full = dropped > 0 || playtest.logTruncated === true;
        if (full) {
          yield* appendPlaytestEvents(
            store,
            root,
            sessions,
            yield* readPlaytest(store, root, playtestId, sessions, now),
            [stopped("the log reached 20000 events.")],
            now,
            { pastCap: true },
          );
        }
        yield* PubSub.publish(yield* logSignalFor(projectId), undefined);
        return full;
      }),
    );

  const currentBinding = (root: string) =>
    store
      .readJson(root, "project.json", NightshiftProjectConfig)
      .pipe(Effect.map((read) => read.value?.studioBinding));

  /**
   * Reads the bound session's console every 2 s while the session records, storing only lines
   * the previous read did not have. It stops, saying why in the log, when the project's binding
   * changes, when a check every 30 s finds the session gone or another place open, when the read
   * fails, or when the log is full.
   */
  const pullConsole = Effect.fn("NightshiftPlaytestLive.pullConsole")(
    function* (
      projectId: ProjectId,
      root: string,
      playtestId: string,
      binding: NightshiftStudioBinding,
    ) {
      const bound = canonicalJsonDigest(binding);
      let previous: ReadonlyArray<string> = [];
      let verifiedAt = Number.NEGATIVE_INFINITY;
      // The first read can hold lines printed before the session started, so only later reads are timed.
      let first = true;
      while (true) {
        const current = yield* currentBinding(root);
        if (current === undefined || canonicalJsonDigest(current) !== bound) {
          yield* appendFromStudio(projectId, root, playtestId, [
            stopped("the Studio binding changed."),
          ]);
          return;
        }
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        const verify = now - verifiedAt >= REVERIFY_MS;
        const read = yield* studio.consoleOutput(binding, { verify });
        if (verify) verifiedAt = now;
        const lines = logLines(read.text).slice(-MAX_CONSOLE_LINES);
        const fresh = newConsoleLines(previous, lines);
        previous = lines;
        // Called on every read, so a session that ended stops the pull even with nothing new.
        const stop = yield* appendFromStudio(
          projectId,
          root,
          playtestId,
          fresh.map((line) => ({
            ...lineEvent(line, read.side, true),
            ...(first ? {} : { captured: true as const }),
          })),
        );
        first = false;
        if (stop) return;
        yield* Effect.sleep(CONSOLE_POLL);
      }
    },
    (effect, projectId, root, playtestId) =>
      effect.pipe(
        Effect.catch((error) =>
          appendFromStudio(projectId, root, playtestId, [stopped(error.detail)]).pipe(
            Effect.ignore({ log: true }),
          ),
        ),
      ),
  );

  const startConsolePull = Effect.fn("NightshiftPlaytestLive.startConsolePull")(function* (
    projectId: ProjectId,
    root: string,
    playtestId: string,
    binding: NightshiftStudioBinding,
  ) {
    // The fiber waits until it is registered, so one that ends at once cannot leave a stale entry.
    const registered = yield* Deferred.make<void>();
    const fiber = yield* Deferred.await(registered).pipe(
      Effect.andThen(pullConsole(projectId, root, playtestId, binding)),
      Effect.ensuring(Effect.sync(() => pulls.delete(playtestId))),
      Effect.forkIn(deps.scope),
    );
    pulls.set(playtestId, fiber);
    yield* Deferred.succeed(registered, undefined);
  });

  const stopConsolePull = (playtestId: string) =>
    Effect.suspend(() => {
      const fiber = pulls.get(playtestId);
      pulls.delete(playtestId);
      return fiber ? Fiber.interrupt(fiber) : Effect.void;
    });

  /**
   * One playtest's record, then its log from `fromIndex` in batches of at most 200. The record
   * is read under the project's lock; the log is read outside it, one batch's bytes at a time.
   */
  const playtestLog = (input: NightshiftPlaytestLogInput) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const { projectId, playtestId } = input;
        const root = yield* deps.rootOf(projectId);
        yield* requireFileId(playtestId);
        const commands = yield* PubSub.subscribe(
          yield* lock.withLock(projectId, deps.signalFor(projectId)),
        );
        const appends = yield* PubSub.subscribe(
          yield* lock.withLock(projectId, logSignalFor(projectId)),
        );
        let index = input.fromIndex;
        let sentRecord: string | null = null;

        const batches = (
          playtest: NightshiftPlaytest,
          log: Effect.Success<ReturnType<typeof sessions.log.sync>>,
          withRecord: boolean,
        ): Stream.Stream<NightshiftPlaytestLogBatch, NightshiftError> =>
          Stream.unwrap(
            Effect.gen(function* () {
              const total = log.ends.length;
              const from = index;
              const to = Math.min(total, from + LOG_BATCH);
              const events = yield* sessions.log.read(store, log, from, to, playtest.startedAt);
              index = Math.max(index, to);
              const last = to >= total;
              // The session ended and its tail is sent: this batch says so, and the stream ends.
              const ended = last && playtest.status !== "running";
              if (events.length === 0 && !withRecord && !ended) return Stream.empty;
              const batch: NightshiftPlaytestLogBatch = {
                ...(withRecord ? { playtest } : {}),
                fromIndex: from,
                events,
                running: !ended,
              };
              return last
                ? Stream.make(batch)
                : Stream.concat(Stream.make(batch), batches(playtest, log, false));
            }),
          );

        const wake = Effect.gen(function* () {
          const playtest = yield* lock.withLock(
            projectId,
            Effect.gen(function* () {
              yield* deps.enabledProject(root);
              const now = DateTime.formatIso(yield* DateTime.now);
              return yield* readPlaytest(store, root, playtestId, sessions, now);
            }),
          );
          const log = yield* sessions.log.sync(store, root, playtestId);
          const record = canonicalJsonDigest(playtest);
          const changed = record !== sentRecord;
          sentRecord = record;
          return batches(playtest, log, changed);
        });

        return Stream.concat(
          Stream.make(undefined),
          Stream.merge(Stream.fromSubscription(commands), Stream.fromSubscription(appends)),
        ).pipe(
          Stream.flatMap(() => Stream.unwrap(wake)),
          Stream.takeUntil((batch) => !batch.running),
        );
      }),
    );

  return { sessions, startConsolePull, stopConsolePull, playtestLog };
});
