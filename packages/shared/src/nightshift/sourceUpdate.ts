import type { NightshiftSourceUpdateState } from "@t3tools/contracts";

/** What git said about the checkout Nightshift runs from and its `origin` remote. */
export interface SourceUpdateFacts {
  readonly isGitCheckout: boolean;
  readonly originUrl: string | null;
  /** The branch on `origin` this checkout follows; null on a detached HEAD. */
  readonly branch: string | null;
  /** This server already moved the checkout forward; the running code is the old one. */
  readonly applied: boolean;
  readonly fetchOk: boolean;
  readonly remoteBranchExists: boolean;
  readonly dirty: boolean;
  /** Commits here that `origin` lacks. */
  readonly ahead: number;
  /** Commits on `origin` that are not here. */
  readonly behind: number;
  /** False when HEAD and the remote branch have no common commit. */
  readonly sharesHistory: boolean;
  readonly newestSubject: string | null;
  readonly remoteSha: string | null;
}

const MAX_SUBJECT = 120;

/** Any form of the official T3 Code repository URL: https, ssh, scp-like, with or without `.git`. */
export const isUpstreamT3CodeUrl = (url: string): boolean =>
  /(^|[/:])pingdotgg\/t3code(\.git)?\/*$/.test(url.trim().toLowerCase());

/** True when there is nothing to fetch from: no checkout, no `origin`, or `origin` is T3 Code. */
export const sourceUpdateUnavailable = (
  facts: Pick<SourceUpdateFacts, "isGitCheckout" | "originUrl" | "branch">,
): boolean =>
  !facts.isGitCheckout ||
  facts.originUrl === null ||
  facts.originUrl.trim() === "" ||
  isUpstreamT3CodeUrl(facts.originUrl) ||
  facts.branch === null;

/** Collapses a remote commit subject to one plain line of at most 120 characters. */
export const plainSubject = (subject: string | null): string => {
  const line = (subject ?? "").replace(/\s+/g, " ").trim();
  return line.length > MAX_SUBJECT ? `${line.slice(0, MAX_SUBJECT - 1)}…` : line;
};

export function sourceUpdateState(facts: SourceUpdateFacts): NightshiftSourceUpdateState {
  if (sourceUpdateUnavailable(facts)) return { state: "unavailable" };
  if (facts.applied) return { state: "applied" };
  if (!facts.fetchOk) return { state: "check-failed" };
  // An empty remote, or one that has not got this branch yet, has nothing to offer.
  if (!facts.remoteBranchExists || facts.behind <= 0) return { state: "up-to-date" };
  const waiting = { count: facts.behind, newestSubject: plainSubject(facts.newestSubject) };
  if (facts.dirty) return { state: "blocked", reason: "uncommitted-changes", ...waiting };
  if (!facts.sharesHistory) return { state: "blocked", reason: "diverged", ...waiting };
  if (facts.ahead > 0) return { state: "blocked", reason: "local-commits", ...waiting };
  if (facts.remoteSha === null) return { state: "check-failed" };
  return { state: "available", ...waiting, remoteSha: facts.remoteSha };
}
