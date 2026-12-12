import type {
  NightshiftPlaytestEvent,
  NightshiftPlaytestSignals,
  NightshiftPlaytestSummary,
  NightshiftRecommendation,
  NightshiftScene,
} from "@t3tools/contracts";

/**
 * What a playtest log's `[NS]` marker lines show: the time from joining to the first round, the
 * rounds, close finishes, players standing still and players off the map. Log text is untrusted:
 * it is matched against a strict grammar and only ever read as numbers and short words.
 */

const MAX_LINE = 500;
const MAX_MARKERS = 5000;
const MAX_LISTED = 20;
const MAX_SIDES = 20;
export const CLOSE_CALL_SECONDS = 2;
export const STUCK_SECONDS = 10;
const STUCK_STUDS = 1;
export const BOUNDS_MARGIN_STUDS = 20;
/** Roblox's first-play bounce windows: under 60 s, and 61 to 180 s. */
export const BOUNCE_WINDOWS = [60, 180] as const;
export const MIN_BALANCE_ROUNDS = 10;

const KINDS = ["player_joined", "round_start", "round_end", "pos", "event"] as const;
type MarkerKind = (typeof KINDS)[number];
const NUMERIC_KEYS = new Set(["t", "round", "margin", "x", "y", "z"]);
const HEAD = /(?:^|\s)\[NS\] (.+)$/;
const NAME = /^[a-z][a-z0-9_]{0,39}$/;
const KEY = /^[a-z][a-z0-9_]{0,31}$/;
const WORD = /^[A-Za-z0-9_.-]{1,40}$/;
// Bounded digits, so every number is finite.
const NUMBER = /^-?\d{1,15}(?:\.\d{1,9})?$/;

type Fields = Readonly<Record<string, string | number>>;

/** One marker line: `[NS] <event> key=value ...`, anywhere after the line's start or a space. */
export function parseMarker(text: string): { kind: MarkerKind; fields: Fields } | null {
  if (text.length > MAX_LINE) return null;
  const body = HEAD.exec(text)?.[1];
  if (body === undefined) return null;
  const [name, ...pairs] = body.trim().split(/\s+/);
  if (name === undefined || !NAME.test(name)) return null;
  const fields: Record<string, string | number> = {};
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    const key = pair.slice(0, eq);
    const raw = pair.slice(eq + 1);
    if (eq <= 0 || !KEY.test(key) || Object.hasOwn(fields, key)) return null;
    if (NUMBER.test(raw)) fields[key] = Number(raw);
    else if (NUMERIC_KEYS.has(key) || !WORD.test(raw)) return null;
    else fields[key] = raw;
  }
  return (KINDS as ReadonlyArray<string>).includes(name)
    ? { kind: name as MarkerKind, fields }
    : // A well-formed event Nightshift does not know is kept as a free-form event.
      { kind: "event", fields: { ...fields, name } };
}

interface Marker {
  readonly kind: MarkerKind;
  readonly fields: Fields;
  /** The line's index in the log. */
  readonly index: number;
  /** Seconds on the game's own clock, from `t`. */
  readonly t: number | null;
  /** Seconds from the log, only for a line read live from Studio's console. */
  readonly logSeconds: number | null;
}

type Basis = "markers" | "log-times";
type Span = { readonly seconds: number; readonly basis: Basis };

const num = (value: string | number | undefined) => (typeof value === "number" ? value : undefined);
const word = (value: string | number | undefined) =>
  value === undefined ? undefined : String(value);

/** Seconds from `a` to `b`: on the game's clock when both carry `t`, else on live log times. */
function span(a: Marker, b: Marker): Span | null {
  if (a.t !== null && b.t !== null) return { seconds: b.t - a.t, basis: "markers" };
  if (a.logSeconds !== null && b.logSeconds !== null) {
    return { seconds: b.logSeconds - a.logSeconds, basis: "log-times" };
  }
  return null;
}

export type FirstRound =
  | Span
  | { readonly unknown: "no-join" | "no-round" | "no-times" | "round-first" };

export interface SignalRound {
  readonly round: number;
  readonly seconds: number | null;
  readonly basis?: Basis;
  readonly winner?: string;
  readonly margin?: number;
  readonly reason?: string;
  readonly ended: boolean;
}

export interface StuckPlayer {
  readonly player: string;
  readonly round: number;
  readonly seconds: number;
}

