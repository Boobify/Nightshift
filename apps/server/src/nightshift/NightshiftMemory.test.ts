import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";

import { enabled, layerTest, setup } from "./NightshiftService.testkit.ts";

const THREAD = ThreadId.make("thread-memory");

const started = Effect.fn("NightshiftMemoryTest.started")(function* (name: string) {
  const project = yield* setup(name);
  yield* project.execute({ type: "enable", projectId: project.projectId, name: "Heist" });
  return project;
});

it.layer(layerTest)("Nightshift project memory", (it) => {
  describe("memory commands", () => {
    it.effect("adds, edits and forgets entries, keeping a forgotten entry's id", () =>
      Effect.gen(function* () {
        const { projectId, execute, failure, readText } = yield* started("memory-commands");
        const added = enabled(
          yield* execute({
            type: "addMemory",
            projectId,
            kind: "decision",
            text: "The guard spawns in the lobby.",
            evidence: [{ kind: "note", ref: "design:0123456789ab#four-places" }],
          }),
        );
        const [entry] = added.memory;
        expect(entry).toMatchObject({
          kind: "decision",
          text: "The guard spawns in the lobby.",
          provenance: { by: "user" },
          status: "active",
        });

        yield* TestClock.adjust("1 minute");
        const edited = enabled(
          yield* execute({
            type: "updateMemory",
            projectId,
            memoryId: entry!.id,
            text: "The guard spawns by the van.",
            kind: "fact",
          }),
        );
        expect(edited.memory[0]).toMatchObject({
          kind: "fact",
          text: "The guard spawns by the van.",
        });
        expect(edited.memory[0]!.provenance.updatedAt).not.toBe(entry!.provenance.updatedAt);

        const forgotten = enabled(
          yield* execute({ type: "forgetMemory", projectId, memoryId: entry!.id }),
        );
        expect(forgotten.memory[0]).toMatchObject({ id: entry!.id, text: "", status: "forgotten" });
        expect(JSON.parse(yield* readText(`memory/${entry!.id}.json`))).toMatchObject({
          id: entry!.id,
          text: "",
          status: "forgotten",
        });
        const refused = yield* failure({
          type: "updateMemory",
          projectId,
          memoryId: entry!.id,
          text: "back again",
        });
        expect(refused.detail).toContain("forgotten entry cannot be changed");
      }),
    );

    it.effect("refuses secrets and player data with the reason, writing nothing", () =>
      Effect.gen(function* () {
        const { projectId, execute, failure } = yield* started("memory-secrets");
        const refusals = yield* Effect.forEach(
          [
            "use sk-proj4fJ9xQ2mZ7vL1nB8kR3t for the API",
            "the player with UserId = 123456789 is stuck",
            "ask jane.doe@example.com",
          ],
          (text) => failure({ type: "addMemory", projectId, kind: "fact", text }),
        );
        expect(refusals.map((e) => [e.reason, e.detail.split(".")[0]])).toEqual([
          ["invalid-input", "This looks like an API key"],
          ["invalid-input", "This looks like a Roblox user id"],
          ["invalid-input", "This looks like an email address"],
        ]);
        const evidence = yield* failure({
          type: "addMemory",
          projectId,
          kind: "fact",
          text: "fine text",
          evidence: [{ kind: "note", ref: "Bearer abc.def.ghi1234" }],
        });
        expect(evidence.detail).toContain("Save anyway is not available");
        const state = enabled(yield* execute({ type: "setFocus", projectId, focus: "explore" }));
        expect(state.memory).toEqual([]);
      }),
    );
  });

  describe("snapshot", () => {
    it.effect("sends the newest 300 entries and counts the rest", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { projectId, execute, file } = yield* started("memory-cap");
        yield* fs.makeDirectory(file("memory"), { recursive: true });
        yield* Effect.forEach(
          Array.from({ length: 305 }, (_, i) => i),
          (i) => {
            const at = `2026-12-01T${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}:00.000Z`;
            return fs.writeFileString(
              file(`memory/m${i}.json`),
              JSON.stringify({
                id: `m${i}`,
                kind: "fact",
                text: `Fact ${i}`,
                provenance: { by: "user", evidence: [], createdAt: at, updatedAt: at },
                status: "active",
              }),
            );
          },
          { concurrency: 16 },
        );
        const state = enabled(yield* execute({ type: "setFocus", projectId, focus: "explore" }));
        expect([state.memory.length, state.memoryOmitted, state.memory[0]?.id]).toEqual([
          300,
          5,
          "m304",
        ]);
      }),
    );
  });

  describe("agent memory", () => {
    it.effect(
      "stores agent notes, only proposes user-decided kinds, and never edits a user's entry",
      () =>
        Effect.gen(function* () {
          const { projectId, service, execute } = yield* started("memory-agent");
          const caller = { threadId: THREAD, threadTitle: "Alpha" };
          const submit = (memory: Parameters<typeof service.submit>[1] & { kind: "memory" }) =>
            service.submit(projectId, memory, caller);

          const note = yield* submit({
            kind: "memory",
            memory: { kind: "test-recipe", text: "Crawl the vent both ways." },
          });
          expect(note.message).toMatch(/^Stored memory "/);
          const proposal = yield* submit({
            kind: "memory",
            memory: { kind: "next-action", text: "Record the east pickup." },
          });
          expect(proposal.message).toContain("as a proposal");
          const state = enabled(proposal.state);
          const proposed = state.memory.find((e) => e.kind === "next-action")!;
          expect(proposed).toMatchObject({
            status: "proposed",
            provenance: { by: "agent", threadId: THREAD },
          });

          const accepted = enabled(
            yield* execute({
              type: "updateMemory",
              projectId,
              memoryId: proposed.id,
              accept: true,
            }),
          );
          expect(accepted.memory.find((e) => e.id === proposed.id)?.status).toBe("active");

          const mine = enabled(
            yield* execute({
              type: "addMemory",
              projectId,
              kind: "decision",
              text: "Keep the grille.",
            }),
          ).memory.find((e) => e.provenance.by === "user")!;
          const refused = yield* submit({
            kind: "memory",
            memory: { kind: "decision", text: "Remove the grille.", memoryId: mine.id },
          }).pipe(Effect.flip);
          expect(refused.detail).toContain("The user wrote that entry");
          const secret = yield* submit({
            kind: "memory",
            memory: { kind: "fact", text: "token ghp_0123456789abcdefABCDEF0123456789abcd" },
          }).pipe(Effect.flip);
          expect(secret.detail).toContain("a GitHub token");
        }),
    );
  });

  describe("context log", () => {
    it.effect("keeps the newest 200 references, newest first, and refuses a malformed one", () =>
      Effect.gen(function* () {
        const { projectId, execute, failure, readText } = yield* started("memory-context");
        for (let batch = 0; batch < 11; batch++) {
          yield* execute({
            type: "recordContext",
            projectId,
            entries: Array.from({ length: 20 }, (_, i) => ({
              reference: `ns:object/obj-${batch * 20 + i}@0123456789abcdef`,
              label: `Object ${batch * 20 + i}`,
              threadId: THREAD,
            })),
          });
        }
        const stored = JSON.parse(yield* readText("context-log.json")) as Array<{
          reference: string;
        }>;
        expect(stored).toHaveLength(200);
        expect(stored[0]?.reference).toBe("ns:object/obj-200@0123456789abcdef");
        const state = enabled(yield* execute({ type: "setFocus", projectId, focus: "explore" }));
        expect(state.contextLog).toHaveLength(50);
        const refused = yield* failure({
          type: "recordContext",
          projectId,
          entries: [{ reference: "https://example.com", label: "x", threadId: THREAD }],
        });
        expect(refused.detail).toBe("That is not a Nightshift reference.");
      }),
    );
  });
});
