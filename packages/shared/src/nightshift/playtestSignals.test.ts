import type { NightshiftPlaytestSignals } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  parseMarker,
  roundsOverview,
  sceneBounds,
  sessionSignals,
  signalRecommendations,
  signalsLines,
  signalsSummary,
  sideBalance,
} from "./playtestSignals.ts";

// A pasted or agent line: its log time is when it was submitted, so it is never a time base.
const line = (text: string, t = 0) => ({ text, t });
// A line read live from Studio's console, at `seconds` into the session.
const live = (text: string, seconds: number) => ({
  text,
  t: seconds * 1000,
  captured: true as const,
});

describe("parseMarker", () => {
  it("reads events, numbers and words, anywhere after the line's start or a space", () => {
    expect(
      parseMarker("[NS] round_end round=2 winner=red margin=1.25 reason=timeout t=88"),
    ).toEqual({
      kind: "round_end",
      fields: { round: 2, winner: "red", margin: 1.25, reason: "timeout", t: 88 },
    });
    expect(parseMarker("[Server] [NS] player_joined player=Ana_1 t=-0.5")).toEqual({
      kind: "player_joined",
      fields: { player: "Ana_1", t: -0.5 },
    });
    expect(parseMarker("12:00:01.500  [NS] pos player=Bo x=1 y=2.5 z=-3")?.fields).toEqual({
      player: "Bo",
      x: 1,
      y: 2.5,
      z: -3,
    });
    // An unknown, well-formed event is kept as a free-form event under its own name.
    expect(parseMarker("[NS] grille_closed player=Bo t=3")).toEqual({
      kind: "event",
      fields: { player: "Bo", t: 3, name: "grille_closed" },
    });
  });

  it("refuses anything outside the grammar", () => {
    for (const text of [
      "round_start round=1",
      "x[NS] round_start round=1",
      "[NS]round_start",
      "[NS] Round_Start round=1",
      "[NS] round_start round=one",
      "[NS] round_end margin=1e3",
      "[NS] round_start round=1 round=2",
      "[NS] event name=<b>",
      "[NS] event name=a b",
      "[NS] event =x",
      "[NS] event Name=x",
      "[NS] event note=",
      `[NS] event name=${"a".repeat(41)}`,
      `[NS] round_start t=${"9".repeat(16)}`,
      `[NS] event name=pickup ${"x".repeat(500)}`,
    ]) {
      expect(parseMarker(text), text).toBeNull();
    }
  });
});

describe("sessionSignals", () => {
  const match = [
    line("boot"),
    line("[NS] player_joined player=Ana entry=garage intro=without-intro t=100"),
    line("[NS] player_joined player=Bo t=104"),
    line("[NS] round_start round=1 t=142.5"),
    line("[NS] pos player=Ana x=0 y=0 z=0 t=150"),
    line("[NS] pos player=Ana x=0.5 y=0 z=0.5 t=158"),
    line("[NS] pos player=Ana x=0.2 y=0 z=0 t=163.5"),
    line("[NS] pos player=Bo x=900 y=0 z=0 t=163.5"),
    line("[NS] round_end round=1 winner=red margin=0.8 reason=caught t=170"),
    line("[NS] round_start round=2 t=180"),
    line("[NS] round_end round=2 winner=blue margin=5 reason=escaped t=230"),
    line("[NS] round_start round=3 t=240"),
  ];

  it("times the first round on the game's clock and lists rounds and close calls", () => {
    const signals = sessionSignals(match);
    expect(signals).toMatchObject({
      markers: 11,
      ignored: 1,
      capped: false,
      firstRound: { seconds: 42.5, basis: "markers" },
      variant: "garage+without-intro",
      rounds: [
        { round: 1, seconds: 27.5, winner: "red", margin: 0.8, reason: "caught", ended: true },
        { round: 2, seconds: 50, winner: "blue", margin: 5, ended: true },
        { round: 3, seconds: null, ended: false },
      ],
      closeCallSeconds: 2,
      closeCalls: [{ round: 1, margin: 0.8 }],
      // Within 1 stud of where Ana stood at 150 s, until 163.5 s.
      stuck: [{ player: "Ana", round: 1, seconds: 13.5 }],
      outOfBounds: null,
    });
    expect(sessionSignals(match, { closeCallSeconds: 6, stuckSeconds: 20 })).toMatchObject({
      closeCalls: [{ round: 1 }, { round: 2 }],
      stuck: [],
    });
  });

  it("flags positions past the scene's extent and margin", () => {
    const bounds = sceneBounds({
      objects: [{ position: [0, 0], size: [10, 10] }, { position: [100, 50] }] as never,
    });
    expect(bounds).toEqual({ minX: -5, maxX: 100, minZ: -5, maxZ: 50 });
    expect(sessionSignals(match, { bounds }).outOfBounds).toEqual({
      count: 1,
      first: [{ player: "Bo", x: 900, z: 0, round: 1 }],
    });
    expect(sceneBounds({ objects: [{ position: [0, 0] }] as never })).toBeNull();
  });

  it("falls back to live log times, labelled, and never to pasted lines' times", () => {
    const capturedNoT = [
      live("[Server] [NS] player_joined player=Ana", 12),
      live("[Server] [NS] round_start round=1", 50),
      live("[NS] round_end round=1 winner=red", 80),
    ];
    expect(sessionSignals(capturedNoT)).toMatchObject({
      firstRound: { seconds: 38, basis: "log-times" },
      rounds: [{ round: 1, seconds: 30, basis: "log-times", winner: "red" }],
    });
    // Pasted lines without `t` carry when they were submitted: unknown, with the reason.
    expect(
      sessionSignals([
        line("[NS] player_joined player=Ana", 12_000),
        line("[NS] round_start round=1", 50_000),
      ]).firstRound,
    ).toEqual({ unknown: "no-times" });
    // One side with `t` and the other without cannot mix clocks.
    expect(
      sessionSignals([line("[NS] player_joined player=Ana t=3"), line("[NS] round_start round=1")])
        .firstRound,
    ).toEqual({ unknown: "no-times" });
    expect(sessionSignals([line("[NS] round_start t=1")]).firstRound).toEqual({
      unknown: "no-join",
    });
    expect(sessionSignals([line("[NS] player_joined t=1")]).firstRound).toEqual({
      unknown: "no-round",
    });
    expect(
      sessionSignals([line("[NS] player_joined t=9"), line("[NS] round_start t=1")]).firstRound,
    ).toEqual({ unknown: "round-first" });
  });

  it("reads at most 5000 markers and says so, counting every other line", () => {
    const many = [
      ...Array.from({ length: 5001 }, (_, i) => line(`[NS] event name=tick t=${i}`)),
      line("not a marker"),
      line(`[NS] event name=long ${"x".repeat(600)}`),
    ];
    expect(sessionSignals(many)).toMatchObject({ markers: 5000, capped: true, ignored: 2 });
  });
});