export interface Bounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/** The scene's extent from its objects, or null when it has fewer than two to span. */
export function sceneBounds(scene: Pick<NightshiftScene, "objects"> | null): Bounds | null {
  if (!scene || scene.objects.length < 2) return null;
  const xs = scene.objects.flatMap((o) => {
    const half = (o.size?.[0] ?? 0) / 2;
    return [o.position[0] - half, o.position[0] + half];
  });
  const zs = scene.objects.flatMap((o) => {
    const half = (o.size?.[1] ?? 0) / 2;
    return [o.position[1] - half, o.position[1] + half];
  });
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minZ: Math.min(...zs),
    maxZ: Math.max(...zs),
  };
}

export interface SessionSignals {
  readonly markers: number;
  /** Lines that were not markers. */
  readonly ignored: number;
  /** More than 5,000 markers: the rest were not read. */
  readonly capped: boolean;
  readonly firstRound: FirstRound;
  /** `<entry>+<intro>` from the first `player_joined`, when it names both. */
  readonly variant?: string;
  readonly rounds: ReadonlyArray<SignalRound>;
  readonly closeCallSeconds: number;
  readonly closeCalls: ReadonlyArray<SignalRound>;
  readonly stuckSeconds: number;
  /** Longest first, at most 20. */
  readonly stuck: ReadonlyArray<StuckPlayer>;
  /** Null when there are no scene bounds to hold positions against. */
  readonly outOfBounds: {
    readonly count: number;
    readonly first: ReadonlyArray<{
      readonly player?: string;
      readonly x: number;
      readonly z: number;
      readonly round?: number;
    }>;
  } | null;
}

export function sessionSignals(
  events: ReadonlyArray<Pick<NightshiftPlaytestEvent, "text" | "t" | "captured">>,
  options: {
    readonly closeCallSeconds?: number | undefined;
    readonly stuckSeconds?: number;
    readonly bounds?: Bounds | null;
  } = {},
): SessionSignals {
  const closeCallSeconds = options.closeCallSeconds ?? CLOSE_CALL_SECONDS;
  const stuckSeconds = options.stuckSeconds ?? STUCK_SECONDS;
  const markers: Marker[] = [];
  let ignored = 0;
  let capped = false;
  events.forEach((event, index) => {
    const parsed = parseMarker(event.text);
    if (!parsed) {
      ignored++;
      return;
    }
    if (markers.length >= MAX_MARKERS) {
      capped = true;
      return;
    }
    markers.push({
      ...parsed,
      index,
      t: num(parsed.fields.t) ?? null,
      logSeconds: event.captured ? event.t / 1000 : null,
    });
  });

  const join = markers.find((m) => m.kind === "player_joined");
  const start = markers.find((m) => m.kind === "round_start");
  const timed = join && start ? span(join, start) : null;
  const firstRound: FirstRound = !join
    ? { unknown: "no-join" }
    : !start
      ? { unknown: "no-round" }
      : !timed
        ? { unknown: "no-times" }
        : timed.seconds < 0
          ? { unknown: "round-first" }
          : timed;
  const entry = word(join?.fields.entry);
  const intro = word(join?.fields.intro);

  const rounds: SignalRound[] = [];
  const open = new Map<number, { marker: Marker; slot: number }>();
  let inRound: number | null = null;
  const anchors = new Map<string, Marker>();
  const stuck = new Map<string, StuckPlayer>();
  const bounds = options.bounds ?? null;
  const outside: NonNullable<SessionSignals["outOfBounds"]>["first"][number][] = [];
  let outsideCount = 0;

  for (const marker of markers) {
    const { fields } = marker;
    if (marker.kind === "round_start") {
      const round = num(fields.round) ?? rounds.length + 1;
      open.set(round, { marker, slot: rounds.length });
      rounds.push({ round, seconds: null, ended: false });
      inRound = round;
      anchors.clear();
    } else if (marker.kind === "round_end") {
      const round: number = num(fields.round) ?? inRound ?? rounds.length + 1;
      const started = open.get(round);
      open.delete(round);
      const duration = started ? span(started.marker, marker) : null;
      const ended = {
        round,
        seconds: duration?.seconds ?? null,
        ...(duration ? { basis: duration.basis } : {}),
        ...(word(fields.winner) === undefined ? {} : { winner: word(fields.winner)! }),
        ...(num(fields.margin) === undefined ? {} : { margin: num(fields.margin)! }),
        ...(word(fields.reason) === undefined ? {} : { reason: word(fields.reason)! }),
        ended: true,
      };
      if (started) rounds[started.slot] = ended;
      else rounds.push(ended);
      if (inRound === round) inRound = null;
      anchors.clear();
    } else if (marker.kind === "pos") {
      const x = num(fields.x);
      const z = num(fields.z);
      const player = word(fields.player);
      if (x === undefined || z === undefined) continue;
      if (
        bounds &&
        (x < bounds.minX - BOUNDS_MARGIN_STUDS ||
          x > bounds.maxX + BOUNDS_MARGIN_STUDS ||
          z < bounds.minZ - BOUNDS_MARGIN_STUDS ||
          z > bounds.maxZ + BOUNDS_MARGIN_STUDS)
      ) {
        outsideCount++;
        if (outside.length < MAX_LISTED) {
          outside.push({
            ...(player === undefined ? {} : { player }),
            x,
            z,
            ...(inRound === null ? {} : { round: inRound }),
          });
        }
      }
      if (inRound === null || player === undefined) continue;
      const anchor = anchors.get(player);
      const moved =
        !anchor ||
        Math.hypot(
          x - num(anchor.fields.x)!,
          (num(fields.y) ?? 0) - (num(anchor.fields.y) ?? 0),
          z - num(anchor.fields.z)!,
        ) > STUCK_STUDS;
      if (moved) {
        anchors.set(player, marker);
        continue;
      }
      const still = span(anchor, marker)?.seconds;
      const key = `${inRound}\u0000${player}`;
      if (still !== undefined && still > stuckSeconds && still > (stuck.get(key)?.seconds ?? 0)) {
        stuck.set(key, { player, round: inRound, seconds: still });
      }
    }
  }

  return {
    markers: markers.length,
    ignored,
    capped,
    firstRound,
    ...(entry !== undefined && intro !== undefined ? { variant: `${entry}+${intro}` } : {}),
    rounds,
    closeCallSeconds,
    closeCalls: rounds.filter(
      (round) => round.ended && round.margin !== undefined && round.margin < closeCallSeconds,
    ),
    stuckSeconds,
    stuck: [...stuck.values()].sort((a, b) => b.seconds - a.seconds).slice(0, MAX_LISTED),
    outOfBounds: bounds ? { count: outsideCount, first: outside } : null,
  };
}

