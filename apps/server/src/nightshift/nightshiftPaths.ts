import {
  NightshiftMapCheck,
  type NightshiftError,
  type NightshiftProjectConfig,
  type NightshiftScene,
} from "@t3tools/contracts";
import type { PathInput } from "@t3tools/shared/nightshift/checks";
import { PATH_LIMITS, type PathsReply } from "@t3tools/shared/nightshift/fixedScripts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import type * as NightshiftStore from "./NightshiftStore.ts";
import { fail } from "./NightshiftStore.ts";
import type { NightshiftStudio } from "./NightshiftStudio.ts";
import { recordInvalidation } from "./nightshiftChecks.ts";
import { prepareTarget } from "./nightshiftMedia.ts";
import { samePlace } from "./nightshiftRecords.ts";

type Store = Effect.Success<typeof NightshiftStore.make>;

const LOG_FILE = "path-script-log.jsonl";
const DIGEST_FILE = "path-digest.json";
const NOT_RUN = "Roblox pathfinding was not run";
const encodeLine = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const readMapCheck = (store: Store, root: string) =>
  store.readJson(root, DIGEST_FILE, NightshiftMapCheck);

/** Appends one line to a `.nightshift` log; a log that cannot be written never stops the work. */
export const appendLog = Effect.fn("NightshiftPaths.appendLog")(
  function* (store: Store, root: string, file: string, entry: unknown) {
    const target = yield* prepareTarget(store, root, file);
    yield* store.fs.writeFileString(target, `${yield* encodeLine(entry)}\n`, { flag: "a" });
  },
  Effect.ignore({ log: true }),
);

/**
 * One run of the path script on the bound place, logged whatever happens. A changed parts digest
 * records a `walls` invalidation, so earlier pathfinding results go stale.
 */
const runPathScript = Effect.fn("NightshiftPaths.run")(function* (
  store: Store,
  studio: NightshiftStudio["Service"],
  root: string,
  project: NightshiftProjectConfig,
  pairs: ReadonlyArray<readonly [number, number, number, number, number, number]>,
  ids: { readonly now: string; readonly newId: Effect.Effect<string> },
) {
  const binding = project.studioBinding;
  if (!binding) {
    return yield* fail(
      "binding-stale",
      "No Studio session is bound to this project. Bind one first.",
    );
  }
  const result = yield* Effect.exit(
    studio.measurePaths(binding, {
      pairs,
      agentRadius: PATH_LIMITS.agentRadius.default,
      agentHeight: PATH_LIMITS.agentHeight.default,
    }),
  );
  const at = DateTime.formatIso(yield* DateTime.now);
  yield* appendLog(store, root, LOG_FILE, {
    at,
    script: "paths",
    pairs: pairs.length,
    ...(Exit.isSuccess(result)
      ? {
          result: "ok",
          session: result.value.studioId,
          digest: result.value.reply.digest,
          parts: result.value.reply.parts,
          statuses: result.value.reply.paths.map((path) => path.status),
        }
      : {
          result: "failed",
          session: binding.studioId,
          summary: result.cause.toString().slice(0, 300),
        }),
  });
  const { reply } = yield* result;
  yield* noteDigest(store, root, reply, ids);
  return reply;
});

const noteDigest = Effect.fn("NightshiftPaths.noteDigest")(function* (
  store: Store,
  root: string,
  reply: PathsReply,
  ids: { readonly now: string; readonly newId: Effect.Effect<string> },
) {
  const previous = (yield* readMapCheck(store, root)).value;
  if (previous && previous.digest !== reply.digest) {
    yield* recordInvalidation(store, root, {
      id: yield* ids.newId,
      dependency: "walls",
      reason: `The path script saw the place's parts change (${previous.parts} to ${reply.parts} parts that can collide).`,
      at: ids.now,
      by: "path-script",
    });
  }
  yield* store.writeJson(root, DIGEST_FILE, {
    digest: reply.digest,
    parts: reply.parts,
    checkedAt: ids.now,
  } satisfies NightshiftMapCheck);
});

/**
 * Roblox pathfinding times for the legs a Studio capture's timed checks need, or why there are
 * none. `legs` beyond the script's limit are left out; their checks say so.
 */
export const measurePaths = Effect.fn("NightshiftPaths.measure")(function* (
  store: Store,
  studio: NightshiftStudio["Service"],
  root: string,
  project: NightshiftProjectConfig,
  scene: NightshiftScene,
  legs: ReadonlyArray<{
    readonly key: string;
    readonly points: readonly [number, number, number, number, number, number];
  }>,
  options: {
    readonly hostAccess: boolean;
    readonly now: string;
    readonly newId: Effect.Effect<string>;
  },
) {
  const unavailable = (why: string): PathInput => ({ unavailable: `${NOT_RUN}: ${why}` });
  if (!options.hostAccess) {
    return unavailable("this connection may not drive Studio on the host");
  }
  const binding = project.studioBinding;
  if (!binding) return unavailable("no Studio place is bound to this project");
  if (!samePlace(binding, scene.place))
    return unavailable("this scene is not from the bound place");
  const sent = legs.slice(0, PATH_LIMITS.maxPairs);
  return yield* runPathScript(
    store,
    studio,
    root,
    project,
    sent.map((leg) => leg.points),
    options,
  ).pipe(
    Effect.map((reply): PathInput => ({
      speed: scene.speed,
      digest: reply.digest,
      legs: new Map(sent.map((leg, i) => [leg.key, reply.paths[i]!])),
    })),
    Effect.catch((error: NightshiftError) => Effect.succeed(unavailable(error.detail))),
  );
});

/** `Check for map changes`: the path script with no paths, for its parts digest only. */
export const checkMapChanges = Effect.fn("NightshiftPaths.checkMapChanges")(function* (
  store: Store,
  studio: NightshiftStudio["Service"],
  root: string,
  project: NightshiftProjectConfig,
  ids: { readonly now: string; readonly newId: Effect.Effect<string> },
) {
  if (project.allowPathScript !== true) {
    return yield* fail(
      "invalid-input",
      "Let Nightshift run its path-measuring script in the Studio tab first.",
    );
  }
  yield* runPathScript(store, studio, root, project, [], ids);
});
