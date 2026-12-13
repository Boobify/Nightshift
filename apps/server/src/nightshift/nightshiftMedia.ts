// oxlint-disable effecttsgo/node-builtin-import -- streaming hashes are missing from Effect's crypto API.
import * as NodeCrypto from "node:crypto";

import {
  NightshiftMediaItem,
  type NightshiftCommand,
  type NightshiftProjectConfig,
} from "@t3tools/contracts";
import { sceneRevision } from "@t3tools/shared/nightshift/revision";
import { isNetworkPath } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type * as NightshiftStore from "./NightshiftStore.ts";
import { fail, FILE_ID, orStorage, requireFileId } from "./NightshiftStore.ts";

type Store = Effect.Success<typeof NightshiftStore.make>;
type MediaCommand = Extract<
  NightshiftCommand,
  { type: "saveMediaBytes" | "updateMedia" | "removeMedia" }
>;
type ImportCommand = Extract<NightshiftCommand, { type: "importMedia" }>;

const MEDIA_INDEX = "media-index.json";
const MEDIA_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "mp4",
  "webm",
  "mov",
  "mkv",
  "txt",
  "md",
];
const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif"];
export const MAX_IMPORT_BYTES = 1024 ** 3;
const MAX_SAVED_BYTES = 4 * 1024 ** 2;
// The whole index rides the snapshot as metadata, so it stays small.
const MAX_MEDIA = 500;
const COPY_CHUNK_BYTES = 1024 * 1024;

const MediaIndex = Schema.Array(NightshiftMediaItem);
const MAX_LINK_HOPS = 40;

/** Real media, generated output and personal records (the lease, logs, history); none belongs in Git. */
const IGNORED_FOLDERS = [
  "media/",
  "cache/",
  "trash/",
  "exports/",
  "lease.json",
  "context-log.json",
  "playtests/*.log.jsonl",
  "scenes/history/",
  "scenes/*/views/",
  "runs/index.json",
  "models/*/versions/*/views/",
  "sandbox-log.jsonl",
  "path-script-log.jsonl",
];

/** Adds any missing folder line to `.nightshift/.gitignore`, keeping every line already there. */
export const ensureIgnored = Effect.fn("NightshiftMedia.ensureIgnored")(function* (
  store: Store,
  root: string,
) {
  const file = yield* store.resolve(root, ".gitignore");
  const current = (yield* store.fs.exists(file).pipe(orStorage("Could not read .nightshift/.")))
    ? yield* store.fs.readFileString(file).pipe(orStorage("Could not read .nightshift/.gitignore."))
    : "";
  const lines = new Set(current.split(/\r?\n/).map((line) => line.trim()));
  const missing = IGNORED_FOLDERS.filter((folder) => !lines.has(folder));
  if (missing.length === 0) return;
  const separator = current === "" || current.endsWith("\n") ? "" : "\n";
  yield* store.writeText(root, ".gitignore", `${current}${separator}${missing.join("\n")}\n`);
});

export const readMediaIndex = (store: Store, root: string) =>
  store.readJson(root, MEDIA_INDEX, MediaIndex);

/** Where an item's bytes live: built from its id and an allowed extension, never from free text. */
export function mediaPath(item: NightshiftMediaItem) {
  const extension = item.file.slice(item.id.length + 1);
  return FILE_ID.test(item.id) &&
    item.file === `${item.id}.${extension}` &&
    MEDIA_EXTENSIONS.includes(extension)
    ? `media/${item.file}`
    : null;
}

/** Resolves a path under `.nightshift/`, creating its folder, and checks it again afterwards. */
export const prepareTarget = Effect.fn("NightshiftMedia.prepareTarget")(function* (
  store: Store,
  root: string,
  relativePath: string,
) {
  const target = yield* store.resolve(root, relativePath);
  yield* store.fs
    .makeDirectory(store.path.dirname(target), { recursive: true })
    .pipe(orStorage(`Could not create the folder for .nightshift/${relativePath}.`));
  return yield* store.resolve(root, relativePath);
});

/**
 * Streams `from` into `to` through a `.part` file, hashing as it goes, so the whole file is never
 * in memory. More than `maxBytes` (the file grew since it was measured) stops the copy.
 */
export const copyHashed = Effect.fn("NightshiftMedia.copyHashed")(function* (
  store: Store,
  from: string,
  to: string,
  maxBytes: number,
) {
  const hash = NodeCrypto.createHash("sha256");
  let sizeBytes = 0;
  const part = `${to}.part`;
  yield* store.fs.stream(from, { chunkSize: COPY_CHUNK_BYTES }).pipe(
    Stream.mapEffect((chunk) => {
      sizeBytes += chunk.length;
      if (sizeBytes > maxBytes) {
        return fail("invalid-input", "The file grew past the size limit while it was copied.");
      }
      hash.update(chunk);
      return Effect.succeed(chunk);
    }),
    Stream.run(store.fs.sink(part)),
    Effect.andThen(store.fs.rename(part, to)),
    Effect.onError(() => store.fs.remove(part, { force: true }).pipe(Effect.ignore)),
    orStorage("The file could not be copied."),
  );
  return { sizeBytes, sha256: hash.digest("hex") };
});

