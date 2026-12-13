import {
  NightshiftError,
  type NightshiftScene,
  type NightshiftStudioBinding,
  type NightshiftStudioSession,
} from "@t3tools/contracts";
import { isBoundPlace } from "@t3tools/shared/nightshift/models";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { fail } from "./NightshiftStore.ts";
import {
  StudioInspectResult,
  StudioTreeRow,
  dataModelFromState,
  descendantsOf,
  matchRule,
  sceneFromStudio,
  type MappingRule,
  type NightshiftRoleMapping,
  type StudioCaptureResult,
} from "./studioScene.ts";

/** Every Studio limit in one place. */
export const STUDIO_LIMITS = {
  requestTimeout: "10 seconds",
  // Studio gives up on a screenshot after 15 s with its own error, which this lets arrive.
  pictureTimeout: "25 seconds",
  // Tree reads are fast; the time goes to one inspect per matched instance.
  captureTimeout: "180 seconds",
  viewsTimeout: "60 seconds",
  maxInspected: 300,
  treeMaxDepth: 10,
  treeHeadLimit: 5000,
  // A large place is read again by subtree, up to this many rows and this long.
  treeMaxRows: 30_000,
  treeBudgetMs: 60_000,
  maxStudios: 100,
  // Roblox's default WalkSpeed, used for straight-line bounds.
  walkSpeed: 16,
} as const;

const BINDING_STALE = "The bound Studio session ended. Rebind to continue.";
const BINDING_MISMATCH = "The Studio session now has a different place open.";

/**
 * Checks a binding against the open sessions; never falls back to another session. A session
 * Studio lists without a place name is never the bound one.
 */
export const checkBinding = (
  binding: NightshiftStudioBinding,
  studios: ReadonlyArray<NightshiftStudioSession>,
) => {
  const session = studios.find((studio) => !studio.unnamed && studio.id === binding.studioId);
  if (!session) return { status: "stale" as const };
  return isBoundPlace({ ...session, studioId: session.id }, binding)
    ? { status: "ok" as const, session }
    : { status: "mismatch" as const };
};

/** Fails with the binding error a read must stop on, or returns the still-bound session. */
export const requireBound = (
  binding: NightshiftStudioBinding,
  studios: ReadonlyArray<NightshiftStudioSession>,
) => {
  const checked = checkBinding(binding, studios);
  if (checked.status === "stale") return fail("binding-stale", BINDING_STALE);
  if (checked.status === "mismatch") return fail("binding-mismatch", BINDING_MISMATCH);
  return Effect.succeed(checked.session);
};

const sceneIdFor = (session: NightshiftStudioSession) =>
  `studio-${(session.placeId ?? session.name).replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 100) || "place"}`;

/** What a capture needs from the live connection. */
export interface StudioReader {
  readonly callText: (
    tool: string,
    args: Record<string, unknown>,
  ) => Effect.Effect<string, NightshiftError>;
  readonly callJson: <A>(
    tool: string,
    args: Record<string, unknown>,
    schema: Schema.Decoder<A>,
  ) => Effect.Effect<A, NightshiftError>;
  /** As `callJson`, with the note Studio put before the JSON, if any. */
  readonly callJsonNoted: <A>(
    tool: string,
    args: Record<string, unknown>,
    schema: Schema.Decoder<A>,
  ) => Effect.Effect<{ readonly value: A; readonly note: string | undefined }, NightshiftError>;
  /** Re-lists the open sessions and checks the binding against them. */
  readonly checkBound: Effect.Effect<NightshiftStudioSession, NightshiftError>;
  readonly isConnected: () => boolean;
  /** Runs when the capture overruns its time; the connection is dropped. */
  readonly onTimeout: (reason: string) => Effect.Effect<void>;
}

/** One `search_game_tree` call: the rows under `path` and the note Studio put before them. */
type TreeRead = (
  path: string,
  maxDepth: number,
  headLimit: number,
) => Effect.Effect<
  { readonly rows: ReadonlyArray<StudioTreeRow>; readonly note: string | undefined },
  NightshiftError
>;

const TRUNCATED = /\b(limited|truncated)\b/i;
const count = (n: number) => n.toLocaleString("en-US");
const listed = (paths: ReadonlyArray<string>, max = 5) =>
  paths
    .slice(0, max)
    .map((path) => `"${path.slice(0, 200)}"`)
    .join(", ") + (paths.length > max ? `, and ${count(paths.length - max)} more` : "");

const parentOf = (row: StudioTreeRow) =>
  row.fullPath.endsWith(`.${row.name}`) ? row.fullPath.slice(0, -(row.name.length + 1)) : undefined;

const explored = ({ unexploredChildCount: _, ...row }: StudioTreeRow): StudioTreeRow => row;

/**
 * Lists the instances under `rootPath`: one deep read when Studio lists them all, otherwise again
 * by subtree, breadth first, within a row cap and a time budget. `coverage` says what was and
 * was not read.
 */
