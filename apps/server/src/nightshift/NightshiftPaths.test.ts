import { expect, it } from "@effect/vitest";
import type { NightshiftCommand, NightshiftProjectState } from "@t3tools/contracts";
import { effectiveState, staleCause } from "@t3tools/shared/nightshift/checks";
import {
  buildFixedScript,
  fixedScriptKind,
  fixedScriptParts,
} from "@t3tools/shared/nightshift/fixedScripts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { enabled, layerTest, setup } from "./NightshiftService.testkit.ts";

const FAKE = new URL("./testing/fakeStudioMcp.mjs", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1",
);

const GAME_ID = "studio-game";
const studioState = (mode: string, available: string) =>
  [`- Current Studio Mode: ${mode}`, `- Available DataModels: ${available}`].join("\n");
const GAME = { id: GAME_ID, name: "Heist", file: "Heist.rbxl", mode: "Edit" };
const part = (path: string, className: string, position: string) => ({
  path,
  name: path.split(".").at(-1),
  className,
  uniqueId: `RBX-${path.split(".").at(-1)}`,
  children: { immediateChildren: [], totalDescendants: 0, childrenCount: 0 },
  properties: { "CFrame.Position": position },
});
const SCENARIO = {
  tools: [
    "list_roblox_studios",
    "get_studio_state",
    "search_game_tree",
    "inspect_instance",
    "execute_luau",
  ],
  fixedScripts: { paths: fixedScriptParts("paths"), arrange: fixedScriptParts("arrange") },
  studios: [GAME],
  states: { [GAME_ID]: studioState("Edit", "Edit") },
  trees: {
    [GAME_ID]: [
      { parentName: "Game", fullPath: "Workspace", name: "Workspace", className: "Workspace" },
      {
        parentName: "Workspace",
        fullPath: "Workspace.Spawn",
        name: "Spawn",
        className: "SpawnLocation",
      },
      { parentName: "Workspace", fullPath: "Workspace.Jewel", name: "Jewel", className: "Part" },
    ],
  },
  instances: {
    [GAME_ID]: {
      "Workspace.Spawn": part("Workspace.Spawn", "SpawnLocation", "0, 3, 0"),
      "Workspace.Jewel": part("Workspace.Jewel", "Part", "200, 1, 300"),
    },
  },
};

type Request = { method: string; params?: { name?: string; arguments?: Record<string, unknown> } };

const started = Effect.fn("NightshiftPathsTest.started")(function* (name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const project = yield* setup(name);
  const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "nightshift-paths-fake-" });
  const scenarioFile = path.join(scratch, "scenario.json");
  const log = path.join(scratch, "log.jsonl");
  const writeScenario = (changes: Record<string, unknown> = {}) =>
    fs.writeFileString(scenarioFile, JSON.stringify({ ...SCENARIO, log, ...changes }));
  yield* writeScenario();
  const { projectId, service } = project;
  // Every command here comes from a client that may drive Studio on the host, unless said.
  const run = (command: NightshiftCommand, hostAccess = true) =>
    service.execute(command, { hostAccess }).pipe(Effect.map((result) => enabled(result.state)));
  const luau = () =>
    fs.readFileString(log).pipe(
      Effect.map((text) =>
        text
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Request)
          .filter((request) => request.params?.name === "execute_luau"),
      ),
    );
  yield* run({ type: "enable", projectId, name: "Heist" });
  yield* run({
    type: "connectStudio",
    projectId,
    command: { command: process.execPath, args: [FAKE, scenarioFile] },
  });
  yield* run({ type: "bindStudio", projectId, studioId: GAME_ID });
  return { ...project, run, luau, writeScenario };
});

const pickup = (state: Extract<NightshiftProjectState, { enabled: true }>) =>
  state.latestByCheck.find((run) => run.ruleId === "earliest-pickup")!;

const setTarget = (projectId: NightshiftCommand["projectId"]) =>
  ({
    type: "updateRule",
    projectId,
    id: "earliest-pickup",
    params: { minimumSeconds: 25 },
  }) as const satisfies NightshiftCommand;

