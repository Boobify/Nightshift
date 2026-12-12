// oxlint-disable effecttsgo/node-builtin-import -- a directory junction has no Effect FileSystem equivalent.
import * as NodeFSP from "node:fs/promises";

import { expect, it } from "@effect/vitest";
import type { NightshiftCheckRun, NightshiftCommand } from "@t3tools/contracts";
import { effectiveState, NO_SCRIPTS } from "@t3tools/shared/nightshift/checks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { enabled, layerTest, setup } from "./NightshiftService.testkit.ts";
import { parseGrepReply, readScripts } from "./nightshiftScripts.ts";
import type * as NightshiftStore from "./NightshiftStore.ts";

const FAKE = new URL("./testing/fakeStudioMcp.mjs", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1",
);
const S1 = "6f1c2b9e-0d3a-4c55-9a1e-111111111111";
const minuteLater = TestClock.adjust("1 minute");

const launch = (runs: ReadonlyArray<NightshiftCheckRun>, item: string) =>
  runs.find((run) => run.ruleId === `launch-${item}`);

const runFiles = Effect.fn("NightshiftScriptsTest.runFiles")(function* (dir: string) {
  return (yield* (yield* FileSystem.FileSystem).readDirectory(dir)).filter(
    (n) => n !== "index.json",
  );
});

/** An enabled project on the zoo sample with the After Hours suite (and so the Launch group). */
const started = Effect.fn("NightshiftScriptsTest.started")(function* (
  name: string,
  files: Record<string, string>,
) {
  const project = yield* setup(name);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const [relative, text] of Object.entries(files)) {
    yield* fs.makeDirectory(path.dirname(path.join(project.root, relative)), { recursive: true });
    yield* fs.writeFileString(path.join(project.root, relative), text);
  }
  const { projectId, execute } = project;
  yield* execute({ type: "enable", projectId, name: "Duel" });
  yield* execute({ type: "loadSample", projectId });
  return project;
});

