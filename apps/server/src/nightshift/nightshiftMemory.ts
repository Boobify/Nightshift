import {
  NightshiftContextLogEntry,
  NightshiftMemoryEntry,
  type NightshiftAgentMemory,
  type NightshiftCommand,
  type NightshiftEvidence,
  type ThreadId,
} from "@t3tools/contracts";
import { contextLabel, parseRef } from "@t3tools/shared/nightshift/askAbout";
import { sensitiveReason } from "@t3tools/shared/nightshift/memory";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type * as NightshiftStore from "./NightshiftStore.ts";
import { fail, requireFileId, type Read } from "./NightshiftStore.ts";

type Store = Effect.Success<typeof NightshiftStore.make>;
type MemoryCommand = Extract<
  NightshiftCommand,
  { type: "addMemory" | "updateMemory" | "forgetMemory" | "recordContext" }
>;

const CONTEXT_LOG_FILE = "context-log.json";
const MAX_CONTEXT_LOG = 200;
const LISTED_CONTEXT_LOG = 50;
const LISTED_MEMORY = 300;
// About 200 KB of entries per snapshot; the rest is counted, not sent.
const MAX_MEMORY_JSON = 200_000;
// Agents may hold at most this many live entries, so they cannot flood the user's memory.
const MAX_AGENT_ENTRIES = 50;
// Only a person decides what the next action is and which build was last good.
const USER_DECIDES = new Set<NightshiftMemoryEntry["kind"]>(["next-action", "last-good-build"]);

const memoryPath = (id: string) => `memory/${id}.json`;
const ContextLog = Schema.Array(NightshiftContextLogEntry);

const refuseSensitive = (
  text: string,
  kind: NightshiftMemoryEntry["kind"] | null,
  evidence: ReadonlyArray<NightshiftEvidence> = [],
) => {
  const reason = sensitiveReason([text, ...evidence.map((e) => e.ref)].join("\n"), {
    allowGitSha: kind === "last-good-build",
  });
  return reason === null
    ? Effect.void
    : fail(
        "invalid-input",
        `This looks like ${reason}. Project memory never keeps secrets or player data: remove it and try again.`,
      );
};

// The longest prefix whose JSON stays within the snapshot's share.
function boundedByJson(entries: ReadonlyArray<NightshiftMemoryEntry>) {
  let size = 0;
  const kept: Array<NightshiftMemoryEntry> = [];
  for (const entry of entries) {
    size += JSON.stringify(entry).length + 1;
    if (size > MAX_MEMORY_JSON) break;
    kept.push(entry);
  }
  return kept;
}

const newestFirst = (a: NightshiftMemoryEntry, b: NightshiftMemoryEntry) =>
  b.provenance.updatedAt.localeCompare(a.provenance.updatedAt) || b.id.localeCompare(a.id);

// What the user decided or wrote is kept before anything an agent added.
const kept = (entry: NightshiftMemoryEntry) =>
  entry.provenance.by === "user" || (USER_DECIDES.has(entry.kind) && entry.status === "active");

/**
 * At most 300 entries and about 200 KB, newest first: the user's entries and accepted next actions
 * and last good builds are taken first, then the newest others. `omitted` counts the rest.
 */
export const readMemory = Effect.fn("NightshiftMemory.readMemory")(function* (
  store: Store,
  root: string,
) {
  const reads = yield* store.readAll(root, "memory", NightshiftMemoryEntry, (e) => e.id);
  const all = reads.flatMap((read) => (read.value ? [read.value] : [])).sort(newestFirst);
  const entries = boundedByJson(
    [...all.filter(kept), ...all.filter((entry) => !kept(entry))].slice(0, LISTED_MEMORY),
  ).sort(newestFirst);
  return { entries, omitted: all.length - entries.length, reads };
});

/** The newest 50 of what was added to threads from the inspector. */
export const readContextLog = Effect.fn("NightshiftMemory.readContextLog")(function* (
  store: Store,
  root: string,
) {
  const read: Read<ReadonlyArray<NightshiftContextLogEntry>> = yield* store.readJson(
    root,
    CONTEXT_LOG_FILE,
    ContextLog,
  );
  return { entries: (read.value ?? []).slice(0, LISTED_CONTEXT_LOG), read };
});

const readEntry = Effect.fn("NightshiftMemory.readEntry")(function* (
  store: Store,
  root: string,
  memoryId: string,
) {
  yield* requireFileId(memoryId);
  const read = yield* store.readJson(
    root,
    memoryPath(memoryId),
    NightshiftMemoryEntry,
    (e) => e.id,
  );
  if (read.problem) return yield* fail("storage", `Memory entry '${memoryId}' could not be read.`);
  if (!read.value) return yield* fail("invalid-input", `There is no memory entry '${memoryId}'.`);
  return read.value;
});

const logLabel = (entry: { readonly reference: string; readonly label: string }) => {
  const ref = parseRef(entry.reference);
  return ref ? contextLabel(ref, entry.label) : entry.label;
};

const editable = (entry: NightshiftMemoryEntry) =>
  entry.status === "forgotten"
    ? fail("invalid-input", "A forgotten entry cannot be changed. Add a new one instead.")
    : Effect.succeed(entry);