/** Where a first round time falls against the two bounce windows. */
export const bounceWindow = (seconds: number) =>
  seconds <= BOUNCE_WINDOWS[0] ? "under-60" : seconds <= BOUNCE_WINDOWS[1] ? "61-180" : "past-180";

/** The compact record a session keeps when it ends, for the overview and for agents. */
export function signalsSummary(signals: SessionSignals): NightshiftPlaytestSignals {
  const wins: Record<string, number> = {};
  for (const round of signals.rounds) {
    if (round.winner === undefined) continue;
    if (wins[round.winner] === undefined && Object.keys(wins).length >= MAX_SIDES) continue;
    wins[round.winner] = (wins[round.winner] ?? 0) + 1;
  }
  const { firstRound } = signals;
  const longest = signals.stuck[0];
  return {
    markers: signals.markers,
    ignored: signals.ignored,
    ...(signals.capped ? { capped: true as const } : {}),
    ...("seconds" in firstRound
      ? { firstRoundSeconds: firstRound.seconds, firstRoundBasis: firstRound.basis }
      : {}),
    rounds: signals.rounds.length,
    wins,
    closeCalls: signals.closeCalls.length,
    ...(longest ? { stuck: longest } : {}),
    ...(signals.outOfBounds ? { outOfBounds: signals.outOfBounds.count } : {}),
  };
}

/** Wins per side across rounds; whether there are enough to judge, and the leading side's share. */
export function sideBalance(wins: Readonly<Record<string, number>>) {
  const sides = Object.entries(wins).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const n = sides.reduce((sum, [, count]) => sum + count, 0);
  const leader = sides[0];
  const share = leader && n > 0 ? leader[1] / n : 0;
  const judged = n >= MIN_BALANCE_ROUNDS;
  return { sides, n, judged, leader, share, lopsided: judged && (share < 0.35 || share > 0.65) };
}

const median = (values: ReadonlyArray<number>) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length === 0
    ? null
    : sorted.length % 2 === 1
      ? sorted[middle]!
      : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/** Rounds across the listed sessions that kept signals. */
export function roundsOverview(
  playtests: ReadonlyArray<Pick<NightshiftPlaytestSummary, "signals">>,
) {
  const signals = playtests.flatMap((p) => (p.signals ? [p.signals] : []));
  const wins: Record<string, number> = {};
  for (const entry of signals) {
    for (const [side, count] of Object.entries(entry.wins)) wins[side] = (wins[side] ?? 0) + count;
  }
  const times = signals.flatMap((s) =>
    s.firstRoundSeconds === undefined ? [] : [s.firstRoundSeconds],
  );
  return {
    sessions: signals.length,
    rounds: signals.reduce((sum, s) => sum + s.rounds, 0),
    balance: sideBalance(wins),
    closeCalls: signals.reduce((sum, s) => sum + s.closeCalls, 0),
    firstRound: { median: median(times), n: times.length },
  };
}

