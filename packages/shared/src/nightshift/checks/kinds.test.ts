import { describe, expect, it } from "vite-plus/test";

import { goalText, paramsProblem } from "./kinds.ts";

describe("paramsProblem", () => {
  it("allows only the kind's own params, within range", () => {
    expect(paramsProblem("pair-escape", { minimumSeconds: 60, maximumSeconds: 90 })).toBeNull();
    expect(paramsProblem("pair-escape", { minimumSeconds: 90, maximumSeconds: 60 })).toBe(
      "The lower bound is above the upper bound.",
    );
    expect(paramsProblem("earliest-pickup", { maxGapPercent: 10 })).toBe(
      'A earliest-pickup rule does not take "maxGapPercent".',
    );
    expect(paramsProblem("route-alternatives", { maxGapPercent: 101 })).toBe(
      '"maxGapPercent" is at most 100 percent.',
    );
    expect(paramsProblem("first-session-milestone", { milestoneSeconds: 3601 })).toBe(
      '"milestoneSeconds" is at most 3600 seconds.',
    );
    expect(paramsProblem("vent-continuity", {})).toBeNull();
    expect(paramsProblem("mode-regression", { mode: "ranked" })).toBeNull();
  });
});

describe("goalText", () => {
  it("writes the goal from the target", () => {
    expect(
      goalText({ kind: "pair-escape", params: { minimumSeconds: 45, maximumSeconds: 120 } }),
    ).toBe("A clean expert two-jewel escape takes between 45 and 120 seconds");
    expect(goalText({ kind: "earliest-pickup", params: {} })).toBe(
      "Earliest legal jewel pickup: no target set yet",
    );
    expect(goalText({ kind: "vent-continuity", params: {} })).toBeUndefined();
  });
});
