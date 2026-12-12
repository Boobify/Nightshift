import { expect, it } from "@effect/vitest";
import { ThreadId, type NightshiftCheckRun } from "@t3tools/contracts";
import { snapshotRuns } from "@t3tools/shared/nightshift/checks";
import { compareRuns } from "@t3tools/shared/nightshift/compare";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";

import { enabled, layerTest, setup } from "./NightshiftService.testkit.ts";

const minuteLater = TestClock.adjust("1 minute");
const caller = { threadId: ThreadId.make("thread-runs"), threadTitle: "Runs" };

const started = Effect.fn("NightshiftRunsTest.started")(function* (name: string) {
  const project = yield* setup(name);
  yield* project.execute({ type: "enable", projectId: project.projectId, name: "Heist" });
  yield* minuteLater;
  const loaded = enabled(
    yield* project.execute({ type: "loadSample", projectId: project.projectId }),
  );
  return { ...project, loaded };
});

const runFiles = Effect.fn("NightshiftRunsTest.runFiles")(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  return (yield* fs.readDirectory(dir)).filter((name) => name !== "index.json");
});

it.layer(layerTest)("Nightshift runs: latest per check, the index and change evidence", (it) => {
  it.effect("keeps a recorded pass above a newer placeholder and raises no regression", () =>
    Effect.gen(function* () {
      const { projectId, execute } = yield* started("placeholder");
      yield* minuteLater;
      const recorded = enabled(
        yield* execute({
          type: "recordObservation",
          projectId,
          observation: {
            ruleId: "vent-continuity",
            state: "pass",
            method: "manual",
            environment: "Studio Play solo",
            summary: "Crawled the vent both ways.",
            noEvidenceAcknowledged: true,
          },
        }),
      );
      const pass = recorded.runs[0]!;
      // Walk speed does not touch the vent, so the pass stays current; the rerun is a new batch.
      yield* minuteLater;
      yield* execute({ type: "invalidate", projectId, dependency: "tunables", reason: "Speed" });
      yield* minuteLater;
      const rerun = enabled(yield* execute({ type: "runChecks", projectId }));
      const vent = rerun.latestByCheck.filter((run) => run.ruleId === "vent-continuity");
      expect(vent.map((run) => run.id)).toEqual([pass.id]);
      expect(rerun.recommendations.map((r) => r.tier)).not.toContain("regression");
      expect(rerun.recommendations.map((r) => r.key)).not.toContain("check:vent-continuity");
    }),
  );

  it.effect("writes no new batch when nothing changed, and measures after an invalidation", () =>
    Effect.gen(function* () {
      const { projectId, service, file } = yield* started("skip");
      const before = yield* runFiles(file("runs"));
      yield* minuteLater;
      const again = yield* service.execute({ type: "runChecks", projectId });
      expect(again.alreadyMeasured).toBe(true);
      expect(yield* runFiles(file("runs"))).toEqual(before);

      yield* minuteLater;
      yield* service.execute({ type: "invalidate", projectId, dependency: "scripts", reason: "x" });
      yield* minuteLater;
      const measured = yield* service.execute({ type: "runChecks", projectId });
      expect(measured.alreadyMeasured).toBeUndefined();
      expect((yield* runFiles(file("runs"))).length).toBe(before.length * 2);
      // Turning a rule off changes what is measured.
      yield* minuteLater;
      yield* service.execute({
        type: "updateRule",
        projectId,
        id: "guard-sightline",
        enabled: false,
      });
      const fewer = yield* service.execute({ type: "runChecks", projectId });
      expect(fewer.alreadyMeasured).toBeUndefined();
    }),
  );

  it.effect("reads runs through an index it rebuilds, and opens only the runs it sends", () =>
    Effect.gen(function* () {
      const { projectId, execute, file, snapshot, loaded } = yield* started("index");
      const fs = yield* FileSystem.FileSystem;
      const index = JSON.parse(yield* fs.readFileString(file("runs/index.json")));
      expect(index.entries.map((entry: { id: string }) => entry.id).sort()).toEqual(
        loaded.runs.map((run) => run.id).sort(),
      );

      // Old results of another scene: kept on disk, never sent.
      const template = loaded.runs[0]!;
      const old = Array.from({ length: 120 }, (_, i): NightshiftCheckRun => ({
        ...template,
        id: `old-${String(i).padStart(3, "0")}`,
        sceneId: "retired",
        finishedAt: "2020-01-01T00:00:00.000Z",
      }));
      for (const run of old) {
        yield* fs.writeFileString(file(`runs/${run.id}.json`), JSON.stringify(run));
      }
      // Files the index does not name make it rebuild.
      const rebuilt = enabled(yield* snapshot());
      expect(rebuilt.problems).toEqual([]);
      expect(JSON.parse(yield* fs.readFileString(file("runs/index.json"))).entries).toHaveLength(
        old.length + loaded.runs.length,
      );
      // A run the snapshot does not send is not opened: damaging it reports nothing.
      yield* fs.writeFileString(file("runs/old-000.json"), "not json");
      expect(enabled(yield* snapshot()).problems).toEqual([]);
      // Without the index the folder is read again, and the damage is found.
      yield* fs.remove(file("runs/index.json"));
      expect(enabled(yield* snapshot()).problems).toEqual([
        { path: ".nightshift/runs/old-000.json", reason: "Not valid JSON." },
      ]);
      expect(yield* fs.exists(file("runs/index.json"))).toBe(true);
      // Run files are never rewritten by any of this.
      expect(JSON.parse(yield* fs.readFileString(file(`runs/${template.id}.json`)))).toEqual(
        template,
      );
      yield* execute({ type: "runChecks", projectId });
    }),
  );

  it.effect("sends every change's before and after runs, however many runs follow", () =>
    Effect.gen(function* () {
      const project = yield* setup("evidence");
      const { projectId, execute, service } = project;
      yield* execute({ type: "enable", projectId, name: "Heist" });
      yield* minuteLater;
      yield* execute({ type: "loadSample", projectId, sample: "five-jewel" });
      yield* minuteLater;
      const installed = enabled(
        yield* execute({ type: "installSuite", projectId, suite: "after-hours" }),
      );
      const revision = installed.sceneRevision!;
      const proposal = yield* service.submit(
        projectId,
        {
          kind: "proposal",
          change: {
            id: "move-east",
            sceneId: "five-jewel-sample",
            baseRevision: revision,
            title: "Move the east jewel",
            rationale: "Later pickup",
            proposedBy: "agent",
            createdAt: "2026-12-12T00:00:00.000Z",
            ops: [{ type: "move", objectId: "east", from: [240, 40], to: [300, 120] }],
          },
        },
        caller,
      );
      expect(proposal.message).toContain("move-east");
      yield* minuteLater;
      yield* execute({
        type: "applyChange",
        projectId,
        changeId: "move-east",
        expectedRevision: revision,
      });
      for (const reason of ["first rerun", "second rerun"]) {
        yield* minuteLater;
        yield* execute({ type: "invalidate", projectId, dependency: "scripts", reason });
        yield* minuteLater;
        yield* execute({ type: "runChecks", projectId });
      }
      const state = enabled(yield* project.snapshot());
      const before = installed.latestByCheck;
      // More runs than the snapshot's window: the before side is no longer among `runs`.
      expect(state.runs.some((run) => run.sceneRevision === revision)).toBe(false);
      const evidence = state.changeEvidence.find((entry) => entry.changeId === "move-east")!;
      expect([...evidence.before].sort()).toEqual(before.map((run) => run.id).sort());
      expect(evidence.after).toHaveLength(before.length);
      const carried = new Map(snapshotRuns(state).map((run) => [run.id, run]));
      const side = (ids: ReadonlyArray<string>) => ids.map((id) => carried.get(id)!);
      expect(side(evidence.after).every(Boolean)).toBe(true);
      const rows = compareRuns(side(evidence.before), side(evidence.after));
      expect(rows.filter((row) => row.verdict === "added" || row.verdict === "removed")).toEqual(
        [],
      );
    }),
  );

  it.effect("switches the active scene to any scene on record, and back to the sample", () =>
    Effect.gen(function* () {
      const { projectId, execute, failure } = yield* started("picker");
      yield* minuteLater;
      const five = enabled(yield* execute({ type: "loadSample", projectId, sample: "five-jewel" }));
      expect(five.scenes.map((scene) => [scene.id, scene.sample])).toEqual(
        expect.arrayContaining([
          ["zoo-sample", true],
          ["five-jewel-sample", true],
        ]),
      );
      // Loading the zoo sample again makes it active without resetting it.
      const zoo = enabled(yield* execute({ type: "loadSample", projectId }));
      expect(zoo.scene?.id).toBe("zoo-sample");
      const picked = enabled(
        yield* execute({ type: "setActiveScene", projectId, sceneId: "five-jewel-sample" }),
      );
      expect(picked.scene?.id).toBe("five-jewel-sample");
      expect(picked.latestByCheck.every((run) => run.sceneId === "five-jewel-sample")).toBe(true);
      expect(
        (yield* failure({ type: "setActiveScene", projectId, sceneId: "nowhere" })).reason,
      ).toBe("no-scene");
      expect((yield* failure({ type: "setActiveScene", projectId, sceneId: "../x" })).reason).toBe(
        "invalid-id",
      );
    }),
  );
});
