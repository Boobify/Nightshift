import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";

import { enabled, layerTest, setup } from "./NightshiftService.testkit.ts";

const secondLater = TestClock.adjust("1 second");
const caller = { threadId: ThreadId.make("thread-caps"), threadTitle: "Caps" };

it.layer(layerTest)("Nightshift caps", (it) => {
  it.effect("keeps agent invalidations, rules and overrides bounded without losing staleness", () =>
    Effect.gen(function* () {
      const project = yield* setup("caps");
      const { projectId, execute, failure, service, file } = project;
      const fs = yield* FileSystem.FileSystem;
      yield* execute({ type: "enable", projectId, name: "Heist" });
      yield* execute({ type: "loadSample", projectId });

      // A person's scripts change, then 60 agent tunables changes.
      yield* secondLater;
      yield* execute({ type: "invalidate", projectId, dependency: "scripts", reason: "Grille" });
      for (let i = 0; i < 60; i++) {
        yield* secondLater;
        yield* service.submit(
          projectId,
          { kind: "invalidate", dependency: "tunables", reason: `Speed ${i}` },
          caller,
        );
      }
      const stored = yield* fs.readDirectory(file("invalidations"));
      expect(stored).toHaveLength(51);
      const state = enabled(yield* project.snapshot());
      // The snapshot keeps the newest 50 and the newest of each dependency.
      expect(state.invalidations).toHaveLength(51);
      expect(state.invalidations.map((i) => i.dependency)).toContain("scripts");

      // Rules stop at 200.
      const rules = state.rules.length;
      for (let i = rules; i < 200; i++) {
        yield* execute({
          type: "addRule",
          projectId,
          id: `extra-${i}`,
          kind: "mode-regression",
          title: `Extra ${i}`,
        });
      }
      expect(
        (yield* failure({
          type: "addRule",
          projectId,
          id: "one-too-many",
          kind: "mode-regression",
          title: "One too many",
        })).detail,
      ).toBe("A project holds at most 200 rules.");

      // Overrides keep the newest 500; a file holding more says what was left out.
      const many = Object.fromEntries(
        Array.from({ length: 502 }, (_, i) => [
          `check:x-${i}`,
          {
            state: "dismissed",
            updatedAt: `2026-01-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
          },
        ]),
      );
      yield* fs.writeFileString(file("overrides.json"), JSON.stringify(many));
      const over = enabled(yield* project.snapshot());
      expect(Object.keys(over.overrides)).toHaveLength(500);
      expect(over.overrides["check:x-0"]).toBeUndefined();
      expect(over.problems).toContainEqual({
        path: ".nightshift/overrides.json",
        reason: "2 older overrides are not applied: at most 500 are kept.",
      });
      yield* execute({
        type: "setRecommendationOverride",
        projectId,
        key: "check:new",
        state: "pinned",
      });
      expect(
        Object.keys(JSON.parse(yield* fs.readFileString(file("overrides.json")))),
      ).toHaveLength(500);
    }),
  );
});
