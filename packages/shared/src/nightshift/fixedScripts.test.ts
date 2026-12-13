import { describe, expect, it } from "vite-plus/test";

import {
  buildFixedScript,
  fixedScriptKind,
  fixedScriptParts,
  longBracket,
  padPosition,
  parseFixedReply,
} from "./fixedScripts.ts";

// Reads a Luau long-bracket string the way Luau does: up to the first matching close.
const readLongBracket = (literal: string) => {
  const open = /^\[(=*)\[/.exec(literal)!;
  const close = `]${open[1]}]`;
  const end = literal.indexOf(close, open[0].length);
  return { text: literal.slice(open[0].length, end), rest: literal.slice(end + close.length) };
};

const paths = { pairs: [[0, 3, 0, 10, 3, 20]], agentRadius: 2, agentHeight: 5 } as const;
const arrange = {
  name: "JapaneseLantern",
  generationId: "775f5d9c-d0f7-410c-aaf4-06cf0415cc8c",
  x: 60,
  z: 0,
} as const;
const codeOf = (built: ReturnType<typeof buildFixedScript>) => {
  if (!("code" in built)) throw new Error(built.error);
  return built.code;
};

describe("longBracket", () => {
  it("picks a level Luau reads back exactly, whatever the text holds", () => {
    for (const text of [
      "",
      "plain",
      "]]",
      "a]]b",
      "]=]",
      "x]==]y]]",
      "ends with ]",
      "ends ]=",
      "[[",
      "\\]]",
    ]) {
      const literal = longBracket(text)!;
      expect(readLongBracket(literal)).toEqual({ text, rest: "" });
    }
    expect(longBracket("]]")).toBe("[=[]]]=]");
    expect(longBracket("\nstarts on a new line")).toBeNull();
  });
});

describe("buildFixedScript", () => {
  it("is the constant script around one JSON payload and nothing else", () => {
    const { head, tail } = fixedScriptParts("paths");
    const code = codeOf(buildFixedScript("paths", paths));
    expect(code.startsWith(head)).toBe(true);
    expect(code.endsWith(tail)).toBe(true);
    const middle = readLongBracket(code.slice(head.length, code.length - tail.length));
    expect(middle.rest).toBe("");
    expect(JSON.parse(middle.text)).toEqual(paths);
  });

  it("refuses input outside the schema instead of embedding it", () => {
    const hostile = [
      { ...arrange, name: "Lantern]]..os.exit()--" },
      { ...arrange, name: "a\nb" },
      { ...arrange, generationId: "not-a-uuid" },
      { ...arrange, x: Number.NaN },
      { ...arrange, extra: "]==]" },
    ];
    for (const input of hostile) {
      expect(buildFixedScript("arrange", input as never)).toHaveProperty("error");
    }
    expect(buildFixedScript("paths", { ...paths, agentRadius: 99 })).toHaveProperty("error");
    expect(
      buildFixedScript("paths", { ...paths, pairs: Array(65).fill(paths.pairs[0]) }),
    ).toHaveProperty("error");
    expect(
      buildFixedScript("paths", { ...paths, pairs: [[Infinity, 0, 0, 0, 0, 0]] }),
    ).toHaveProperty("error");
  });

  it("keeps hostile text inside the payload literal when a schema would allow it", () => {
    // The embedding itself is checked against text a schema would never pass.
    const text = JSON.stringify({ name: "]]..os.exit()--[[", other: "]=]]==]" });
    const literal = longBracket(text)!;
    expect(readLongBracket(literal)).toEqual({ text, rest: "" });
  });
});

describe("fixedScriptKind", () => {
  it("recognises only an unchanged script with a payload Nightshift would have built", () => {
    const code = codeOf(buildFixedScript("arrange", arrange));
    expect(fixedScriptKind(code)).toBe("arrange");
    expect(fixedScriptKind(codeOf(buildFixedScript("paths", paths)))).toBe("paths");
    const { head, tail } = fixedScriptParts("arrange");
    expect(fixedScriptKind("print('hi')")).toBeNull();
    expect(fixedScriptKind(`${code}\nprint('hi')`)).toBeNull();
    expect(fixedScriptKind(code.replace("PivotTo", "Destroy"))).toBeNull();
    expect(fixedScriptKind(`${head}[[{}]]${tail}`)).toBeNull();
    expect(
      fixedScriptKind(`${head}[[${JSON.stringify({ ...arrange, name: "x]]" })}]]${tail}`),
    ).toBeNull();
    // The same payload at a different bracket level is not what Nightshift builds.
    expect(fixedScriptKind(`${head}[==[${JSON.stringify(arrange)}]==]${tail}`)).toBeNull();
  });
});

describe("parseFixedReply", () => {
  const good = { parts: 3, digest: "3-0000abcd-0000ef01", paths: [] };
  const wrap = (json: string) => `NS_PATHS_BEGIN${json}NS_PATHS_END`;

  it("reads the one result between the markers, with any note around it", () => {
    expect(parseFixedReply("paths", wrap(JSON.stringify(good)))).toEqual({ value: good });
    expect(parseFixedReply("paths", `Output:\n${wrap(JSON.stringify(good))}\n`)).toEqual({
      value: good,
    });
    const noPath = { ...good, paths: [{ status: "NoPath" }] };
    expect(parseFixedReply("paths", wrap(JSON.stringify(noPath)))).toEqual({ value: noPath });
  });

  it("refuses truncated, oversized, garbled, extra or doubled results", () => {
    const refusals = [
      `NS_PATHS_BEGIN${JSON.stringify(good).slice(0, 10)}`,
      wrap(JSON.stringify(good)).slice(0, -3),
      wrap("x".repeat(1_000_001)),
      wrap("not json"),
      wrap(JSON.stringify({ ...good, digest: "<script>" })),
      wrap(JSON.stringify({ ...good, extra: 1 })),
      wrap(JSON.stringify({ ...good, paths: [{ status: "Success", length: -1 }] })),
      `${wrap(JSON.stringify(good))}${wrap(JSON.stringify(good))}`,
      "NS_PATHS_END{}NS_PATHS_BEGIN",
      `NS_ARRANGE_BEGIN${JSON.stringify({ found: false })}NS_ARRANGE_END`,
    ];
    for (const reply of refusals) expect(parseFixedReply("paths", reply)).toHaveProperty("error");
  });

  it("reads an arrange result", () => {
    const moved = { found: true, pivot: [60, 5, 0], center: [60, 5, 0], size: [4, 10, 4] };
    expect(
      parseFixedReply("arrange", `NS_ARRANGE_BEGIN${JSON.stringify(moved)}NS_ARRANGE_END`),
    ).toEqual({ value: moved });
  });
});

describe("padPosition", () => {
  it("lays pads in rows of 8, 40 studs apart, starting clear of the spawn", () => {
    expect(padPosition(0)).toEqual({ x: 60, z: 0 });
    expect(padPosition(7)).toEqual({ x: 340, z: 0 });
    expect(padPosition(8)).toEqual({ x: 60, z: 40 });
    expect(padPosition(17)).toEqual({ x: 100, z: 80 });
  });
});
