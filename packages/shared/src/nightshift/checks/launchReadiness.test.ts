import type { NightshiftCheckRule, NightshiftCheckRun } from "@t3tools/contracts";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { effectiveState, runChecks } from "../checks.ts";
import { ZOO_SAMPLE_FIXTURE, sceneFromFixture } from "../fixture.ts";
import { recommend } from "../recommend.ts";
import { sceneRevision } from "../revision.ts";
import { afterHoursSuite } from "../suite.ts";
import {
  hitFromLines,
  launchItem,
  launchPatterns,
  launchRun,
  NO_SCRIPTS,
  scanFiles,
  type ScriptScan,
} from "./launchReadiness.ts";

const disk = (
  files: ReadonlyArray<{ path: string; text: string }>,
  capped = false,
): ScriptScan => ({
  source: "disk",
  files: files.length,
  capped,
  digest: "d",
  hits: scanFiles(files, launchPatterns()),
});
const item = (id: string) => launchItem(id)!;

describe("launch detector", () => {
  it("passes on a call in code, naming the first file and line and the match count", () => {
    const scan = disk([
      { path: "src/Lobby.luau", text: "local S = game:GetService('SocialService')\n" },
      {
        path: "src/Invite.luau",
        text: "-- PromptGameInvite later\nSocialService:PromptGameInvite(p)\n",
      },
      { path: "src/More.luau", text: "SocialService:PromptGameInvite(q) -- again" },
    ]);
    const run = launchRun(item("invite-prompt"), scan);
    expect(run.state).toBe("pass");
    expect(run.summary).toMatch(
      /^Found in src\/Invite\.luau:2 \(2 matches in 3 Luau files on disk\)/,
    );
    expect(run.summary).toContain("it shows the call exists, not that it runs or works");
  });

  it("does not count a name that appears only in comments", () => {
    const scan = disk([
      {
        path: "a.luau",
        text: "-- SocialService:PromptGameInvite(p)\nlocal x = 1 -- PromptGameInvite\n--[[\nPromptGameInvite()\n]]\n",
      },
    ]);
    expect(launchRun(item("invite-prompt"), scan)).toEqual({
      state: "fail",
      summary: "PromptGameInvite is not called anywhere in the scripts read (1 files).",
      missing: ["PromptGameInvite is not called anywhere in the scripts read (1 files)"],
    });
  });

  it("needs every group: launch data alone is not an invite with launch data", () => {
    const only = disk([{ path: "a.luau", text: "local d = player:GetJoinData()" }]);
    expect(launchRun(item("invite-launch-data"), only).missing).toEqual([
      "ExperienceInviteOptions is not called anywhere in the scripts read (1 files)",
    ]);
    const both = disk([
      {
        path: "a.luau",
        text: "local o = Instance.new('ExperienceInviteOptions')\no.LaunchData = id",
      },
    ]);
    expect(launchRun(item("invite-launch-data"), both).state).toBe("pass");
  });

  it("marks economy events not applicable without MarketplaceService, never a pass", () => {
    const scan = disk([{ path: "a.luau", text: "print('no shop')" }]);
    const run = launchRun(item("economy-events"), scan);
    expect(run.state).toBe("unknown");
    expect(run.missing).toEqual([]);
    expect(run.summary).toMatch(/^Not applicable: MarketplaceService is not used/);
    const shop = disk([
      { path: "a.luau", text: "local M = game:GetService('MarketplaceService')" },
    ]);
    expect(launchRun(item("economy-events"), shop).state).toBe("fail");
  });

  it("says when the file list was capped", () => {
    const scan = disk([{ path: "a.luau", text: "AnalyticsService:LogCustomEvent(p, 'x')" }], true);
    expect(launchRun(item("custom-events"), scan).summary).toContain(
      "1 Luau file on disk; capped, more were not read",
    );
  });

  it("is unknown with nothing to read, and a manual item stays unknown even with scripts", () => {
    const none: ScriptScan = { source: "none", files: null, capped: false, hits: {} };
    expect(launchRun(item("invite-prompt"), none)).toMatchObject({
      state: "unknown",
      missing: [NO_SCRIPTS],
    });
    const scan = disk([{ path: "a.luau", text: "PromptGameInvite()" }]);
    expect(launchRun(item("two-thumbnails"), scan).state).toBe("unknown");
  });

  it("reads Studio search lines, dropping comment lines", () => {
    const lines = [
      { path: "ServerScriptService.Main", line: 3, text: "  -- LogCustomEvent(p)" },
      {
        path: "ServerScriptService.Main",
        line: 9,
        text: "AnalyticsService:LogCustomEvent(p, 'r')",
      },
    ];
    expect(hitFromLines(lines, "LogCustomEvent")).toEqual({
      path: "ServerScriptService.Main",
      line: 9,
      excerpt: "AnalyticsService:LogCustomEvent(p, 'r')",
      count: 1,
    });
    expect(hitFromLines(lines.slice(0, 1), "LogCustomEvent")).toBeNull();
  });
});