const s = (seconds: number) => `${seconds.toFixed(1)} s`;

/**
 * At most three polish recommendations from the sessions' signals, newest session first: a first
 * round past 60 s, a lopsided side balance over 10 or more rounds, and a stuck player.
 */
export function signalRecommendations(
  playtests: ReadonlyArray<Pick<NightshiftPlaytestSummary, "id" | "name" | "signals">>,
): NightshiftRecommendation[] {
  const recommendations: NightshiftRecommendation[] = [];
  const open = (playtestId: string) => ({ kind: "open-playtest" as const, playtestId });
  const timed = playtests.find((p) => p.signals?.firstRoundSeconds !== undefined);
  const seconds = timed?.signals?.firstRoundSeconds;
  if (timed && seconds !== undefined && seconds > BOUNCE_WINDOWS[0]) {
    recommendations.push({
      key: `signals:first-round:${timed.id}`.slice(0, 512),
      tier: "polish",
      title: `First round starts after 60 s (measured ${s(seconds)})`,
      reason:
        `Playtest "${timed.name}": ${s(seconds)} from the first player joining to the first round, ${timed.signals?.firstRoundBasis === "log-times" ? "from log times" : "from the game's own clock"}. Roblox counts first-play bounce under 60 s and between 61 and 180 s.`.slice(
          0,
          4000,
        ),
      runIds: (timed.signals?.checkRuns ?? []).flatMap((entry) => entry.runId ?? []),
      changeIds: [],
      effort: "medium",
      nextExperiment:
        "Shorten what stands between joining and the first round, then playtest again.",
      wouldChange: "A first round within 60 s in the next session.",
      action: open(timed.id),
    });
  }
  const balance = roundsOverview(playtests).balance;
  const newest = playtests.find((p) => p.signals);
  if (balance.lopsided && balance.leader && newest) {
    recommendations.push({
      key: "signals:side-balance",
      tier: "polish",
      title: `${balance.leader[0]} won ${balance.leader[1]} of ${balance.n} rounds`,
      reason:
        `Across the listed playtests, wins per side: ${balance.sides.map(([side, count]) => `${side} ${count}`).join(", ")}. A share outside 35 to 65 % over ${MIN_BALANCE_ROUNDS} or more rounds suggests one side has an edge.`.slice(
          0,
          4000,
        ),
      runIds: [],
      changeIds: [],
      effort: "medium",
      nextExperiment: "Watch the rounds the other side lost and find where the edge comes from.",
      wouldChange: "Wins per side between 35 and 65 % over the next rounds.",
      action: open(newest.id),
    });
  }
  const stuckIn = playtests.find((p) => p.signals?.stuck);
  const stuck = stuckIn?.signals?.stuck;
  if (stuckIn && stuck) {
    recommendations.push({
      key: `signals:stuck:${stuckIn.id}`.slice(0, 512),
      tier: "polish",
      title: `A player was stuck for ${s(stuck.seconds)} in round ${stuck.round}`,
      reason:
        `Playtest "${stuckIn.name}": ${stuck.player} stayed within 1 stud for ${s(stuck.seconds)} inside round ${stuck.round}, by its pos markers.`.slice(
          0,
          4000,
        ),
      runIds: [],
      changeIds: [],
      effort: "small",
      nextExperiment:
        "Open the session's log around that round and look at where the player stood.",
      wouldChange: "No player standing still for long inside a round.",
      action: open(stuckIn.id),
    });
  }
  return recommendations;
}

/** A few English lines for agents: the session's first round, rounds and flags. */
export function signalsLines(signals: NightshiftPlaytestSignals) {
  const sides = Object.entries(signals.wins).map(([side, count]) => `${side} ${count}`);
  return [
    signals.firstRoundSeconds === undefined
      ? "first round: unknown"
      : `first round: ${s(signals.firstRoundSeconds)} (${signals.firstRoundBasis === "log-times" ? "from log times" : "game clock"}; bounce window ${bounceWindow(signals.firstRoundSeconds)})`,
    `rounds: ${signals.rounds}${sides.length === 0 ? "" : ` (wins ${sides.join(", ")})`}; close calls: ${signals.closeCalls}`,
    `stuck: ${signals.stuck ? `${signals.stuck.player} ${s(signals.stuck.seconds)} in round ${signals.stuck.round}` : "none"}; out of bounds: ${signals.outOfBounds ?? "not evaluated"}`,
    `${signals.markers} markers, ${signals.ignored} other lines${signals.capped ? ", capped at 5000" : ""}`,
  ];
}
