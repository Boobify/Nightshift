import { NightshiftPlaytestEvent } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import type * as NightshiftStore from "./NightshiftStore.ts";
import { orStorage } from "./NightshiftStore.ts";

type Store = Effect.Success<typeof NightshiftStore.make>;
type Side = NightshiftPlaytestEvent["side"];

export const MAX_PLAYTEST_EVENTS = 20_000;
const MAX_TEXT = 4000;

const decodeEvent = Schema.decodeUnknownExit(Schema.fromJsonString(NightshiftPlaytestEvent));

/** The non-empty lines of a log text, each cut to what an event holds. */
export const logLines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== "")
    .map((line) => line.slice(0, MAX_TEXT));

/**
 * The lines of this console pull that the previous pull did not have. The console is read whole
 * each time and its oldest lines can scroll away, so the longest tail of the previous pull that
 * starts this one is what was already stored.
 */
export function newConsoleLines(previous: ReadonlyArray<string>, current: ReadonlyArray<string>) {
  for (let overlap = Math.min(previous.length, current.length); overlap > 0; overlap--) {
    const start = previous.length - overlap;
    let same = true;
    for (let i = 0; i < overlap && same; i++) same = previous[start + i] === current[i];
    if (same) return current.slice(overlap);
  }
  return [...current];
}

const SIDE_MARKER = /^\s*\[(server|client)\]/i;

/** A line's side from its own `[Server]` or `[Client]` marker, or the fallback, marked as a guess. */
export function lineEvent(line: string, fallback: Side, inferred: boolean) {
  const marker = SIDE_MARKER.exec(line)?.[1]?.toLowerCase();
  const level: NightshiftPlaytestEvent["level"] = /\b(error|exception)\b/i.test(line)
    ? "error"
    : /\bwarn(ing)?\b/i.test(line)
      ? "warning"
      : "info";
  return marker === "server" || marker === "client"
    ? { side: marker, level, text: line }
    : { side: fallback, level, text: line, ...(inferred ? { sideInferred: true as const } : {}) };
}

const logPath = (playtestId: string) => `playtests/${playtestId}.log.jsonl`;
const CHUNK_BYTES = 64 * 1024;
const NEWLINE = 10;

interface Scanned {
  /** How many bytes of the file have been scanned. */
  readonly size: number;
  /** The byte just after each complete line; a trailing partial line has no entry. */
  readonly ends: ReadonlyArray<number>;
}

/**
 * Where each complete line of each log starts, kept as the logs grow. Only bytes not scanned
 * before are read, so the count and any batch cost what is new, never the whole file. A trailing
 * partial line, as a crash between append and record write can leave, is not counted.
 */
export const makeLogIndex = Effect.gen(function* () {
  const scanning = yield* Semaphore.make(1);
  const scanned = new Map<string, Scanned>();

  const sync = Effect.fn("NightshiftPlaytestLog.sync")(
    function* (store: Store, root: string, playtestId: string) {
      const file = yield* store.resolve(root, logPath(playtestId));
      if (!(yield* store.fs.exists(file))) return { file, size: 0, ends: [] } as const;
      const size = Number((yield* store.fs.stat(file)).size);
      const known = scanned.get(file);
      // A log cut shorter by hand is scanned again from the start.
      const from = known && known.size <= size ? known : { size: 0, ends: [] };
      if (from.size === size) return { file, ...from };
      const ends = [...from.ends];
      let position = from.size;
      yield* store.fs
        .stream(file, { offset: from.size, bytesToRead: size - from.size, chunkSize: CHUNK_BYTES })
        .pipe(
          Stream.runForEach((chunk) =>
            Effect.sync(() => {
              for (let i = 0; i < chunk.length; i++)
                if (chunk[i] === NEWLINE) ends.push(position + i + 1);
              position += chunk.length;
            }),
          ),
        );
      const next = { size: position, ends };
      scanned.set(file, next);
      return { file, ...next };
    },
    (effect) => scanning.withPermits(1)(orStorage("Could not read the playtest log.")(effect)),
  );

  /** Events `[from, to)`, read as one byte range; an unreadable line keeps its place as a warning. */
  const read = Effect.fn("NightshiftPlaytestLog.read")(
    function* (
      store: Store,
      log: { readonly file: string; readonly ends: ReadonlyArray<number> },
      from: number,
      to: number,
      at: string,
    ) {
      if (to <= from) return [];
      const start = from === 0 ? 0 : log.ends[from - 1]!;
      const end = log.ends[to - 1]!;
      const chunks = yield* store.fs
        .stream(log.file, { offset: start, bytesToRead: end - start, chunkSize: CHUNK_BYTES })
        .pipe(Stream.runCollect);
      const decoder = new TextDecoder();
      const text = [...chunks].map((chunk) => decoder.decode(chunk, { stream: true })).join("");
      return text
        .split("\n")
        .slice(0, to - from)
        .map((line): NightshiftPlaytestEvent => {
          const decoded = decodeEvent(line);
          return Exit.isSuccess(decoded)
            ? decoded.value
            : {
                t: 0,
                at,
                side: "manual",
                level: "warning",
                text: "This log line could not be read.",
              };
        });
    },
    (effect) => orStorage("Could not read the playtest log.")(effect),
  );

  /** Appends events as JSON lines, first ending a partial line left by an interrupted write. */
  const append = Effect.fn("NightshiftPlaytestLog.append")(
    function* (
      store: Store,
      log: { readonly file: string; readonly size: number; readonly ends: ReadonlyArray<number> },
      events: ReadonlyArray<NightshiftPlaytestEvent>,
    ) {
      if (events.length === 0) return;
      const partial = log.size > (log.ends.at(-1) ?? 0);
      const lines = events.map((event) => `${JSON.stringify(event)}\n`).join("");
      yield* store.fs.writeFileString(log.file, partial ? `\n${lines}` : lines, { flag: "a" });
    },
    (effect) => orStorage("Could not write the playtest log.")(effect),
  );

  return { sync, read, append };
});
export type LogIndex = Effect.Success<typeof makeLogIndex>;
