import { describe, expect, it } from "@effect/vitest";
import type { NightshiftUserObservation } from "@t3tools/contracts";
import { effectiveState } from "@t3tools/shared/nightshift/checks";
import { compareRuns } from "@t3tools/shared/nightshift/compare";
import { designSha256 } from "@t3tools/shared/nightshift/designReference";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { enabled, layerTest, setup } from "./NightshiftService.testkit.ts";

const BRIEF = [
  "# AFTER HOURS — rebuild the whole game",
  "",
  "## The first three minutes are part of the game",
  "",
  "| 10 s | Responsive character |",
  "",
  "## Four places worth remembering",
  "",
  "Target at least 25 seconds to the earliest legal pickup.",
  "",
  "## Rebuild the physical game",
  "",
  "## Acceptance tests and final handoff",
  "",
].join("\n");

const minuteLater = TestClock.adjust("1 minute");

const started = Effect.fn("NightshiftChecksTest.started")(function* (name: string) {
  const project = yield* setup(name);
  yield* project.execute({ type: "enable", projectId: project.projectId, name: "Heist" });
  yield* minuteLater;
  const state = enabled(
    yield* project.execute({ type: "loadSample", projectId: project.projectId }),
  );
  return { ...project, loaded: state };
});

it.layer(layerTest)("Nightshift checks, observations and baselines", (it) => {
  describe("recordObservation", () => {
    it.effect("accepts a person's result only with what it needs, and stores it as theirs", () =>
      Effect.gen(function* () {
        const { projectId, execute, failure, readText } = yield* started("observe");
        const observation: NightshiftUserObservation = {
          ruleId: "vent-continuity",
          state: "pass",
          method: "manual",
          environment: "Studio Play solo",
          summary: "Crawled the vent both ways.",
        };
        const record = (o: NightshiftUserObservation) =>
          failure({ type: "recordObservation", projectId, observation: o });
        const refusals = yield* Effect.forEach(
          [
            observation,
            { ...observation, summary: " " },
            { ...observation, state: "fail" as const, estimateKind: "human-recording" as const },
            {
              ...observation,
              ruleId: "earliest-pickup",
              subjectId: "east",
              estimateKind: "straight-line-lower-bound" as const,
              value: 30,
              units: "s",
            },
            { ...observation, ruleId: "earliest-pickup", subjectId: "east", value: 12, units: "s" },
            { ...observation, ruleId: "earliest-pickup", subjectId: "nowhere" },
          ],
          record,
        );
        expect(refusals.map((error) => [error.reason, error.detail])).toEqual([
          [
            "invalid-input",
            'A pass for a manual check needs evidence, or the "No evidence attached" acknowledgement.',
          ],
          ["invalid-input", "Say what was observed in the summary."],
          [
            "invalid-input",
            "A human recording needs at least one evidence item: the recording, a note or a run.",
          ],
          [
            "invalid-input",
            "A straight-line lower bound cannot prove a pass: it only shows the fastest the route could be.",
          ],
          [
            "invalid-input",
            'state "pass" contradicts value 12 against the target at least 25 s. Send the state the value supports.',
          ],
          ["invalid-input", 'subjectId "nowhere" is not an object in the current scene.'],
        ]);

        // A computed rule without a target has nothing to hold a pass against either.
        yield* execute({ type: "updateRule", projectId, id: "earliest-pickup", params: {} });
        expect(
          (yield* record({
            ...observation,
            ruleId: "earliest-pickup",
            subjectId: "east",
            value: 30,
            units: "s",
          })).detail,
        ).toContain("has no target to hold it against, so it needs evidence");
        yield* execute({
          type: "updateRule",
          projectId,
          id: "earliest-pickup",
          params: { minimumSeconds: 25 },
        });

        // A first-session timing names how the player entered and whether there was an intro.
        yield* execute({
          type: "addRule",
          projectId,
          id: "first-session-30s",
          kind: "first-session-milestone",
          title: "First win",
          params: { milestoneSeconds: 30 },
        });
        const timing = {
          ruleId: "first-session-30s",
          state: "fail" as const,
          method: "measured" as const,
          value: 41,
          units: "s",
          environment: "Fresh join, Studio",
          summary: "First grille opened at 41 s.",
        };
        expect((yield* record(timing)).detail).toMatch(/^A first-session result needs its variant/);
        yield* execute({
          type: "recordObservation",
          projectId,
          observation: { ...timing, variant: "garage+without-intro" },
        });

        yield* minuteLater;
        const acknowledged = enabled(
          yield* execute({
            type: "recordObservation",
            projectId,
            observation: { ...observation, noEvidenceAcknowledged: true },
          }),
        );
        const stored = acknowledged.runs[0]!;
        expect(stored).toMatchObject({
          ruleId: "vent-continuity",
          state: "pass",
          method: "manual",
          recordedBy: "user",
          noEvidenceAcknowledged: true,
          environment: "Studio Play solo",
        });
        expect(JSON.parse(yield* readText(`runs/${stored.id}.json`))).toEqual(stored);

        yield* minuteLater;
        const withEvidence = enabled(
          yield* execute({
            type: "recordObservation",
            projectId,
            observation: {
              ...observation,
              estimateKind: "human-recording",
              evidence: [{ kind: "media", ref: "clip-1" }],
            },
          }),
        );
        expect(withEvidence.runs[0]).toMatchObject({
          evidence: [{ kind: "media", ref: "clip-1" }],
          recordedBy: "user",
        });
        expect(withEvidence.runs[0]).not.toHaveProperty("noEvidenceAcknowledged");
      }),
    );
  });

  describe("invalidate", () => {
    it.effect(
      "makes dependent runs stale without rewriting them, and so does applying a change",
      () =>
        Effect.gen(function* () {
          const { projectId, execute, readText, file, loaded } = yield* started("invalidate");
          const fs = yield* FileSystem.FileSystem;
          const pickup = loaded.runs.find((run) => run.ruleId === "earliest-pickup")!;
          const vent = loaded.runs.find((run) => run.ruleId === "vent-continuity")!;
          const before = yield* readText(`runs/${pickup.id}.json`);
          const revision = loaded.sceneRevision!;

          yield* minuteLater;
          const scripts = enabled(
            yield* execute({
              type: "invalidate",
              projectId,
              dependency: "scripts",
              reason: "Edited the grille script",
            }),
          );
          expect(scripts.invalidations).toEqual([
            expect.objectContaining({
              dependency: "scripts",
              by: "user",
              reason: "Edited the grille script",
            }),
          ]);
          expect(effectiveState(vent, revision, scripts)).toBe("stale");
          expect(effectiveState(pickup, revision, scripts)).toBe("fail");
          // Nothing to fix on stale evidence: the vent's stale run is no longer a recommendation.
          expect(scripts.recommendations.map((r) => r.key)).not.toContain("check:vent-continuity");

          yield* minuteLater;
          const tunables = enabled(
            yield* execute({
              type: "invalidate",
              projectId,
              dependency: "tunables",
              reason: "Walk speed",
            }),
          );
          expect(effectiveState(pickup, revision, tunables)).toBe("stale");
          expect(yield* readText(`runs/${pickup.id}.json`)).toBe(before);

          yield* minuteLater;
          const remeasured = enabled(yield* execute({ type: "runChecks", projectId }));
          const fresh = remeasured.latestByCheck.find((run) => run.ruleId === "earliest-pickup")!;
          expect(effectiveState(fresh, revision, remeasured)).toBe("fail");

          yield* minuteLater;
          const applied = enabled(
            yield* execute({
              type: "applyChange",
              projectId,
              changeId: "zoo-sample.proposed-move",
              expectedRevision: revision,
            }),
          );
          expect(applied.invalidations[0]).toMatchObject({
            dependency: "geometry",
            by: "scene-change",
            revision: applied.sceneRevision,
          });

          // Restoring the layout makes the evidence measured on it current again.
          yield* minuteLater;
          const restored = enabled(
            yield* execute({
              type: "revertChange",
              projectId,
              changeId: "zoo-sample.proposed-move",
            }),
          );
          expect(restored.sceneRevision).toBe(revision);
          expect(effectiveState(fresh, revision, restored)).toBe(fresh.state);
          expect(effectiveState(fresh, applied.sceneRevision!, applied)).toBe("stale");
          expect(yield* fs.readDirectory(file("invalidations"))).toHaveLength(4);
        }),
    );
  });

  describe("baselines", () => {
    it.effect(
      "compares against a baseline with missing rows on both sides and keeps environments apart",
      () =>
        Effect.gen(function* () {
          const { projectId, execute, failure, loaded } = yield* started("baseline");
          yield* minuteLater;
          const based = enabled(
            yield* execute({
              type: "setBaseline",
              projectId,
              name: "Before the move",
              runIds: loaded.latestByCheck.map((run) => run.id),
            }),
          );
          const baseline = based.baselines[0]!;
          expect(baseline).toMatchObject({ name: "Before the move" });
          expect(baseline.runs.map((run) => run.id).sort()).toEqual(
            loaded.latestByCheck.map((run) => run.id).sort(),
          );
          expect(
            (yield* failure({ type: "setBaseline", projectId, name: "x", runIds: ["missing-run"] }))
              .reason,
          ).toBe("invalid-input");

          const performance = {
            ruleId: "frame-time",
            state: "fail" as const,
            method: "measured" as const,
            environment: "Device test",
            summary: "38 ms frames",
            value: 38,
            units: "ms",
          };
          yield* execute({
            type: "addRule",
            projectId,
            id: "frame-time",
            kind: "performance",
            title: "Frame time",
          });
          for (const environmentDetail of [
            { device: "Phone A" },
            { device: "Phone A", emulator: true },
          ]) {
            yield* minuteLater;
            yield* execute({
              type: "recordObservation",
              projectId,
              observation: { ...performance, environmentDetail },
            });
          }
          yield* minuteLater;
          const now = enabled(yield* execute({ type: "runChecks", projectId }));
          const frames = now.latestByCheck.filter(
            (run) => run.ruleId === "frame-time" && run.recordedBy === "user",
          );
          expect(frames).toHaveLength(2);
          expect(compareRuns([frames[1]!], [frames[0]!])[0]?.comparable).toBe(false);

          const rows = compareRuns(baseline.runs, now.latestByCheck);
          expect(rows.find((row) => row.ruleId === "earliest-pickup")?.verdict).toBe("unchanged");
          // Only on the current side: the baseline has no frame-time result.
          expect(
            rows.filter((row) => row.ruleId === "frame-time").map((row) => row.verdict),
          ).toContain("added");
          expect(baseline).toMatchObject({
            sceneId: "zoo-sample",
            sceneRevision: loaded.sceneRevision,
          });
          yield* minuteLater;
          yield* execute({ type: "loadSample", projectId, sample: "five-jewel" });
          const elsewhere = yield* failure({
            type: "setBaseline",
            projectId,
            name: "Mixed",
            runIds: [baseline.runs[0]!.id],
          });
          expect(elsewhere.detail).toContain('not the active scene "five-jewel-sample"');
          const removed = compareRuns(baseline.runs, []);
          expect(removed.every((row) => row.verdict === "removed")).toBe(true);
        }),
    );
  });

  describe("design references and the suite", () => {
    it.effect(
      "stores each version by its hash, and imports the workspace brief only on request",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { root, projectId, execute, failure, readText, snapshot } =
            yield* started("design");
          expect(enabled(yield* snapshot()).briefAvailable).toBe(false);

          const first = enabled(
            yield* execute({
              type: "importDesignReference",
              projectId,
              name: "brief.md",
              markdown: BRIEF,
            }),
          );
          const sha = designSha256(BRIEF);
          expect(first.designReferences).toEqual([
            expect.objectContaining({ id: sha.slice(0, 12), sha256: sha, name: "brief.md" }),
          ]);
          expect(first.designReferences[0]?.sections.map((s) => [s.anchor, s.line])).toEqual([
            ["after-hours--rebuild-the-whole-game", 1],
            ["the-first-three-minutes-are-part-of-the-game", 3],
            ["four-places-worth-remembering", 7],
            ["rebuild-the-physical-game", 11],
            ["acceptance-tests-and-final-handoff", 13],
          ]);
          expect(yield* readText(`design/${sha}.md`)).toBe(BRIEF);
          const index = yield* readText("design/index.json");

          yield* minuteLater;
          yield* execute({
            type: "importDesignReference",
            projectId,
            name: "brief.md",
            markdown: BRIEF,
          });
          expect(yield* readText("design/index.json")).toBe(index);

          yield* minuteLater;
          const changed = `${BRIEF}\nA new line.\n`;
          yield* fs.writeFileString(path.join(root, "After-Hours-Full-Revamp.md"), changed);
          const second = enabled(yield* snapshot());
          expect(second.briefAvailable).toBe(true);
          const both = enabled(
            yield* execute({
              type: "importDesignReference",
              projectId,
              name: "After-Hours-Full-Revamp.md",
              fromWorkspace: true,
            }),
          );
          // Newest first in the snapshot, at most 20 listed.
          expect(both.designReferences.map((r) => r.sha256)).toEqual([designSha256(changed), sha]);
          expect(yield* readText(`design/${sha}.md`)).toBe(BRIEF);

          const large = (yield* failure({
            type: "importDesignReference",
            projectId,
            name: "big.md",
            markdown: "é".repeat(300 * 1024),
          })).detail;
          expect(large).toBe("Design references are limited to 512 KiB.");
        }),
    );

    it.effect("installs the suite idempotently and never overwrites an edited rule", () =>
      Effect.gen(function* () {
        const { projectId, execute, failure, readText } = yield* started("suite");
        yield* minuteLater;
        const open = enabled(
          yield* execute({ type: "installSuite", projectId, suite: "after-hours" }),
        );
        const rulesFile = yield* readText("rules.json");
        // No brief: the route rules are measured but hold no target, so they ask for one.
        const pickup = open.rules.find((rule) => rule.id === "earliest-pickup")!;
        expect(pickup.params).toEqual({});
        expect(open.rules.find((rule) => rule.id === "first-session-milestone")).toBeDefined();
        const pairs = open.latestByCheck.filter((run) => run.ruleId === "pair-escape");
        expect(pairs).toEqual([
          expect.objectContaining({
            state: "unknown",
            missing: [
              "No van in this scene: mark the escape point with the role van",
              "Fewer than two jewels in this scene",
            ],
          }),
        ]);
        expect(open.recommendations.some((r) => r.action.kind === "set-target")).toBe(true);

        yield* minuteLater;
        yield* execute({ type: "installSuite", projectId, suite: "after-hours" });
        expect(yield* readText("rules.json")).toBe(rulesFile);

        yield* execute({
          type: "updateRule",
          projectId,
          id: "pair-escape",
          params: { minimumSeconds: 45, maximumSeconds: 120 },
        });
        yield* execute({ type: "updateRule", projectId, id: "hazard-tells", enabled: false });
        const beforeRefusals = yield* readText("rules.json");
        for (const params of [
          { minimumSeconds: 100, maximumSeconds: 50 },
          { maxGapPercent: 10 },
          { minimumSeconds: 4000 },
        ]) {
          expect(
            (yield* failure({ type: "updateRule", projectId, id: "pair-escape", params })).reason,
          ).toBe("invalid-input");
        }
        expect(
          (yield* failure({
            type: "updateRule",
            projectId,
            id: "route-alternatives",
            params: { maxGapPercent: 150 },
          })).detail,
        ).toBe('"maxGapPercent" is at most 100 percent.');
        expect(yield* readText("rules.json")).toBe(beforeRefusals);
        expect(
          (yield* failure({
            type: "updateRule",
            projectId,
            id: "pair-escape",
            designGoalRef: "design:000000000000#nowhere",
          })).reason,
        ).toBe("invalid-input");

        yield* execute({
          type: "importDesignReference",
          projectId,
          name: "brief.md",
          markdown: BRIEF,
        });
        yield* minuteLater;
        const briefed = enabled(
          yield* execute({ type: "installSuite", projectId, suite: "after-hours" }),
        );
        const byId = new Map(briefed.rules.map((rule) => [rule.id, rule]));
        const ref = `design:${designSha256(BRIEF).slice(0, 12)}#four-places-worth-remembering`;
        expect(byId.get("earliest-pickup")).toMatchObject({
          params: { minimumSeconds: 25 },
          designGoal: { source: "design-reference", ref },
        });
        expect(byId.get("pair-escape")).toMatchObject({
          params: { minimumSeconds: 45, maximumSeconds: 120 },
          designGoal: {
            source: "user",
            text: "A clean expert two-jewel escape takes between 45 and 120 seconds",
          },
        });
        expect(byId.get("hazard-tells")?.enabled).toBe(false);
        expect(byId.has("first-session-milestone")).toBe(false);
        expect(byId.get("first-session-90s")?.params).toEqual({ milestoneSeconds: 90 });
      }),
    );

    it.effect("loads the five-jewel sample with its route rules, keeping edited rules", () =>
      Effect.gen(function* () {
        const { projectId, execute } = yield* started("five");
        yield* execute({
          type: "updateRule",
          projectId,
          id: "earliest-pickup",
          params: { minimumSeconds: 20 },
        });
        yield* minuteLater;
        const five = enabled(
          yield* execute({ type: "loadSample", projectId, sample: "five-jewel" }),
        );
        expect(five.scene).toMatchObject({ id: "five-jewel-sample", sample: true });
        expect(five.rules.find((r) => r.id === "earliest-pickup")?.params).toEqual({
          minimumSeconds: 20,
        });
        const current = five.latestByCheck.filter(
          (run) => run.sceneRevision === five.sceneRevision,
        );
        expect(current.filter((run) => run.ruleId === "pair-escape")).toHaveLength(20);
        expect(current.filter((run) => run.ruleId === "route-alternatives")).toHaveLength(5);
        expect(current.every((run) => run.sample)).toBe(true);
      }),
    );
  });
});
