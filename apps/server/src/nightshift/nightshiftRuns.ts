import { NightshiftCheckRun, type NightshiftProblem } from "@t3tools/contracts";
import { canonicalRuleId, newestFirst } from "@t3tools/shared/nightshift/checks";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type * as NightshiftStore from "./NightshiftStore.ts";
import { FILE_ID, orStorage, type Read } from "./NightshiftStore.ts";

type Store = Effect.Success<typeof NightshiftStore.make>;

const INDEX_NAME = "index.json";
const INDEX = `runs/${INDEX_NAME}`;
const READ_CONCURRENCY = 8;

const run = NightshiftCheckRun.fields;
/** What choosing the latest run per check reads, so a snapshot opens only the runs it sends. */
const RunIndexEntry = Schema.Struct({
  id: run.id,
  ruleId: run.ruleId,
  sceneId: run.sceneId,
  sceneRevision: run.sceneRevision,
  subjectId: run.subjectId,
  variant: run.variant,
  state: run.state,
  recordedBy: run.recordedBy,
  value: run.value,
  units: run.units,
  method: run.method,
  estimateKind: run.estimateKind,
  sample: run.sample,
  finishedAt: run.finishedAt,
  environment: run.environment,
  environmentDetail: run.environmentDetail,
});
export type RunIndexEntry = typeof RunIndexEntry.Type;

/** The last rule-computed batch of a scene: measuring again with nothing changed writes nothing. */
const RuleBatch = Schema.Struct({
  sceneRevision: run.sceneRevision,
  rulesDigest: Schema.String,
  at: run.finishedAt,
  runIds: Schema.Array(run.id),
});
type RuleBatch = typeof RuleBatch.Type;

/** `.nightshift/runs/index.json`: rebuilt from the run files whenever it is missing or off. */
const RunIndex = Schema.Struct({
  entries: Schema.Array(RunIndexEntry),
  // Run files that did not decode when the index was built; read again on every snapshot.
  unreadable: Schema.Array(Schema.String),
  batches: Schema.Record(Schema.String, RuleBatch),
});
type RunIndex = typeof RunIndex.Type;

const entryOf = (value: NightshiftCheckRun): RunIndexEntry => ({
  id: value.id,
  ruleId: canonicalRuleId(value.ruleId),
  sceneId: value.sceneId,
  sceneRevision: value.sceneRevision,
  ...(value.subjectId === undefined ? {} : { subjectId: value.subjectId }),
  ...(value.variant === undefined ? {} : { variant: value.variant }),
  state: value.state,
  ...(value.recordedBy === undefined ? {} : { recordedBy: value.recordedBy }),
  ...(value.value === undefined ? {} : { value: value.value }),
  ...(value.units === undefined ? {} : { units: value.units }),
  method: value.method,
  ...(value.estimateKind === undefined ? {} : { estimateKind: value.estimateKind }),
  sample: value.sample,
  finishedAt: value.finishedAt,
  environment: value.environment,
  ...(value.environmentDetail === undefined ? {} : { environmentDetail: value.environmentDetail }),
});

const readRunFile = (store: Store, root: string, id: string) =>
  store
    .readJson(root, `runs/${id}.json`, NightshiftCheckRun, (value) => value.id)
    .pipe(
      Effect.map((read): Read<NightshiftCheckRun> =>
        read.value
          ? { value: { ...read.value, ruleId: canonicalRuleId(read.value.ruleId) } }
          : read,
      ),
    );

/** The ids of the run files on disk; the index itself is not a run. */
const runFileIds = Effect.fn("NightshiftRuns.runFileIds")(
  function* (store: Store, root: string) {
    const directory = yield* store.resolve(root, "runs");
    if (!(yield* store.fs.exists(directory))) return [];
    return (yield* store.fs.readDirectory(directory))
      .filter((name) => name !== INDEX_NAME && name.endsWith(".json"))
      .map((name) => name.slice(0, -5))
      .filter((id) => FILE_ID.test(id));
  },
  (effect) => orStorage("Could not list .nightshift/runs/.")(effect),
);

const writeIndex = (store: Store, root: string, index: RunIndex) =>
  store.writeJson(root, INDEX, {
    ...index,
    entries: [...index.entries].sort(newestFirst),
  } satisfies RunIndex);

