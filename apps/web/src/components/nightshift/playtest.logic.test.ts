import type { NightshiftPlaytest, NightshiftPlaytestEvent } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { ZOO_CROSSING_SCENARIO } from "@t3tools/shared/nightshift/playtest";
import {
  compareSessions,
  filterEvents,
  parseScenarioDraft,
  scenarioDraft,
  scrubTo,
  timelineMarks,
} from "./playtest.logic";

const START = "2026-12-12T10:00:00.000Z";
const at = (seconds: number) => new Date(Date.parse(START) + seconds * 1000).toISOString();
const event = (
  seconds: number,
  side: NightshiftPlaytestEvent["side"],
  text: string,
): NightshiftPlaytestEvent => ({ t: seconds * 1000, at: at(seconds), side, level: "info", text });

const playtest: NightshiftPlaytest = {
  id: "p-1",
  scenario: ZOO_CROSSING_SCENARIO,
  sceneId: "zoo-sample",
  sceneRevision: "0123456789abcdef",
  environmentDetail: { device: "Phone", network: "4G" },
  status: "failed",
  startedAt: START,
  finishedAt: at(120),
  steps: [
    { stepId: "step-1", outcome: "done", at: at(30) },
    { stepId: "step-2", outcome: "failed", note: "Guard never turned", at: at(60) },
  ],
  assertions: [{ assertionId: "assertion-1", outcome: "fail", at: at(90) }],
  evidence: [
    { kind: "note", ref: "Grille stuck" },
    { kind: "media", ref: "m-7" },
  ],
  source: "manual",
  eventCount: 0,
};

describe("filterEvents", () => {
  const events = [
    event(1, "server", "Spawned thief"),
    event(2, "client", "Footstep sound"),
    event(3, "manual", "guard turned"),
  ];
  it("keeps the chosen sides and matches text without case", () => {
    expect(
      filterEvents(events, { sides: new Set(["server", "client", "manual"]), query: "" }),
    ).toEqual([0, 1, 2]);
    expect(filterEvents(events, { sides: new Set(["client", "manual"]), query: "" })).toEqual([
      1, 2,
    ]);
    expect(filterEvents(events, { sides: new Set(["server", "manual"]), query: "GUARD" })).toEqual([
      2,
    ]);
  });
});

describe("the scrubber", () => {
  it("puts the step and assertion marks on the timeline in order", () => {
    expect(timelineMarks(playtest).map((mark) => [mark.t, mark.kind, mark.outcome])).toEqual([
      [30_000, "step", "done"],
      [60_000, "step", "failed"],
      [90_000, "assertion", "fail"],
    ]);
  });

  it("moves the cursor to the last item at or before the time", () => {
    const times = [1000, 2000, 2000, 5000];
    expect(scrubTo(times, 0)).toBe(-1);
    expect(scrubTo(times, 1000)).toBe(0);
    expect(scrubTo(times, 2500)).toBe(2);
    expect(scrubTo(times, 99_000)).toBe(3);
  });
});

describe("compareSessions", () => {
  it("lines up outcomes and refuses to compare different environments", () => {
    const other: NightshiftPlaytest = {
      ...playtest,
      id: "p-2",
      environmentDetail: { device: "Laptop", network: "4G" },
      steps: [{ stepId: "step-2", outcome: "done", at: at(40) }],
      assertions: [{ assertionId: "assertion-1", outcome: "pass", at: at(50) }],
      finishedAt: at(80),
    };
    const comparison = compareSessions(playtest, other);
    expect(comparison.comparable).toBe(false);
    expect(comparison.durations).toEqual([120_000, 80_000]);
    expect(comparison.rows.find((row) => row.id === "step-2")).toMatchObject({
      before: "failed",
      after: "done",
    });
    expect(comparison.rows.find((row) => row.id === "assertion-1")).toMatchObject({
      before: "fail",
      after: "pass",
    });
    expect(
      compareSessions(playtest, { ...other, environmentDetail: playtest.environmentDetail })
        .comparable,
    ).toBe(true);
  });
});

describe("scenario drafts", () => {
  it("round-trips a scenario through the editor's text fields", () => {
    expect(parseScenarioDraft(scenarioDraft(ZOO_CROSSING_SCENARIO))).toEqual({
      scenario: ZOO_CROSSING_SCENARIO,
    });
    expect(parseScenarioDraft({ ...scenarioDraft(ZOO_CROSSING_SCENARIO), name: " " })).toEqual({
      error: "name",
    });
  });
});
