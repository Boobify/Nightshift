import {
  canonicalJsonDigest,
  NightshiftError,
  type NightshiftScene,
  type NightshiftStudioBinding,
  type NightshiftStudioSession,
  type NightshiftStudioState,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  buildFixedScript,
  EXECUTE_LUAU,
  LUAU_CODE_FIELD,
  parseFixedReply,
  type ArrangePayload,
  type FixedScriptKind,
  type PathsPayload,
} from "@t3tools/shared/nightshift/fixedScripts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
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
  STUDIO_SANDBOX_WRITE_TOOLS,
  capabilityRows,
} from "./studioCapabilities.ts";
import { STUDIO_LIMITS, captureStudioScene, checkBinding, requireBound } from "./studioCapture.ts";
import * as StudioMcpClient from "./StudioMcpClient.ts";
import {
  dataModelFromState,
  splitStudioJson,
  studioExcerpt,
  unreadableReply,
  type NightshiftRoleMapping,
} from "./studioScene.ts";
import { NOT_DRAWING, captureStudioViews, isNotRendering, type ViewPlan } from "./studioViews.ts";
import { requireSandbox, sandboxPictures, type SandboxGuard } from "./studioSandbox.ts";

const StudioCommand = Schema.Struct({
  command: Schema.String.check(Schema.isNonEmpty()),
  args: Schema.Array(Schema.String),
});
type StudioCommand = typeof StudioCommand.Type;
const decodeStoredCommand = Schema.decodeEffect(Schema.fromJsonString(StudioCommand));
const encodeStoredCommand = Schema.encodeEffect(Schema.fromJsonString(StudioCommand));

const Loose = Schema.optionalKey(Schema.NullOr(Schema.Union([Schema.String, Schema.Finite])));
const StudioRow = Schema.Struct({
  id: Schema.Union([Schema.String.check(Schema.isNonEmpty()), Schema.Finite]),
  name: Loose,
  file: Loose,
  placeId: Loose,
  universeId: Loose,
  mode: Loose,
  state: Loose,
  persistedToCloud: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
});
// Rows are read one by one: a session that is still starting must not hide the others.
const StudiosReply = Schema.Struct({ studios: Schema.Array(Schema.Unknown) });
const decodeStudioRow = Schema.decodeUnknownOption(StudioRow);

export const UNNAMED_SESSION = "Unnamed Studio session (starting, or a test client)";

const text = (value: string | number | null | undefined, max: number) =>
  value === null || value === undefined || value === "" ? undefined : String(value).slice(0, max);

