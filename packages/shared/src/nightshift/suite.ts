import {
  canonicalJsonDigest,
  NightshiftGameMode,
  NightshiftPerformanceMetric,
  type NightshiftCheckKind,
  type NightshiftCheckParams,
  type NightshiftCheckRule,
  type NightshiftDesignReference,
} from "@t3tools/contracts";

import { CHECK_KINDS } from "./checks/kinds.ts";
import { LAUNCH_ITEMS } from "./checks/launchItems.ts";
import { designRef } from "./designReference.ts";
import { defaultRules } from "./fixture.ts";

const PLACES = "four-places-worth-remembering";
const PHYSICAL = "rebuild-the-physical-game";
const FIRST_MINUTES = "the-first-three-minutes-are-part-of-the-game";
const ACCEPTANCE = "acceptance-tests-and-final-handoff";

/** The newest imported reference that has the After Hours brief's sections, or none. */
export function findAfterHoursBrief(references: ReadonlyArray<NightshiftDesignReference>) {
  return (
    [...references]
      .sort((a, b) => b.importedAt.localeCompare(a.importedAt))
      .find((reference) =>
        [PLACES, FIRST_MINUTES, ACCEPTANCE].every((anchor) =>
          reference.sections.some((section) => section.anchor === anchor),
        ),
      ) ?? null
  );
}

/** Where targets come from: the imported brief, the sample, or nowhere yet. */
type SuiteSource =
  | { readonly kind: "brief"; readonly reference: NightshiftDesignReference }
  | { readonly kind: "sample" }
  | null;

interface Entry {
  readonly id: string;
  readonly kind: NightshiftCheckKind;
  readonly title: string;
  readonly anchor: string;
  readonly goal: string;
  /** The goal's wording while it has no target. */
  readonly openGoal?: string;
  readonly targets?: NightshiftCheckParams;
  readonly params?: NightshiftCheckParams;
}

const ROUTES: ReadonlyArray<Entry> = [
  {
    id: "earliest-pickup",
    kind: "earliest-pickup",
    title: "Earliest jewel pickup",
    anchor: PLACES,
    goal: "Target at least 25 seconds to the earliest legal pickup under normal competitive rules",
    openGoal: "Earliest legal jewel pickup: no target set yet",
    targets: { minimumSeconds: 25 },
  },
  {
    id: "pair-escape",
    kind: "pair-escape",
    title: "Two-jewel escape",
    anchor: PLACES,
    goal: "60–90 seconds for a clean expert two-jewel escape",
    openGoal: "Clean expert two-jewel escape: no target set yet",
    targets: { minimumSeconds: 60, maximumSeconds: 90 },
  },
  {
    id: "route-alternatives",
    kind: "route-alternatives",
    title: "Alternative routes",
    anchor: ACCEPTANCE,
    goal: "Flag a best strategy over 15% faster than the next viable alternative",
    openGoal: "Gap between the best route and the next option: no target set yet",
    targets: { maxGapPercent: 15 },
  },
];

const OBSERVED: ReadonlyArray<Entry> = [
  {
    id: "escape-options",
    kind: "escape-options",
    title: "Escape options",
    anchor: ACCEPTANCE,
    goal: "Include vents and alternate exits on the way to the van",
  },
  {
    id: "vent-continuity",
    kind: "vent-continuity",
    title: "Vent continuity",
    anchor: PHYSICAL,
    goal: "Vents are continuous, clear at both ends and can be crawled both ways",
  },
  {
    id: "vent-crawl-both-ways",
    kind: "vent-crawl-both-ways",
    title: "Vent crawl both ways",
    anchor: ACCEPTANCE,
    goal: "Crawl every duct both ways in Play mode",
  },
  {
    id: "grille-closure-during-use",
    kind: "grille-closure-during-use",
    title: "Grille closure during use",
    anchor: ACCEPTANCE,
    goal: "A guard can close each grille while it is in use",
  },
  {
    id: "no-trapped-thief",
    kind: "no-trapped-thief",
    title: "No trapped thief",
    anchor: PHYSICAL,
    goal: "A thief is never left with no way out",
  },
  {
    id: "guard-sightline",
    kind: "guard-sightline",
    title: "Guard sightlines",
    anchor: PLACES,
    goal: "No single guard position covers two objectives",
  },
  {
    id: "objective-coverage",
    kind: "objective-coverage",
    title: "Objective coverage",
    anchor: PLACES,
    goal: "Five jewels in separate zones with distinct problems",
  },
  {
    id: "hazard-tells",
    kind: "hazard-tells",
    title: "Hazard tells",
    anchor: ACCEPTANCE,
    goal: "The hazard's tells, reach, line of sight, recovery and reset are readable",
  },
];

