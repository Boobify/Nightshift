import type { NightshiftMemoryEntry, NightshiftMemoryKind } from "@t3tools/contracts";

import { inlineData } from "./fixRequest.ts";

// Each pattern names what it found; ordinary design text (hex colours, stud coordinates, 16-hex
// scene revisions, kebab-case ids, instance paths) must not match any of them. Prefixes are held
// to "not after a letter or digit" rather than `\b`, which `_` and `0x` defeat.
const NOT_AFTER = "(?<![A-Za-z0-9])";
const SENSITIVE: ReadonlyArray<readonly [RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]+-----/, "a PEM key or certificate block"],
  [new RegExp(`${NOT_AFTER}[spr]k_(?:live|test)_[A-Za-z0-9]{8,}`), "an API key"],
  [new RegExp(`${NOT_AFTER}sk-[A-Za-z0-9_-]{16,}`), "an API key"],
  [new RegExp(`${NOT_AFTER}gh[pousr]_[A-Za-z0-9]{20,}`), "a GitHub token"],
  [new RegExp(`${NOT_AFTER}xox[bap]-[A-Za-z0-9-]{10,}`), "a Slack token"],
  [new RegExp(`${NOT_AFTER}AKIA[0-9A-Z]{16}(?![A-Za-z0-9])`), "an AWS access key"],
  [new RegExp(`${NOT_AFTER}AIza[0-9A-Za-z_-]{30,}`), "a Google API key"],
  [/(?<![A-Za-z0-9])Bearer\s+(?=[A-Za-z0-9._~+/-]*[0-9.])[A-Za-z0-9._~+/-]{8,}/i, "a bearer token"],
  [/\.ROBLOSECURITY|_\|WARNING:-DO-NOT-SHARE-THIS/i, "a Roblox session cookie"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/, "an email address"],
  // `UserId = 1`, `userId: 1`, `"userId": 1`, `UserId == 1`, `user_id=1`.
  [/user[\s_-]?id["']?\s*(?::|==?)\s*["']?\d+/i, "a Roblox user id"],
];

// Hex runs, also after `_` or `0x`.
const HEX_RUNS = /(?<![A-Za-z0-9])(?:0x)?([0-9a-fA-F]{32,})(?![A-Za-z0-9])/g;

// A 40+ character run in the base64 alphabet that mixes cases and digits, as keys do.
const looksLikeBase64Secret = (text: string) =>
  (text.match(/[A-Za-z0-9+/_=-]{40,}/g) ?? []).some(
    (run) => /[A-Z]/.test(run) && /[a-z]/.test(run) && (run.match(/[0-9]/g) ?? []).length >= 4,
  );

/**
 * Why `text` must not be stored in project memory, or null when it looks like ordinary notes.
 * A last good build may name its commit: an exactly 40-hex git SHA is allowed there only.
 */
export function sensitiveReason(
  text: string,
  options: { readonly allowGitSha?: boolean } = {},
): string | null {
  for (const [pattern, reason] of SENSITIVE) if (pattern.test(text)) return reason;
  for (const [, hex] of text.matchAll(HEX_RUNS)) {
    if (!(options.allowGitSha && hex!.length === 40)) return "a long hex secret";
  }
  return looksLikeBase64Secret(text) ? "a long base64 secret" : null;
}

/** Memory entries, most recently changed first. */
export const newestMemoryFirst = (a: NightshiftMemoryEntry, b: NightshiftMemoryEntry) =>
  b.provenance.updatedAt.localeCompare(a.provenance.updatedAt) || b.id.localeCompare(a.id);

const active = (entries: ReadonlyArray<NightshiftMemoryEntry>, kind: NightshiftMemoryKind) =>
  entries.filter((e) => e.kind === kind && e.status === "active").sort(newestMemoryFirst);

/** The newest accepted entry of a kind, such as the next action. */
export const latestMemory = (
  entries: ReadonlyArray<NightshiftMemoryEntry>,
  kind: NightshiftMemoryKind,
) => active(entries, kind)[0];

/**
 * The most relevant accepted entries for an agent, under `budget` characters of JSON: the next
 * action, the last good build, open questions, then decisions, newest first.
 */
export function memoryExcerpt(entries: ReadonlyArray<NightshiftMemoryEntry>, budget = 1500) {
  const candidates = [
    ...active(entries, "next-action").slice(0, 1),
    ...active(entries, "last-good-build").slice(0, 1),
    ...active(entries, "open-question"),
    ...active(entries, "decision"),
  ];
  const chosen: Array<{ id: string; kind: NightshiftMemoryKind; text: string; by: string }> = [];
  for (const entry of candidates) {
    const item = {
      id: entry.id,
      kind: entry.kind,
      text: inlineData(entry.text, 400),
      by: entry.provenance.by,
    };
    if (JSON.stringify([...chosen, item]).length <= budget) chosen.push(item);
  }
  return { entries: chosen, omitted: candidates.length - chosen.length };
}

/** Client-side search over text and kind, newest first; forgotten entries never match. */
export function searchMemory(
  entries: ReadonlyArray<NightshiftMemoryEntry>,
  query: string,
  kind: NightshiftMemoryKind | null,
) {
  const needle = query.trim().toLowerCase();
  return entries
    .filter(
      (e) =>
        e.status !== "forgotten" &&
        (kind === null || e.kind === kind) &&
        (needle === "" ||
          e.text.toLowerCase().includes(needle) ||
          e.kind.replaceAll("-", " ").includes(needle) ||
          e.kind.includes(needle)),
    )
    .sort(newestMemoryFirst);
}