const toSession = (studio: typeof StudioRow.Type) => {
  const name = text(studio.name, 256)?.trim();
  const session: { -readonly [K in keyof NightshiftStudioSession]: NightshiftStudioSession[K] } = {
    id: String(studio.id).slice(0, 256),
    name: name || UNNAMED_SESSION,
    mode: text(studio.mode, 256) ?? "",
  };
  if (!name) session.unnamed = true;
  const file = text(studio.file, 1024);
  const placeId = text(studio.placeId, 256);
  const universeId = text(studio.universeId, 256);
  const state = text(studio.state, 256);
  if (file !== undefined) session.file = file;
  if (placeId !== undefined) session.placeId = placeId;
  if (universeId !== undefined) session.universeId = universeId;
  if (state !== undefined) session.state = state;
  if (typeof studio.persistedToCloud === "boolean") {
    session.persistedToCloud = studio.persistedToCloud;
  }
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
    /**
     * Calls one sandbox write tool on the sandbox session, after re-listing the sessions: the
     * sandbox must be open, in Edit mode, and not the game place. A refusal fails; once the call
     * was sent, `ok: false` carries Studio's error instead.
     */
    readonly sandboxWrite: (
      guard: SandboxGuard,
      tool: string,
      args: Record<string, unknown>,
    ) => Effect.Effect<
      { readonly studioId: string; readonly ok: boolean; readonly text: string },
      NightshiftError
    >;
    /** Four angled pictures around an instance in the sandbox, and its attributes; nothing is stored. */
    readonly sandboxPictures: (
      guard: SandboxGuard,
      instancePath: string,
      generationId?: string,
    ) => Effect.Effect<Effect.Success<ReturnType<typeof sandboxPictures>>, NightshiftError>;
    /**
     * Runs the fixed path script on the bound place, in Edit mode only: it reads the parts and
     * computes paths, and writes nothing. Returns its checked reply.
     */
    readonly measurePaths: (
      binding: NightshiftStudioBinding,
      payload: PathsPayload,
    ) => Effect.Effect<
      { readonly studioId: string; readonly reply: Effect.Success<ReturnType<typeof parsePaths>> },
      NightshiftError
    >;
    /**
     * Runs the fixed arrange script in the sandbox after the sandbox guard; a refusal fails, and
     * once sent, `ok: false` carries why it did not move the model.
     */
    readonly sandboxArrange: (
      guard: SandboxGuard,
      payload: ArrangePayload,
    ) => Effect.Effect<
      | {
          readonly studioId: string;
          readonly ok: true;
          readonly reply: Effect.Success<ReturnType<typeof parseArrange>>;
        }
      | { readonly studioId: string; readonly ok: false; readonly text: string },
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

const parsed = <K extends FixedScriptKind>(kind: K, text: string) => {
  const result = parseFixedReply(kind, text);
  return "error" in result
    ? fail("studio-failed", unreadableReply(EXECUTE_LUAU, result.error, text))
    : Effect.succeed(result.value);
};
const parsePaths = (text: string) => parsed("paths", text);
const parseArrange = (text: string) => parsed("arrange", text);

/**
 * `launcherPath` overrides the detected official launcher; tests pass a temp path, and short
 * timeouts so a reply that never comes does not take 10 or 25 seconds.
 */
export const make = Effect.fn("NightshiftStudio.make")(function* (
  options: {
    readonly launcherPath?: string | null;
    readonly requestTimeout?: Duration.Input;
    readonly pictureTimeout?: Duration.Input;
  } = {},
) {
  const pictureTimeout = options.pictureTimeout ?? STUDIO_LIMITS.pictureTimeout;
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
    via: "text" | "image" | "write" | "script" = "text",
  ) {
    const current = yield* requireLive;
    const call =
      via === "write"
        ? current.connection.callWriteTool
        : via === "script"
          ? (_: string, input: Record<string, unknown>) =>
              current.connection.runFixedScript(
                String(input[LUAU_CODE_FIELD]),
                String(input.studio_id),
              )
          : current.connection.callTool;
    const reply = yield* (
      via === "image" ? current.connection.callImage(tool, args, pictureTimeout) : call(tool, args)
    ).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          // A picture Studio cannot draw fails only that picture; the connection is fine.
          if (
            via === "image" &&
            (error.kind === "timeout" || (error.kind === "tool" && isNotRendering(error.detail)))
          ) {
            return yield* fail("studio-failed", NOT_DRAWING);
          }
          if (error.kind === "timeout" || error.kind === "exit") {
            if (live?.generation === current.generation) yield* drop(error.detail);
          }
          return yield* fail(
            error.kind === "refused" ? "tool-not-allowed" : "studio-failed",
            // Studio's own error text is untrusted: plain text, capped.
            error.kind === "tool" ? studioExcerpt(error.detail, 300) : error.detail,
          );
        }),
      ),
    );
    if (tool === "get_studio_state") yield* verified(tool);
    return reply;
  });

  // Studio replies are untrusted data: anything that does not decode fails this call. A note
  // paragraph before the JSON is returned beside the value.
  const callJsonNoted = Effect.fn("NightshiftStudio.callJson")(function* <A>(
    tool: string,
    args: Record<string, unknown>,
    schema: Schema.Decoder<A>,
  ) {
    const reply = yield* callText(tool, args);
    const { note, value } = splitStudioJson(reply);
    if (value === undefined) {
      return yield* fail("studio-failed", unreadableReply(tool, "it held no JSON", reply));
    }
    const decoded = yield* Schema.decodeEffect(schema)(value).pipe(
      Effect.catch((cause) =>
        Effect.logDebug("Nightshift could not decode a Studio reply", cause).pipe(
          Effect.andThen(
            fail(
              "studio-failed",
              unreadableReply(tool, "its JSON did not have the fields Nightshift reads", reply),
            ),
          ),
        ),
      ),
    );
    yield* verified(tool);
    return { value: decoded, note };
  });
  const callJson = <A>(tool: string, args: Record<string, unknown>, schema: Schema.Decoder<A>) =>
    callJsonNoted(tool, args, schema).pipe(Effect.map((reply) => reply.value));

  const listStudios = Effect.gen(function* () {
    const reply = yield* callJson("list_roblox_studios", {}, StudiosReply);
    const next = reply.studios
      .slice(0, STUDIO_LIMITS.maxStudios)
      .flatMap((row) => Option.toArray(decodeStudioRow(row)))
      .map(toSession);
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
        writeAllowlist: STUDIO_SANDBOX_WRITE_TOOLS,
        requestTimeout: options.requestTimeout ?? STUDIO_LIMITS.requestTimeout,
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
      if (found.unnamed) {
        return yield* fail(
          "binding-stale",
          "That Studio session has no place name yet: it is still starting, or it is a test client. Wait until Studio has opened the place, refresh, and pick it again.",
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
          callJsonNoted,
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
          callJsonNoted,
          callImage: (tool, args) =>
            callText(tool, args, "image").pipe(Effect.tap(() => verified(tool))),
          hasTool: (tool) => live?.connection.tools.includes(tool) === true,
          checkBound: Effect.flatMap(listStudios, (open) => requireBound(binding, open)),
          isConnected: () => live !== undefined,
          onTimeout: drop,
        },
        plan,
      ),
    );

  const sandboxWrite: NightshiftStudio["Service"]["sandboxWrite"] = (guard, tool, args) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        if (!STUDIO_SANDBOX_WRITE_TOOLS.includes(tool)) {
          return yield* fail("tool-not-allowed", `Nightshift does not write with '${tool}'.`);
        }
        const current = yield* requireLive;
        if (!current.connection.tools.includes(tool)) {
          return yield* fail("tool-not-allowed", `This Studio MCP server has no ${tool} tool.`);
        }
        const session = yield* requireSandbox(guard, yield* listStudios);
        return yield* callText(tool, { ...args, studio_id: session.id }, "write").pipe(
          Effect.map((text) => ({ studioId: session.id, ok: true, text })),
          Effect.catch((error) =>
            Effect.succeed({ studioId: session.id, ok: false, text: error.detail }),
          ),
        );
      }),
    );

  const sandboxPicturesOf: NightshiftStudio["Service"]["sandboxPictures"] = (
    guard,
    instancePath,
    generationId,
  ) =>
    lock.withPermits(1)(
      sandboxPictures(
        {
          callText,
          callJson,
          callJsonNoted,
          callImage: (tool, args) =>
            callText(tool, args, "image").pipe(Effect.tap(() => verified(tool))),
          hasTool: (tool) => live?.connection.tools.includes(tool) === true,
          listStudios,
          isConnected: () => live !== undefined,
          onTimeout: drop,
        },
        guard,
        instancePath,
        generationId,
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

  // The only path to `execute_luau`: a fixed script built from a checked payload.
  const runFixed = Effect.fn("NightshiftStudio.runFixed")(function* <K extends FixedScriptKind>(
    kind: K,
    payload: Parameters<typeof buildFixedScript<K>>[1],
    studioId: string,
  ) {
    const built = buildFixedScript(kind, payload);
    if ("error" in built) return yield* fail("invalid-input", built.error);
    return yield* callText(
      EXECUTE_LUAU,
      { [LUAU_CODE_FIELD]: built.code, studio_id: studioId },
      "script",
    );
  });

  const requireLuau = Effect.gen(function* () {
    const current = yield* requireLive;
    if (!current.connection.tools.includes(EXECUTE_LUAU)) {
      return yield* fail("tool-not-allowed", `This Studio MCP server has no ${EXECUTE_LUAU} tool.`);
    }
  });

  const measurePaths: NightshiftStudio["Service"]["measurePaths"] = (binding, payload) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        yield* requireLuau;
        const session = yield* requireBound(binding, yield* listStudios);
        const state = dataModelFromState(
          yield* callText("get_studio_state", { studio_id: session.id }),
        );
        if ("error" in state) return yield* fail("studio-failed", state.error);
        if (!/^edit$/i.test(state.mode) || state.dataModel !== "Edit") {
          return yield* fail(
            "studio-failed",
            `Paths are measured only in Edit mode, and Studio is in ${state.mode.slice(0, 40)} mode. Stop the playtest and try again.`,
          );
        }
        const text = yield* runFixed("paths", payload, session.id);
        const reply = yield* parsePaths(text);
        if (reply.paths.length !== payload.pairs.length) {
          return yield* fail(
            "studio-failed",
            unreadableReply(EXECUTE_LUAU, "it measured a different number of paths", text),
          );
        }
        return { studioId: session.id, reply };
      }),
    );

  const sandboxArrange: NightshiftStudio["Service"]["sandboxArrange"] = (guard, payload) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        yield* requireLuau;
        const session = yield* requireSandbox(guard, yield* listStudios);
        return yield* runFixed("arrange", payload, session.id).pipe(
          Effect.flatMap(parseArrange),
          Effect.map((reply) => ({ studioId: session.id, ok: true as const, reply })),
          Effect.catch((error) =>
            Effect.succeed({ studioId: session.id, ok: false as const, text: error.detail }),
          ),
        );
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
    sandboxWrite,
    sandboxPictures: sandboxPicturesOf,
    consoleOutput,
    measurePaths,
    sandboxArrange,
    grepScripts,
  });
});

export const layer = Layer.effect(NightshiftStudio, make());
