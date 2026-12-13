import { NIGHTSHIFT_SCHEMA_VERSION, type NightshiftProjectState } from "@t3tools/contracts";
import { runChecks } from "@t3tools/shared/nightshift/checks";
import { fiveJewelSampleScene } from "@t3tools/shared/nightshift/fiveJewel";
import { sceneRevision } from "@t3tools/shared/nightshift/revision";
import { afterHoursSuite, sampleRouteRules } from "@t3tools/shared/nightshift/suite";
import { describe, expect, it } from "vite-plus/test";

import {
  baselineRevisionNote,
  baselineRows,
  checksByArea,
  environmentText,
  evidenceLabel,
  launchDetails,
  parseEvidence,
  sceneBaselines,
} from "./checks.logic";

const NOW = "2026-12-12T00:00:00.000Z";
const scene = fiveJewelSampleScene({ sceneId: "five", capturedAt: NOW });
const rules = [
  ...sampleRouteRules(),
  ...afterHoursSuite(null).filter(
    (rule) =>
      rule.kind !== "earliest-pickup" &&
      rule.kind !== "pair-escape" &&
      rule.kind !== "route-alternatives",
  ),
];
let next = 0;
const runs = runChecks(scene, rules, { now: NOW, newId: () => `run-${(next += 1)}` });

type EnabledState = Extract<NightshiftProjectState, { enabled: true }>;

function state(overrides: Partial<EnabledState> = {}): EnabledState {
  return {
    enabled: true as const,
    project: {
      schemaVersion: NIGHTSHIFT_SCHEMA_VERSION,
      enabled: true,
      name: "After Hours",
      focus: "demo-tonight" as const,
      createdAt: NOW,
      updatedAt: NOW,
    },
    scene,
    sceneRevision: sceneRevision(scene),
    rules,
    runs: runs.slice(0, 100),
    latestByCheck: runs,
    changes: [],
    recommendations: [],
    hiddenRecommendationCount: 0,
    hiddenRecommendations: [],
    overrides: {},
    restoreBoundary: "",
    problems: [],
    studio: {
      status: "not-configured" as const,
      studios: [],
      bindingStatus: "none" as const,
      capabilities: [],
      liveVerified: false,
    },
    lease: null,
    designReferences: [],
    invalidations: [],
    baselines: [],
    briefAvailable: false,
    scenarios: [],
    playtests: [],
    media: [],
    mediaFolder: "",
    demo: { checklist: [], runSheet: { rows: [], resetSteps: "" }, drafts: "", include: [] },
    memory: [],
    memoryOmitted: 0,
    contextLog: [],
    changeEvidence: [],
    evidenceRuns: [],
    scenes: [],
    views: null,
    recommendationsOmitted: 0,
    ...overrides,
  };
}

describe("checksByArea", () => {
  it("groups the rules by area in a fixed order, with every pickup order's newest result", () => {
    const groups = checksByArea(state());
    expect(groups.map((group) => group.area)).toEqual([
      "routes",
      "vents-guard",
      "first-session",
      "modes",
      "performance",
      "launch",
    ]);
    const pairs = groups[0]!.rules.find((entry) => entry.rule.id === "pair-escape")!;
    expect(pairs.latest).toHaveLength(20);
    // Failing orders come first, so the five shown are the ones to look at.
    const states = pairs.latest.map((row) => row.state);
    expect(states.slice(0, 5).every((s) => s === "fail")).toBe(true);
    expect(states.indexOf("pass")).toBeGreaterThan(states.lastIndexOf("fail"));
    expect(pairs.history).toHaveLength(20);
  });

  it("marks results stale once something they depend on changed", () => {
    const after = state({
      invalidations: [
        { id: "i", dependency: "scripts", reason: "r", at: "2026-12-12T01:00:00.000Z", by: "user" },
      ],
    });
    const byId = new Map(checksByArea(after).flatMap((g) => g.rules.map((e) => [e.rule.id, e])));
    expect(byId.get("vent-continuity")!.latest[0]!.state).toBe("stale");
    expect(byId.get("pair-escape")!.latest.every((row) => row.state !== "stale")).toBe(true);
  });
});

describe("launchDetails", () => {
  it("gives a launch row its why line and docs link, and a manual one how to record it", () => {
    const launch = afterHoursSuite(null).filter((rule) => rule.kind === "launch-readiness");
    const byItem = (id: string) => launch.find((rule) => rule.params.launchItem === id)!;
    expect(launchDetails(byItem("invite-prompt"))).toEqual({
      why: "Playing with friends is a ranking signal.",
      docs: "https://create.roblox.com/docs/production/promotion/invite-prompts",
      manual: null,
    });
    expect(launchDetails(byItem("first-round-under-60s"))?.manual).toBe(
      "Time a fresh join until the first round starts, against the 60 s and 180 s bounce windows",
    );
    expect(launchDetails({ kind: "launch-readiness", params: { launchItem: "nope" } })).toBeNull();
    expect(launchDetails(rules[0]!)).toBeNull();
  });
});

describe("baselineRows", () => {
  it("lists what is missing on either side", () => {
    const vent = runs.find((run) => run.ruleId === "vent-continuity")!;
    const pickup = runs.find((run) => run.ruleId === "earliest-pickup")!;
    const baseline = {
      id: "b",
      name: "B",
      createdAt: NOW,
      runs: [vent, { ...pickup, ruleId: "gone" }],
    };
    const rows = baselineRows(baseline, state({ latestByCheck: [vent, pickup] }));
    expect(rows.map((row) => [row.ruleId, row.missing])).toEqual([
      ["vent-continuity", null],
      ["gone", "current"],
      ["earliest-pickup", "baseline"],
    ]);
  });
});

describe("baselines of the active scene", () => {
  it("reads the current side by its state now, and names an older baseline's revision", () => {
    const vent = runs.find((run) => run.ruleId === "vent-continuity")!;
    const current = state({
      latestByCheck: [vent],
      invalidations: [
        { id: "i", dependency: "scripts", reason: "r", at: "2026-12-12T01:00:00.000Z", by: "user" },
      ],
    });
    const own = {
      id: "a",
      name: "A",
      createdAt: NOW,
      sceneId: "five",
      sceneRevision: "0123456789abcdef",
      runs: [vent],
    };
    const other = { ...own, id: "b", sceneId: "zoo-sample" };
    expect(baselineRows(own, current)[0]?.afterState).toBe("stale");
    expect(sceneBaselines({ ...current, baselines: [own, other] })).toEqual([own]);
    expect(baselineRevisionNote(own, current)).toBe("01234567");
    expect(
      baselineRevisionNote({ ...own, sceneRevision: current.sceneRevision! }, current),
    ).toBeNull();
  });
});

describe("labels", () => {
  it("shows media by id and parses one evidence item per line", () => {
    expect(evidenceLabel({ kind: "media", ref: "clip-7" })).toBe("Media clip-7");
    expect(parseEvidence("media clip-7\nnote crawled twice\nphoto x\n\n")).toEqual({
      items: [
        { kind: "media", ref: "clip-7" },
        { kind: "note", ref: "crawled twice" },
      ],
      invalid: ["photo x"],
    });
    expect(
      environmentText({ ...runs[0]!, environmentDetail: { device: "Phone A", network: "4G" } }),
    ).toBe("Offline fixture · Phone A · 4G");
  });
});
