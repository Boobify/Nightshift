import type {
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftCheckTarget,
  NightshiftScene,
} from "@t3tools/contracts";

import type { ScriptScan } from "./launchReadiness.ts";
import type { PathInput } from "./pathfinding.ts";

/** The missing line of a check whose rule has no target yet. */
export const TARGET_MISSING =
  "A target for this check: set one in the rule or import your design brief";

export const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Everything a run carries that its kind does not decide. */
export type RunBase = Omit<NightshiftCheckRun, "state" | "method" | "summary" | "missing">;

export interface KindInput {
  readonly scene: NightshiftScene;
  readonly rule: NightshiftCheckRule;
  readonly target: NightshiftCheckTarget | undefined;
  /** A fresh base with a new run id each call. */
  readonly base: () => RunBase;
  /** The scripts the server read, for kinds computed from code. */
  readonly scripts?: ScriptScan | undefined;
  /** Roblox pathfinding times for a Studio capture, when the owner allowed the path script. */
  readonly paths?: PathInput | undefined;
}

export const meetsTarget = (value: number, target: NightshiftCheckTarget) =>
  target.op === ">="
    ? value >= target.value
    : target.op === "<="
      ? value <= target.value
      : value >= target.value && value <= (target.max ?? Infinity);

export const targetText = (target: NightshiftCheckTarget, units: string) =>
  (target.op === "between"
    ? `between ${target.value} and ${target.max} ${units}`
    : `${target.op === ">=" ? "at least" : "at most"} ${target.value} ${units}`
  ).trimEnd();

/** The rule's target from its params, or none when the params leave it open. */
export function ruleTarget(
  rule: Pick<NightshiftCheckRule, "kind" | "params">,
): NightshiftCheckTarget | undefined {
  const { minimumSeconds, maximumSeconds, maxGapPercent, milestoneSeconds } = rule.params;
  switch (rule.kind) {
    case "earliest-pickup":
      return minimumSeconds === undefined ? undefined : { op: ">=", value: minimumSeconds };
    case "pair-escape":
      if (minimumSeconds !== undefined && maximumSeconds !== undefined) {
        return { op: "between", value: minimumSeconds, max: maximumSeconds };
      }
      if (minimumSeconds !== undefined) return { op: ">=", value: minimumSeconds };
      return maximumSeconds === undefined ? undefined : { op: "<=", value: maximumSeconds };
    case "route-alternatives":
      return maxGapPercent === undefined ? undefined : { op: "<=", value: maxGapPercent };
    case "first-session-milestone":
      return milestoneSeconds === undefined ? undefined : { op: "<=", value: milestoneSeconds };
    default:
      return undefined;
  }
}