const readIndexForWrite = Effect.fn("NightshiftMedia.readIndexForWrite")(function* (
  store: Store,
  root: string,
) {
  const index = yield* readMediaIndex(store, root);
  // Never rewrite an index that could not be read: that would drop every item in it.
  if (index.problem) {
    return yield* fail("storage", `.nightshift/${MEDIA_INDEX} could not be read. Fix it first.`);
  }
  return index.value ?? [];
});

// The id names trash files, so it must be file-safe before it is looked up.
const findItem = Effect.fn("NightshiftMedia.findItem")(function* (
  items: ReadonlyArray<NightshiftMediaItem>,
  mediaId: string,
) {
  yield* requireFileId(mediaId);
  const item = items.find((entry) => entry.id === mediaId);
  if (!item) return yield* fail("invalid-input", `There is no media item '${mediaId}'.`);
  return item;
});

const cannotRead = () =>
  fail("invalid-input", "There is no file at that path, or Nightshift cannot read it.");

const refuseNetwork = () =>
  fail(
    "invalid-input",
    "Give the full path of a file on this computer. Network and device paths are refused.",
  );

/**
 * Follows links one at a time, refusing a link whose target is a network or device path before
 * anything resolves it: resolving a share path makes Windows sign in to that host.
 */
const followLinks = Effect.fn("NightshiftMedia.followLinks")(function* (
  store: Store,
  start: string,
) {
  const { fs, path } = store;
  let current = path.resolve(start);
  for (let hop = 0; hop < MAX_LINK_HOPS; hop++) {
    const { root } = path.parse(current);
    const segments = current
      .slice(root.length)
      .split(/[\\/]+/)
      .filter(Boolean);
    let prefix = root;
    let next: string | null = null;
    for (const [index, segment] of segments.entries()) {
      prefix = path.join(prefix, segment);
      const target = yield* fs.readLink(prefix).pipe(Effect.option);
      if (Option.isNone(target)) continue;
      if (isNetworkPath(target.value)) return yield* refuseNetwork();
      next = path.resolve(path.dirname(prefix), target.value, ...segments.slice(index + 1));
      break;
    }
    if (next === null) return current;
    current = next;
  }
  return yield* fail("invalid-input", "That path goes through too many links.");
});