it.layer(layerTest)("Nightshift path script", (it) => {
  it.effect("never runs while off; once on, measures once per check run and can pass", () =>
    Effect.gen(function* () {
      const { projectId, run, luau, readText, file } = yield* started("paths-measure");
      const fs = yield* FileSystem.FileSystem;
      yield* run({ type: "captureScene", projectId });
      yield* run(setTarget(projectId));
      const off = yield* run({ type: "runChecks", projectId });
      // A straight line of 22.5 s cannot reach the 25 s goal; it fails, never passes.
      expect(pickup(off)).toMatchObject({
        estimateKind: "straight-line-lower-bound",
        state: "fail",
      });
      expect(yield* luau()).toEqual([]);
      expect(yield* fs.exists(file("path-script-log.jsonl"))).toBe(false);

      const on = yield* run({ type: "setPathScript", projectId, allow: true });
      expect(on.project.allowPathScript).toBe(true);
      const measured = yield* run({ type: "runChecks", projectId });
      const calls = yield* luau();
      expect(calls).toHaveLength(1);
      expect(calls[0]!.params!.arguments).toEqual({
        code: (
          buildFixedScript("paths", {
            pairs: [[0, 3, 0, 200, 1, 300]],
            agentRadius: 2,
            agentHeight: 5,
          }) as { code: string }
        ).code,
        datamodel_type: "Edit",
        studio_id: GAME_ID,
      });
      // The stand-in's path is a quarter longer than the straight line: about 28.2 s.
      const result = pickup(measured);
      expect(result).toMatchObject({
        estimateKind: "pathfinding",
        state: "pass",
        walkSpeed: 16,
        geometryDigest: "12-0000abcd-0000ef01",
        value: expect.closeTo((Math.hypot(200, -2, 300) * 1.25) / 16, 3),
        path: [
          [0, 3, 0],
          [200, 1, 300],
        ],
      });
      expect(measured.mapCheck).toMatchObject({ digest: "12-0000abcd-0000ef01", parts: 12 });

      // Nothing changed: nothing is sent again.
      yield* run({ type: "runChecks", projectId });
      expect(yield* luau()).toHaveLength(1);
      const logged = (yield* readText("path-script-log.jsonl")).trim().split("\n");
      expect(logged.map((line) => JSON.parse(line))).toMatchObject([
        { script: "paths", pairs: 1, result: "ok", session: GAME_ID, statuses: ["Success"] },
      ]);

      // Turned off: straight lines again, and nothing is sent.
      yield* run({ type: "setPathScript", projectId, allow: false });
      const offAgain = yield* run({ type: "runChecks", projectId });
      expect(offAgain.project.allowPathScript).toBeUndefined();
      expect(pickup(offAgain).estimateKind).toBe("straight-line-lower-bound");
      expect(yield* luau()).toHaveLength(1);
    }).pipe(Effect.scoped, TestClock.withLive),
  );

  it.effect("marks pathfinding results stale when the walls change, until measured again", () =>
    Effect.gen(function* () {
      const { projectId, run, luau, writeScenario } = yield* started("paths-walls");
      yield* run({ type: "captureScene", projectId });
      yield* run(setTarget(projectId));
      yield* run({ type: "setPathScript", projectId, allow: true });
      const measured = yield* run({ type: "runChecks", projectId });
      const first = pickup(measured);

      // The same parts: the result stays current.
      const same = yield* run({ type: "checkMapChanges", projectId });
      expect(same.invalidations.filter((i) => i.dependency === "walls")).toEqual([]);
      expect(effectiveState(first, same.sceneRevision!, same)).toBe("pass");

      yield* writeScenario({ digest: "13-0000abce-0000ef02" });
      const changed = yield* run({ type: "checkMapChanges", projectId });
      expect(yield* luau()).toHaveLength(3);
      // Map checks send no paths at all.
      expect(fixedScriptKind(String((yield* luau())[2]!.params!.arguments!.code))).toBe("paths");
      expect(changed.invalidations[0]).toMatchObject({ dependency: "walls", by: "path-script" });
      expect(staleCause(first, changed.sceneRevision!, changed)).toBe("walls");
      expect(effectiveState(first, changed.sceneRevision!, changed)).toBe("stale");
      expect(changed.mapCheck?.digest).toBe("13-0000abce-0000ef02");

      // Running the checks measures again, and the new result is current.
      const again = yield* run({ type: "runChecks", projectId });
      expect(yield* luau()).toHaveLength(4);
      const fresh = pickup(again);
      expect(fresh.id).not.toBe(first.id);
      expect(effectiveState(fresh, again.sceneRevision!, again)).toBe("pass");
    }).pipe(Effect.scoped, TestClock.withLive),
  );

  it.effect("refuses in Play mode, unbound, without the scope, on a sample, or while off", () =>
    Effect.gen(function* () {
      const { projectId, run, luau, writeScenario, service } = yield* started("paths-refusals");
      const failure = (command: NightshiftCommand) =>
        service.execute(command, { hostAccess: true }).pipe(Effect.flip);
      yield* run({ type: "captureScene", projectId });
      yield* run(setTarget(projectId));
      expect(yield* failure({ type: "checkMapChanges", projectId })).toMatchObject({
        reason: "invalid-input",
      });
      yield* run({ type: "setPathScript", projectId, allow: true });

      // Without the scope to drive Studio, nothing is sent and the bound says why.
      const noScope = yield* run({ type: "runChecks", projectId }, false);
      expect(pickup(noScope)).toMatchObject({ estimateKind: "straight-line-lower-bound" });
      expect(pickup(noScope).missing).toContain(
        "Roblox pathfinding was not run: this connection may not drive Studio on the host",
      );

      // Play mode: refused with the reason, logged, and the straight line kept.
      yield* writeScenario({
        studios: [{ ...GAME, mode: "Play" }],
        states: { [GAME_ID]: studioState("Play", "Client, Server") },
      });
      const play = yield* run({ type: "runChecks", projectId });
      expect(pickup(play).estimateKind).toBe("straight-line-lower-bound");
      expect(pickup(play).missing.join(" ")).toContain("Paths are measured only in Edit mode");
      expect(yield* failure({ type: "checkMapChanges", projectId })).toMatchObject({
        reason: "studio-failed",
      });
      yield* writeScenario();

      // Unbound: nothing to measure in.
      yield* run({ type: "unbindStudio", projectId });
      const unbound = yield* run({ type: "runChecks", projectId });
      expect(pickup(unbound).missing).toContain(
        "Roblox pathfinding was not run: no Studio place is bound to this project",
      );
      expect(yield* failure({ type: "checkMapChanges", projectId })).toMatchObject({
        reason: "binding-stale",
      });

      // A sample is never measured in Studio.
      yield* run({ type: "bindStudio", projectId, studioId: GAME_ID });
      const sample = yield* run({ type: "loadSample", projectId });
      expect(pickup(sample).estimateKind).toBe("navigable-estimate");
      yield* run({ type: "runChecks", projectId });

      expect(yield* luau()).toEqual([]);
    }).pipe(Effect.scoped, TestClock.withLive),
  );

  it.effect("fails a check with no walkable path, and refuses a reply it cannot read", () =>
    Effect.gen(function* () {
      const { projectId, run, writeScenario } = yield* started("paths-replies");
      yield* run({ type: "captureScene", projectId });
      yield* run(setTarget(projectId));
      yield* writeScenario({ pathStatuses: ["NoPath"] });
      const none = yield* run({ type: "setPathScript", projectId, allow: true }).pipe(
        Effect.andThen(run({ type: "runChecks", projectId })),
      );
      expect(pickup(none)).toMatchObject({ estimateKind: "pathfinding", state: "fail" });
      expect(pickup(none).summary).toContain("No walkable path found");

      // A reply without Nightshift's markers is not read; the straight line is kept.
      yield* writeScenario({ raw: { execute_luau: "<b>done</b>" } });
      yield* run({ type: "addRule", projectId, id: "pair", kind: "pair-escape", title: "Pair" });
      const garbled = yield* run({ type: "runChecks", projectId });
      expect(pickup(garbled).estimateKind).toBe("straight-line-lower-bound");
      expect(pickup(garbled).missing.join(" ")).toContain('Studio sent: "<b>done</b>"');
    }).pipe(Effect.scoped, TestClock.withLive),
  );
});
