import { describe, expect, it } from "vite-plus/test";

import {
  isUpstreamT3CodeUrl,
  plainSubject,
  type SourceUpdateFacts,
  sourceUpdateState,
} from "./sourceUpdate.ts";

const facts = (overrides: Partial<SourceUpdateFacts> = {}): SourceUpdateFacts => ({
  isGitCheckout: true,
  originUrl: "https://github.com/someone/Nightshift.git",
  branch: "after-hours",
  applied: false,
  fetchOk: true,
  remoteBranchExists: true,
  dirty: false,
  ahead: 0,
  behind: 0,
  sharesHistory: true,
  newestSubject: "fix: something",
  remoteSha: "abc123",
  ...overrides,
});

describe("sourceUpdateState", () => {
  it("offers the commits the checkout is behind by", () => {
    expect(sourceUpdateState(facts({ behind: 3 }))).toEqual({
      state: "available",
      count: 3,
      newestSubject: "fix: something",
      remoteSha: "abc123",
    });
  });

  it("is up to date when nothing is behind, even with local commits", () => {
    expect(sourceUpdateState(facts())).toEqual({ state: "up-to-date" });
    expect(sourceUpdateState(facts({ ahead: 2 }))).toEqual({ state: "up-to-date" });
  });

  it("blocks local commits that GitHub lacks, still counting what waits", () => {
    expect(sourceUpdateState(facts({ ahead: 1, behind: 2 }))).toMatchObject({
      state: "blocked",
      reason: "local-commits",
      count: 2,
    });
  });

  it("blocks histories with no common commit", () => {
    expect(sourceUpdateState(facts({ ahead: 5, behind: 4, sharesHistory: false }))).toMatchObject({
      state: "blocked",
      reason: "diverged",
      count: 4,
    });
  });

  it("blocks uncommitted changes first", () => {
    expect(sourceUpdateState(facts({ dirty: true, ahead: 1, behind: 1 }))).toMatchObject({
      state: "blocked",
      reason: "uncommitted-changes",
      count: 1,
    });
  });

  it("reports a failed fetch, such as offline or refused sign-in", () => {
    expect(sourceUpdateState(facts({ fetchOk: false, behind: 3 }))).toEqual({
      state: "check-failed",
    });
  });

  it("treats a remote without the branch, such as an empty repository, as up to date", () => {
    expect(sourceUpdateState(facts({ remoteBranchExists: false, behind: 0 }))).toEqual({
      state: "up-to-date",
    });
  });

  it("is unavailable outside a checkout, without origin, or on a detached HEAD", () => {
    expect(sourceUpdateState(facts({ isGitCheckout: false }))).toEqual({ state: "unavailable" });
    expect(sourceUpdateState(facts({ originUrl: null }))).toEqual({ state: "unavailable" });
    expect(sourceUpdateState(facts({ branch: null }))).toEqual({ state: "unavailable" });
  });

  it("refuses the official T3 Code repository as an update source", () => {
    for (const originUrl of [
      "https://github.com/pingdotgg/t3code",
      "https://github.com/pingdotgg/t3code.git",
      "HTTPS://GitHub.com/PingDotGG/T3Code.git/",
      "git@github.com:pingdotgg/t3code.git",
      "ssh://git@github.com/pingdotgg/t3code",
    ]) {
      expect(isUpstreamT3CodeUrl(originUrl)).toBe(true);
      expect(sourceUpdateState(facts({ originUrl, behind: 9 }))).toEqual({ state: "unavailable" });
    }
    expect(isUpstreamT3CodeUrl("https://github.com/someone/t3code-fork.git")).toBe(false);
    expect(isUpstreamT3CodeUrl("https://github.com/notpingdotgg/t3code.git")).toBe(false);
  });

  it("stays applied until a restart, whatever the remote says", () => {
    expect(sourceUpdateState(facts({ applied: true, fetchOk: false }))).toEqual({
      state: "applied",
    });
  });
});

describe("plainSubject", () => {
  it("keeps one line of at most 120 characters", () => {
    expect(plainSubject("a\nb\t c")).toBe("a b c");
    const long = plainSubject("x".repeat(300));
    expect(long).toHaveLength(120);
    expect(long.endsWith("…")).toBe(true);
    expect(plainSubject(null)).toBe("");
  });
});
