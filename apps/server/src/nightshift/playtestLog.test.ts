import { describe, expect, it } from "@effect/vitest";

import { lineEvent, logLines, newConsoleLines } from "./playtestLog.ts";

describe("newConsoleLines", () => {
  it.each<readonly [string, string[], string[], string[]]>([
    ["the first pull", [], ["a", "b"], ["a", "b"]],
    ["a growing console", ["a", "b"], ["a", "b", "c"], ["c"]],
    ["nothing new", ["a", "b"], ["a", "b"], []],
    ["old lines scrolled away", ["a", "b", "c", "d"], ["c", "d", "e"], ["e"]],
    ["a cleared console", ["a", "b"], ["x"], ["x"]],
    ["a repeated line printed again", ["t", "t"], ["t", "t", "t"], ["t"]],
    [
      "the same block printed twice",
      ["a", "b", "c"],
      ["a", "b", "c", "a", "b", "c"],
      ["a", "b", "c"],
    ],
  ])("keeps only what is new: %s", (_name, previous, current, expected) => {
    expect(newConsoleLines(previous, current)).toEqual(expected);
  });
});

describe("log lines", () => {
  it("drops empty lines and caps each line", () => {
    expect(logLines(`one\r\n\n  \ntwo  \n${"x".repeat(5000)}`)).toEqual([
      "one",
      "two",
      "x".repeat(4000),
    ]);
  });

  it("reads the side from a marker, and otherwise marks the fallback as a guess", () => {
    expect(lineEvent("[Client] Error: nil", "server", true)).toEqual({
      side: "client",
      level: "error",
      text: "[Client] Error: nil",
    });
    expect(lineEvent("warning: slow", "server", true)).toEqual({
      side: "server",
      level: "warning",
      text: "warning: slow",
      sideInferred: true,
    });
    expect(lineEvent("hello", "manual", false)).toEqual({
      side: "manual",
      level: "info",
      text: "hello",
    });
  });
});