describe("summaries across sessions", () => {
  const summary = (overrides: Partial<NightshiftPlaytestSignals>): NightshiftPlaytestSignals => ({
    markers: 10,
    ignored: 0,
    rounds: 0,
    wins: {},
    closeCalls: 0,
    ...overrides,
  });

  it("keeps a compact record of one session", () => {
    expect(
      signalsSummary(
        sessionSignals([
          line("[NS] player_joined t=0"),
          line("[NS] round_start t=75"),
          line("[NS] round_end winner=red margin=1 t=90"),
        ]),
      ),
    ).toEqual({
      markers: 3,
      ignored: 0,
      firstRoundSeconds: 75,
      firstRoundBasis: "markers",
      rounds: 1,
      wins: { red: 1 },
      closeCalls: 1,
    });
  });

  it("judges side balance only from 10 rounds, and the median first round", () => {
    expect(sideBalance({ red: 6, blue: 3 })).toMatchObject({
      n: 9,
      judged: false,
      lopsided: false,
    });
    expect(sideBalance({ red: 6, blue: 4 })).toMatchObject({
      n: 10,
      judged: true,
      lopsided: false,
    });
    expect(sideBalance({ red: 7, blue: 3 })).toMatchObject({ lopsided: true, leader: ["red", 7] });
    expect(
      roundsOverview([
        { signals: summary({ firstRoundSeconds: 40, rounds: 2, wins: { red: 2 }, closeCalls: 1 }) },
        { signals: summary({ firstRoundSeconds: 90, rounds: 1, wins: { blue: 1 } }) },
        { signals: summary({ firstRoundSeconds: 50 }) },
        {},
      ]),
    ).toMatchObject({
      sessions: 3,
      rounds: 3,
      closeCalls: 1,
      balance: { n: 3, judged: false },
      firstRound: { median: 50, n: 3 },
    });
  });

  it("recommends at most three things, each only past its threshold", () => {
    const at = (id: string, signals: NightshiftPlaytestSignals) => ({ id, name: id, signals });
    expect(
      signalRecommendations([
        at("new", summary({ firstRoundSeconds: 60, wins: { red: 6, blue: 3 } })),
      ]),
    ).toEqual([]);
    const recommendations = signalRecommendations([
      at("new", summary({ firstRoundSeconds: 95.04, wins: { red: 5 } })),
      at(
        "old",
        summary({
          firstRoundSeconds: 30,
          wins: { red: 2, blue: 3 },
          stuck: { player: "Bo", round: 2, seconds: 12 },
        }),
      ),
    ]);
    expect(recommendations.map((r) => [r.title, r.tier, r.action])).toEqual([
      [
        "First round starts after 60 s (measured 95.0 s)",
        "polish",
        { kind: "open-playtest", playtestId: "new" },
      ],
      ["red won 7 of 10 rounds", "polish", { kind: "open-playtest", playtestId: "new" }],
      [
        "A player was stuck for 12.0 s in round 2",
        "polish",
        { kind: "open-playtest", playtestId: "old" },
      ],
    ]);
  });

  it("says it in a few lines for agents", () => {
    expect(
      signalsLines(
        summary({
          firstRoundSeconds: 70,
          firstRoundBasis: "log-times",
          rounds: 2,
          wins: { red: 2 },
        }),
      ),
    ).toEqual([
      "first round: 70.0 s (from log times; bounce window 61-180)",
      "rounds: 2 (wins red 2); close calls: 0",
      "stuck: none; out of bounds: not evaluated",
      "10 markers, 0 other lines",
    ]);
  });
});