export const listInstances = Effect.fn("NightshiftStudio.listInstances")(function* (
  read: TreeRead,
  rootPath: string,
  limits: { readonly maxRows: number; readonly budgetMs: number } = {
    maxRows: STUDIO_LIMITS.treeMaxRows,
    budgetMs: STUDIO_LIMITS.treeBudgetMs,
  },
) {
  const { treeMaxDepth: depth, treeHeadLimit: headLimit } = STUDIO_LIMITS;
  const truncated = (reply: Effect.Success<ReturnType<TreeRead>>, limit: number) =>
    (reply.note !== undefined && TRUNCATED.test(reply.note)) || reply.rows.length >= limit;
  const first = yield* read(rootPath, depth, headLimit);
  if (!truncated(first, headLimit)) return { rows: first.rows, coverage: [] as string[] };

  const started = yield* Clock.currentTimeMillis;
  const rows: StudioTreeRow[] = [];
  const queue: StudioTreeRow[] = [];
  const queued = new Set<string>();
  const crowded: string[] = [];
  let reads = 1;
  const limitFor = () => Math.max(1, Math.min(headLimit, limits.maxRows - rows.length));

  // One level below `path`: leaf children are kept, children with children of their own queued.
  const expand = Effect.fnUntraced(function* (path: string, known: StudioTreeRow | undefined) {
    const limit = limitFor();
    const shallow = yield* read(path, 1, limit);
    reads++;
    const parents = new Set(shallow.rows.map(parentOf));
    let own = known;
    for (const row of shallow.rows) {
      if (row.fullPath === path) own ??= row;
      else if (parentOf(row) !== path) continue;
      else if ((row.unexploredChildCount ?? 0) > 0 || parents.has(row.fullPath)) {
        if (!queued.has(row.fullPath)) queue.push(row);
        queued.add(row.fullPath);
      } else rows.push(row);
    }
    if (own) rows.push(explored(own));
    if (truncated(shallow, limit)) crowded.push(path);
  });

  yield* expand(rootPath, undefined);
  if (queue.length === 0 && rows.length <= 1 && crowded.length === 0) {
    // Studio's shallow read gave nothing to go further with: keep what the first read listed.
    return {
      rows: first.rows,
      coverage: [
        `Studio listed only the first ${count(first.rows.length)} instances under ${rootPath}; objects beyond that were not seen`,
      ],
    };
  }
  let stopped: string | undefined;
  while (queue.length > 0) {
    if (rows.length >= limits.maxRows) {
      stopped = `the ${count(limits.maxRows)} instance limit`;
      break;
    }
    if ((yield* Clock.currentTimeMillis) - started > limits.budgetMs) {
      stopped = `the ${Math.round(limits.budgetMs / 1000)} s reading limit`;
      break;
    }
    const next = queue.shift()!;
    const limit = limitFor();
    const subtree = yield* read(next.fullPath, depth, limit);
    reads++;
    if (truncated(subtree, limit)) yield* expand(next.fullPath, next);
    else rows.push(...subtree.rows);
  }
  // A subtree never read still has its own row; its children count as unexplored.
  rows.push(...queue);
  return {
    rows,
    coverage: [
      `Studio lists at most ${count(headLimit)} instances per read, so ${rootPath} was read again by subtree in ${count(reads)} reads`,
      ...(crowded.length > 0
        ? [
            `More children than one read lists, so only the first were seen, under ${listed(crowded)}`,
          ]
        : []),
      ...(stopped
        ? [
            `Reading stopped at ${stopped}: ${count(queue.length)} subtrees were not read, under ${listed(queue.map((row) => row.fullPath))}`,
          ]
        : []),
    ],
  };
});

/** Each row's descendant count: the rows listed below it plus what Studio left unexplored. */
const descendantCounts = (rows: ReadonlyArray<StudioTreeRow>) => {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const weight = 1 + (row.unexploredChildCount ?? 0);
    let path = row.fullPath;
    for (let dot = path.lastIndexOf("."); dot > 0; dot = path.lastIndexOf(".")) {
      path = path.slice(0, dot);
      counts.set(path, (counts.get(path) ?? 0) + weight);
    }
  }
  return (row: StudioTreeRow) => (counts.get(row.fullPath) ?? 0) + (row.unexploredChildCount ?? 0);
};

