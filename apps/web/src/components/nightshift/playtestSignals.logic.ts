import {
  bounceWindow,
  type FirstRound,
  type roundsOverview,
  type SignalRound,
} from "@t3tools/shared/nightshift/playtestSignals";
import { msg, part, plural } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

/** Where the markers convention is written up, with the Luau module to paste into the game. */
export const MARKERS_DOC =
  "https://github.com/Boobify/Nightshift/blob/after-hours/docs/nightshift/playtest-markers.md";

const UNKNOWN = {
  "no-join": msg("First round time unknown: no player_joined marker."),
  "no-round": msg("First round time unknown: no round_start marker."),
  "no-times": msg(
    "First round time unknown: the markers carry no t, and pasted or agent lines carry the time they were submitted.",
  ),
  "round-first": msg(
    "First round time unknown: the first round started before the first join in this log.",
  ),
};

/** The first round time against the two bounce windows and how it was timed, or why it is unknown. */
export function firstRoundText(firstRound: FirstRound, resolve: MessageResolver): string {
  if ("unknown" in firstRound) return resolve(UNKNOWN[firstRound.unknown]);
  const seconds = firstRound.seconds.toFixed(1);
  const window = bounceWindow(firstRound.seconds);
  const verdict =
    window === "under-60"
      ? resolve(msg`${{ seconds }} s from joining to the first round: within 60 s.`)
      : window === "61-180"
        ? resolve(
            msg`${{ seconds }} s from joining to the first round: inside the 61–180 s bounce window.`,
          )
        : resolve(msg`${{ seconds }} s from joining to the first round: past both bounce windows.`);
  const basis =
    firstRound.basis === "markers"
      ? resolve(msg("From [NS] t markers, on the game's clock."))
      : resolve(msg("From log times, to within one 2 s console read."));
  return `${verdict} ${basis}`;
}

type Overview = ReturnType<typeof roundsOverview>;

/** Wins per side with n, or that there are too few rounds to judge. */
export function balanceText(balance: Overview["balance"], resolve: MessageResolver): string {
  const n = balance.n;
  if (!balance.judged) return resolve(msg`Too few rounds to judge (${{ n }})`);
  const sides = balance.sides.map(([side, count]) => `${side} ${count}`).join(" · ");
  return resolve(msg`Wins per side: ${{ sides }} (n = ${{ n }})`);
}

export function medianText(firstRound: Overview["firstRound"], resolve: MessageResolver): string {
  const n = firstRound.n;
  if (firstRound.median === null) return resolve(msg("Median first round: none timed yet"));
  const seconds = firstRound.median.toFixed(1);
  return resolve(msg`Median first round: ${{ seconds }} s (n = ${{ n }})`);
}

/** How many markers a log held and how many of its lines were not markers. */
export function markersText(markers: number, count: number, resolve: MessageResolver): string {
  return resolve(
    msg`${plural(
      { count },
      {
        one: part`${{ markers }} markers · ${{ count }} line was not a marker`,
        other: part`${{ markers }} markers · ${{ count }} lines were not markers`,
      },
    )}`,
  );
}

/** The rounds counted across the ended sessions that had markers. */
export function roundsText(rounds: number, count: number, resolve: MessageResolver): string {
  return resolve(
    msg`${plural(
      { count },
      {
        one: part`${{ rounds }} rounds in ${{ count }} session with markers`,
        other: part`${{ rounds }} rounds in ${{ count }} sessions with markers`,
      },
    )}`,
  );
}

/** The note stored beside a clip, so the evidence says which close call it shows. Data, in English. */
export const clipNote = (round: Pick<SignalRound, "round" | "margin">) =>
  `Clip of the close call in round ${round.round} (margin ${round.margin?.toFixed(2) ?? "?"} s)`;
