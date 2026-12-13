import type {
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftCheckState,
  NightshiftRecommendation,
} from "@t3tools/contracts";

import type { KindInput } from "./common.ts";
import { LAUNCH_ITEMS, type LaunchItem } from "./launchItems.ts";

/** The first line an API name was found on, and on how many lines in all. */
export interface ScriptHit {
  readonly path: string;
  readonly line: number;
  /** At most 120 characters of the line, as plain text. */
  readonly excerpt: string;
  readonly count: number;
}

/** The scripts a launch check read: where from, how many, and what each API name matched. */
export interface ScriptScan {
  readonly source: "disk" | "studio" | "none";
  /** Files read from disk; Studio's search does not say how many scripts it read. */
  readonly files: number | null;
  readonly capped: boolean;
  /** Changes whenever what was read changes; absent when nothing was read. */
  readonly digest?: string;
  readonly hits: Readonly<Record<string, ScriptHit>>;
  /** Why nothing could be read, when it was not simply absent. */
  readonly problem?: string;
}

export const NO_SCRIPTS =
  "No scripts to read: no Luau files in the project and no Studio place bound";
const STATIC_NOTE = "A static code check: it shows the call exists, not that it runs or works.";

export const launchItem = (id: string | undefined) => LAUNCH_ITEMS.find((item) => item.id === id);

/** Every API name a detector looks for, each once. */
export const launchPatterns = () => [
  ...new Set(
    LAUNCH_ITEMS.flatMap((item) => [
      ...(item.requires ?? []).flat(),
      ...(item.onlyIf ? [item.onlyIf] : []),
    ]),
  ),
];

/** Whether the name appears in the code part of a line: before any `--` comment. */
const inCode = (line: string, pattern: string) => {
  const comment = line.indexOf("--");
  const at = line.indexOf(pattern);
  return at !== -1 && (comment === -1 || at < comment);
};

const excerpt = (line: string) => line.trim().slice(0, 120);

/**
 * Finds each name in the files' code lines. Lines inside a `--[[ ]]` block comment are skipped.
 * shortcut: a `--` inside a string literal hides the rest of its line; upgrade to a Luau tokenizer
 * if that misses real calls.
 */
