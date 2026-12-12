import {
  NightshiftError,
  type NightshiftScene,
  type NightshiftStudioBinding,
  type NightshiftStudioSession,
  type NightshiftStudioState,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { ChildProcessSpawner } from "effect/process";

import * as ServerConfig from "../config.ts";
import { fail, orStorage } from "./NightshiftStore.ts";
import { STUDIO_READ_TOOLS, capabilityRows } from "./studioCapabilities.ts";
import * as StudioMcpClient from "./StudioMcpClient.ts";
import {
  StudioInspectResult,
  StudioTreeRow,
  matchRole,
  sceneFromStudio,
  type NightshiftRoleMapping,
  type StudioCaptureResult,
} from "./studioScene.ts";

/** Every Studio limit in one place. */
const STUDIO_LIMITS = {
  requestTimeout: "10 seconds",
  captureTimeout: "60 seconds",
  maxInspected: 300,
  treeMaxDepth: 10,
  treeHeadLimit: 5000,
  maxStudios: 100,
  // Roblox's default WalkSpeed, used for straight-line bounds.
  walkSpeed: 16,
} as const;

const StudioCommand = Schema.Struct({
  command: Schema.String.check(Schema.isNonEmpty()),
  args: Schema.Array(Schema.String),
});
type StudioCommand = typeof StudioCommand.Type;
const decodeStoredCommand = Schema.decodeEffect(Schema.fromJsonString(StudioCommand));
const encodeStoredCommand = Schema.encodeEffect(Schema.fromJsonString(StudioCommand));

// Every key and string inside a reply whose exact shape is not documented.
const stringsIn = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : typeof value === "object" && value !== null
      ? Object.entries(value).flatMap(([key, item]) => [key, ...stringsIn(item)])
      : [];

const Loose = Schema.optionalKey(Schema.NullOr(Schema.Union([Schema.String, Schema.Finite])));
const StudiosReply = Schema.Struct({
  studios: Schema.Array(
    Schema.Struct({
      id: Schema.Union([Schema.String, Schema.Finite]),
      name: Schema.String,
      file: Loose,
      placeId: Loose,
      universeId: Loose,
      mode: Schema.String,
      state: Loose,
      persistedToCloud: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});

const text = (value: string | number | null | undefined, max: number) =>
  value === null || value === undefined || value === "" ? undefined : String(value).slice(0, max);

const toSession = (studio: (typeof StudiosReply.Type)["studios"][number]) => {
  const session: { -readonly [K in keyof NightshiftStudioSession]: NightshiftStudioSession[K] } = {
    id: String(studio.id).slice(0, 256),
    name: studio.name.slice(0, 256),
    mode: studio.mode.slice(0, 256),
  };
  const file = text(studio.file, 1024);
  const placeId = text(studio.placeId, 256);
  const universeId = text(studio.universeId, 256);
  const state = text(studio.state, 256);
  if (file !== undefined) session.file = file;
  if (placeId !== undefined) session.placeId = placeId;
  if (universeId !== undefined) session.universeId = universeId;
  if (state !== undefined) session.state = state;
  if (studio.persistedToCloud !== undefined) session.persistedToCloud = studio.persistedToCloud;
  return session;
};

/** Checks a binding against the open sessions; never falls back to another session. */
const checkBinding = (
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

const BINDING_STALE = "The bound Studio session ended. Rebind to continue.";
const BINDING_MISMATCH = "The Studio session now has a different place open.";

const sceneIdFor = (session: NightshiftStudioSession) =>
  `studio-${(session.placeId ?? session.name).replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 100) || "place"}`;

interface Live {
  readonly generation: number;
  readonly connection: StudioMcpClient.StudioMcpConnection;
  readonly scope: Scope.Closeable;
}

export class NightshiftStudio extends Context.Service<
  NightshiftStudio,
  {
    /** The connection as a project sees it, with that project's binding checked against it. */
    readonly describe: (
      binding: NightshiftStudioBinding | undefined,
    ) => Effect.Effect<NightshiftStudioState>;
    /** Signals every change of the connection, its sessions or what has been verified. */
    readonly subscribeChanges: Effect.Effect<PubSub.Subscription<void>, never, Scope.Scope>;
    readonly connect: (command: StudioCommand | undefined) => Effect.Effect<void, NightshiftError>;
    readonly disconnect: Effect.Effect<void>;
    readonly refresh: Effect.Effect<void, NightshiftError>;
    readonly session: (studioId: string) => Effect.Effect<NightshiftStudioSession, NightshiftError>;
    readonly capture: (
      binding: NightshiftStudioBinding,
      options: {
        readonly rootPath: string;
        readonly maxObjects: number;
        readonly mapping: NightshiftRoleMapping;
      },
    ) => Effect.Effect<NightshiftScene, NightshiftError>;
  }
>()("t3/nightshift/NightshiftStudio") {}

/** `launcherPath` overrides the detected official launcher; tests pass a temp path. */
export const make = Effect.fn("NightshiftStudio.make")(function* (
  options: { readonly launcherPath?: string | null } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const config = yield* ServerConfig.ServerConfig;
  const layerScope = yield* Effect.scope;
  const changes = yield* PubSub.sliding<void>(1);
  const lock = yield* Semaphore.make(1);
  const configPath = path.join(config.stateDir, "nightshift", "studio.json");
  const localAppData = (yield* HostProcess.Environment).LOCALAPPDATA;
  const launcherPath =
    options.launcherPath !== undefined
      ? options.launcherPath
      : (yield* HostProcess.Platform) === "win32" && localAppData
        ? path.join(localAppData, "Roblox", "mcp.bat")
        : null;

  let live: Live | undefined;
  let generation = 0;
  let lastError: string | undefined;
  let studios: ReadonlyArray<NightshiftStudioSession> = [];
  let succeeded = new Set<string>();
  let verifiedAt: string | undefined;
  const changed = PubSub.publish(changes, undefined);

  // Only a file-existence check: nothing is spawned until the user connects.
  const detected = launcherPath
    ? fs.exists(launcherPath).pipe(
        Effect.orElseSucceed(() => false),
        Effect.map((exists): StudioCommand | null =>
          exists ? { command: "cmd.exe", args: ["/c", launcherPath] } : null,
        ),
      )
    : Effect.succeed(null);
  const stored = fs.readFileString(configPath).pipe(
    Effect.flatMap((raw) => decodeStoredCommand(raw)),
    Effect.option,
    Effect.map((option) => (option._tag === "Some" ? option.value : null)),
  );

  const drop = Effect.fnUntraced(function* (reason: string | undefined) {
    const current = live;
    live = undefined;
    studios = [];
    lastError = reason;
    if (current) yield* Scope.close(current.scope, Exit.void);
    yield* changed;
  });

  const requireLive = Effect.suspend(() =>
    live
      ? Effect.succeed(live)
      : fail("studio-not-connected", "Studio is not connected. Connect it in the Studio tab."),
  );

  // Calls an allowlisted tool and decodes its JSON text; a lost connection is dropped with its reason.
  const call = Effect.fn("NightshiftStudio.call")(function* <A>(
    tool: string,
    args: Record<string, unknown>,
    schema: Schema.Decoder<A>,
  ) {
    const current = yield* requireLive;
    const reply = yield* current.connection.callTool(tool, args).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          if (error.kind === "timeout" || error.kind === "exit") {
            if (live?.generation === current.generation) yield* drop(error.detail);
          }
          return yield* fail(
            error.kind === "refused" ? "tool-not-allowed" : "studio-failed",
            error.detail,
          );
        }),
      ),
    );
    // Studio replies are untrusted data: anything that does not decode fails this call.
    const value = yield* Schema.decodeEffect(Schema.fromJsonString(schema))(reply).pipe(
      Effect.catch((cause) =>
        Effect.logDebug("Nightshift could not decode a Studio reply", cause).pipe(
          Effect.andThen(
            fail(
              "studio-failed",
              `Studio's reply to ${tool} was not in the shape Nightshift reads.`,
            ),
          ),
        ),
      ),
    );
    if (!succeeded.has(tool)) {
      succeeded = new Set([...succeeded, tool]);
      verifiedAt ??= DateTime.formatIso(yield* DateTime.now);
      yield* changed;
    }
    return value;
  });

  const listStudios = Effect.gen(function* () {
    const reply = yield* call("list_roblox_studios", {}, StudiosReply);
    studios = reply.studios.slice(0, STUDIO_LIMITS.maxStudios).map(toSession);
    yield* changed;
    return studios;
  });

  const describe: NightshiftStudio["Service"]["describe"] = Effect.fn("NightshiftStudio.describe")(
    function* (binding) {
      const launcher = yield* detected;
      const configured = live !== undefined || launcher !== null || (yield* stored) !== null;
      const state: { -readonly [K in keyof NightshiftStudioState]: NightshiftStudioState[K] } = {
        status: live ? "connected" : configured ? "disconnected" : "not-configured",
        studios: live ? studios : [],
        bindingStatus: !binding
          ? "none"
          : !live
            ? "unknown"
            : checkBinding(binding, studios).status,
        capabilities: capabilityRows(live ? live.connection.tools : null, succeeded),
        liveVerified: verifiedAt !== undefined,
      };
      if (launcher) state.detectedCommand = `${launcher.command} ${launcher.args.join(" ")}`;
      if (lastError !== undefined) state.lastError = lastError.slice(0, 4000);
      if (binding) state.binding = binding;
      if (verifiedAt !== undefined) state.liveVerifiedAt = verifiedAt;
      return state;
    },
  );

  const connect: NightshiftStudio["Service"]["connect"] = Effect.fn("NightshiftStudio.connect")(
    function* (typed) {
      if (typed) {
        yield* Effect.gen(function* () {
          yield* fs.makeDirectory(path.dirname(configPath), { recursive: true });
          const contents = yield* encodeStoredCommand(typed);
          yield* writeFileStringAtomically({ filePath: configPath, contents: `${contents}\n` });
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          orStorage("Could not save the Studio command."),
        );
      }
      const command = typed ?? (yield* stored) ?? (yield* detected);
      if (!command) {
        return yield* fail(
          "studio-not-connected",
          "No Studio MCP launcher was found. Enter the command that starts it.",
        );
      }
      yield* drop(undefined);
      const scope = yield* Scope.fork(layerScope);
      const connection = yield* StudioMcpClient.connect({
        ...command,
        allowlist: STUDIO_READ_TOOLS,
        requestTimeout: STUDIO_LIMITS.requestTimeout,
      }).pipe(
        Scope.provide(scope),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.tapError((error) =>
          Scope.close(scope, Exit.void).pipe(Effect.andThen(drop(error.detail))),
        ),
        Effect.mapError(
          (error) =>
            new NightshiftError({ reason: "studio-failed", detail: error.detail.slice(0, 500) }),
        ),
      );
      const current = { generation: ++generation, connection, scope };
      live = current;
      lastError = undefined;
      yield* connection.closed.pipe(
        Effect.flatMap((error) =>
          live?.generation === current.generation ? drop(error.detail) : Effect.void,
        ),
        Effect.forkIn(layerScope),
      );
      yield* changed;
      yield* listStudios;
    },
    (effect) => lock.withPermits(1)(effect),
  );

  const session: NightshiftStudio["Service"]["session"] = Effect.fn("NightshiftStudio.session")(
    function* (studioId) {
      const found = (yield* listStudios).find((studio) => studio.id === studioId);
      if (!found) {
        return yield* fail(
          "binding-stale",
          "That Studio session is no longer open. Refresh and pick again.",
        );
      }
      return found;
    },
    (effect) => lock.withPermits(1)(effect),
  );

  const capture: NightshiftStudio["Service"]["capture"] = Effect.fn("NightshiftStudio.capture")(
    function* (binding, options) {
      let step = "listing the open Studio sessions";
      let read = 0;
      let total = 0;
      const body = Effect.gen(function* () {
        const checked = checkBinding(binding, yield* listStudios);
        if (checked.status === "stale") return yield* fail("binding-stale", BINDING_STALE);
        if (checked.status === "mismatch") return yield* fail("binding-mismatch", BINDING_MISMATCH);
        const bound = checked.session;
        const studio_id = bound.id;
        // A playing place has no Edit data model; the server's view is the authoritative one.
        const dataModel = bound.mode === "Edit" ? "Edit" : "Server";
        step = "reading the Studio state";
        const state = yield* call("get_studio_state", { studio_id }, Schema.Unknown);
        if (!new RegExp(`\\b${dataModel}\\b`).test(stringsIn(state).join("\n"))) {
          return yield* fail(
            "studio-failed",
            `Studio did not report the ${dataModel} data model as available.`,
          );
        }
        step = "listing instances";
        const rows = yield* call(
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
        const limit = Math.min(options.maxObjects, STUDIO_LIMITS.maxInspected);
        const chosen = matched.slice(0, limit);
        total = chosen.length;
        step = "inspecting instances";
        const results: StudioCaptureResult[] = [];
        const notInspected: string[] = [];
        for (const { row, role } of chosen) {
          const inspected = yield* call(
            "inspect_instance",
            { studio_id, path: row.fullPath },
            StudioInspectResult,
          ).pipe(
            // One instance that cannot be read is a gap; a lost connection still stops the capture.
            Effect.catchIf(
              (error) => error.reason === "studio-failed" && live !== undefined,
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
        return sceneFromStudio({
          sceneId: sceneIdFor(bound),
          venue: bound.name,
          capturedAt: DateTime.formatIso(yield* DateTime.now),
          place: {
            studioId: bound.id.slice(0, 128),
            ...(bound.placeId === undefined ? {} : { placeId: bound.placeId.slice(0, 128) }),
            placeName: bound.name,
          },
          dataModel,
          speed: STUDIO_LIMITS.walkSpeed,
          mapping: options.mapping,
          results,
          skippedByCap: matched.length - chosen.length,
          unexplored: rows.reduce((sum, row) => sum + (row.unexploredChildCount ?? 0), 0),
          notInspected,
        });
      });
      return yield* body.pipe(
        Effect.timeoutOrElse({
          duration: STUDIO_LIMITS.captureTimeout,
          orElse: () =>
            drop("The capture took longer than 60 seconds.").pipe(
              Effect.andThen(fail("studio-failed", "The capture took longer than 60 seconds.")),
            ),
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
    },
    (effect) => lock.withPermits(1)(effect),
  );

  return NightshiftStudio.of({
    describe,
    subscribeChanges: PubSub.subscribe(changes),
    connect,
    disconnect: Effect.suspend(() => drop(undefined)),
    refresh: lock.withPermits(1)(Effect.asVoid(listStudios)),
    session,
    capture,
  });
});

export const layer = Layer.effect(NightshiftStudio, make());
