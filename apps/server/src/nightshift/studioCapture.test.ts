import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { listInstances } from "./studioCapture.ts";
import type { StudioTreeRow } from "./studioScene.ts";

// search_game_tree as observed live: the root row first, children at the depth limit carry a
// count, and a reply over Studio's own limit is cut with a note before the JSON.
const studioTree = (paths: ReadonlyArray<string>, studioLimit: number) => {
  const reads: Array<{ path: string; maxDepth: number }> = [];
  const read = (path: string, maxDepth: number, headLimit: number) =>
    Effect.sync(() => {
      reads.push({ path, maxDepth });
      const depthOf = (p: string) => p.split(".").length;
      const under = paths.filter((p) => p === path || p.startsWith(`${path}.`));
      const rows: StudioTreeRow[] = under
        .filter((p) => depthOf(p) - depthOf(path) <= maxDepth)
        .map((p) => {
          const children = paths.filter(
            (c) => c.startsWith(`${p}.`) && depthOf(c) === depthOf(p) + 1,
          ).length;
          const atLimit = depthOf(p) - depthOf(path) === maxDepth;
          return {
            name: p.split(".").at(-1)!,
            className: "Part",
            fullPath: p,
            ...(atLimit && children > 0 ? { unexploredChildCount: children } : {}),
          };
        });
      const limit = Math.min(headLimit, studioLimit);
      return rows.length > limit
        ? {
            rows: rows.slice(0, limit),
            note: `Note: Output limited to ${limit} nodes (results truncated)`,
          }
        : { rows, note: undefined };
    });
  return { read, reads };
};

const PLACE = [
  "Workspace",
  "Workspace.Camera",
  "Workspace.Authoring",
  ...["A", "B", "C"].flatMap((area) => [
    `Workspace.Authoring.${area}`,
    ...[1, 2, 3].map((n) => `Workspace.Authoring.${area}.Part${n}`),
  ]),
];

describe("listInstances", () => {
  it.effect("reads once when Studio lists everything", () =>
    Effect.gen(function* () {
      const tree = studioTree(PLACE, 5000);
      const listed = yield* listInstances(tree.read, "Workspace");
      expect(listed.rows.map((row) => row.fullPath)).toEqual(PLACE);
      expect(listed.coverage).toEqual([]);
      expect(tree.reads).toHaveLength(1);
    }),
  );

  it.effect("reads a truncated tree again by subtree, breadth first, and sees every instance", () =>
    Effect.gen(function* () {
      const tree = studioTree(PLACE, 5);
      const listed = yield* listInstances(tree.read, "Workspace");
      const paths = listed.rows.map((row) => row.fullPath);
      expect(new Set(paths)).toEqual(new Set(PLACE));
      expect(paths).toHaveLength(PLACE.length);
      // Everything was explored, so no row still reports unexplored children.
      expect(listed.rows.some((row) => row.unexploredChildCount !== undefined)).toBe(false);
      expect(tree.reads.slice(0, 3)).toEqual([
        { path: "Workspace", maxDepth: 10 },
        { path: "Workspace", maxDepth: 1 },
        { path: "Workspace.Authoring", maxDepth: 10 },
      ]);
      expect(listed.coverage).toEqual([
        `Studio lists at most 5,000 instances per read, so Workspace was read again by subtree in ${tree.reads.length} reads`,
      ]);
    }),
  );

  it.effect("stops at the row cap and the time budget and says what was not read", () =>
    Effect.gen(function* () {
      const capped = yield* listInstances(studioTree(PLACE, 5).read, "Workspace", {
        maxRows: 6,
        budgetMs: 60_000,
      });
      expect(capped.coverage.at(-1)).toMatch(
        /^Reading stopped at the 6 instance limit: \d subtrees were not read, under "Workspace\.Authoring\./,
      );
      // A subtree that was not read keeps its own row, with its children counted as unexplored.
      expect(capped.rows.some((row) => (row.unexploredChildCount ?? 0) > 0)).toBe(true);

      const late = yield* listInstances(studioTree(PLACE, 5).read, "Workspace", {
        maxRows: 30_000,
        budgetMs: -1,
      });
      expect(late.coverage.at(-1)).toBe(
        'Reading stopped at the 0 s reading limit: 1 subtrees were not read, under "Workspace.Authoring"',
      );
      expect(late.rows.map((row) => row.fullPath)).toEqual([
        "Workspace.Camera",
        "Workspace",
        "Workspace.Authoring",
      ]);
    }),
  );

  it.effect(
    "keeps the first read when Studio's shallow read gives nothing to go further with",
    () =>
      Effect.gen(function* () {
        const tree = studioTree(PLACE, 5);
        const listed = yield* listInstances(
          (path, maxDepth, limit) =>
            maxDepth === 1
              ? Effect.succeed({ rows: [], note: undefined })
              : tree.read(path, maxDepth, limit),
          "Workspace",
        );
        expect(listed.rows).toHaveLength(5);
        expect(listed.coverage).toEqual([
          "Studio listed only the first 5 instances under Workspace; objects beyond that were not seen",
        ]);
      }),
  );
});