export const runMemoryCommand = Effect.fn("NightshiftMemory.run")(function* (
  store: Store,
  root: string,
  command: MemoryCommand,
  context: { readonly now: string; readonly newId: Effect.Effect<string> },
) {
  const { now } = context;
  switch (command.type) {
    case "addMemory": {
      yield* refuseSensitive(command.text, command.kind, command.evidence);
      const id = yield* context.newId;
      return yield* store.writeJson(root, memoryPath(id), {
        id,
        kind: command.kind,
        text: command.text,
        provenance: {
          by: "user",
          evidence: command.evidence ?? [],
          createdAt: now,
          updatedAt: now,
        },
        status: "active",
      } satisfies NightshiftMemoryEntry);
    }
    case "updateMemory": {
      const entry = yield* editable(yield* readEntry(store, root, command.memoryId));
      const text = command.text ?? entry.text;
      const kind = command.kind ?? entry.kind;
      const evidence = command.evidence ?? entry.provenance.evidence;
      yield* refuseSensitive(text, kind, evidence);
      // A user's edit makes the entry theirs, so an agent can no longer rewrite it.
      const { threadId: _thread, ...provenance } = entry.provenance;
      const edited =
        command.text !== undefined || command.kind !== undefined || command.evidence !== undefined;
      return yield* store.writeJson(root, memoryPath(entry.id), {
        ...entry,
        kind,
        text,
        provenance: edited
          ? { ...provenance, by: "user", evidence, updatedAt: now }
          : { ...entry.provenance, updatedAt: now },
        status: command.accept ? "active" : entry.status,
      } satisfies NightshiftMemoryEntry);
    }
    case "forgetMemory": {
      const entry = yield* readEntry(store, root, command.memoryId);
      // The id stays, so references to it resolve as forgotten rather than missing.
      yield* store.writeJson(root, memoryPath(entry.id), {
        ...entry,
        text: "",
        provenance: { ...entry.provenance, evidence: [], updatedAt: now },
        status: "forgotten",
      } satisfies NightshiftMemoryEntry);
      // Nothing of the forgotten text stays in the log of what reached threads.
      const log = yield* store.readJson(root, CONTEXT_LOG_FILE, ContextLog);
      const mine = (reference: string) => {
        const ref = parseRef(reference);
        return ref?.kind === "memory" && ref.id[0] === entry.id;
      };
      if (log.value?.some((item) => mine(item.reference) && item.label !== "")) {
        yield* store.writeJson(
          root,
          CONTEXT_LOG_FILE,
          log.value.map((item) => (mine(item.reference) ? { ...item, label: "" } : item)),
        );
      }
      return;
    }
    case "recordContext": {
      const bad = command.entries.find((entry) => parseRef(entry.reference) === null);
      if (bad) return yield* fail("invalid-input", "That is not a Nightshift reference.");
      const sensitive = command.entries.find((entry) => sensitiveReason(entry.label) !== null);
      if (sensitive) {
        return yield* fail(
          "invalid-input",
          `This label looks like ${sensitiveReason(sensitive.label)}, so it was not recorded.`,
        );
      }
      const read = yield* store.readJson(root, CONTEXT_LOG_FILE, ContextLog);
      if (read.problem) {
        return yield* fail(
          "storage",
          ".nightshift/context-log.json could not be read. Fix it first.",
        );
      }
      return yield* store.writeJson(
        root,
        CONTEXT_LOG_FILE,
        [
          ...command.entries.map((entry) => ({ ...entry, label: logLabel(entry), at: now })),
          ...(read.value ?? []),
        ].slice(0, MAX_CONTEXT_LOG),
      );
    }
  }
});

/**
 * An agent's note. It never changes a user's entry, and a next action or last good build is only
 * proposed: the user accepts or discards it.
 */
export const submitMemory = Effect.fn("NightshiftMemory.submit")(function* (
  store: Store,
  root: string,
  memory: NightshiftAgentMemory,
  context: {
    readonly now: string;
    readonly newId: Effect.Effect<string>;
    readonly threadId: ThreadId;
  },
) {
  yield* refuseSensitive(memory.text, memory.kind, memory.evidence);
  const status = USER_DECIDES.has(memory.kind) ? ("proposed" as const) : ("active" as const);
  const { now, threadId } = context;
  let entry: NightshiftMemoryEntry;
  if (memory.memoryId === undefined) {
    const reads = yield* store.readAll(root, "memory", NightshiftMemoryEntry, (e) => e.id);
    const live = reads.filter(
      (read) => read.value?.provenance.by === "agent" && read.value.status !== "forgotten",
    ).length;
    if (live >= MAX_AGENT_ENTRIES) {
      return yield* fail(
        "invalid-input",
        `Agents may keep at most ${MAX_AGENT_ENTRIES} memory entries in a project, and this one has ${live}. Rewrite one of yours with memoryId, or ask the user to forget some.`,
      );
    }
    const id = yield* context.newId;
    entry = {
      id,
      kind: memory.kind,
      text: memory.text,
      provenance: {
        by: "agent",
        threadId,
        evidence: memory.evidence ?? [],
        createdAt: now,
        updatedAt: now,
      },
      status,
    };
  } else {
    const existing = yield* editable(yield* readEntry(store, root, memory.memoryId));
    if (existing.provenance.by !== "agent") {
      return yield* fail(
        "invalid-input",
        "The user wrote that entry; agents cannot change it. Add a new entry instead.",
      );
    }
    entry = {
      ...existing,
      kind: memory.kind,
      text: memory.text,
      provenance: {
        ...existing.provenance,
        threadId,
        evidence: memory.evidence ?? existing.provenance.evidence,
        updatedAt: now,
      },
      // An accepted entry the agent rewrites goes back to the user when its kind is theirs.
      status,
    };
  }
  yield* store.writeJson(root, memoryPath(entry.id), entry);
  return status === "proposed"
    ? `Stored memory "${entry.id}" as a proposal: the user accepts or discards a ${entry.kind}.`
    : `Stored memory "${entry.id}".`;
});
