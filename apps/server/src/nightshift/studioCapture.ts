import {
  NightshiftError,
  type NightshiftScene,
  type NightshiftStudioBinding,
  type NightshiftStudioSession,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { fail } from "./NightshiftStore.ts";
import {
  StudioInspectResult,
  StudioTreeRow,
  dataModelFromState,
  matchRole,
  sceneFromStudio,
  type NightshiftRoleMapping,
  type StudioCaptureResult,
} from "./studioScene.ts";

/** Every Studio limit in one place. */
export const STUDIO_LIMITS = {
  requestTimeout: "10 seconds",
  captureTimeout: "60 seconds",
  maxInspected: 300,
  treeMaxDepth: 10,
  treeHeadLimit: 5000,
  maxStudios: 100,
  // Roblox's default WalkSpeed, used for straight-line bounds.
  walkSpeed: 16,
} as const;

const BINDING_STALE = "The bound Studio session ended. Rebind to continue.";
const BINDING_MISMATCH = "The Studio session now has a different place open.";

/** Checks a binding against the open sessions; never falls back to another session. */
export const checkBinding = (
  binding: NightshiftStudioBinding,
  studios: ReadonlyArray<NightshiftStudioSession>,
) => {
  const session = studios.find((studio) => studio.id === binding.studioId);
  if (!session) return { status: "stale" as const };
  const same =
    session.name === binding.name &&
    session.file === binding.file &&
    session.placeId === binding.placeId;
  return same ? { status: "ok" as const, session } : { status: "mismatch" as const };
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
  /** Re-lists the open sessions and checks the binding against them. */
  readonly checkBound: Effect.Effect<NightshiftStudioSession, NightshiftError>;
  readonly isConnected: () => boolean;
  /** Runs when the capture overruns its time; the connection is dropped. */
  readonly onTimeout: (reason: string) => Effect.Effect<void>;
}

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
    const rows = yield* reader.callJson(
      "search_game_tree",
      {
        studio_id,
        datamodel_type: dataModel,
        path: options.rootPath,
        max_depth: STUDIO_LIMITS.treeMaxDepth,
        head_limit: STUDIO_LIMITS.treeHeadLimit,
      },
      Schema.Array(StudioTreeRow),
    );
    const matched = rows.flatMap((row) => {
      const role = matchRole(row, options.mapping);
      return role ? [{ row, role }] : [];
    });
    const chosen = matched.slice(0, Math.min(options.maxObjects, STUDIO_LIMITS.maxInspected));
    total = chosen.length;
    step = "inspecting instances";
    const results: StudioCaptureResult[] = [];
    const notInspected: string[] = [];
    for (const { row, role } of chosen) {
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
      const instances = "matches" in inspected ? inspected.matches : [inspected];
      results.push({ row, role, instances, ambiguous: "matches" in inspected });
    }
    // The place may have changed while it was read; such a capture is not kept.
    step = "checking the binding again";
    yield* reader.checkBound;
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
    }) satisfies NightshiftScene;
  });
  return yield* body.pipe(
    Effect.timeoutOrElse({
      duration: STUDIO_LIMITS.captureTimeout,
      orElse: () =>
        reader
          .onTimeout("The capture took longer than 60 seconds.")
          .pipe(Effect.andThen(fail("studio-failed", "The capture took longer than 60 seconds."))),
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
