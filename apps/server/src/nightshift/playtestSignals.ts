import type {
  NightshiftCheckRule,
  NightshiftCheckState,
  NightshiftPlaytest,
  NightshiftPlaytestSignals,
  NightshiftProjectConfig,
  NightshiftUserObservation,
} from "@t3tools/contracts";
import { meetsTarget, ruleTarget } from "@t3tools/shared/nightshift/checks";
import {
  bounceWindow,
  sceneBounds,
  sessionSignals,
  signalsSummary,
} from "@t3tools/shared/nightshift/playtestSignals";
import * as Effect from "effect/Effect";

import type * as NightshiftStore from "./NightshiftStore.ts";
import { fail } from "./NightshiftStore.ts";
import { recordObservation } from "./nightshiftChecks.ts";
import { activeScene, readRules } from "./nightshiftRecords.ts";
import type { LogIndex } from "./playtestLog.ts";

type Store = Effect.Success<typeof NightshiftStore.make>;

const FIRST_ROUND_ITEM = "first-round-under-60s";
const MAX_EVIDENCE = 100;

const RUN_SOURCE = {
  "studio-native": "studio-native",
  "studio-agent": "studio-agent",
  manual: "manual-import",
} as const;

/**
 * The first-session rule a first round time answers: one whose title or goal names a round, or the
 * open placeholder. A milestone such as "first jewel secured" is not the first round.
 */
const firstSessionRule = (rules: ReadonlyArray<NightshiftCheckRule>) =>
  rules.find(
    (rule) =>
      rule.enabled &&
      rule.kind === "first-session-milestone" &&
      (rule.id === "first-session-milestone" ||
        /\brounds?\b/i.test(`${rule.title} ${rule.designGoal.text}`)),
  );

const launchRule = (rules: ReadonlyArray<NightshiftCheckRule>) =>
  rules.find(
    (rule) =>
      rule.enabled &&
      rule.kind === "launch-readiness" &&
      rule.params.launchItem === FIRST_ROUND_ITEM,
  );

const WINDOW_TEXT = {
  "under-60": "within 60 s",
  "61-180": "inside the 61–180 s bounce window",
  "past-180": "past both bounce windows",
} as const;

/**
 * A session's signals, from its whole log, when it ends. A first round time taken from `t`
 * markers or live console times is written, through the same path as a person's observation, as a
 * measured run of the first-session rule and of the launch item `first-round-under-60s`, when
 * those rules exist. A session ends once, so it never writes them twice.
 */
export const endSignals = Effect.fn("NightshiftPlaytestSignals.end")(function* (
  store: Store,
  root: string,
  project: NightshiftProjectConfig,
  playtest: NightshiftPlaytest,
  log: LogIndex,
  include: (state: NightshiftCheckState) => boolean,
  ids: { readonly newId: Effect.Effect<string>; readonly now: string },
  environment: string,
) {
  const synced = yield* log.sync(store, root, playtest.id);
  const events = yield* log.read(store, synced, 0, synced.ends.length, playtest.startedAt);
  const current = yield* activeScene(store, root, project).pipe(Effect.option);
  // Positions are held against the scene this session played on, or not at all.
  const scene =
    current._tag === "Some" && current.value.scene.id === playtest.sceneId
      ? current.value.scene
      : null;
  const signals = sessionSignals(events, {
    closeCallSeconds: project.closeCallSeconds,
    bounds: sceneBounds(scene),
  });
  if (signals.markers === 0) return undefined;
  const summary: NightshiftPlaytestSignals = signalsSummary(signals);
  const { firstRound } = signals;
  if (!("seconds" in firstRound)) return summary;

  const rules = (yield* readRules(store, root)).value ?? [];
  const seconds = Number(firstRound.seconds.toFixed(3));
  const basis =
    firstRound.basis === "markers"
      ? "from [NS] t markers on the game's clock"
      : "from log times, to within one 2 s console read";
  const lead = `Playtest "${playtest.scenario.name}": the first round started ${seconds} s after the first player joined (${basis})`;
  const targets = [firstSessionRule(rules), launchRule(rules)].flatMap((rule) =>
    rule ? [rule] : [],
  );
  const checkRuns: NonNullable<NightshiftPlaytestSignals["checkRuns"]>[number][] = [];
  for (const rule of targets) {
    const launch = rule.kind === "launch-readiness";
    const target = ruleTarget(rule);
    const state: NightshiftCheckState = launch
      ? seconds <= 60
        ? "pass"
        : "fail"
      : target
        ? meetsTarget(seconds, target)
          ? "pass"
          : "fail"
        : "unknown";
    if (!include(state)) continue;
    const stored = yield* Effect.gen(function* () {
      if (!launch && signals.variant === undefined) {
        return yield* fail(
          "invalid-input",
          "A first-session result needs its entry and intro variant: add entry=<immediate-play|play-screen|garage> intro=<with-intro|without-intro> to the player_joined marker.",
        );
      }
      if (playtest.sceneId === null || playtest.sceneRevision === null) {
        return yield* fail("invalid-input", "No scene was loaded when this session started.");
      }
      if (scene === null) {
        return yield* fail("invalid-input", "The active scene changed during this session.");
      }
      const observation: NightshiftUserObservation = {
        ruleId: rule.id,
        ...(launch || signals.variant === undefined ? {} : { variant: signals.variant }),
        state,
        method: "measured",
        value: seconds,
        units: "s",
        environment,
        ...(Object.keys(playtest.environmentDetail).length === 0
          ? {}
          : { environmentDetail: playtest.environmentDetail }),
        summary: launch ? `${lead}: ${WINDOW_TEXT[bounceWindow(seconds)]}.` : `${lead}.`,
        evidence: [{ kind: "playtest" as const, ref: playtest.id }, ...playtest.evidence].slice(
          0,
          MAX_EVIDENCE,
        ),
      };
      return yield* recordObservation(
        store,
        root,
        { scene, revision: playtest.sceneRevision },
        observation,
        { runId: yield* ids.newId, now: ids.now, source: RUN_SOURCE[playtest.source] },
      );
    }).pipe(
      Effect.map((run) => ({ runId: run.id })),
      Effect.catchIf(
        (error) => error.reason === "invalid-input" || error.reason === "no-scene",
        (error) => Effect.succeed({ problem: error.detail }),
      ),
    );
    checkRuns.push({ ruleId: rule.id, ...stored });
  }
  return checkRuns.length === 0 ? summary : { ...summary, checkRuns };
});