const { scene } = Result.getOrThrow(
  sceneFromFixture(ZOO_SAMPLE_FIXTURE, { sceneId: "zoo", capturedAt: "2026-12-12T00:00:00.000Z" }),
);
const launchRules = afterHoursSuite(null).filter((rule) => rule.kind === "launch-readiness");
const measure = (rules: ReadonlyArray<NightshiftCheckRule>, scripts: ScriptScan, now: string) => {
  let n = 0;
  return runChecks(scene, rules, { now, newId: () => `r${++n}`, scripts });
};

describe("launch staleness", () => {
  const [run] = measure(
    launchRules.filter((rule) => rule.id === "launch-invite-prompt"),
    disk([{ path: "a.luau", text: "x" }]),
    "2026-12-12T01:00:00.000Z",
  );
  const staleness = { rules: launchRules, invalidations: [] };

  it("is a static check that records what it read", () => {
    expect(run).toMatchObject({ method: "static", scriptsDigest: "d", state: "fail" });
  });

  it("does not go stale when only the scene revision changes", () => {
    expect(effectiveState(run!, "another-revision", staleness)).toBe("fail");
  });

  it("goes stale when scripts are marked changed after it ran", () => {
    const invalidations = [{ dependency: "scripts" as const, at: "2026-12-12T02:00:00.000Z" }];
    expect(effectiveState(run!, sceneRevision(scene), { ...staleness, invalidations })).toBe(
      "stale",
    );
    const tunables = [{ dependency: "tunables" as const, at: "2026-12-12T02:00:00.000Z" }];
    expect(
      effectiveState(run!, sceneRevision(scene), { ...staleness, invalidations: tunables }),
    ).toBe("fail");
  });
});

describe("launch recommendations", () => {
  it("groups every open launch item into at most three polish recommendations by theme", () => {
    const runs: NightshiftCheckRun[] = measure(
      launchRules,
      disk([{ path: "a.luau", text: "print(1)" }]),
      "2026-12-12T01:00:00.000Z",
    );
    const { recommendations } = recommend({
      focus: "full-rebuild",
      scene,
      sceneRevision: sceneRevision(scene),
      rules: launchRules,
      runs,
      changes: [],
      overrides: {},
      problems: [],
      now: "2026-12-12T03:00:00.000Z",
    });
    const launch = recommendations.filter((r) => r.key.startsWith("launch:"));
    expect(launch.map((r) => r.key)).toEqual([
      "launch:analytics",
      "launch:first-session",
      "launch:friends",
    ]);
    expect(launch.every((r) => r.tier === "polish")).toBe(true);
    expect(recommendations.some((r) => r.key.startsWith("check:launch-"))).toBe(false);
    const friends = launch.find((r) => r.key === "launch:friends")!;
    // Failures lead; the manual private-servers item is counted, not listed first.
    expect(friends.title).toBe(
      "Add an invite prompt: playing with friends is a ranking signal (and 4 more friends and sharing items)",
    );
    // Economy events are not applicable here, so analytics names three items.
    expect(launch.find((r) => r.key === "launch:analytics")!.runIds).toHaveLength(3);
  });
});
