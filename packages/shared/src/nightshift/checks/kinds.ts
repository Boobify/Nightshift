import type {
  NightshiftCheckKind,
  NightshiftCheckParams,
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftDependency,
  NightshiftPerformanceMetric,
} from "@t3tools/contracts";

import { type KindInput, TARGET_MISSING } from "./common.ts";
import { earliestPickup } from "./earliestPickup.ts";
import { pairEscape } from "./pairEscape.ts";
import { routeAlternatives } from "./routeAlternatives.ts";

export const CHECK_AREAS = [
  "routes",
  "vents-guard",
  "first-session",
  "modes",
  "performance",
] as const;
export type NightshiftCheckArea = (typeof CHECK_AREAS)[number];

interface CheckKindDefinition {
  readonly area: NightshiftCheckArea;
  /** What, when it changes, makes a result of this kind stale. */
  readonly dependsOn: ReadonlyArray<NightshiftDependency>;
  readonly defaultParams: NightshiftCheckParams;
  /** True when the kind judges a value against a target held in its params. */
  readonly targeted: boolean;
  /** Computed from geometry; without it the kind is an observation that stays unknown. */
  readonly compute?: (input: KindInput) => NightshiftCheckRun[];
  /** How a person observes it, for kinds that cannot be computed. */
  readonly instruction?: string;
}

const ROUTE_DEPENDENCIES = ["geometry", "tunables"] as const;
const PLAY_DEPENDENCIES = ["geometry", "scripts"] as const;

const manual = (
  area: NightshiftCheckArea,
  instruction: string,
  dependsOn: ReadonlyArray<NightshiftDependency> = PLAY_DEPENDENCIES,
): CheckKindDefinition => ({ area, dependsOn, defaultParams: {}, targeted: false, instruction });

/** Every rule kind: where it is shown, what it depends on, and how a result is obtained. */
export const CHECK_KINDS: Record<NightshiftCheckKind, CheckKindDefinition> = {
  "earliest-pickup": {
    area: "routes",
    dependsOn: ROUTE_DEPENDENCIES,
    defaultParams: {},
    targeted: true,
    compute: earliestPickup,
  },
  "pair-escape": {
    area: "routes",
    dependsOn: ROUTE_DEPENDENCIES,
    defaultParams: {},
    targeted: true,
    compute: pairEscape,
  },
  "route-alternatives": {
    area: "routes",
    dependsOn: ROUTE_DEPENDENCIES,
    defaultParams: {},
    targeted: true,
    compute: routeAlternatives,
  },
  "escape-options": manual(
    "routes",
    "Walk every exit from each jewel to the van in Play mode, vents and alternate exits included",
  ),
  "vent-continuity": manual(
    "vents-guard",
    "A real crawl through each vent in both directions in Play mode",
  ),
  "vent-crawl-both-ways": manual(
    "vents-guard",
    "Crawl every duct both ways in Play mode and confirm walkable, enclosed ends",
  ),
  "grille-closure-during-use": manual(
    "vents-guard",
    "Have a guard close each grille while a thief is inside, and record what happens",
  ),
  "no-trapped-thief": manual(
    "vents-guard",
    "Try to trap a thief behind every grille and door; record any place with no way out",
  ),
  "guard-sightline": manual("vents-guard", "A capture of what each guard position can see"),
  "objective-coverage": manual(
    "vents-guard",
    "Record which jewels each guard position can watch at the same time",
  ),
  "hazard-tells": manual(
    "vents-guard",
    "Test the hazard's tells, reach, line of sight, recovery and reset in Play mode",
    ["scripts", "tunables"],
  ),
  "first-session-milestone": {
    area: "first-session",
    dependsOn: ["geometry", "scripts", "tunables"],
    defaultParams: {},
    targeted: true,
    instruction:
      "Time a fresh join until this milestone, noting the entry and intro variant and the network",
  },
  "mode-regression": {
    ...manual("modes", "Play a full round in this mode and record whether it still works", [
      "scripts",
    ]),
    defaultParams: { mode: "practice" },
  },
  performance: {
    ...manual(
      "performance",
      "Measure this on a named device and network; an emulator cannot prove phone performance",
    ),
    defaultParams: { metric: "frame-time" },
  },
};

const METRIC_UNITS: Record<NightshiftPerformanceMetric, string> = {
  "frame-time": "ms",
  "instance-count": "instances",
  "initial-transfer": "MB",
  "loading-phase": "s",
  "touch-reach": "%",
  "input-coverage": "%",
};

/** The units a rule's values are recorded in, when it records a value at all. */
export function ruleUnits(rule: Pick<NightshiftCheckRule, "kind" | "params">) {
  switch (rule.kind) {
    case "earliest-pickup":
    case "pair-escape":
    case "first-session-milestone":
      return "s";
    case "route-alternatives":
      return "%";
    case "performance":
      return METRIC_UNITS[rule.params.metric ?? "frame-time"];
    default:
      return undefined;
  }
}

/** The run of a kind that cannot be computed: unknown until someone observes it. */
export function unobserved({ rule, target, base }: KindInput): NightshiftCheckRun[] {
  const kind = CHECK_KINDS[rule.kind];
  return [
    {
      ...base(),
      state: "unknown",
      method: "manual",
      summary: `${rule.title}: not observed in this build yet.`,
      missing: [
        ...(kind.instruction ? [kind.instruction] : []),
        ...(kind.targeted && !target ? [TARGET_MISSING] : []),
      ],
    },
  ];
}
