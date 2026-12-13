import { describe, expect, it } from "@effect/vitest";
import {
  ProjectId,
  ThreadId,
  type NightshiftChangeRecord,
  type NightshiftCheckRun,
} from "@t3tools/contracts";
import { effectiveState } from "@t3tools/shared/nightshift/checks";
import { ZOO_SAMPLE_FIXTURE } from "@t3tools/shared/nightshift/fixture";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { enabled, layerTest, setup, startService } from "./NightshiftService.testkit.ts";

const PICKUP_RULE = "earliest-pickup";
const CHANGE_ID = "zoo-sample.proposed-move";

it.layer(layerTest)("NightshiftService", (it) => {
  describe("the fixture loop on disk", () => {
    it.effect("enables, measures, applies, re-measures, reverts and survives a restart", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const {
          root,
          projectId: PROJECT_ID,
          service,
          file,
          execute,
          failure,
          snapshot,
        } = yield* setup("loop");
        const readJson = (relative: string) =>
          fs.readFileString(file(relative)).pipe(Effect.map((text): unknown => JSON.parse(text)));
        const minuteLater = TestClock.adjust("1 minute");

        // 1. Opt-in: nothing exists until enabled.
        expect(yield* snapshot()).toEqual({ enabled: false });
        expect(yield* fs.exists(path.join(root, ".nightshift"))).toBe(false);
        expect((yield* failure({ type: "runChecks", projectId: PROJECT_ID })).reason).toBe(
          "not-enabled",
        );
        const fresh = enabled(
          yield* execute({ type: "enable", projectId: PROJECT_ID, name: "Heist" }),
        );
        expect(fresh.scene).toBeNull();
        expect(fresh.project.focus).toBe("full-rebuild");
        expect(fresh.recommendations[0]?.key).toBe("setup:no-scene");
        expect(yield* fs.readFileString(file(".gitignore"))).toBe(
          "media/\ncache/\ntrash/\nexports/\nlease.json\ncontext-log.json\nplaytests/*.log.jsonl\nscenes/history/\nscenes/*/views/\nruns/index.json\nmodels/*/versions/*/views/\nsandbox-log.jsonl\npath-script-log.jsonl\n",
        );
        expect((yield* failure({ type: "runChecks", projectId: PROJECT_ID })).reason).toBe(
          "no-scene",
        );

        // 2. The sample's east jewel misses the goal, measured from geometry.
        yield* minuteLater;
        const loaded = enabled(yield* execute({ type: "loadSample", projectId: PROJECT_ID }));
        expect(loaded.recommendations[0]).toMatchObject({
          key: `check:${PICKUP_RULE}:east`,
          tier: "goal-blocker",
          title: "The east jewel is reachable in 12.4 s. Your goal is at least 25 s.",
        });
        expect(
          loaded.runs
            .filter((run) => !run.ruleId.endsWith("earliest-pickup"))
            .map((run) => [run.ruleId, run.state]),
        ).toEqual(
          expect.arrayContaining([
            ["vent-continuity", "unknown"],
            ["guard-sightline", "unknown"],
          ]),
        );
        const originalScene = yield* fs.readFileString(file("scenes/zoo-sample.json"));
        const originalRuns = loaded.runs;

        // 3. A change planned against an old revision is refused; the right one applies.
        yield* minuteLater;
        const stale = yield* failure({
          type: "applyChange",
          projectId: PROJECT_ID,
          changeId: CHANGE_ID,
          expectedRevision: "not-the-revision",
        });
        expect(stale.reason).toBe("stale-change");
        expect(yield* fs.readFileString(file("scenes/zoo-sample.json"))).toBe(originalScene);

        const firstSnapshot = yield* Deferred.make<void>();
        const pushed = yield* service.subscribe(PROJECT_ID).pipe(
          Stream.tap(() => Deferred.succeed(firstSnapshot, undefined)),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Deferred.await(firstSnapshot);
        const applied = enabled(
          yield* execute({
            type: "applyChange",
            projectId: PROJECT_ID,
            changeId: CHANGE_ID,
            expectedRevision: loaded.sceneRevision!,
          }),
        );
        expect(enabled((yield* Fiber.join(pushed))[1]!)).toEqual(applied);
        expect(applied.sceneRevision).not.toBe(loaded.sceneRevision);
        expect(originalRuns.map((run) => effectiveState(run, applied.sceneRevision!))).toEqual(
          originalRuns.map(() => "stale"),
        );
        expect(applied.recommendations[0]).toMatchObject({
          tier: "untested-change",
          key: `change:${CHANGE_ID}:untested`,
        });

        // 4. Re-measuring passes from the moved geometry; history is untouched.
        yield* minuteLater;
        const measured = enabled(yield* execute({ type: "runChecks", projectId: PROJECT_ID }));
        const pickup = measured.runs.find(
          (run) => run.ruleId === PICKUP_RULE && run.sceneRevision === measured.sceneRevision,
        );
        const [spawn, bridge] = [
          ZOO_SAMPLE_FIXTURE.points.spawn!,
          ZOO_SAMPLE_FIXTURE.points.bridge!,
        ];
        const [x, z] = ZOO_SAMPLE_FIXTURE.proposedMove!.to;
        expect(pickup?.state).toBe("pass");
        expect(pickup?.value).toBeCloseTo(
          (Math.hypot(bridge[0] - spawn[0], bridge[1] - spawn[1]) +
            Math.hypot(x - bridge[0], z - bridge[1])) /
            ZOO_SAMPLE_FIXTURE.speed +
            ZOO_SAMPLE_FIXTURE.pickupSeconds,
          10,
        );
        for (const run of originalRuns) {
          expect(yield* readJson(`runs/${run.id}.json`)).toEqual(run);
        }

        // 5. Reverting restores the original scene through the stored inverse.
        yield* minuteLater;
        const reverted = enabled(
          yield* execute({ type: "revertChange", projectId: PROJECT_ID, changeId: CHANGE_ID }),
        );
        expect(reverted.changes.find((r) => r.change.id === CHANGE_ID)).toMatchObject({
          status: "reverted",
          restoreVerified: true,
        });
        expect(yield* readJson("scenes/zoo-sample.json")).toEqual(JSON.parse(originalScene));
        // The original evidence is current again: the restored revision is the one it measured.
        expect(
          originalRuns.map((run) => effectiveState(run, reverted.sceneRevision!, reverted)),
        ).toEqual(originalRuns.map((run) => run.state));
        // They represent their checks again, ahead of the newer runs of the moved layout: the
        // east jewel's original miss is the decision again, and Checks shows the original states.
        const originalPickup = originalRuns.find((run) => run.ruleId === PICKUP_RULE)!;
        expect(reverted.recommendations[0]).toMatchObject({
          key: `check:${PICKUP_RULE}:east`,
          tier: "goal-blocker",
          runIds: [originalPickup.id],
        });
        expect(
          reverted.latestByCheck
            .map((run) => [run.id, effectiveState(run, reverted.sceneRevision!, reverted)])
            .sort(),
        ).toEqual(originalRuns.map((run) => [run.id, run.state]).sort());

        // 6. A restart reads the same state back from disk.
        const restarted = yield* startService;
        expect(yield* snapshot(restarted)).toEqual(reverted);

        // 7. Corrupt records are reported, never fatal, never rewritten.
        yield* fs.writeFileString(file(`runs/${originalRuns[0]!.id}.json`), "{");
        yield* fs.writeFileString(file("scenes/zoo-sample.json"), '{"id": 1}');
        const damaged = enabled(yield* snapshot());
        expect(damaged.problems.map((problem) => problem.path).sort()).toEqual([
          `.nightshift/runs/${originalRuns[0]!.id}.json`,
          ".nightshift/scenes/zoo-sample.json",
        ]);
        expect(damaged.recommendations[0]?.tier).toBe("data-loss");
        expect(yield* fs.readFileString(file("scenes/zoo-sample.json"))).toBe('{"id": 1}');

        // 8. Bad input is refused before anything touches the disk.
        const unknownProject = ProjectId.make("project-missing");
        expect((yield* failure({ type: "runChecks", projectId: unknownProject })).reason).toBe(
          "project-not-found",
        );
        expect(
          (yield* failure({ type: "revertChange", projectId: PROJECT_ID, changeId: "../x" }))
            .reason,
        ).toBe("invalid-id");
      }),
    );

    it.effect("writes only by the ids it read by, refusing records named differently inside", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, projectId, file, readText, execute, failure, snapshot } =
          yield* setup("tamper");
        yield* execute({ type: "enable", projectId, name: "Heist" });
        const loaded = enabled(yield* execute({ type: "loadSample", projectId }));
        const runId = loaded.runs[0]!.id;
        const runBefore = yield* readText(`runs/${runId}.json`);
        const record = JSON.parse(yield* readText(`changes/${CHANGE_ID}.json`));
        const planted = { ...record, change: { ...record.change, id: `../runs/${runId}` } };
        yield* fs.writeFileString(file("changes/foo.json"), JSON.stringify(planted));

        const refused = yield* failure({
          type: "applyChange",
          projectId,
          changeId: "foo",
          expectedRevision: loaded.sceneRevision!,
        });
        expect(refused.reason).toBe("storage");

        const scene = JSON.parse(yield* readText("scenes/zoo-sample.json"));
        yield* fs.writeFileString(
          file("scenes/zoo-sample.json"),
          JSON.stringify({ ...scene, id: "../../x" }),
        );
        expect(
          (yield* failure({
            type: "applyChange",
            projectId,
            changeId: CHANGE_ID,
            expectedRevision: loaded.sceneRevision!,
          })).reason,
        ).toBe("stale-change");

        expect(yield* readText(`runs/${runId}.json`)).toBe(runBefore);
        expect(yield* fs.exists(path.join(root, "x.json"))).toBe(false);
        expect(yield* fs.exists(file("x.json"))).toBe(false);
        expect(JSON.parse(yield* readText(`changes/${CHANGE_ID}.json`)).status).toBe("proposed");
        expect(
          enabled(yield* snapshot())
            .problems.map((problem) => problem.path)
            .sort(),
        ).toEqual([".nightshift/changes/foo.json", ".nightshift/scenes/zoo-sample.json"]);
      }),
    );

    it.effect("reports unreadable files and a corrupt project.json without overwriting", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { projectId, file, readText, execute, failure, snapshot } = yield* setup("damaged");
        yield* execute({ type: "enable", projectId, name: "Heist" });
        yield* execute({ type: "loadSample", projectId });

        // A folder where a run file belongs cannot be read; the snapshot still arrives.
        yield* fs.makeDirectory(file("runs/unreadable.json"));
        expect(enabled(yield* snapshot()).problems).toEqual([
          { path: ".nightshift/runs/unreadable.json", reason: "Could not be read." },
        ]);

        yield* fs.writeFileString(file("project.json"), "{");
        expect(yield* snapshot()).toEqual({ enabled: false });
        for (const command of [
          { type: "runChecks", projectId },
          { type: "enable", projectId, name: "Other" },
        ] as const) {
          const error = yield* failure(command);
          expect(error.reason).toBe("storage");
          expect(error.detail).toMatch(/^project\.json could not be read: /);
        }
        expect(yield* readText("project.json")).toBe("{");
      }),
    );

    it.effect("pins, snoozes, dismisses and clears, and keeps data across disable", () =>
      Effect.gen(function* () {
        const { projectId, execute, snapshot } = yield* setup("overrides");
        yield* execute({ type: "enable", projectId, name: "Heist" });
        const loaded = enabled(yield* execute({ type: "loadSample", projectId }));
        const [pickup, guard, vent] = loaded.recommendations.map((r) => r.key);
        const override = (key: string, state: "pinned" | "snoozed" | "dismissed" | "clear") =>
          execute({
            type: "setRecommendationOverride",
            projectId,
            key: key!,
            state,
            ...(state === "snoozed" ? { until: "2027-01-01T00:00:00.000Z" } : {}),
          }).pipe(Effect.map(enabled));

        expect((yield* override(vent!, "pinned")).recommendations[0]).toMatchObject({
          key: vent,
          override: "pinned",
        });
        yield* override(pickup!, "snoozed");
        const hidden = yield* override(guard!, "dismissed");
        expect(hidden.hiddenRecommendationCount).toBe(2);
        expect(hidden.hiddenRecommendations.map((r) => r.key)).toEqual([guard, pickup].sort());
        expect(hidden.recommendations.map((r) => r.key)).toEqual([vent]);

        yield* override(vent!, "clear");
        yield* override(pickup!, "clear");
        const cleared = yield* override(guard!, "clear");
        expect(cleared.overrides).toEqual({});
        expect(cleared.hiddenRecommendations).toEqual([]);
        expect(cleared.recommendations.map((r) => r.key)).toEqual([pickup, guard, vent]);

        yield* override(vent!, "pinned");
        const before = enabled(yield* snapshot());
        expect(yield* execute({ type: "disable", projectId })).toEqual({ enabled: false });
        const after = enabled(yield* execute({ type: "enable", projectId, name: "Ignored" }));
        expect({ ...after, project: { ...after.project, updatedAt: "" } }).toEqual({
          ...before,
          project: { ...before.project, updatedAt: "" },
        });
      }),
    );

    it.effect("puts the scene back when the change record cannot be written", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        let failRecordWrites = false;
        const flaky = FileSystem.FileSystem.of({
          ...fs,
          rename: (from, to) =>
            failRecordWrites && to.includes("changes")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "Unknown",
                    module: "FileSystem",
                    method: "rename",
                    pathOrDescriptor: to,
                  }),
                )
              : fs.rename(from, to),
        });
        const { projectId, readText, execute, failure } = yield* setup("rollback", {
          fileSystem: flaky,
        });
        yield* execute({ type: "enable", projectId, name: "Heist" });
        const loaded = enabled(yield* execute({ type: "loadSample", projectId }));
        const sceneBefore = yield* readText("scenes/zoo-sample.json");
        const recordBefore = yield* readText(`changes/${CHANGE_ID}.json`);

        failRecordWrites = true;
        const error = yield* failure({
          type: "applyChange",
          projectId,
          changeId: CHANGE_ID,
          expectedRevision: loaded.sceneRevision!,
        });
        expect(error.reason).toBe("storage");
        expect(yield* readText("scenes/zoo-sample.json")).toBe(sceneBefore);
        expect(yield* readText(`changes/${CHANGE_ID}.json`)).toBe(recordBefore);
      }),
    );
  });

  describe("records beyond the fixture loop", () => {
    it.effect("reads rules and runs recorded under scene-prefixed ids as the same rules", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { projectId, file, readText, execute, snapshot } = yield* setup("migrate");
        yield* execute({ type: "enable", projectId, name: "Heist" });
        const loaded = enabled(yield* execute({ type: "loadSample", projectId }));
        const prefixed = (id: string) => `zoo-sample:${id}`;
        const rules = JSON.parse(yield* readText("rules.json"));
        yield* fs.writeFileString(
          file("rules.json"),
          // As the sample wrote them before goals carried a source.
          JSON.stringify(
            rules.map((rule: { id: string; designGoal: { text: string } }) => ({
              ...rule,
              id: prefixed(rule.id),
              designGoal: { text: rule.designGoal.text },
            })),
          ),
        );
        const oldOverrides = JSON.stringify({
          [`check:zoo-sample:${PICKUP_RULE}:east`]: {
            state: "dismissed",
            updatedAt: "2026-12-12T00:00:00.000Z",
          },
        });
        yield* fs.writeFileString(file("overrides.json"), oldOverrides);
        const pickup = loaded.runs.find((run) => run.ruleId === PICKUP_RULE)!;
        const oldRun = JSON.stringify({ ...pickup, ruleId: prefixed(PICKUP_RULE) });
        yield* fs.writeFileString(file(`runs/${pickup.id}.json`), oldRun);

        const migrated = enabled(yield* snapshot());
        expect(migrated.rules.map((rule) => rule.id)).toEqual([
          "earliest-pickup",
          "vent-continuity",
          "guard-sightline",
        ]);
        expect(migrated.runs.find((run) => run.id === pickup.id)?.ruleId).toBe(PICKUP_RULE);
        expect(migrated.rules.every((rule) => rule.designGoal.source === "sample")).toBe(true);
        // The dismissal saved under the old key still hides the pickup; the file is not rewritten.
        expect(migrated.hiddenRecommendations.map((r) => r.key)).toEqual([
          `check:${PICKUP_RULE}:east`,
        ]);
        expect(Object.keys(migrated.overrides)).toEqual([`check:${PICKUP_RULE}:east`]);
        expect(yield* readText("overrides.json")).toBe(oldOverrides);
        // Old runs stay as written; new ones use the plain id.
        expect(yield* readText(`runs/${pickup.id}.json`)).toBe(oldRun);
        const rerun = enabled(yield* execute({ type: "runChecks", projectId }));
        expect(new Set(rerun.runs.map((run) => run.ruleId))).toEqual(
          new Set(["earliest-pickup", "vent-continuity", "guard-sightline"]),
        );
      }),
    );

    it.effect("imports a fixture, refuses malformed text unchanged, and exports the project", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, projectId, file, execute, failure } = yield* setup("import");
        yield* execute({ type: "enable", projectId, name: "Heist" });

        const refused = yield* failure({ type: "importScene", projectId, json: "{" });
        expect(refused).toMatchObject({
          reason: "invalid-import",
          detail: "The text is not valid JSON.",
        });
        expect(yield* fs.exists(file("scenes"))).toBe(false);

        const imported = enabled(
          yield* execute({
            type: "importScene",
            projectId,
            json: JSON.stringify(ZOO_SAMPLE_FIXTURE),
          }),
        );
        // The kit's fixture stays a fixture, so its proposed change can be applied.
        expect(imported.scene).toMatchObject({
          id: "imported",
          source: "fixture",
          sample: true,
        });
        const applied = enabled(
          yield* execute({
            type: "applyChange",
            projectId,
            changeId: "imported.proposed-move",
            expectedRevision: imported.sceneRevision!,
          }),
        );
        expect(applied.changes[0]?.status).toBe("applied");
        yield* execute({ type: "revertChange", projectId, changeId: "imported.proposed-move" });
        expect(imported.runs.every((run) => run.sceneRevision === imported.sceneRevision)).toBe(
          true,
        );
        expect(imported.runs.length).toBeGreaterThan(0);

        const result = yield* (yield* startService).execute({ type: "exportProject", projectId });
        expect(result.exportPath).toMatch(/^\.nightshift\/exports\/\w+\/nightshift-export\.json$/);
        const exported = JSON.parse(yield* fs.readFileString(path.join(root, result.exportPath!)));
        expect(Object.keys(exported).sort()).toEqual(
          ["changes", "config", "exportedAt", "rules", "runs", "scene", "schemaVersion"].sort(),
        );
        expect(exported.scene.id).toBe("imported");
        const exportedText = yield* fs.readFileString(path.join(root, result.exportPath!));

        // The export goes back in: focus, rules, scene, changes and runs with their own ids.
        const other = yield* setup("import-export");
        yield* other.execute({ type: "enable", projectId: other.projectId, name: "Copy" });
        const restoredState = enabled(
          yield* other.execute({
            type: "importScene",
            projectId: other.projectId,
            json: exportedText,
          }),
        );
        expect(restoredState.scene?.id).toBe("imported");
        expect(restoredState.sceneRevision).toBe(imported.sceneRevision);
        expect(restoredState.rules).toEqual(exported.rules);
        expect(restoredState.changes.map((c) => [c.change.id, c.status])).toEqual(
          exported.changes.map((c: NightshiftChangeRecord) => [c.change.id, c.status]),
        );
        const restoredRun = JSON.parse(
          yield* other.readText(`runs/${exported.runs[0].id}.json`),
        ) as NightshiftCheckRun;
        expect(restoredRun).toMatchObject({
          source: exported.runs[0].source,
          sample: exported.runs[0].sample,
          evidence: expect.arrayContaining([{ kind: "note", ref: "Imported from an export" }]),
        });
        // Again: nothing already on record is rewritten.
        yield* other.execute({
          type: "importScene",
          projectId: other.projectId,
          json: exportedText,
        });
        expect(JSON.parse(yield* other.readText(`runs/${exported.runs[0].id}.json`))).toEqual(
          restoredRun,
        );
        // A malformed export changes nothing; a different scene under the same id is refused.
        const rulesText = yield* other.readText("rules.json");
        const broken = yield* other.failure({
          type: "importScene",
          projectId: other.projectId,
          json: JSON.stringify({ ...exported, rules: [{ id: 1 }] }),
        });
        expect(broken.reason).toBe("invalid-import");
        const moved = {
          ...exported,
          scene: {
            ...exported.scene,
            objects: exported.scene.objects.map((o: { position: [number, number] }) => ({
              ...o,
              position: [o.position[0] + 1, o.position[1]],
            })),
          },
          rules: [],
        };
        expect(
          (yield* other.failure({
            type: "importScene",
            projectId: other.projectId,
            json: JSON.stringify(moved),
          })).detail,
        ).toBe('A different scene "imported" is already on record. Nothing was imported.');
        expect(yield* other.readText("rules.json")).toBe(rulesText);
      }),
    );

    it.effect("lends Studio writes to one thread at a time, for 30 minutes", () =>
      Effect.gen(function* () {
        const { projectId, service, execute } = yield* setup("lease");
        yield* execute({ type: "enable", projectId, name: "Heist" });
        const alpha = ThreadId.make("thread-alpha");
        const beta = ThreadId.make("thread-beta");
        const held = enabled(
          (yield* service.execute(
            { type: "studioLease", projectId, action: "acquire", threadId: alpha },
            { threadTitle: "Alpha" },
          )).state,
        );
        expect(held.lease).toMatchObject({ threadId: alpha, threadTitle: "Alpha" });

        const conflict = yield* service
          .submit(
            projectId,
            { kind: "lease", action: "acquire" },
            { threadId: beta, threadTitle: "Beta" },
          )
          .pipe(Effect.flip);
        expect(conflict.reason).toBe("lease-held");
        expect(conflict.detail).toContain('"Alpha" (thread thread-alpha)');
        // An agent cannot release another thread's lease; the person in the app can.
        expect(
          (yield* service
            .submit(
              projectId,
              { kind: "lease", action: "release" },
              { threadId: beta, threadTitle: "Beta" },
            )
            .pipe(Effect.flip)).reason,
        ).toBe("lease-held");

        yield* TestClock.adjust("31 minutes");
        const taken = yield* service.submit(
          projectId,
          { kind: "lease", action: "acquire" },
          { threadId: beta, threadTitle: "Beta" },
        );
        expect(enabled(taken.state).lease?.threadId).toBe(beta);
        expect(taken.message).toContain("You hold the Studio lease until");

        const released = enabled(
          yield* execute({ type: "studioLease", projectId, action: "release", threadId: alpha }),
        );
        // The person released Beta's lease from the app.
        expect(released.lease).toBeNull();
      }),
    );

    it.effect("refuses to disconnect Studio for a project that has not enabled Nightshift", () =>
      Effect.gen(function* () {
        const { projectId, failure } = yield* setup("disconnect");
        expect((yield* failure({ type: "disconnectStudio", projectId })).reason).toBe(
          "not-enabled",
        );
      }),
    );

    it.effect("gives a real scene no target, and marks the sample's target as the sample's", () =>
      Effect.gen(function* () {
        const realScene = (id: string) =>
          JSON.stringify({
            schemaVersion: 1,
            id,
            venue: "Gallery",
            source: "studio-native",
            sample: false,
            units: "studs",
            speed: 16,
            capturedAt: "2026-12-12T00:00:00.000Z",
            objects: [
              {
                id: "spawn",
                name: "Spawn",
                role: "spawn",
                position: [0, 0],
                elevation: 0,
                basis: "observed",
              },
              {
                id: "jewel",
                name: "Jewel",
                role: "jewel",
                position: [80, 0],
                elevation: 0,
                basis: "observed",
              },
            ],
            edges: [],
            gaps: [],
          });

        // A fresh project: the rules have no target, and the measured time is still shown.
        const fresh = yield* setup("real-target");
        yield* fresh.execute({ type: "enable", projectId: fresh.projectId, name: "Gallery" });
        const real = enabled(
          yield* fresh.execute({
            type: "importScene",
            projectId: fresh.projectId,
            json: realScene("gallery"),
          }),
        );
        expect(real.rules[0]).toMatchObject({
          params: {},
          designGoal: { text: "Earliest legal jewel pickup: no target set yet" },
        });
        expect(real.runs.find((run) => run.ruleId === PICKUP_RULE)).toMatchObject({
          state: "unknown",
          value: 5,
          missing: ["A target for this check: set one in the rule or import your design brief"],
        });
        expect(real.recommendations.find((r) => r.action.ruleId === PICKUP_RULE)).toMatchObject({
          tier: "polish",
          action: { kind: "set-target" },
        });

        // The sample's rules stay the user's file, but read as the sample's target on a real scene.
        const sampled = yield* setup("sample-target");
        yield* sampled.execute({ type: "enable", projectId: sampled.projectId, name: "Gallery" });
        yield* sampled.execute({ type: "loadSample", projectId: sampled.projectId });
        const rulesBefore = yield* sampled.readText("rules.json");
        const held = enabled(
          yield* sampled.execute({
            type: "importScene",
            projectId: sampled.projectId,
            json: realScene("gallery"),
          }),
        );
        expect(yield* sampled.readText("rules.json")).toBe(rulesBefore);
        expect(held.recommendations[0]).toMatchObject({
          tier: "goal-blocker",
          reason: expect.stringContaining(
            "Sample target, not your design goal: Earliest legal jewel pickup takes at least 25 seconds",
          ),
        });
      }),
    );

    it.effect("keeps a change's status when the same fixture is imported again", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { projectId, file, readText, execute } = yield* setup("reimport");
        yield* execute({ type: "enable", projectId, name: "Heist" });
        const json = JSON.stringify(ZOO_SAMPLE_FIXTURE);
        yield* execute({ type: "importScene", projectId, json });
        const path = "changes/imported.proposed-move.json";
        const record = JSON.parse(yield* readText(path));
        const reverted = JSON.stringify({ ...record, status: "reverted" });
        yield* fs.writeFileString(file(path), reverted);
        yield* execute({ type: "importScene", projectId, json });
        expect(yield* readText(path)).toBe(reverted);
      }),
    );
  });
});
