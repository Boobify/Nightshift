import type { NightshiftCheckRule } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { ruleTarget } from "./checks/common.ts";
import { designSections } from "./designReference.ts";
import { defaultRules } from "./fixture.ts";
import { afterHoursSuite, findAfterHoursBrief, knownRules, mergeRules } from "./suite.ts";

// The headings of After-Hours-Full-Revamp.md, as the import reads them.
const BRIEF_HEADINGS = [
  "# AFTER HOURS — rebuild the whole game",
  "## The creative bet",
  "## Build order",
  "## The first three minutes are part of the game",
  "## Four places worth remembering",
  "## Rebuild the physical game",
  "## Acceptance tests and final handoff",
].join("\n\n");
const brief = {
  id: "0123456789ab",
  name: "After-Hours-Full-Revamp.md",
  sha256: "0123456789ab".padEnd(64, "0"),
  importedAt: "2026-12-12T00:00:00Z",
  sections: designSections(BRIEF_HEADINGS),
};
const withBrief = afterHoursSuite({ kind: "brief", reference: brief });
const without = afterHoursSuite(null);
const byId = (rules: ReadonlyArray<NightshiftCheckRule>) =>
  new Map(rules.map((rule) => [rule.id, rule]));

describe("afterHoursSuite", () => {
  it("takes its targets from the brief and links each rule to a section", () => {
    expect(findAfterHoursBrief([brief])).toBe(brief);
    expect(findAfterHoursBrief([{ ...brief, sections: [] }])).toBeNull();
    const rules = byId(withBrief);
    expect(ruleTarget(rules.get("earliest-pickup")!)).toEqual({ op: ">=", value: 25 });
    expect(ruleTarget(rules.get("pair-escape")!)).toEqual({ op: "between", value: 60, max: 90 });
    expect(ruleTarget(rules.get("route-alternatives")!)).toEqual({ op: "<=", value: 15 });
    expect(
      [10, 30, 90, 180].map((s) => ruleTarget(rules.get(`first-session-${s}s`)!)?.value),
    ).toEqual([10, 30, 90, 180]);
    const anchors = new Set(brief.sections.map((s) => s.anchor));
    for (const rule of withBrief.filter((r) => r.kind !== "launch-readiness")) {
      expect(rule.designGoal.source).toBe("design-reference");
      const [, id, anchor] = /^design:(\w{12})#(.+)$/.exec(rule.designGoal.ref!)!;
      expect(id).toBe(brief.id);
      expect(anchors.has(anchor!)).toBe(true);
    }
    expect(withBrief.filter((r) => r.kind === "mode-regression")).toHaveLength(9);
    expect(withBrief.filter((r) => r.kind === "performance")).toHaveLength(6);
  });

  it("adds the Launch group, whose goals are Roblox's reasons, not the brief's", () => {
    const launch = withBrief.filter((r) => r.kind === "launch-readiness");
    expect(launch.map((r) => r.id)).toContain("launch-invite-prompt");
    expect(byId(launch).get("launch-invite-prompt")).toMatchObject({
      enabled: true,
      params: { launchItem: "invite-prompt" },
      designGoal: { text: "Playing with friends is a ranking signal." },
    });
    for (const rule of launch) expect(rule.designGoal).not.toHaveProperty("source");
    // The plain zoo sample brings none of them.
    expect(defaultRules().some((r) => r.kind === "launch-readiness")).toBe(false);
  });

  it("installs the same kinds with no target and no source without a brief", () => {
    expect(new Set(without.map((r) => r.kind))).toEqual(new Set(withBrief.map((r) => r.kind)));
    for (const rule of without) {
      expect(ruleTarget(rule)).toBeUndefined();
      expect(rule.designGoal).not.toHaveProperty("source");
      expect(rule.designGoal).not.toHaveProperty("ref");
    }
    // The three rules a real scene starts with are exactly the suite's.
    const suite = byId(without);
    for (const rule of defaultRules()) expect(suite.get(rule.id)).toEqual(rule);
  });
});

describe("suite references", () => {
  it("links only to sections the imported document has", () => {
    const partial = {
      ...brief,
      sections: brief.sections.filter((s) => s.anchor !== "rebuild-the-physical-game"),
    };
    const rules = byId(afterHoursSuite({ kind: "brief", reference: partial }));
    expect(rules.get("vent-continuity")?.designGoal).not.toHaveProperty("ref");
    expect(rules.get("vent-continuity")?.designGoal.source).toBe("design-reference");
    expect(rules.get("pair-escape")?.designGoal.ref).toBe(
      `design:${brief.id}#four-places-worth-remembering`,
    );
  });
});

describe("mergeRules", () => {
  const known = knownRules(brief);

  it("is idempotent and replaces only rules that still read as Nightshift wrote them", () => {
    const first = mergeRules(defaultRules(), without, { known, complete: true });
    expect(byId(first)).toEqual(byId(without));
    expect(first).toHaveLength(without.length);
    expect(mergeRules(first, without, { known, complete: true })).toEqual(first);

    const edited = first.map((rule) =>
      rule.id === "pair-escape" ? { ...rule, params: { maximumSeconds: 120 } } : rule,
    );
    const upgraded = mergeRules(edited, withBrief, { known, complete: true });
    expect(byId(upgraded).get("pair-escape")?.params).toEqual({ maximumSeconds: 120 });
    expect(byId(upgraded).get("earliest-pickup")).toEqual(byId(withBrief).get("earliest-pickup"));
    // The placeholder milestone gives way to the brief's four.
    expect(byId(upgraded).has("first-session-milestone")).toBe(false);
    expect(byId(upgraded).has("first-session-90s")).toBe(true);
  });

  it("keeps a rule the user added and, unless complete, rules the incoming set leaves out", () => {
    const own: NightshiftCheckRule = { ...defaultRules()[1]!, id: "my-check", title: "Mine" };
    expect(mergeRules([own], without, { known, complete: true })[0]).toBe(own);
    const partial = mergeRules(without, [without[0]!], { known, complete: false });
    expect(partial).toEqual(without);
  });
});
