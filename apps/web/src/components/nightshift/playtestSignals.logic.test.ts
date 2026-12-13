import { roundsOverview, sideBalance } from "@t3tools/shared/nightshift/playtestSignals";
import { describe, expect, it } from "vite-plus/test";

import { m } from "../../i18n/messages";
import { balanceText, clipNote, firstRoundText, medianText } from "./playtestSignals.logic";

describe("signals texts", () => {
  it("places the first round against the two bounce windows and says how it was timed", () => {
    expect(firstRoundText({ seconds: 42.54, basis: "markers" }, m)).toBe(
      "42.5 s from joining to the first round: within 60 s. From [NS] t markers, on the game's clock.",
    );
    expect(firstRoundText({ seconds: 60.2, basis: "log-times" }, m)).toBe(
      "60.2 s from joining to the first round: inside the 61–180 s bounce window. From log times, to within one 2 s console read.",
    );
    expect(firstRoundText({ seconds: 181, basis: "markers" }, m)).toContain(
      "past both bounce windows",
    );
    expect(firstRoundText({ unknown: "no-times" }, m)).toBe(
      "First round time unknown: the markers carry no t, and pasted or agent lines carry the time they were submitted.",
    );
  });

  it("judges side balance only from 10 rounds", () => {
    expect(balanceText(sideBalance({ red: 6, blue: 3 }), m)).toBe("Too few rounds to judge (9)");
    expect(balanceText(sideBalance({ red: 6, blue: 4 }), m)).toBe(
      "Wins per side: red 6 · blue 4 (n = 10)",
    );
  });

  it("gives the median first round with n, and labels a clip with its round and margin", () => {
    expect(medianText(roundsOverview([]).firstRound, m)).toBe("Median first round: none timed yet");
    expect(medianText({ median: 47.25, n: 4 }, m)).toBe("Median first round: 47.3 s (n = 4)");
    expect(clipNote({ round: 3, margin: 0.8 })).toBe(
      "Clip of the close call in round 3 (margin 0.80 s)",
    );
  });
});