const build = Effect.fn("NightshiftRuns.build")(function* (
  store: Store,
  root: string,
  ids: ReadonlyArray<string>,
  batches: RunIndex["batches"],
) {
  const reads = yield* Effect.forEach(ids, (id) => readRunFile(store, root, id), {
    concurrency: READ_CONCURRENCY,
  });
  const index: RunIndex = {
    entries: reads.flatMap((read) => (read.value ? [entryOf(read.value)] : [])),
    unreadable: ids.filter((_, i) => !reads[i]!.value),
    batches,
  };
  // A workspace that cannot be written still gets its snapshot; the index is only a cache.
  yield* writeIndex(store, root, index).pipe(Effect.ignore({ log: true }));
  return { index, problems: reads.flatMap((read) => (read.problem ? [read.problem] : [])) };
});

/**
 * Every run as an index entry, newest first, plus the problems of run files that do not decode.
 * The index is rebuilt when it is missing, unreadable, or names other files than the folder holds.
 */
export const readRunIndex = Effect.fn("NightshiftRuns.readRunIndex")(function* (
  store: Store,
  root: string,
) {
  const ids = yield* runFileIds(store, root);
  const read = yield* store.readJson(root, INDEX, RunIndex);
  const stored = read.value;
  let result: { readonly index: RunIndex; readonly problems: ReadonlyArray<NightshiftProblem> };
  if (stored) {
    const known = new Set([...stored.entries.map((entry) => entry.id), ...stored.unreadable]);
    const retried = yield* Effect.forEach(stored.unreadable, (id) => readRunFile(store, root, id), {
      concurrency: READ_CONCURRENCY,
    });
    const current =
      known.size === ids.length &&
      ids.every((id) => known.has(id)) &&
      retried.every((retry) => !retry.value);
    result = current
      ? {
          index: stored,
          problems: retried.flatMap((retry) => (retry.problem ? [retry.problem] : [])),
        }
      : yield* build(store, root, ids, stored.batches);
  } else {
    result = yield* build(store, root, ids, {});
  }
  return {
    entries: [...result.index.entries].sort(newestFirst),
    batches: result.index.batches,
    problems: result.problems,
  };
});

/** The runs with these ids, read from their files, in the order given. */
export const readRuns = (store: Store, root: string, ids: Iterable<string>) =>
  Effect.forEach(new Set(ids), (id) => readRunFile(store, root, id), {
    concurrency: READ_CONCURRENCY,
  });

/** Every run file, for an export. */
export const readAllRuns = Effect.fn("NightshiftRuns.readAllRuns")(function* (
  store: Store,
  root: string,
) {
  return yield* readRuns(store, root, yield* runFileIds(store, root));
});

/**
 * Writes new, immutable run files, then records them in the index. `batch` marks them as a scene's
 * latest rule-computed batch.
 */
export const writeRuns = Effect.fn("NightshiftRuns.writeRuns")(function* (
  store: Store,
  root: string,
  runs: ReadonlyArray<NightshiftCheckRun>,
  batch?: { readonly sceneId: string } & Omit<RuleBatch, "runIds">,
) {
  yield* Effect.forEach(runs, (value) => store.writeJson(root, `runs/${value.id}.json`, value), {
    discard: true,
    concurrency: READ_CONCURRENCY,
  });
  const read = yield* store.readJson(root, INDEX, RunIndex);
  const index = read.value
    ? read.value
    : (yield* build(store, root, yield* runFileIds(store, root), {})).index;
  const added = new Set(runs.map((value) => value.id));
  yield* writeIndex(store, root, {
    ...index,
    entries: [...index.entries.filter((entry) => !added.has(entry.id)), ...runs.map(entryOf)],
    unreadable: index.unreadable.filter((id) => !added.has(id)),
    batches:
      batch === undefined
        ? index.batches
        : {
            ...index.batches,
            [batch.sceneId]: {
              sceneRevision: batch.sceneRevision,
              rulesDigest: batch.rulesDigest,
              at: batch.at,
              runIds: [...added],
            },
          },
  }).pipe(Effect.ignore({ log: true }));
});

/** The scene's last rule-computed batch, when its runs are all still on record. */
export const lastRuleBatch = (
  index: { readonly entries: ReadonlyArray<RunIndexEntry>; readonly batches: RunIndex["batches"] },
  sceneId: string,
) => {
  const batch = index.batches[sceneId];
  if (!batch) return undefined;
  const ids = new Set(index.entries.map((entry) => entry.id));
  return batch.runIds.every((id) => ids.has(id)) ? batch : undefined;
};
