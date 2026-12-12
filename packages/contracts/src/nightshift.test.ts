import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  NightshiftCheckRun,
  NightshiftCheckTarget,
  NightshiftFixtureImport,
  NightshiftProjectState,
} from "./nightshift.ts";

const decodeRun = Schema.decodeUnknownSync(NightshiftCheckRun);
const decodeFixture = Schema.decodeUnknownSync(NightshiftFixtureImport);
const decodeState = Schema.decodeSync(NightshiftProjectState);

const run = {
  id: "run-1",
  ruleId: "rule-1",
  sceneId: "scene-1",
  sceneRevision: "abc",
  state: "pass",
  method: "simulated",
  environment: "Offline fixture",
  source: "fixture",
  sample: true,
  startedAt: "2026-12-12T00:00:00.000Z",
  finishedAt: "2026-12-12T00:00:00.000Z",
  summary: "ok",
  missing: [],
};

describe("NightshiftCheckRun", () => {
  it("rejects a run recorded as stale, since staleness is derived", () => {
    expect(decodeRun(run).state).toBe("pass");
    expect(() => decodeRun({ ...run, state: "stale" })).toThrow();
  });

  it("reads a static code check with its scripts digest, and older runs without one", () => {
    expect(decodeRun({ ...run, method: "static", scriptsDigest: "d1" })).toMatchObject({
      method: "static",
      scriptsDigest: "d1",
    });
    expect(decodeRun(run)).not.toHaveProperty("scriptsDigest");
  });
});

describe("NightshiftFixtureImport", () => {
  const fixture = {
    kind: "synthetic-fixture",
    venue: "v",
    units: "studs",
    speed: 10,
    pickupSeconds: 0,
    minimumSeconds: 1,
    points: { spawn: [0, 0] },
    edges: [],
  };

  it("rejects non-finite coordinates and oversized imports", () => {
    expect(decodeFixture(fixture).points).toEqual({ spawn: [0, 0] });
    expect(() => decodeFixture({ ...fixture, points: { spawn: [0, "1"] } })).toThrow();
    expect(() => decodeFixture({ ...fixture, points: { spawn: [0, Infinity] } })).toThrow();
    const points = Object.fromEntries(Array.from({ length: 5001 }, (_, i) => [`p${i}`, [0, 0]]));
    expect(() => decodeFixture({ ...fixture, points })).toThrow();
  });
});

describe("NightshiftProjectState", () => {
  it("decodes a snapshot from a server that did not send hidden recommendations", () => {
    const at = "2026-12-12T00:00:00.000Z";
    const state = decodeState({
      enabled: true,
      project: {
        schemaVersion: 1,
        enabled: true,
        name: "p",
        focus: "explore",
        createdAt: at,
        updatedAt: at,
      },
      scene: null,
      sceneRevision: null,
      rules: [],
      runs: [],
      changes: [],
      recommendations: [],
      hiddenRecommendationCount: 0,
      overrides: {},
      restoreBoundary: "Nothing to restore yet.",
      problems: [],
    });
    expect(state.enabled && state.hiddenRecommendations).toEqual([]);
    expect(state.enabled && state.studio).toEqual({
      status: "not-configured",
      studios: [],
      bindingStatus: "none",
      capabilities: [],
      liveVerified: false,
    });
    if (!state.enabled) throw new Error("expected enabled");
    expect([
      state.latestByCheck,
      state.designReferences,
      state.invalidations,
      state.baselines,
      state.briefAvailable,
      state.scenarios,
      state.playtests,
      state.memory,
      state.memoryOmitted,
      state.contextLog,
    ]).toEqual([[], [], [], [], false, [], [], [], 0, []]);
  });
});

describe("NightshiftCheckTarget", () => {
  const decodeTarget = Schema.decodeUnknownSync(NightshiftCheckTarget);
  it("needs an upper bound for a between target", () => {
    expect(decodeTarget({ op: "between", value: 60, max: 90 })).toEqual({
      op: "between",
      value: 60,
      max: 90,
    });
    expect(() => decodeTarget({ op: "between", value: 60 })).toThrow();
  });
});
