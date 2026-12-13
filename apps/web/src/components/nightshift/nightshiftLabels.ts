import type {
  NightshiftCheckRun,
  NightshiftCheckState,
  NightshiftDataSource,
  NightshiftEstimateKind,
  NightshiftFocus,
  NightshiftRecommendation,
  NightshiftRecommendationTier,
  NightshiftRunMethod,
} from "@t3tools/contracts";
import {
  isAgentReported,
  isOnAgentScene,
  type NightshiftCheckArea,
} from "@t3tools/shared/nightshift/checks";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

export const NIGHTSHIFT_DISCLOSURE = msg(
  "Nightshift is an unofficial fork based on the T3 Code source code. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. or Roblox Corporation.",
);

export const WRITE_SCOPE_REASON = msg(
  "This connection can read the project but cannot change its files.",
);

export const HOST_SCOPE_REASON = msg(
  "This connection cannot start programs on the host, which connecting to Studio does.",
);
export const HOST_FILE_REASON = msg(
  "This connection cannot read files elsewhere on the host, which importing media does.",
);

// Studio draws its 3D view only while its window shows, so a hidden or minimized one gives none.
export const PICTURES_NEED_VISIBLE_STUDIO = msg(
  "Pictures need the Studio window visible on screen.",
);

export const CHECK_STATE_LABELS = {
  pass: msg({ context: "check state" })`Pass`,
  fail: msg({ context: "check state" })`Fail`,
  unknown: msg({ context: "check state" })`Unknown`,
  blocked: msg({ context: "check state" })`Blocked`,
  stale: msg({ context: "check state" })`Stale`,
} satisfies Record<NightshiftCheckState, unknown>;

const METHOD_LABELS = {
  simulated: msg({ context: "how a result was obtained" })`Simulated`,
  measured: msg({ context: "how a result was obtained" })`Measured`,
  manual: msg({ context: "how a result was obtained" })`Manual`,
  static: msg("Static code check: the call exists, not proof it runs"),
} satisfies Record<NightshiftRunMethod, unknown>;

const ESTIMATE_KIND_LABELS = {
  "straight-line-lower-bound": msg("straight-line lower bound"),
  "navigable-estimate": msg("navigable estimate"),
  "human-recording": msg("human recording"),
  pathfinding: msg("Roblox pathfinding: ignores doors, hazards, interactions and other players"),
} satisfies Record<NightshiftEstimateKind, unknown>;

/** How a pathfinding time is labelled wherever it is shown, with the walk speed it used. */
export const pathfindingLabel = (speed: number) =>
  msg`Roblox pathfinding at ${{ speed }} studs/s: ignores doors, hazards, interactions and other players`;

export const TIER_LABELS = {
  "data-loss": msg("Data loss"),
  "goal-blocker": msg("Goal blocker"),
  regression: msg("Regression"),
  "untested-change": msg("Untested change"),
  polish: msg({ context: "recommendation tier" })`Polish`,
} satisfies Record<NightshiftRecommendationTier, unknown>;

export const TIER_DESCRIPTIONS = {
  "data-loss": msg("Records that cannot be read, or a change with no stored undo."),
  "goal-blocker": msg("A check that fails a design goal."),
  regression: msg("A check that passed before and no longer does."),
  "untested-change": msg("An applied change whose checks were not run again."),
  polish: msg("Everything else, such as observations nobody has recorded yet."),
} satisfies Record<NightshiftRecommendationTier, unknown>;

export const EFFORT_LABELS = {
  small: msg({ context: "effort" })`Small effort`,
  medium: msg({ context: "effort" })`Medium effort`,
  large: msg({ context: "effort" })`Large effort`,
  unknown: msg({ context: "effort" })`Effort unknown`,
} satisfies Record<NightshiftRecommendation["effort"], unknown>;

export const FOCUS_LABELS = {
  "demo-tonight": msg("Demo tonight"),
  "full-rebuild": msg("Full rebuild"),
  "fix-a-bug": msg("Fix a bug"),
  explore: msg({ context: "focus mode" })`Explore`,
} satisfies Record<NightshiftFocus, unknown>;

export const DATA_SOURCE_LABELS = {
  fixture: msg("Fixture"),
  "studio-native": msg("Studio"),
  "studio-agent": msg("Studio agent"),
  "manual-import": msg("Manual import"),
} satisfies Record<NightshiftDataSource, unknown>;

export const ACTION_LABELS = {
  "plan-fix": msg("Plan a fix"),
  "run-checks": msg("Rerun checks"),
  "record-observation": msg("Record this observation"),
  "load-sample": msg("Load the sample"),
  "review-change": msg("Review the change"),
  "open-studio": msg("Open the Studio tab"),
  "set-target": msg("Set a target"),
  "open-playtest": msg("Open the playtest"),
  "open-demo": msg("Open the Demo tab"),
  "open-checks": msg("Open the Checks tab"),
} satisfies Record<NightshiftRecommendation["action"]["kind"], unknown>;

const AGENT_REPORTED = msg("Reported by an agent with Studio access");
const AGENT_CAPTURED = msg("Simulated on a scene an agent captured");

export const CHECK_AREA_LABELS = {
  routes: msg("Routes and timing"),
  "vents-guard": msg("Vents and guard play"),
  "first-session": msg("First session"),
  modes: msg({ context: "game modes" })`Modes`,
  performance: msg({ context: "check area" })`Performance`,
  launch: msg({ context: "check area" })`Launch`,
} satisfies Record<NightshiftCheckArea, unknown>;

/**
 * How a result was obtained, such as "Simulated · navigable estimate". A result an agent sent
 * says so first: Nightshift did not measure it.
 */
export const howObtained = (
  run: Pick<NightshiftCheckRun, "method" | "estimateKind" | "recordedBy" | "source" | "walkSpeed">,
  resolve: MessageResolver,
) => {
  // Its geometry came from an agent's capture; Nightshift computed the result itself.
  const prefix = isAgentReported(run)
    ? resolve(AGENT_REPORTED)
    : isOnAgentScene(run)
      ? resolve(AGENT_CAPTURED)
      : null;
  const estimate =
    run.estimateKind === "pathfinding" && run.walkSpeed !== undefined
      ? pathfindingLabel(run.walkSpeed)
      : run.estimateKind && ESTIMATE_KIND_LABELS[run.estimateKind];
  const how = estimate
    ? `${resolve(METHOD_LABELS[run.method])} · ${resolve(estimate)}`
    : resolve(METHOD_LABELS[run.method]);
  return prefix === null ? how : `${prefix} · ${how}`;
};
