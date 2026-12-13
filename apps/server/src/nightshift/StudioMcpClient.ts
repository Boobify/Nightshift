import {
  EXECUTE_LUAU,
  fixedScriptKind,
  LUAU_CODE_FIELD,
} from "@t3tools/shared/nightshift/fixedScripts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/** A minimal MCP client over stdio: newline-delimited JSON-RPC 2.0, one request at a time. */

const PROTOCOL_VERSION = "2025-06-18";
const MAX_REPLY_BYTES = 2 * 1024 * 1024;
const NEWLINE = 10;

export class StudioMcpError extends Schema.TaggedError<StudioMcpError>()("StudioMcpError", {
  kind: Schema.Literals(["spawn", "timeout", "protocol", "tool", "exit", "refused"]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

const mcpError = (kind: StudioMcpError["kind"], detail: string) =>
  new StudioMcpError({ kind, detail: detail.slice(0, 400) });

const InitializeResult = Schema.Struct({ protocolVersion: Schema.String });
const ToolsListResult = Schema.Struct({
  tools: Schema.Array(Schema.Struct({ name: Schema.String })),
  nextCursor: Schema.optionalKey(Schema.String),
});
const ToolCallResult = Schema.Struct({
  content: Schema.Array(
    Schema.Struct({
      type: Schema.String,
      text: Schema.optionalKey(Schema.String),
      // Image content: base64 bytes and their claimed type, both untrusted.
      data: Schema.optionalKey(Schema.String),
      mimeType: Schema.optionalKey(Schema.String),
    }),
  ),
  isError: Schema.optionalKey(Schema.Boolean),
});

type Line = { readonly text: string } | { readonly oversize: true };

/** Splits stdout into lines, dropping any line longer than the cap instead of buffering it. */
const makeLineSplitter = (maxBytes: number) => {
  let parts: Uint8Array[] = [];
  let size = 0;
  let discarding = false;
  const decoder = new TextDecoder();
  const join = () => {
    const all = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
      all.set(part, offset);
      offset += part.length;
    }
    parts = [];
    size = 0;
    return decoder.decode(all);
  };
  return (chunk: Uint8Array): Line[] => {
    const lines: Line[] = [];
    let start = 0;
    while (start <= chunk.length) {
      const end = chunk.indexOf(NEWLINE, start);
      const piece = chunk.subarray(start, end === -1 ? chunk.length : end);
      if (!discarding && size + piece.length > maxBytes) {
        discarding = true;
        parts = [];
        size = 0;
      }
      if (!discarding && piece.length > 0) {
        parts.push(piece.slice());
        size += piece.length;
      }
      if (end === -1) break;
      lines.push(discarding ? { oversize: true } : { text: join() });
      discarding = false;
      start = end + 1;
    }
    return lines;
  };
};

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export interface StudioMcpConnection {
  readonly pid: number;
  /** Tool names the server listed at connect time. */
  readonly tools: ReadonlyArray<string>;
  /** Calls an allowlisted tool and returns its text content. */
  readonly callTool: (
    name: string,
    args: Record<string, unknown>,
  ) => Effect.Effect<string, StudioMcpError>;
  /** Calls a tool on the separate write allowlist and returns its text content. */
  readonly callWriteTool: (
    name: string,
    args: Record<string, unknown>,
  ) => Effect.Effect<string, StudioMcpError>;
  /** Calls an allowlisted tool and returns its first image content's base64 data. */
  readonly callImage: (
    name: string,
    args: Record<string, unknown>,
    /** Overrides the request timeout for this call only. */
    timeout?: Duration.Input,
  ) => Effect.Effect<string, StudioMcpError>;
  /**
   * Sends `execute_luau` in the Edit data model, only when `code` is exactly one of Nightshift's
   * fixed scripts with a payload it would have built; anything else is refused here.
   */
  readonly runFixedScript: (
    code: string,
    studioId: string,
  ) => Effect.Effect<string, StudioMcpError>;
  /** Completes with the reason once the process is gone. */
  readonly closed: Effect.Effect<StudioMcpError>;
}

/** Spawns the server and shakes hands; closing the scope kills the process it spawned, and only that. */
export const connect = Effect.fn("StudioMcpClient.connect")(function* (options: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** The only tools `callTool` will send; anything else is refused here. */
  readonly allowlist: ReadonlyArray<string>;
  /** The only tools `callWriteTool` will send; kept apart so a write never goes through `callTool`. */
  readonly writeAllowlist?: ReadonlyArray<string>;
  readonly requestTimeout: Duration.Input;
  readonly maxReplyBytes?: number;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* Effect.acquireRelease(
    spawner.spawn(
      ChildProcess.make(options.command, [...options.args], {
        stdin: { stream: "pipe", endOnDone: false },
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
        killSignal: "SIGTERM",
        forceKillAfter: Duration.seconds(2),
      }),
    ),
    (child) => child.kill().pipe(Effect.ignore),
  ).pipe(
    Effect.mapError((cause) =>
      mcpError("spawn", `Could not start '${options.command}': ${cause.message}`),
    ),
  );

  const closed = yield* Deferred.make<StudioMcpError>();
  let pending: {
    readonly id: number;
    readonly reply: Deferred.Deferred<unknown, StudioMcpError>;
  } | null = null;
  // Lazy: the request in flight is the one at the moment of failure, not of construction.
  const failPending = (error: StudioMcpError) =>
    Effect.suspend(() => (pending ? Deferred.fail(pending.reply, error) : Effect.void));
  // The request in flight fails first: whoever awaits `closed` may close the scope this runs in.
  const close = (error: StudioMcpError) =>
    failPending(error).pipe(Effect.andThen(Deferred.succeed(closed, error)));

  const write = (message: unknown) =>
    Stream.run(Stream.encodeText(Stream.make(`${JSON.stringify(message)}\n`)), handle.stdin).pipe(
      Effect.mapError(() => mcpError("exit", "The Studio MCP server stopped reading requests.")),
    );

  const onLine = Effect.fnUntraced(function* (line: Line) {
    if ("oversize" in line) {
      return yield* failPending(mcpError("protocol", "The reply was larger than 2 MiB."));
    }
    // Launchers may print other text; only JSON-RPC objects are read.
    const message = parseJson(line.text);
    if (!isRecord(message) || message.jsonrpc !== "2.0") return;
    if (typeof message.method === "string") {
      if (message.id === undefined) return;
      return yield* write(
        message.method === "ping"
          ? { jsonrpc: "2.0", id: message.id, result: {} }
          : { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Not supported" } },
      ).pipe(Effect.ignore);
    }
    if (!pending || message.id !== pending.id) return;
    if (isRecord(message.error)) {
      const detail = typeof message.error.message === "string" ? message.error.message : "";
      yield* Deferred.fail(pending.reply, mcpError("protocol", `The server refused: ${detail}`));
      return;
    }
    yield* Deferred.succeed(pending.reply, message.result);
  });

  const split = makeLineSplitter(options.maxReplyBytes ?? MAX_REPLY_BYTES);
  yield* handle.stdout.pipe(
    Stream.runForEach((chunk) => Effect.forEach(split(chunk), onLine, { discard: true })),
    Effect.ignore,
    Effect.andThen(close(mcpError("exit", "The Studio MCP server closed its output."))),
    Effect.forkScoped,
  );
  yield* handle.stderr.pipe(Stream.runDrain, Effect.ignore, Effect.forkScoped);
  yield* handle.exitCode.pipe(
    Effect.exit,
    Effect.flatMap((exit) =>
      close(
        mcpError(
          "exit",
          Exit.isSuccess(exit)
            ? `The Studio MCP server exited with code ${exit.value}.`
            : "The Studio MCP server stopped.",
        ),
      ),
    ),
    Effect.forkScoped,
  );

  // Runs first on close: the request in flight fails now, not after its timeout.
  yield* Effect.addFinalizer(() =>
    close(mcpError("exit", "The Studio MCP connection was closed.")),
  );

  const lock = yield* Semaphore.make(1);
  let nextId = 0;
  const request = <A>(
    method: string,
    params: unknown,
    schema: Schema.Decoder<A>,
    label: string,
    timeout: Duration.Input = options.requestTimeout,
  ) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        if (yield* Deferred.isDone(closed)) return yield* yield* Deferred.await(closed);
        const id = ++nextId;
        const reply = yield* Deferred.make<unknown, StudioMcpError>();
        pending = { id, reply };
        yield* write({ jsonrpc: "2.0", id, method, params });
        const result = yield* Deferred.await(reply).pipe(
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () =>
              Effect.fail(
                mcpError(
                  "timeout",
                  `No reply to ${label} within ${Duration.toMillis(Duration.fromInputUnsafe(timeout))} ms.`,
                ),
              ),
          }),
        );
        return yield* Schema.decodeUnknownEffect(schema)(result).pipe(
          Effect.mapError(() =>
            mcpError("protocol", `The reply to ${label} had an unexpected shape.`),
          ),
        );
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            pending = null;
          }),
        ),
      ),
    );

  yield* request(
    "initialize",
    {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "nightshift", version: "1.0.0" },
    },
    InitializeResult,
    "initialize",
  );
  yield* write({ jsonrpc: "2.0", method: "notifications/initialized" });
  const tools: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const listed = yield* request(
      "tools/list",
      cursor === undefined ? {} : { cursor },
      ToolsListResult,
      "tools/list",
    );
    tools.push(...listed.tools.map((tool) => tool.name));
    cursor = listed.nextCursor;
    if (cursor === undefined) break;
  }

  const call = (
    name: string,
    args: Record<string, unknown>,
    allowlist: ReadonlyArray<string> = options.allowlist,
    timeout?: Duration.Input,
  ) =>
    allowlist.includes(name)
      ? request("tools/call", { name, arguments: args }, ToolCallResult, name, timeout).pipe(
          Effect.flatMap((result) => {
            const text = result.content
              .flatMap((item) => (item.text === undefined ? [] : [item.text]))
              .join("");
            return result.isError
              ? Effect.fail(mcpError("tool", text || `${name} failed.`))
              : Effect.succeed({ text, content: result.content });
          }),
        )
      : Effect.fail(mcpError("refused", `Nightshift does not call '${name}'.`));

  const callTool: StudioMcpConnection["callTool"] = (name, args) =>
    call(name, args).pipe(Effect.map((reply) => reply.text));

  const callWriteTool: StudioMcpConnection["callWriteTool"] = (name, args) =>
    call(name, args, options.writeAllowlist ?? []).pipe(Effect.map((reply) => reply.text));

  const callImage: StudioMcpConnection["callImage"] = (name, args, timeout) =>
    call(name, args, options.allowlist, timeout).pipe(
      Effect.flatMap(({ content }) => {
        const image = content.find((item) => item.type === "image" && item.data !== undefined);
        return image?.data === undefined
          ? Effect.fail(mcpError("tool", `${name} returned no image.`))
          : Effect.succeed(image.data);
      }),
    );

  const runFixedScript: StudioMcpConnection["runFixedScript"] = (code, studioId) =>
    fixedScriptKind(code) === null
      ? Effect.fail(mcpError("refused", "Nightshift runs only its own fixed scripts."))
      : call(
          EXECUTE_LUAU,
          { [LUAU_CODE_FIELD]: code, datamodel_type: "Edit", studio_id: studioId },
          [EXECUTE_LUAU],
        ).pipe(Effect.map((reply) => reply.text));

  return {
    pid: Number(handle.pid),
    tools,
    callTool,
    callWriteTool,
    callImage,
    runFixedScript,
    closed: Deferred.await(closed),
  } satisfies StudioMcpConnection;
});