export interface StagedImport {
  readonly id: string;
  readonly file: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

/**
 * Checks the source and copies it into `media/<id>.<ext>`. It takes no project lock, so a long copy
 * stalls nothing; `commitImport` then records it under the lock.
 */
export const stageImport = Effect.fn("NightshiftMedia.stageImport")(function* (
  store: Store,
  root: string,
  command: ImportCommand,
  newId: Effect.Effect<string>,
) {
  const { fs, path } = store;
  const source = command.sourcePath.trim();
  // UNC and device paths (\\server\share, \\?\, \\.\) reach other machines or raw devices.
  if (!path.isAbsolute(source) || isNetworkPath(source)) return yield* refuseNetwork();
  const extension = path.extname(source).slice(1).toLowerCase();
  if (!MEDIA_EXTENSIONS.includes(extension)) {
    return yield* fail(
      "invalid-input",
      `Nightshift imports only ${MEDIA_EXTENSIONS.join(", ")} files.`,
    );
  }
  const linkFree = yield* followLinks(store, source);
  const real = yield* fs.realPath(linkFree).pipe(Effect.catch(cannotRead));
  if (isNetworkPath(real)) return yield* refuseNetwork();
  const info = yield* fs.stat(real).pipe(Effect.catch(cannotRead));
  if (info.type !== "File") {
    return yield* fail("invalid-input", "That path is a folder or a device, not a file.");
  }
  if (Number(info.size) > MAX_IMPORT_BYTES) {
    return yield* fail("invalid-input", "That file is larger than 1 GiB.");
  }
  // Checked again under the lock; this read only spares a copy that could never be recorded.
  if ((yield* readIndexForWrite(store, root)).length >= MAX_MEDIA) {
    return yield* fail("invalid-input", `The media library holds at most ${MAX_MEDIA} items.`);
  }
  const id = yield* newId;
  const file = `${id}.${extension}`;
  const copied = yield* copyHashed(
    store,
    real,
    yield* prepareTarget(store, root, `media/${file}`),
    MAX_IMPORT_BYTES,
  );
  return { id, file, name: path.basename(source).slice(0, 256), ...copied } satisfies StagedImport;
});

/** Removes a staged copy that was not recorded. */
export const discardStaged = (store: Store, root: string, staged: StagedImport) =>
  store.remove(root, `media/${staged.file}`).pipe(Effect.ignore({ log: true }));

/** Records a staged copy in the index, under the project lock. */
export const commitImport = Effect.fn("NightshiftMedia.commitImport")(function* (
  store: Store,
  root: string,
  command: ImportCommand,
  staged: StagedImport,
  now: string,
) {
  const items = yield* readIndexForWrite(store, root);
  if (items.length >= MAX_MEDIA) {
    return yield* fail("invalid-input", `The media library holds at most ${MAX_MEDIA} items.`);
  }
  yield* ensureIgnored(store, root);
  yield* store.writeJson(root, MEDIA_INDEX, [
    ...items,
    {
      id: staged.id,
      file: staged.file,
      name: staged.name,
      kind: command.kind,
      truth: command.truth,
      ...(command.capturedAt === undefined ? {} : { capturedAt: command.capturedAt }),
      importedAt: now,
      sizeBytes: staged.sizeBytes,
      sha256: staged.sha256,
      ...(command.note?.trim() ? { note: command.note.trim() } : {}),
      markers: [],
    } satisfies NightshiftMediaItem,
  ]);
});

/** Media commands for one enabled project, under its lock. Returns a saved image's id. */
export const runMediaCommand = Effect.fn("NightshiftMedia.run")(function* (
  store: Store,
  root: string,
  project: NightshiftProjectConfig,
  command: MediaCommand,
  context: { readonly now: string; readonly newId: Effect.Effect<string> },
) {
  const { fs, path } = store;
  const { now } = context;
  const items = yield* readIndexForWrite(store, root);
  switch (command.type) {
    case "saveMediaBytes": {
      if (items.length >= MAX_MEDIA) {
        return yield* fail("invalid-input", `The media library holds at most ${MAX_MEDIA} items.`);
      }
      const extension = path.extname(command.name).slice(1).toLowerCase();
      if (!IMAGE_EXTENSIONS.includes(extension)) {
        return yield* fail(
          "invalid-input",
          "Only png, jpg, webp and gif images can be saved here.",
        );
      }
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(command.base64)) {
        return yield* fail("invalid-input", "The image is not valid base64.");
      }
      const bytes = Buffer.from(command.base64, "base64");
      if (bytes.length > MAX_SAVED_BYTES) {
        return yield* fail("invalid-input", "The image is larger than 4 MiB.");
      }
      const scene =
        project.activeSceneId !== undefined && FILE_ID.test(project.activeSceneId)
          ? (yield* store.readScene(root, project.activeSceneId)).value
          : undefined;
      yield* ensureIgnored(store, root);
      const id = yield* context.newId;
      const file = `${id}.${extension}`;
      const target = yield* prepareTarget(store, root, `media/${file}`);
      yield* fs.writeFile(`${target}.part`, bytes).pipe(
        Effect.andThen(fs.rename(`${target}.part`, target)),
        Effect.onError(() => fs.remove(`${target}.part`, { force: true }).pipe(Effect.ignore)),
        orStorage("The image could not be saved."),
      );
      yield* store.writeJson(root, MEDIA_INDEX, [
        ...items,
        {
          id,
          file,
          name: path.basename(command.name).slice(0, 256),
          kind: "screenshot",
          truth: command.truth,
          importedAt: now,
          sizeBytes: bytes.length,
          sha256: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
          ...(scene ? { sceneRevision: sceneRevision(scene) } : {}),
          markers: [],
        } satisfies NightshiftMediaItem,
      ]);
      return { mediaId: id };
    }
    case "updateMedia": {
      const item = yield* findItem(items, command.mediaId);
      const { note: _note, ...rest } = item;
      const note = command.note === undefined ? item.note : command.note.trim() || undefined;
      const updated: NightshiftMediaItem = {
        ...rest,
        ...(command.truth === undefined ? {} : { truth: command.truth }),
        ...(command.kind === undefined ? {} : { kind: command.kind }),
        ...(command.capturedAt === undefined ? {} : { capturedAt: command.capturedAt }),
        ...(note === undefined ? {} : { note }),
        ...(command.markers === undefined ? {} : { markers: command.markers }),
      };
      yield* store.writeJson(
        root,
        MEDIA_INDEX,
        items.map((entry) => (entry.id === item.id ? updated : entry)),
      );
      return null;
    }
    case "removeMedia": {
      const item = yield* findItem(items, command.mediaId);
      yield* ensureIgnored(store, root);
      // Kept in the trash with its record, so a removal can be undone by hand.
      const stamp = now.replace(/[^0-9A-Za-z]/g, "");
      yield* store.writeJson(root, `trash/media-${stamp}-${item.id}.json`, item);
      yield* store.writeJson(
        root,
        MEDIA_INDEX,
        items.filter((entry) => entry.id !== item.id),
      );
      const relative = mediaPath(item);
      if (relative === null) return null;
      const from = yield* store.resolve(root, relative);
      if (!(yield* fs.exists(from).pipe(Effect.orElseSucceed(() => false)))) return null;
      // The index already lets go of the item; if the file cannot move, it gets it back.
      yield* prepareTarget(store, root, `trash/media-${stamp}-${item.file}`).pipe(
        Effect.flatMap((to) => fs.rename(from, to)),
        orStorage("The media file could not be moved to the trash, so it was kept."),
        Effect.tapError(() =>
          store
            .writeJson(root, MEDIA_INDEX, items)
            .pipe(
              Effect.andThen(store.remove(root, `trash/media-${stamp}-${item.id}.json`)),
              Effect.ignore({ log: true }),
            ),
        ),
      );
      return null;
    }
  }
});
