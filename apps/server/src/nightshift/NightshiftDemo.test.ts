// oxlint-disable effecttsgo/node-builtin-import -- the test hashes files independently of the code under test.
import * as NodeCrypto from "node:crypto";

import { describe, expect, it } from "@effect/vitest";
import type { NightshiftChecklistItem } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { symlinksSupported } from "@t3tools/shared/testing/symlinks";

import { enabled, layerTest, setup } from "./NightshiftService.testkit.ts";

const sha256 = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const started = Effect.fn("NightshiftDemoTest.started")(function* (
  name: string,
  fileSystem?: FileSystem.FileSystem,
) {
  const project = yield* setup(name, fileSystem ? { fileSystem } : {});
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
  notIncluded: Schema.Array(Schema.Struct({ mediaId: Schema.String, name: Schema.String })),
});

const savePng = (
  service: Effect.Success<ReturnType<typeof setup>>["service"],
  projectId: Effect.Success<ReturnType<typeof setup>>["projectId"],
  name: string,
  truth: "simulation" | "actual-gameplay" | "draft-copy" = "actual-gameplay",
) =>
  service
    .execute({
      type: "saveMediaBytes",
      projectId,
      name,
      base64: Buffer.from([1, 2, 3]).toString("base64"),
      truth,
    })
    .pipe(Effect.map((result) => result.mediaId!));