const MILESTONES: ReadonlyArray<readonly [seconds: number, goal: string]> = [
  [10, "Responsive character, working camera, one clear action"],
  [30, "First small win through a lock, grille or clever crossing"],
  [90, "First jewel secured"],
  [180, "Hazard understood, guided heist resolved, first level earned, rematch visible"],
];

const OPEN_MILESTONE: Entry = {
  id: "first-session-milestone",
  kind: "first-session-milestone",
  title: "First-session milestones",
  anchor: FIRST_MINUTES,
  goal: "First-session milestones: no target set yet",
};

const TAIL: ReadonlyArray<Entry> = [
  ...NightshiftGameMode.literals.map((mode): Entry => ({
    id: `mode-${mode}`,
    kind: "mode-regression",
    title: `Mode: ${mode}`,
    anchor: ACCEPTANCE,
    goal: `${mode} still works across full rounds`,
    params: { mode },
  })),
  ...NightshiftPerformanceMetric.literals.map((metric): Entry => ({
    id: `performance-${metric}`,
    kind: "performance",
    title: `Performance: ${metric}`,
    anchor: ACCEPTANCE,
    goal: `Record ${metric} on named devices and networks`,
    params: { metric },
  })),
];

// No section of the brief: the goal is the reason Roblox gives, not a design goal of the brief.
const LAUNCH: ReadonlyArray<Entry> = LAUNCH_ITEMS.map((item) => ({
  id: `launch-${item.id}`,
  kind: "launch-readiness",
  title: item.title,
  anchor: "",
  goal: item.why,
  params: { launchItem: item.id },
}));

function toRule(entry: Entry, source: SuiteSource): NightshiftCheckRule {
  const targeted = source !== null && entry.targets !== undefined;
  return {
    id: entry.id,
    kind: entry.kind,
    title: entry.title,
    designGoal:
      source === null || entry.anchor === ""
        ? { text: entry.openGoal ?? entry.goal }
        : source.kind === "sample"
          ? { text: entry.goal, source: "sample" }
          : {
              text: entry.goal,
              // Only a section the imported document has; never a dangling link.
              ...(source.reference.sections.some((section) => section.anchor === entry.anchor)
                ? { ref: designRef(source.reference.id, entry.anchor) }
                : {}),
              source: "design-reference",
            },
    params: {
      ...CHECK_KINDS[entry.kind].defaultParams,
      ...entry.params,
      ...(targeted ? entry.targets : {}),
    },
    enabled: true,
  };
}

/**
 * The After Hours starter suite. Targets come from the imported brief, with a reference to its
 * section; without one the same kinds come with no target, so they read unknown until set.
 */
export function afterHoursSuite(source: SuiteSource): NightshiftCheckRule[] {
  const milestones: ReadonlyArray<Entry> =
    source === null
      ? [OPEN_MILESTONE]
      : MILESTONES.map(([seconds, goal]) => ({
          id: `first-session-${seconds}s`,
          kind: "first-session-milestone",
          title: `First session: ${seconds} s`,
          anchor: FIRST_MINUTES,
          goal: `${seconds} s: ${goal}`,
          targets: { milestoneSeconds: seconds },
        }));
  return [...ROUTES, ...OBSERVED, ...milestones, ...TAIL, ...LAUNCH].map((entry) =>
    toRule(entry, source),
  );
}

/** The computed route rules with the sample's targets, for the five-jewel sample. */
export const sampleRouteRules = () => ROUTES.map((entry) => toRule(entry, { kind: "sample" }));

/**
 * Merges `incoming` into `existing`. A rule is only replaced while it still reads exactly as
 * Nightshift wrote it (one of `known`): anything the user changed is kept as it is. With
 * `complete`, unchanged rules Nightshift wrote that `incoming` no longer has are dropped.
 */
export function mergeRules(
  existing: ReadonlyArray<NightshiftCheckRule>,
  incoming: ReadonlyArray<NightshiftCheckRule>,
  {
    known,
    complete,
  }: { readonly known: ReadonlyArray<NightshiftCheckRule>; readonly complete: boolean },
): NightshiftCheckRule[] {
  const untouched = new Set(known.map(canonicalJsonDigest));
  const byId = new Map(incoming.map((rule) => [rule.id, rule]));
  const merged = existing.flatMap((rule) => {
    if (!untouched.has(canonicalJsonDigest(rule))) return [rule];
    const next = byId.get(rule.id);
    return next ? [next] : complete ? [] : [rule];
  });
  const ids = new Set(merged.map((rule) => rule.id));
  return [...merged, ...incoming.filter((rule) => !ids.has(rule.id))];
}

/** Every rule as Nightshift itself writes it, for telling an unchanged rule from an edited one. */
export const knownRules = (brief: NightshiftDesignReference | null) => [
  ...defaultRules(),
  ...defaultRules(25),
  ...afterHoursSuite(null),
  ...sampleRouteRules(),
  ...(brief === null ? [] : afterHoursSuite({ kind: "brief", reference: brief })),
];