it.layer(layerTest)("Nightshift launch checks: where the scripts come from", (it) => {
  it.effect(
    "reads Luau files on disk, skips vendored folders and junctions, and reruns only on change",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const outside = yield* fs.makeTempDirectoryScoped({ prefix: "nightshift-outside-" });
        yield* fs.writeFileString(
          path.join(outside, "Leak.luau"),
          "AnalyticsService:LogFunnelStepEvent(p)",
        );
        const project = yield* started("disk", {
          "src/server/Invite.server.luau": "-- invite\nSocialService:PromptGameInvite(player)\n",
          "Packages/_Index/vendor/Analytics.lua": "AnalyticsService:LogCustomEvent(p, 'x')",
          "node_modules/x/Funnel.luau": "AnalyticsService:LogOnboardingFunnelStepEvent(p, 1, 'a')",
        });
        yield* Effect.promise(() =>
          NodeFSP.symlink(outside, path.join(project.root, "linked"), "junction"),
        );
        const { projectId, execute, service, file } = project;
        yield* minuteLater;
        const state = enabled(
          yield* execute({ type: "installSuite", projectId, suite: "after-hours" }),
        );
        const invite = launch(state.latestByCheck, "invite-prompt")!;
        expect(invite.state).toBe("pass");
        expect(invite.method).toBe("static");
        expect(invite.summary).toMatch(
          /^Found in src\/server\/Invite\.server\.luau:2 \(1 match in 1 Luau file on disk\)/,
        );
        expect(invite.scriptsDigest).toMatch(/\S/);
        for (const item of ["custom-events", "onboarding-funnel", "funnel-events"]) {
          expect(launch(state.latestByCheck, item)?.state).toBe("fail");
        }
        expect(launch(state.latestByCheck, "two-thumbnails")).toMatchObject({
          state: "unknown",
          method: "manual",
        });

        const before = yield* runFiles(file("runs"));
        yield* minuteLater;
        expect((yield* service.execute({ type: "runChecks", projectId })).alreadyMeasured).toBe(
          true,
        );
        expect(yield* runFiles(file("runs"))).toEqual(before);

        yield* fs.writeFileString(
          path.join(project.root, "src/server/Funnel.server.luau"),
          "AnalyticsService:LogFunnelStepEvent(p, 'round', nil, 1, 'queue')",
        );
        yield* minuteLater;
        const changed = enabled(yield* execute({ type: "runChecks", projectId }));
        expect(launch(changed.latestByCheck, "funnel-events")?.state).toBe("pass");
        // The scene did not change, so the launch results are current; marking scripts makes them stale.
        yield* minuteLater;
        yield* execute({ type: "invalidate", projectId, dependency: "scripts", reason: "edit" });
        const marked = enabled(yield* service.status(projectId));
        const funnel = launch(marked.latestByCheck, "funnel-events")!;
        expect(effectiveState(funnel, marked.sceneRevision!, marked)).toBe("stale");
        expect(marked.recommendations.filter((r) => r.key.startsWith("launch:")).length).toBe(3);
      }),
  );

  it.effect(
    "searches the bound Studio place with script_grep when there are no files, only with host access",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "nightshift-grep-fake-" });
        const scenario = path.join(scratch, "scenario.json");
        const log = path.join(scratch, "log.jsonl");
        yield* fs.writeFileString(
          scenario,
          JSON.stringify({
            log,
            tools: ["list_roblox_studios", "get_studio_state", "script_grep"],
            studios: [{ id: S1, name: "Duel", file: "Duel.rbxl", mode: "Edit" }],
            grep: {
              PromptGameInvite: [
                "ServerScriptService.Lobby:3: -- PromptGameInvite once a round ends",
                "ServerScriptService.Lobby:4: SocialService:PromptGameInvite(player)",
              ].join("\n"),
            },
          }),
        );
        const project = yield* started("studio", {});
        const { projectId, service } = project;
        const run = (command: NightshiftCommand, hostAccess: boolean) =>
          service.execute(command, { hostAccess }).pipe(Effect.map((r) => enabled(r.state)));
        yield* run(
          {
            type: "connectStudio",
            projectId,
            command: { command: process.execPath, args: [FAKE, scenario] },
          },
          true,
        );
        yield* run({ type: "bindStudio", projectId, studioId: S1 }, true);

        yield* minuteLater;
        const blind = yield* run({ type: "installSuite", projectId, suite: "after-hours" }, false);
        expect(launch(blind.latestByCheck, "invite-prompt")).toMatchObject({
          state: "unknown",
          missing: [NO_SCRIPTS],
        });

        yield* minuteLater;
        const read = yield* run({ type: "runChecks", projectId }, true);
        const invite = launch(read.latestByCheck, "invite-prompt")!;
        expect(invite).toMatchObject({ state: "pass", method: "static", source: "studio-native" });
        expect(invite.summary).toMatch(
          /^Found in ServerScriptService\.Lobby:4 \(1 match in the bound Studio place\)/,
        );
        expect(launch(read.latestByCheck, "custom-events")?.missing).toEqual([
          "LogCustomEvent is not called anywhere in the scripts read (Studio place)",
        ]);
        const calls = (yield* fs.readFileString(log))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { params?: { name?: string; arguments?: unknown } })
          .filter((message) => message.params?.name === "script_grep");
        expect(calls[0]?.params?.arguments).toEqual({ query: expect.any(String), studio_id: S1 });

        yield* minuteLater;
        expect(
          (yield* service.execute({ type: "runChecks", projectId }, { hostAccess: true }))
            .alreadyMeasured,
        ).toBe(true);
      }),
  );

  it.effect("reads nothing with no files and no Studio, and caps the file list", () =>
    Effect.gen(function* () {
      const project = yield* setup("none");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const store = { fs, path } as unknown as Effect.Success<typeof NightshiftStore.make>;
      expect(yield* readScripts(store, project.root, null)).toEqual({
        source: "none",
        files: null,
        capped: false,
        hits: {},
      });
      for (const name of ["a.luau", "b.luau", "c.lua"]) {
        yield* fs.writeFileString(path.join(project.root, name), "LogCustomEvent()");
      }
      const capped = yield* readScripts(store, project.root, null, 2);
      expect(capped).toMatchObject({ source: "disk", files: 2, capped: true });
      expect(capped.hits.LogCustomEvent?.count).toBe(2);
    }),
  );
});

it("reads search replies as path:line lines or JSON rows, dropping anything else", () => {
  expect(parseGrepReply("Found 1 match\nServerScriptService.Main:12: LogCustomEvent(p)")).toEqual([
    { path: "ServerScriptService.Main", line: 12, text: "LogCustomEvent(p)" },
  ]);
  expect(parseGrepReply(JSON.stringify([{ script: "A.B", lineNumber: 2, content: "x" }]))).toEqual([
    { path: "A.B", line: 2, text: "x" },
  ]);
});