export function scanFiles(
  files: ReadonlyArray<{ readonly path: string; readonly text: string }>,
  patterns: ReadonlyArray<string>,
) {
  const hits: Record<string, ScriptHit> = {};
  for (const file of files) {
    let inBlock = false;
    file.text.split(/\r?\n/).forEach((line, index) => {
      if (inBlock) {
        if (line.includes("]]")) inBlock = false;
        return;
      }
      if (/^\s*--\[=*\[/.test(line)) {
        inBlock = !line.includes("]]", line.indexOf("[[") + 2);
        return;
      }
      for (const pattern of patterns) {
        if (!inCode(line, pattern)) continue;
        const found = hits[pattern];
        hits[pattern] = found
          ? { ...found, count: found.count + 1 }
          : { path: file.path, line: index + 1, excerpt: excerpt(line), count: 1 };
      }
    });
  }
  return hits;
}

/** A search's matching lines (path, line, text) as a hit, comment lines dropped; null when none. */
export function hitFromLines(
  lines: ReadonlyArray<{ readonly path: string; readonly line: number; readonly text: string }>,
  pattern: string,
): ScriptHit | null {
  const code = lines.filter((entry) => inCode(entry.text, pattern));
  const first = code[0];
  return first
    ? { path: first.path, line: first.line, excerpt: excerpt(first.text), count: code.length }
    : null;
}

const readFrom = (scan: ScriptScan) =>
  scan.source === "disk"
    ? `${scan.files} Luau file${scan.files === 1 ? "" : "s"} on disk${scan.capped ? "; capped, more were not read" : ""}`
    : `the bound Studio place${scan.capped ? ", search results capped" : ""}`;

const filesText = (scan: ScriptScan) =>
  scan.source === "disk" ? `${scan.files} file${scan.files === 1 ? "" : "s"}` : "Studio place";

/** One item's result from the scripts read; manual items stay unknown until someone records them. */
export function launchRun(
  item: LaunchItem | undefined,
  scan: ScriptScan,
): Pick<NightshiftCheckRun, "state" | "summary" | "missing"> {
  if (!item) {
    return {
      state: "unknown",
      summary: "This launch rule names no known item.",
      missing: [`A launch item: one of ${LAUNCH_ITEMS.map((i) => i.id).join(", ")}`],
    };
  }
  if (item.manual) {
    return {
      state: "unknown",
      summary: `${item.title}: not recorded yet. Code cannot show this.`,
      missing: [item.manual],
    };
  }
  if (scan.source === "none") {
    return {
      state: "unknown",
      summary: `${item.title}: no scripts were read.`,
      missing: [scan.problem ?? NO_SCRIPTS],
    };
  }
  if (item.onlyIf && !scan.hits[item.onlyIf]) {
    // Not applicable is unknown with nothing missing: no pass is invented for it.
    return {
      state: "unknown",
      summary: `Not applicable: ${item.onlyIf} is not used in the scripts read (${readFrom(scan)}).`,
      missing: [],
    };
  }
  const groups = item.requires ?? [];
  const absent = groups.find((group) => !group.some((name) => scan.hits[name]));
  if (absent) {
    const line = `${absent.join(" or ")} is not called anywhere in the scripts read (${filesText(scan)})`;
    return { state: "fail", summary: `${line}.`, missing: [line] };
  }
  const found = groups.map((group) => scan.hits[group.find((name) => scan.hits[name])!]!);
  const first = found[0]!;
  const count = found.reduce((sum, hit) => sum + hit.count, 0);
  return {
    state: "pass",
    summary: `Found in ${first.path}:${first.line} (${count} match${count === 1 ? "" : "es"} in ${readFrom(scan)}): ${first.excerpt}. ${STATIC_NOTE}`,
    missing: [],
  };
}

/** A launch rule's run, from the scripts the server read for this measurement. */
export function launchReadiness({ rule, base, scripts }: KindInput): NightshiftCheckRun[] {
  const scan = scripts ?? { source: "none", files: null, capped: false, hits: {} };
  const item = launchItem(rule.params.launchItem);
  const detected = item !== undefined && item.manual === undefined;
  return [
    {
      ...base(),
      ...(detected && scan.source === "studio" ? { source: "studio-native" as const } : {}),
      ...(detected && scan.digest ? { scriptsDigest: scan.digest } : {}),
      environment: "Project scripts",
      method: detected ? "static" : "manual",
      ...launchRun(item, scan),
    },
  ];
}

/** A launch run that does not apply to this game: unknown with nothing missing. */
const notApplicable = (run: Pick<NightshiftCheckRun, "state" | "missing" | "recordedBy">) =>
  run.recordedBy === "rule" && run.state === "unknown" && run.missing.length === 0;

const THEMES = [
  ["first-session", "First session"],
  ["friends", "Friends and sharing"],
  ["analytics", "Analytics"],
] as const;
const ORDER: Partial<Record<NightshiftCheckState, number>> = { fail: 0, stale: 1, unknown: 2 };

/**
 * Launch items that are not passing, as at most one polish recommendation per theme, so a game
 * with no launch work yet gets three, not thirteen. Failures lead; a not-applicable item is left out.
 */
export function launchRecommendations(
  entries: ReadonlyArray<{
    readonly rule: NightshiftCheckRule;
    readonly run: NightshiftCheckRun;
    readonly state: NightshiftCheckState;
  }>,
): NightshiftRecommendation[] {
  const open = entries
    .filter((entry) => ORDER[entry.state] !== undefined && !notApplicable(entry.run))
    .flatMap((entry) => {
      const item = launchItem(entry.rule.params.launchItem);
      return item ? [{ ...entry, item }] : [];
    });
  return THEMES.flatMap(([theme, label]) => {
    const group = open
      .filter((entry) => entry.item.theme === theme)
      .sort(
        (a, b) =>
          ORDER[a.state]! - ORDER[b.state]! ||
          LAUNCH_ITEMS.indexOf(a.item) - LAUNCH_ITEMS.indexOf(b.item),
      );
    const lead = group[0];
    if (!lead) return [];
    const more = group.length - 1;
    return [
      {
        key: `launch:${theme}`,
        tier: "polish",
        title: `${lead.item.fix}${more > 0 ? ` (and ${more} more ${label.toLowerCase()} item${more === 1 ? "" : "s"})` : ""}`,
        reason:
          `${label}: ${group.map((entry) => `${entry.item.title} is ${entry.state}`).join("; ")}. ${lead.item.why}`.slice(
            0,
            4000,
          ),
        runIds: group.map((entry) => entry.run.id),
        changeIds: [],
        effort: "small",
        nextExperiment:
          lead.item.manual ??
          `Call the API where it fits, then run the checks again. Docs: ${lead.item.docs}`,
        wouldChange: "These launch items passing, or recorded.",
        action: { kind: "open-checks", ruleId: lead.rule.id },
      },
    ];
  });
}
