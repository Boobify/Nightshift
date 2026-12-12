import type {
  NightshiftChangeRecord,
  NightshiftCheckRule,
  NightshiftCheckRun,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { checkRows, hiddenOverrides, latestChange, runsSince } from "./today.logic";

const rule = (id: string, title: string): NightshiftCheckRule => ({
  id,
  kind: "earliest-pickup",
  title,
  designGoal: { text: "goal" },
  params: {},
  enabled: true,
});

const run = (
  id: string,
  ruleId: string,
  finishedAt: string,
  extra: Partial<NightshiftCheckRun> = {},
): NightshiftCheckRun => ({
  id,
  ruleId,
  sceneId: "scene",
  sceneRevision: "rev-now",
  state: "pass",
  method: "simulated",
  environment: "Offline fixture",
  source: "fixture",
  sample: true,
  startedAt: finishedAt,
  finishedAt,
  summary: id,
  missing: [],
  ...extra,
});

describe("checkRows", () => {
  const rules = [rule("pickup", "Earliest jewel pickup"), rule("vent", "Vent continuity")];

  it("keeps the newest run per rule and subject, in rule order, for the active scene only", () => {
    const rows = checkRows({
      rules,
      sceneId: "scene",
      sceneRevision: "rev-now",
      runs: [
        run("vent-1", "vent", "2026-01-01T00:00:00.000Z", { state: "unknown" }),
        run("east-old", "pickup", "2026-01-01T00:00:00.000Z", { subjectId: "east" }),
        run("east-new", "pickup", "2026-01-02T00:00:00.000Z", { subjectId: "east", state: "fail" }),
        run("west", "pickup", "2026-01-01T00:00:00.000Z", { subjectId: "west" }),
        run("other-scene", "pickup", "2026-02-01T00:00:00.000Z", {
          subjectId: "east",
          sceneId: "elsewhere",
        }),
      ],
    });
    expect(rows.map((row) => [row.run.id, row.state, row.title])).toEqual([
      ["east-new", "fail", "Earliest jewel pickup"],
      ["west", "pass", "Earliest jewel pickup"],
      ["vent-1", "unknown", "Vent continuity"],
    ]);
  });

  it("marks a run measured on an older revision as stale instead of its recorded state", () => {
    const rows = checkRows({
      rules,
      sceneId: "scene",
      sceneRevision: "rev-now",
      runs: [run("old", "pickup", "2026-01-01T00:00:00.000Z", { sceneRevision: "rev-before" })],
    });
    expect(rows.map((row) => row.state)).toEqual(["stale"]);
    expect(rows[0]?.run.state).toBe("pass");
  });

  it("has no rows without a scene", () => {
    expect(
      checkRows({
        rules,
        sceneId: null,
        sceneRevision: null,
        runs: [run("a", "pickup", "2026-01-01T00:00:00.000Z")],
      }),
    ).toEqual([]);
  });
});

describe("runsSince", () => {
  const runs = [
    run("c", "pickup", "2026-01-03T00:00:00.000Z"),
    run("b2", "pickup", "2026-01-02T00:00:00.000Z"),
    run("b1", "pickup", "2026-01-02T00:00:00.000Z"),
    run("a", "pickup", "2026-01-01T00:00:00.000Z"),
  ];

  it("counts runs newer than the last session's newest run, breaking time ties by id", () => {
    expect(runsSince(runs, { runId: "b1", at: "2026-01-02T00:00:00.000Z" })).toBe(2);
    expect(runsSince(runs, { runId: "c", at: "2026-01-03T00:00:00.000Z" })).toBe(0);
  });

  it("counts by time when the last session had no runs", () => {
    expect(runsSince(runs, { runId: null, at: "2026-01-01T12:00:00.000Z" })).toBe(3);
  });

  it("has no count before a first session ends", () => {
    expect(runsSince(runs, null)).toBeNull();
  });
});

describe("latestChange", () => {
  const record = (
    id: string,
    extra: Partial<NightshiftChangeRecord> & Pick<NightshiftChangeRecord, "status">,
  ): NightshiftChangeRecord => ({
    change: {
      id,
      sceneId: "scene",
      baseRevision: "rev",
      title: id,
      rationale: "",
      proposedBy: "fixture",
      createdAt: "2026-01-01T00:00:00.000Z",
      ops: [{ type: "move", objectId: "east", from: [0, 0], to: [1, 1] }],
    },
    ...extra,
  });

  it("picks the most recent apply or revert and ignores proposals", () => {
    expect(
      latestChange([
        record("proposed", { status: "proposed" }),
        record("applied", { status: "applied", appliedAt: "2026-01-02T00:00:00.000Z" }),
        record("reverted", {
          status: "reverted",
          appliedAt: "2026-01-01T00:00:00.000Z",
          revertedAt: "2026-01-03T00:00:00.000Z",
        }),
      ]),
    ).toMatchObject({ kind: "reverted", at: "2026-01-03T00:00:00.000Z" });
    expect(latestChange([record("proposed", { status: "proposed" })])).toBeNull();
  });
});

describe("hiddenOverrides", () => {
  it("lists dismissed and unexpired snoozes, not pins or expired snoozes", () => {
    const now = "2026-01-02T00:00:00.000Z";
    const updatedAt = "2026-01-01T00:00:00.000Z";
    expect(
      hiddenOverrides(
        {
          pinned: { state: "pinned", updatedAt },
          dismissed: { state: "dismissed", updatedAt },
          "snoozed-forever": { state: "snoozed", updatedAt },
          "snoozed-later": { state: "snoozed", until: "2026-01-03T00:00:00.000Z", updatedAt },
          "snooze-expired": { state: "snoozed", until: "2026-01-01T12:00:00.000Z", updatedAt },
        },
        now,
      ).map((entry) => entry.key),
    ).toEqual(["dismissed", "snoozed-forever", "snoozed-later"]);
  });
});
