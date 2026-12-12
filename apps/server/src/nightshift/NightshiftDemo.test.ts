// oxlint-disable effecttsgo/node-builtin-import -- the test hashes files independently of the code under test.
import * as NodeCrypto from "node:crypto";

import { describe, expect, it } from "@effect/vitest";
import type { NightshiftChecklistItem } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { enabled, layerTest, setup } from "./NightshiftService.testkit.ts";

const sha256 = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const started = Effect.fn("NightshiftDemoTest.started")(function* (name: string) {
  const project = yield* setup(name);
  yield* project.execute({ type: "enable", projectId: project.projectId, name: "Heist" });
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Files on "the server's machine", outside the workspace.
  const outside = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-nightshift-media-" });
  const put = (name: string, bytes: Uint8Array) =>
    fs.writeFile(path.join(outside, name), bytes).pipe(Effect.as(path.join(outside, name)));
  return { ...project, fs, path, outside, put };
});

const Manifest = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({ path: Schema.String, sizeBytes: Schema.Number, sha256: Schema.String }),
  ),
  missing: Schema.Array(
    Schema.Struct({ what: Schema.String, label: Schema.String, reason: Schema.String }),
  ),
  posted: Schema.Boolean,
});
const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(Manifest));

it.layer(layerTest)("Nightshift media and demo", (it) => {
  describe("media library", () => {
    it.effect("copies a host file by path, hashing it, and moves it to the trash on removal", () =>
      Effect.gen(function* () {
        const { projectId, service, put, fs, file, failure, readText } =
          yield* started("media-import");
        const bytes = new Uint8Array(3 * 1024 * 1024 + 7).map((_, i) => i % 251);
        const source = yield* put("take.mp4", bytes);
        const result = yield* service.execute({
          type: "importMedia",
          projectId,
          sourcePath: source,
          truth: "actual-gameplay",
          kind: "clip",
        });
        const state = enabled(result.state);
        const item = state.media[0]!;
        expect(result.mediaId).toBe(item.id);
        expect(item).toMatchObject({
          file: `${item.id}.mp4`,
          name: "take.mp4",
          kind: "clip",
          truth: "actual-gameplay",
          sizeBytes: bytes.length,
          sha256: sha256(bytes),
          markers: [],
        });
        expect(state.mediaFolder).toBe(file("media"));
        const copy = yield* fs.readFile(file(`media/${item.file}`));
        expect(sha256(copy)).toBe(sha256(bytes));
        expect(yield* fs.exists(file(`media/${item.file}.part`))).toBe(false);

        yield* service.execute({
          type: "updateMedia",
          projectId,
          mediaId: item.id,
          truth: "simulation",
          markers: [{ label: "Tiger", atSeconds: 12 }],
          note: "Second take",
        });
        const removed = enabled(
          (yield* service.execute({ type: "removeMedia", projectId, mediaId: item.id })).state,
        );
        expect(removed.media).toEqual([]);
        expect(yield* fs.exists(file(`media/${item.file}`))).toBe(false);
        const trash = yield* fs.readDirectory(file("trash"));
        const record = trash.find((name) => name.endsWith(`${item.id}.json`))!;
        expect(JSON.parse(yield* readText(`trash/${record}`))).toMatchObject({
          id: item.id,
          truth: "simulation",
          note: "Second take",
          markers: [{ label: "Tiger", atSeconds: 12 }],
        });
        const moved = trash.find((name) => name.endsWith(item.file))!;
        expect(sha256(yield* fs.readFile(file(`trash/${moved}`)))).toBe(sha256(bytes));
        expect((yield* failure({ type: "removeMedia", projectId, mediaId: item.id })).detail).toBe(
          `There is no media item '${item.id}'.`,
        );
      }),
    );

    it.effect("refuses paths it must not read and files past the caps, writing nothing", () =>
      Effect.gen(function* () {
        const { projectId, failure, put, fs, path, outside, file } = yield* started("media-refuse");
        const folder = path.join(outside, "folder.png");
        yield* fs.makeDirectory(folder);
        const big = yield* put("big.mkv", new Uint8Array(1));
        // Sparse: past 1 GiB by size, without writing a gigabyte.
        yield* fs.truncate(big, 1024 ** 3 + 1);
        const script = yield* put("run.exe", new Uint8Array(4));
        const importing = (sourcePath: string) =>
          failure({
            type: "importMedia",
            projectId,
            sourcePath,
            truth: "actual-gameplay",
            kind: "other",
          });
        const refusals = yield* Effect.forEach(
          [
            "clip.mp4",
            "\\\\server\\share\\clip.mp4",
            "\\\\?\\C:\\clip.mp4",
            "//server/share/clip.mp4",
            script,
            path.join(outside, "missing.png"),
            folder,
            big,
          ],
          importing,
        );
        expect(refusals.map((error) => error.detail)).toEqual([
          "Give the full path of a file on this computer. Network and device paths are refused.",
          "Give the full path of a file on this computer. Network and device paths are refused.",
          "Give the full path of a file on this computer. Network and device paths are refused.",
          "Give the full path of a file on this computer. Network and device paths are refused.",
          "Nightshift imports only png, jpg, jpeg, webp, gif, mp4, webm, mov, mkv, txt, md files.",
          "There is no file at that path, or Nightshift cannot read it.",
          "That path is a folder or a device, not a file.",
          "That file is larger than 1 GiB.",
        ]);
        const tooBig = Buffer.alloc(4 * 1024 * 1024 + 1).toString("base64");
        const saving = (name: string, base64: string) =>
          failure({ type: "saveMediaBytes", projectId, name, base64, truth: "simulation" });
        expect((yield* saving("plan.png", tooBig)).detail).toBe("The image is larger than 4 MiB.");
        expect((yield* saving("plan.svg", "AAAA")).detail).toBe(
          "Only png, jpg, webp and gif images can be saved here.",
        );
        expect((yield* saving("plan.png", "not base64!")).detail).toBe(
          "The image is not valid base64.",
        );
        expect(yield* fs.exists(file("media"))).toBe(false);
        expect(yield* fs.exists(file("media-index.json"))).toBe(false);
      }),
    );
  });

  describe("demo", () => {
    it.effect("never ticks an item without evidence and says why linked evidence fails", () =>
      Effect.gen(function* () {
        const { projectId, service, execute } = yield* started("demo-checklist");
        yield* execute({ type: "setFocus", projectId, focus: "demo-tonight" });
        const save = (name: string, truth: "simulation" | "actual-gameplay") =>
          service
            .execute({
              type: "saveMediaBytes",
              projectId,
              name,
              base64: Buffer.from([1, 2, 3]).toString("base64"),
              truth,
            })
            .pipe(Effect.map((result) => result.mediaId!));
        const plan = yield* save("plan.png", "simulation");
        const footage = yield* save("grille.png", "actual-gameplay");
        const item = (
          id: string,
          evidence: NightshiftChecklistItem["evidence"],
          ticked?: boolean,
        ): NightshiftChecklistItem => ({
          id,
          label: id,
          nextCapture: `Capture ${id}`,
          gameplay: true,
          evidence,
          ...(ticked === undefined ? {} : { ticked }),
        });
        const state = enabled(
          yield* execute({
            type: "saveDemo",
            projectId,
            checklist: [
              item("ticked", [], true),
              item("plan", [{ kind: "media", ref: plan }]),
              item("footage", [{ kind: "media", ref: footage }]),
              item("lost", [{ kind: "run", ref: "no-such-run" }]),
            ],
          }),
        );
        expect(state.demo.checklist.map((entry) => [entry.item.id, entry.status])).toEqual([
          ["ticked", "missing"],
          ["plan", "not-gameplay"],
          ["footage", "ready"],
          ["lost", "missing"],
        ]);
        expect(state.recommendations[0]).toMatchObject({
          key: "demo:missing:ticked",
          title: "ticked has no evidence yet. Capture ticked.",
          action: { kind: "open-demo" },
        });
      }),
    );

    it.effect("exports the real media, documents and a manifest naming what is missing", () =>
      Effect.gen(function* () {
        const { projectId, service, put, fs, root, path } = yield* started("demo-export");
        const bytes = new Uint8Array(200_000).map((_, i) => (i * 7) % 256);
        const source = yield* put("van.webm", bytes);
        const imported = yield* service.execute({
          type: "importMedia",
          projectId,
          sourcePath: source,
          truth: "actual-gameplay",
          kind: "clip",
          capturedAt: "2026-12-11T21:00:00.000Z",
        });
        const mediaId = imported.mediaId!;
        yield* service.execute({
          type: "updateMedia",
          projectId,
          mediaId,
          markers: [{ label: "Van escape", atSeconds: 41 }],
        });
        yield* service.execute({
          type: "saveDemo",
          projectId,
          runSheet: {
            rows: [
              {
                seconds: 95,
                startingState: "Lobby",
                inputs: "W",
                audienceSees: "Fish scatter",
                otherPlayer: "Guard turns",
                recovery: "Vent",
              },
            ],
            resetSteps: "Rejoin both accounts",
            fallbackMediaId: mediaId,
          },
        });
        const result = yield* service.execute({ type: "exportHandoff", projectId });
        const folder = path.join(root, result.exportPath!);
        expect(result.exportPath).toMatch(/^\.nightshift\/exports\/[0-9A-Za-z]+-handoff$/);
        const copied = yield* fs.readFile(path.join(folder, "media", `${mediaId}.webm`));
        expect(sha256(copied)).toBe(sha256(bytes));

        const manifest = yield* decodeManifest(
          yield* fs.readFileString(path.join(folder, "manifest.json")),
        );
        expect(manifest.posted).toBe(false);
        expect(manifest.files.map((f) => f.path)).toEqual([
          "checklist.md",
          "contact-sheet.html",
          `media/${mediaId}.webm`,
          "runsheet.md",
        ]);
        for (const entry of manifest.files) {
          const onDisk = yield* fs.readFile(path.join(folder, entry.path));
          expect([entry.sizeBytes, entry.sha256]).toEqual([onDisk.length, sha256(onDisk)]);
        }
        // Nothing in the starter checklist has evidence, and three moments have no marker.
        expect(manifest.missing.filter((m) => m.what === "checklist-item")).toHaveLength(9);
        expect(
          manifest.missing.filter((m) => m.what === "clip-marker").map((m) => m.label),
        ).toEqual(["Fish feint", "Grille slam", "Tiger"]);
        expect(manifest.missing.some((m) => m.what === "fallback-take")).toBe(false);
        const runSheet = yield* fs.readFileString(path.join(folder, "runsheet.md"));
        expect(runSheet).toContain("Total: 95 s (over the 90 s budget)");
        const sheet = yield* fs.readFileString(path.join(folder, "contact-sheet.html"));
        expect(sheet).toContain(`href="media/${mediaId}.webm"`);
        expect(sheet).toContain("Captured 2026-12-11T21:00:00.000Z");
      }),
    );
  });
});
