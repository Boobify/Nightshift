import { NightshiftPlaytestEvent } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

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

/** Appends up to `room` events, one JSON line each; the caller keeps the count and the cap. */
export const appendEvents = Effect.fn("NightshiftPlaytestLog.append")(
  function* (
    store: Store,
    root: string,
    playtestId: string,
    events: ReadonlyArray<NightshiftPlaytestEvent>,
  ) {
    if (events.length === 0) return;
    const file = yield* store.resolve(root, logPath(playtestId));
    const lines = events.map((event) => `${JSON.stringify(event)}\n`).join("");
    yield* store.fs.writeFileString(file, lines, { flag: "a" });
  },
  (effect) => orStorage("Could not write the playtest log.")(effect),
);

/** Every event from `fromIndex`; an unreadable line keeps its place as a warning. */
export const readEvents = Effect.fn("NightshiftPlaytestLog.read")(
  function* (store: Store, root: string, playtestId: string, fromIndex: number, at: string) {
    const file = yield* store.resolve(root, logPath(playtestId));
    if (!(yield* store.fs.exists(file))) return [];
    // shortcut: the whole file is read per pull; keep a byte offset if 20 000-line logs get slow.
    const lines = (yield* store.fs.readFileString(file)).split("\n").filter((line) => line !== "");
    return lines.slice(fromIndex).map((line): NightshiftPlaytestEvent => {
      const decoded = decodeEvent(line);
      return Exit.isSuccess(decoded)
        ? decoded.value
        : { t: 0, at, side: "manual", level: "warning", text: "This log line could not be read." };
    });
  },
  (effect) => orStorage("Could not read the playtest log.")(effect),
);