/** A file system whose reads of one file wait until released: a copy in flight, without sleeps. */
const slowReads = Effect.fn("NightshiftDemoTest.slowReads")(function* () {
  const fs = yield* FileSystem.FileSystem;
  let gate: {
    readonly name: string;
    readonly started: Deferred.Deferred<void>;
    readonly release: Deferred.Deferred<void>;
  } | null = null;
  const slow = FileSystem.FileSystem.of({
    ...fs,
    stream: (path, options) => {
      const current = gate;
      return current !== null && path.endsWith(current.name)
        ? Stream.unwrap(
            Deferred.succeed(current.started, undefined).pipe(
              Effect.andThen(Deferred.await(current.release)),
              Effect.as(fs.stream(path, options)),
            ),
          )
        : fs.stream(path, options);
    },
  });
  /** Holds the next read of a file ending in `name` until `release` completes. */
  const slowDown = Effect.fn("NightshiftDemoTest.slowDown")(function* (name: string) {
    const next = {
      name,
      started: yield* Deferred.make<void>(),
      release: yield* Deferred.make<void>(),
    };
    gate = next;
    return next;
  });
  return { slow, slowDown };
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
        // Nothing keeps the source open once the import returns.
        yield* fs.remove(source);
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
        const { projectId, service, execute, failure, snapshot, fs, file } =
          yield* started("demo-checklist");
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
        // Footage whose file is gone is no evidence.
        const footageFile = state.media.find((m) => m.id === footage)!.file;
        yield* fs.remove(file(`media/${footageFile}`));
        const gone = enabled(yield* snapshot());
        expect(gone.demo.checklist.find((e) => e.item.id === "footage")!.status).toBe("missing");
        // A starter item about play cannot be loosened to accept written material.
        const loosen = yield* failure({
          type: "saveDemo",
          projectId,
          checklist: [{ ...item("grille-slam", []), label: "Grille slam", gameplay: false }],
        });
        expect(loosen.detail).toBe(
          '"Grille slam" is about play, so only actual gameplay footage can prove it.',
        );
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
        const spare = yield* savePng(service, projectId, "spare.png", "simulation");
        const picked = yield* savePng(service, projectId, "picked.png", "simulation");
        yield* service.execute({ type: "saveDemo", projectId, include: [picked] });
        const result = yield* service.execute({ type: "exportHandoff", projectId });
        const folder = path.join(root, result.exportPath!);
        expect(result.exportPath).toMatch(
          /^\.nightshift\/exports\/[0-9A-Za-z]+-[0-9a-f-]{8}-handoff$/,
        );
        expect(yield* fs.exists(path.join(folder, "media", `${spare}.png`))).toBe(false);
        const copied = yield* fs.readFile(path.join(folder, "media", `${mediaId}.webm`));
        expect(sha256(copied)).toBe(sha256(bytes));

        const manifest = yield* decodeManifest(
          yield* fs.readFileString(path.join(folder, "manifest.json")),
        );
        expect(manifest.posted).toBe(false);
        // The manifest sorts by path; the two media ids are random, so compare as sorted lists.
        expect(manifest.files.map((f) => f.path)).toEqual(
          [
            "checklist.md",
            "contact-sheet.html",
            `media/${mediaId}.webm`,
            `media/${picked}.png`,
            "runsheet.md",
          ].sort((a, b) => a.localeCompare(b)),
        );
        expect(manifest.notIncluded).toEqual([{ mediaId: spare, name: "spare.png" }]);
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

  describe("fix round", () => {
    it.effect("keeps real media out of Git, adding lines to an existing ignore file", () =>
      Effect.gen(function* () {
        const fresh = yield* started("ignore-fresh");
        expect(yield* fresh.readText(".gitignore")).toBe(
          "media/\ncache/\ntrash/\nexports/\nlease.json\ncontext-log.json\nplaytests/*.log.jsonl\nscenes/history/\nscenes/*/views/\nruns/index.json\nmodels/*/versions/*/views/\nsandbox-log.jsonl\npath-script-log.jsonl\n",
        );

        const older = yield* started("ignore-existing");
        const { fs, file } = older;
        // An ignore file from an older build, with the person's own line and no final newline.
        yield* fs.writeFileString(file(".gitignore"), "media/\ncache/\nmy-notes.txt");
        yield* savePng(older.service, older.projectId, "plan.png", "simulation");
        expect(yield* older.readText(".gitignore")).toBe(
          "media/\ncache/\nmy-notes.txt\ntrash/\nexports/\nlease.json\ncontext-log.json\nplaytests/*.log.jsonl\nscenes/history/\nscenes/*/views/\nruns/index.json\nmodels/*/versions/*/views/\nsandbox-log.jsonl\npath-script-log.jsonl\n",
        );
        // A second media command adds nothing more.
        yield* savePng(older.service, older.projectId, "again.png", "simulation");
        expect(yield* older.readText(".gitignore")).toBe(
          "media/\ncache/\nmy-notes.txt\ntrash/\nexports/\nlease.json\ncontext-log.json\nplaytests/*.log.jsonl\nscenes/history/\nscenes/*/views/\nruns/index.json\nmodels/*/versions/*/views/\nsandbox-log.jsonl\npath-script-log.jsonl\n",
        );
      }),
    );

    it.effect("runs another command while an import or an export is still copying", () =>
      Effect.gen(function* () {
        const reads = yield* slowReads();
        const { projectId, service, execute, put, fs, file } = yield* started(
          "unlocked-copy",
          reads.slow,
        );
        const source = yield* put("slow.mp4", new Uint8Array(1000).fill(7));
        const importGate = yield* reads.slowDown("slow.mp4");
        const importing = yield* service
          .execute({
            type: "importMedia",
            projectId,
            sourcePath: source,
            truth: "actual-gameplay",
            kind: "clip",
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(importGate.started);
        // The copy is in flight and holds no lock: the project still answers.
        const meanwhile = enabled(
          yield* execute({ type: "setFocus", projectId, focus: "explore" }),
        );
        expect(meanwhile.project.focus).toBe("explore");
        expect(meanwhile.media).toEqual([]);
        yield* Deferred.succeed(importGate.release, undefined);
        const imported = yield* Fiber.join(importing);
        const item = enabled(imported.state).media[0]!;
        expect(item.id).toBe(imported.mediaId);

        // The export copies the referenced clip without the lock, too.
        yield* execute({
          type: "saveDemo",
          projectId,
          runSheet: { rows: [], resetSteps: "", fallbackMediaId: item.id },
        });
        const exportGate = yield* reads.slowDown(item.file);
        const exporting = yield* service
          .execute({ type: "exportHandoff", projectId })
          .pipe(Effect.forkChild);
        yield* Deferred.await(exportGate.started);
        const during = enabled(
          yield* execute({ type: "setFocus", projectId, focus: "demo-tonight" }),
        );
        expect(during.project.focus).toBe("demo-tonight");
        yield* Deferred.succeed(exportGate.release, undefined);
        const exported = yield* Fiber.join(exporting);
        const folder = exported.exportPath!.slice(".nightshift/".length);
        expect(yield* fs.exists(file(`${folder}/media/${item.file}`))).toBe(true);
        expect(yield* fs.exists(file(`${folder}/manifest.json`))).toBe(true);
      }),
    );

    it.effect("keeps a media item in the index when its file cannot move to the trash", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        let failTrash = false;
        const flaky = FileSystem.FileSystem.of({
          ...fs,
          rename: (from, to) =>
            failTrash && to.includes("trash") && to.endsWith(".png")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "Unknown",
                    module: "FileSystem",
                    method: "rename",
                    pathOrDescriptor: to,
                  }),
                )
              : fs.rename(from, to),
        });
        const { projectId, service, failure, snapshot, file } = yield* started(
          "trash-fails",
          flaky,
        );
        const id = yield* savePng(service, projectId, "plan.png", "simulation");
        failTrash = true;
        const refused = yield* failure({ type: "removeMedia", projectId, mediaId: id });
        expect(refused.detail).toBe(
          "The media file could not be moved to the trash, so it was kept.",
        );
        expect(enabled(yield* snapshot()).media.map((m) => m.id)).toEqual([id]);
        expect(yield* fs.exists(file(`media/${id}.png`))).toBe(true);
        // The trash holds no record for an item that was kept.
        expect(yield* fs.readDirectory(file("trash"))).toEqual([]);
      }),
    );

    it.effect("leaves no handle open: the source and the copy can be deleted right away", () =>
      Effect.gen(function* () {
        const { projectId, service, put, fs, file } = yield* started("no-handles");
        const source = yield* put("take.webm", new Uint8Array(300_000).fill(3));
        const result = yield* service.execute({
          type: "importMedia",
          projectId,
          sourcePath: source,
          truth: "actual-gameplay",
          kind: "clip",
        });
        yield* fs.remove(source);
        yield* fs.remove(file(`media/${result.mediaId}.webm`));
        expect(yield* fs.exists(source)).toBe(false);
      }),
    );

    // Skipped, and reported as skipped, where this account may not create links (Windows without
    // Developer Mode or the privilege).
    it.effect.skipIf(!symlinksSupported)(
      "refuses a link that leads to a share before anything resolves it",
      () =>
        Effect.gen(function* () {
          const { projectId, failure, fs, path, outside } = yield* started("link-to-share");
          const link = path.join(outside, "clip.mp4");
          yield* fs.symlink("//server/share/clip.mp4", link);
          const refused = yield* failure({
            type: "importMedia",
            projectId,
            sourcePath: link,
            truth: "actual-gameplay",
            kind: "clip",
          });
          expect(refused.detail).toBe(
            "Give the full path of a file on this computer. Network and device paths are refused.",
          );
        }),
    );

    it.effect("refuses an import at the item cap before copying, leaving no file", () =>
      Effect.gen(function* () {
        const { projectId, failure, put, fs, file } = yield* started("media-cap");
        const full = Array.from({ length: 500 }, (_, i) => ({
          id: `m-${i}`,
          file: `m-${i}.png`,
          name: `m-${i}.png`,
          kind: "screenshot",
          truth: "concept",
          importedAt: "2026-12-12T00:00:00.000Z",
          sizeBytes: 1,
          sha256: "a".repeat(64),
          markers: [],
        }));
        yield* fs.writeFileString(file("media-index.json"), JSON.stringify(full));
        const source = yield* put("take.mp4", new Uint8Array(10));
        const refused = yield* failure({
          type: "importMedia",
          projectId,
          sourcePath: source,
          truth: "actual-gameplay",
          kind: "clip",
        });
        expect(refused.detail).toBe("The media library holds at most 500 items.");
        expect(yield* fs.exists(file("media"))).toBe(false);
      }),
    );

    it.effect("keeps a recorded import's file when the state read after it fails", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        let indexWritten = false;
        let failNextRealPath = false;
        const flaky = FileSystem.FileSystem.of({
          ...fs,
          rename: (from, to) =>
            fs.rename(from, to).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  if (indexWritten && to.endsWith("media-index.json")) failNextRealPath = true;
                }),
              ),
            ),
          // Fails once, at the snapshot read that follows the recorded import.
          realPath: (path) => {
            if (!failNextRealPath) return fs.realPath(path);
            failNextRealPath = false;
            return Effect.fail(
              PlatformError.systemError({
                _tag: "Unknown",
                module: "FileSystem",
                method: "realPath",
                pathOrDescriptor: path,
              }),
            );
          },
        });
        const { projectId, service, put, file, readText } = yield* started("post-commit", flaky);
        const source = yield* put("take.mp4", new Uint8Array(10).fill(1));
        indexWritten = true;
        const failed = yield* service
          .execute({
            type: "importMedia",
            projectId,
            sourcePath: source,
            truth: "actual-gameplay",
            kind: "clip",
          })
          .pipe(Effect.flip);
        expect(failed.reason).toBe("storage");
        const [item] = JSON.parse(yield* readText("media-index.json")) as Array<{ file: string }>;
        expect(yield* fs.exists(file(`media/${item!.file}`))).toBe(true);
      }),
    );
  });
});
