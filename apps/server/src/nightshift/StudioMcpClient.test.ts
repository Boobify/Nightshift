import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { buildFixedScript, fixedScriptParts } from "@t3tools/shared/nightshift/fixedScripts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";

import * as StudioMcpClient from "./StudioMcpClient.ts";

const FAKE = new URL("./testing/fakeStudioMcp.mjs", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1",
);
const ALLOW = ["list_roblox_studios", "get_studio_state"];
const STUDIOS = [{ id: "s-1", name: "Heist", mode: "Edit", persistedToCloud: false }];

const start = Effect.fn("StudioMcpClientTest.start")(function* (
  scenario: Record<string, unknown>,
  timeout: `${number} millis` | `${number} seconds` = "5 seconds",
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "nightshift-mcp-" });
  const file = path.join(dir, "scenario.json");
  const log = path.join(dir, "log.jsonl");
  yield* fs.writeFileString(file, JSON.stringify({ log, ...scenario }));
  const connection = yield* StudioMcpClient.connect({
    command: process.execPath,
    args: [FAKE, file],
    allowlist: ALLOW,
    requestTimeout: timeout,
  });
  const requests = fs.readFileString(log).pipe(
    Effect.map((text) =>
      text
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as { method: string; params?: { name?: string; arguments?: unknown } },
        ),
    ),
  );
  return { connection, requests };
});

describe("StudioMcpClient", () => {
  it.live("shakes hands, lists tools and calls an allowed tool", () =>
    Effect.gen(function* () {
      const { connection, requests } = yield* start({
        tools: ["list_roblox_studios", "execute_luau"],
        studios: STUDIOS,
      });
      expect(connection.pid).toBeGreaterThan(0);
      expect(connection.tools).toEqual(["list_roblox_studios", "execute_luau"]);
      const text = yield* connection.callTool("list_roblox_studios", {});
      expect(JSON.parse(text)).toEqual({ studios: STUDIOS });
      expect((yield* requests).map((r) => r.method)).toEqual([
        "initialize",
        "notifications/initialized",
        "tools/list",
        "tools/call",
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("sends a write only through the separate write allowlist", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "nightshift-mcp-write-" });
      const file = path.join(dir, "scenario.json");
      yield* fs.writeFileString(
        file,
        JSON.stringify({ tools: ["list_roblox_studios", "generate_mesh", "execute_luau"] }),
      );
      const connection = yield* StudioMcpClient.connect({
        command: process.execPath,
        args: [FAKE, file],
        allowlist: ALLOW,
        writeAllowlist: ["generate_mesh"],
        requestTimeout: "5 seconds",
      });
      expect((yield* connection.callTool("generate_mesh", {}).pipe(Effect.flip)).kind).toBe(
        "refused",
      );
      expect(
        (yield* connection.callWriteTool("list_roblox_studios", {}).pipe(Effect.flip)).kind,
      ).toBe("refused");
      expect((yield* connection.callWriteTool("execute_luau", {}).pipe(Effect.flip)).kind).toBe(
        "refused",
      );
      expect(JSON.parse(yield* connection.callWriteTool("generate_mesh", {}))).toEqual({
        jobId: "job-1",
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("refuses a tool outside the allowlist before the process sees it", () =>
    Effect.gen(function* () {
      const { connection, requests } = yield* start({ tools: ["execute_luau"] });
      const error = yield* connection.callTool("execute_luau", { code: "x" }).pipe(Effect.flip);
      expect(error.kind).toBe("refused");
      expect((yield* requests).some((r) => r.method === "tools/call")).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("sends execute_luau only with one of Nightshift's fixed scripts, in Edit", () =>
    Effect.gen(function* () {
      const { connection, requests } = yield* start({
        tools: ["execute_luau"],
        fixedScripts: { arrange: fixedScriptParts("arrange") },
        instances: {},
      });
      const arrange = buildFixedScript("arrange", {
        name: "Missing",
        generationId: "775f5d9c-d0f7-410c-aaf4-06cf0415cc8c",
        x: 60,
        z: 0,
      }) as { code: string };
      const hostile = [
        "print('hi')",
        `${arrange.code}\nworkspace:ClearAllChildren()`,
        `game:GetService("DataStoreService")\n${arrange.code}`,
        arrange.code.replace("PivotTo", "Destroy"),
        arrange.code.replace('"x":60', '"x":60,"y":1'),
      ];
      for (const code of hostile) {
        expect((yield* connection.runFixedScript(code, "s-1").pipe(Effect.flip)).kind).toBe(
          "refused",
        );
      }
      expect((yield* requests).some((r) => r.method === "tools/call")).toBe(false);
      expect(yield* connection.runFixedScript(arrange.code, "s-1")).toBe(
        'NS_ARRANGE_BEGIN{"found":false}NS_ARRANGE_END',
      );
      const sent = (yield* requests).filter((r) => r.method === "tools/call");
      expect(sent.map((r) => r.params)).toEqual([
        {
          name: "execute_luau",
          arguments: { code: arrange.code, datamodel_type: "Edit", studio_id: "s-1" },
        },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("reports a tool error, a timeout, an oversize reply and an exit mid-call", () =>
    Effect.gen(function* () {
      const failing = yield* start({ errorOn: "list_roblox_studios" });
      const toolError = yield* failing.connection
        .callTool("list_roblox_studios", {})
        .pipe(Effect.flip);
      expect(toolError).toMatchObject({ kind: "tool", detail: "Studio said no" });

      const hanging = yield* start({ hangOn: "list_roblox_studios" }, "300 millis");
      expect(
        (yield* hanging.connection.callTool("list_roblox_studios", {}).pipe(Effect.flip)).kind,
      ).toBe("timeout");

      const big = yield* start({ oversizeOn: "list_roblox_studios" });
      expect(
        yield* big.connection.callTool("list_roblox_studios", {}).pipe(Effect.flip),
      ).toMatchObject({ kind: "protocol", detail: "The reply was larger than 2 MiB." });
      // The connection still works after a discarded reply.
      expect(yield* big.connection.callTool("get_studio_state", {})).toBe("");

      const exiting = yield* start({ exitOn: { tool: "get_studio_state" } });
      expect(
        (yield* exiting.connection.callTool("get_studio_state", {}).pipe(Effect.flip)).kind,
      ).toBe("exit");
      expect((yield* exiting.connection.closed).kind).toBe("exit");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("fails the request in flight at once when its connection is closed", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const { connection } = yield* start({ hangOn: "list_roblox_studios" }, "30 seconds").pipe(
        Scope.provide(scope),
      );
      const call = yield* connection
        .callTool("list_roblox_studios", {})
        .pipe(Effect.flip, Effect.forkChild);
      yield* Scope.close(scope, Exit.void);
      expect(yield* Fiber.join(call)).toMatchObject({ kind: "exit" });
      expect((yield* connection.closed).detail).toBe("The Studio MCP connection was closed.");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("reports a command that cannot start", () =>
    Effect.gen(function* () {
      const error = yield* StudioMcpClient.connect({
        command: "nightshift-no-such-command-for-test",
        args: [],
        allowlist: ALLOW,
        requestTimeout: "2 seconds",
      }).pipe(Effect.flip);
      expect(["spawn", "exit"]).toContain(error.kind);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
