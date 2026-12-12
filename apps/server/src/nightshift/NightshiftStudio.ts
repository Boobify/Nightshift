import {
  canonicalJsonDigest,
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
import {
  CONSOLE_TOOL,
  GREP_TOOL,
  STUDIO_READ_TOOLS,
  capabilityRows,
} from "./studioCapabilities.ts";
import { STUDIO_LIMITS, captureStudioScene, checkBinding, requireBound } from "./studioCapture.ts";
import * as StudioMcpClient from "./StudioMcpClient.ts";
import type { NightshiftRoleMapping } from "./studioScene.ts";
import { captureStudioViews, type ViewPlan } from "./studioViews.ts";

const StudioCommand = Schema.Struct({
  command: Schema.String.check(Schema.isNonEmpty()),
  args: Schema.Array(Schema.String),
});
type StudioCommand = typeof StudioCommand.Type;
const decodeStoredCommand = Schema.decodeEffect(Schema.fromJsonString(StudioCommand));
const encodeStoredCommand = Schema.encodeEffect(Schema.fromJsonString(StudioCommand));

const Loose = Schema.optionalKey(Schema.NullOr(Schema.Union([Schema.String, Schema.Finite])));
const StudiosReply = Schema.Struct({
  studios: Schema.Array(
    Schema.Struct({
      id: Schema.Union([Schema.String.check(Schema.isNonEmpty()), Schema.Finite]),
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
    /** Pictures of the bound place in Edit mode, from the cameras `plan` places; nothing is stored. */
    readonly captureViews: (
      binding: NightshiftStudioBinding,
      plan: ViewPlan,
    ) => Effect.Effect<Effect.Success<ReturnType<typeof captureStudioViews>>, NightshiftError>;
    /**
     * The bound session's console as text, with the side its lines are guessed to be from.
     * `verify` re-lists the sessions first; otherwise the binding is checked against the last list.
     */
    readonly consoleOutput: (
      binding: NightshiftStudioBinding,
      options: { readonly verify: boolean },
    ) => Effect.Effect<
      { readonly text: string; readonly side: "server" | "client" },
      NightshiftError
    >;
    /** The bound place's script lines matching each plain name, as Studio's raw reply text. */
    readonly grepScripts: (
      binding: NightshiftStudioBinding,
      patterns: ReadonlyArray<string>,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly pattern: string; readonly text: string }>,
      NightshiftError
    >;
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
  // The command the verification was earned with; another one has to earn its own.
  let verifiedWith: string | undefined;
  const changed = PubSub.publish(changes, undefined);
  const forgetVerification = () => {
    succeeded = new Set();
    verifiedAt = undefined;
    verifiedWith = undefined;
  };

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

  const verified = Effect.fnUntraced(function* (tool: string) {
    if (succeeded.has(tool)) return;
    succeeded = new Set([...succeeded, tool]);
    verifiedAt ??= DateTime.formatIso(yield* DateTime.now);
    yield* changed;
  });

  // Calls an allowlisted tool for its text, or its image's base64 data; a lost connection is
  // dropped with its reason.
  const callText = Effect.fn("NightshiftStudio.callText")(function* (
    tool: string,
    args: Record<string, unknown>,
    image = false,
  ) {
    const current = yield* requireLive;
    const call = image ? current.connection.callImage : current.connection.callTool;
    const reply = yield* call(tool, args).pipe(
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
    if (tool === "get_studio_state") yield* verified(tool);
    return reply;
  });

  // Studio replies are untrusted data: anything that does not decode fails this call.
  const callJson = Effect.fn("NightshiftStudio.callJson")(function* <A>(
    tool: string,
    args: Record<string, unknown>,
    schema: Schema.Decoder<A>,
  ) {
    const reply = yield* callText(tool, args);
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
    yield* verified(tool);
    return value;
  });

  const listStudios = Effect.gen(function* () {
    const reply = yield* callJson("list_roblox_studios", {}, StudiosReply);
    const next = reply.studios.slice(0, STUDIO_LIMITS.maxStudios).map(toSession);
    // A re-check that finds the same sessions re-sends no project's snapshot.
    const same = canonicalJsonDigest(next) === canonicalJsonDigest(studios);
    studios = next;
    if (!same) yield* changed;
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
      if (live) state.consoleCapture = live.connection.tools.includes(CONSOLE_TOOL);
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
      const key = canonicalJsonDigest(command);
      if (key !== verifiedWith) forgetVerification();
      verifiedWith = key;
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

  const capture: NightshiftStudio["Service"]["capture"] = (binding, options) =>
    lock.withPermits(1)(
      captureStudioScene(
        {
          callText,
          callJson,
          checkBound: Effect.flatMap(listStudios, (open) => requireBound(binding, open)),
          isConnected: () => live !== undefined,
          onTimeout: drop,
        },
        options,
      ),
    );

  const captureViews: NightshiftStudio["Service"]["captureViews"] = (binding, plan) =>
    lock.withPermits(1)(
      captureStudioViews(
        {
          callText,
          callJson,
          callImage: (tool, args) =>
            callText(tool, args, true).pipe(Effect.tap(() => verified(tool))),
          hasTool: (tool) => live?.connection.tools.includes(tool) === true,
          checkBound: Effect.flatMap(listStudios, (open) => requireBound(binding, open)),
          isConnected: () => live !== undefined,
          onTimeout: drop,
        },
        plan,
      ),
    );

  const consoleOutput: NightshiftStudio["Service"]["consoleOutput"] = (binding, options) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* requireLive;
        if (!current.connection.tools.includes(CONSOLE_TOOL)) {
          return yield* fail("tool-not-allowed", "This Studio MCP server cannot read the console.");
        }
        const open = options.verify ? yield* listStudios : studios;
        const session = yield* requireBound(binding, open);
        const text = yield* callText(CONSOLE_TOOL, { studio_id: session.id });
        // The console does not say which side printed a line; Play reads the Server view.
        return {
          text,
          side: /client/i.test(session.mode) ? ("client" as const) : ("server" as const),
        };
      }),
    );

  const grepScripts: NightshiftStudio["Service"]["grepScripts"] = (binding, patterns) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* requireLive;
        if (!current.connection.tools.includes(GREP_TOOL)) {
          return yield* fail("tool-not-allowed", "This Studio MCP server cannot search scripts.");
        }
        const session = yield* requireBound(binding, yield* listStudios);
        return yield* Effect.forEach(patterns, (pattern) =>
          callText(GREP_TOOL, { query: pattern, studio_id: session.id }).pipe(
            Effect.map((text) => ({ pattern, text })),
          ),
        );
      }),
    );

  return NightshiftStudio.of({
    describe,
    subscribeChanges: PubSub.subscribe(changes),
    connect,
    // Dropped at once, so a capture holding the lock stops; then again under the lock, so a
    // connect that was under way when the user disconnected does not survive it.
    disconnect: Effect.suspend(() => {
      forgetVerification();
      return drop(undefined);
    }).pipe(
      Effect.andThen(
        lock.withPermits(1)(
          Effect.suspend(() => {
            forgetVerification();
            return drop(undefined);
          }),
        ),
      ),
    ),
    refresh: lock.withPermits(1)(Effect.asVoid(listStudios)),
    session,
    capture,
    captureViews,
    consoleOutput,
    grepScripts,
  });
});

export const layer = Layer.effect(NightshiftStudio, make());