/** Reads a scene from the bound session; nothing is written here, and nothing on failure. */
export const captureStudioScene = Effect.fn("NightshiftStudio.captureScene")(function* (
  reader: StudioReader,
  options: {
    readonly rootPath: string;
    readonly maxObjects: number;
    readonly mapping: NightshiftRoleMapping;
  },
) {
  let step = "listing the open Studio sessions";
  let read = 0;
  let total = 0;
  const body = Effect.gen(function* () {
    const bound = yield* reader.checkBound;
    const studio_id = bound.id;
    step = "reading the Studio state";
    const state = dataModelFromState(yield* reader.callText("get_studio_state", { studio_id }));
    if ("error" in state) return yield* fail("studio-failed", state.error);
    const { dataModel } = state;
    step = "listing instances";
    const tree = yield* listInstances(
      (path, max_depth, head_limit) =>
        reader
          .callJsonNoted(
            "search_game_tree",
            { studio_id, datamodel_type: dataModel, path, max_depth, head_limit },
            Schema.Array(StudioTreeRow),
          )
          .pipe(Effect.map(({ value, note }) => ({ rows: value, note }))),
      options.rootPath,
    );
    const rows = tree.rows;
    const descendants = descendantCounts(rows);
    const atPath = new Map<string, number>();
    for (const row of rows) atPath.set(row.fullPath, (atPath.get(row.fullPath) ?? 0) + 1);
    // Instances sharing a path are inspected once: Studio answers with all of them.
    const matched: { readonly row: StudioTreeRow; readonly rule: MappingRule }[] = [];
    const containers: string[] = [];
    for (const row of rows) {
      const rule = matchRule({ ...row, descendants: descendants(row) }, options.mapping);
      if (!rule) {
        if (matchRule(row, options.mapping)) containers.push(row.fullPath);
      } else if (!matched.some((entry) => entry.row.fullPath === row.fullPath)) {
        matched.push({ row, rule });
      }
    }
    const chosen = matched.slice(0, Math.min(options.maxObjects, STUDIO_LIMITS.maxInspected));
    total = chosen.length;
    step = "inspecting instances";
    const results: StudioCaptureResult[] = [];
    const notInspected: string[] = [];
    for (const { row, rule } of chosen) {
      const inspected = yield* reader
        .callJson("inspect_instance", { studio_id, path: row.fullPath }, StudioInspectResult)
        .pipe(
          // One instance that cannot be read is a gap; a lost connection still stops the capture.
          Effect.catchIf(
            (error) => error.reason === "studio-failed" && reader.isConnected(),
            (error) =>
              Effect.sync(
                () => void notInspected.push(`${row.fullPath}: not inspected (${error.detail})`),
              ),
          ),
        );
      read++;
      if (!inspected) continue;
      const ambiguous = "matches" in inspected;
      const shared = atPath.get(row.fullPath) ?? 1;
      if (!ambiguous && shared > 1) {
        notInspected.push(
          `${row.fullPath}: the tree lists ${shared} instances at this path but Studio inspected one; the others were not read`,
        );
      }
      const instances = (ambiguous ? inspected.matches : [inspected]).filter((instance) => {
        const size = descendantsOf(instance);
        const container =
          rule.maxDescendants !== undefined && size !== undefined && size > rule.maxDescendants;
        if (container) containers.push(instance.path || row.fullPath);
        return !container;
      });
      if (instances.length > 0) results.push({ row, role: rule.role, instances, ambiguous });
    }
    // The place may have changed while it was read; such a capture is not kept.
    step = "checking the binding again";
    yield* reader.checkBound;
    const sharedPaths = [...atPath].filter(([, n]) => n > 1).map(([path]) => path);
    return sceneFromStudio({
      sceneId: sceneIdFor(bound),
      venue: bound.name,
      capturedAt: DateTime.formatIso(yield* DateTime.now),
      place: {
        studioId: bound.id.slice(0, 128),
        ...(bound.placeId === undefined ? {} : { placeId: bound.placeId.slice(0, 128) }),
        placeName: bound.name,
        ...(bound.file === undefined ? {} : { file: bound.file }),
        instancesSeen: rows.length,
      },
      dataModel,
      speed: STUDIO_LIMITS.walkSpeed,
      mapping: options.mapping,
      results,
      skippedByCap: matched.length - chosen.length,
      unexplored: rows.reduce((sum, row) => sum + (row.unexploredChildCount ?? 0), 0),
      notInspected,
      coverage: [
        ...tree.coverage,
        ...(sharedPaths.length > 0
          ? [
              `${count(sharedPaths.length)} paths are shared by more than one instance (${listed(sharedPaths, 3)}); each instance is kept apart by Studio's unique id, or by #2, #3 in the order Studio lists them`,
            ]
          : []),
        ...(containers.length > 0
          ? [
              `${count(containers.length)} instances matched a rule but hold more than its maxDescendants, so they were taken for containers and skipped (${listed(containers, 3)})`,
            ]
          : []),
      ],
    }) satisfies NightshiftScene;
  });
  return yield* body.pipe(
    Effect.timeoutOrElse({
      duration: STUDIO_LIMITS.captureTimeout,
      orElse: () =>
        reader
          .onTimeout("The capture took longer than 3 minutes.")
          .pipe(Effect.andThen(fail("studio-failed", "The capture took longer than 3 minutes."))),
    }),
    Effect.mapError((error) =>
      error.reason === "binding-stale" || error.reason === "binding-mismatch"
        ? error
        : new NightshiftError({
            reason: error.reason,
            detail:
              `Capture stopped while ${step}, after reading ${read} of ${total} instances. Nothing was written. ${error.detail}`.slice(
                0,
                500,
              ),
          }),
    ),
  );
});
