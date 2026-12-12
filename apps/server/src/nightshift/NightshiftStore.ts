import { NightshiftError, NightshiftScene, type NightshiftProblem } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";

export const FILE_ID = /^[A-Za-z0-9._-]{1,128}$/;

const isNightshiftError = Schema.is(NightshiftError);
export const fail = (reason: NightshiftError["reason"], detail: string) =>
  Effect.fail(new NightshiftError({ reason, detail: detail.slice(0, 500) }));
export const requireFileId = (id: string) =>
  FILE_ID.test(id) ? Effect.void : fail("invalid-id", `'${id.slice(0, 64)}' is not a valid id.`);

/** Passes Nightshift errors through and reports anything else as storage, logging the cause. */
export const orStorage =
  (detail: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catchIf(
        (cause): cause is Exclude<E, NightshiftError> => !isNightshiftError(cause),
        (cause) =>
          Effect.logWarning("Nightshift storage failed", cause).pipe(
            Effect.andThen(fail("storage", detail)),
          ),
      ),
    );

export interface Read<A> {
  readonly value?: A;
  readonly problem?: NightshiftProblem;
}

const decodeText = <A>(schema: Schema.Decoder<A>, path: string, text: string): Read<A> => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { problem: { path, reason: "Not valid JSON." } };
  }
  const decoded = Schema.decodeUnknownExit(schema)(json);
  if (Exit.isSuccess(decoded)) return { value: decoded.value };
  const reason = String(decoded.cause).split("\n")[0] ?? "Does not match the expected shape.";
  return { problem: { path, reason: reason.slice(0, 200) } };
};

/** Reads and writes JSON under `<workspaceRoot>/.nightshift/`, refusing paths a link leads out of. */
export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;

  // Resolves a path under .nightshift/ and refuses one that a link leads out of the workspace.
  const resolve = Effect.fn("NightshiftStore.resolve")(
    function* (root: string, relativePath: string) {
      const target = yield* workspacePaths.resolveRelativePathWithinRoot({
        workspaceRoot: root,
        relativePath: `.nightshift/${relativePath}`,
      });
      const realRoot = yield* fs.realPath(root);
      let existing = target.absolutePath;
      while (!(yield* fs.exists(existing))) existing = path.dirname(existing);
      if ((yield* fs.realPath(existing)) !== path.join(realRoot, path.relative(root, existing))) {
        return yield* fail("storage", `.nightshift/${relativePath} leads outside the workspace.`);
      }
      return target.absolutePath;
    },
    (effect, _root, relativePath) =>
      orStorage(`Could not resolve .nightshift/${relativePath}.`)(effect),
  );

  // A file that cannot be read, decoded or matched to its name is a problem, never a failure.
  const readJson = Effect.fn("NightshiftStore.readJson")(
    function* <A>(
      root: string,
      relativePath: string,
      schema: Schema.Decoder<A>,
      idOf?: (value: A) => string,
    ) {
      const filePath = yield* resolve(root, relativePath);
      if (!(yield* fs.exists(filePath))) return {} as Read<A>;
      const read = decodeText(
        schema,
        `.nightshift/${relativePath}`,
        yield* fs.readFileString(filePath),
      );
      const stem = path.basename(relativePath, ".json");
      if (read.value !== undefined && idOf && idOf(read.value) !== stem) {
        return {
          problem: {
            path: `.nightshift/${relativePath}`,
            reason: "Its id does not match its file name.",
          },
        };
      }
      return read;
    },
    (effect, _root, relativePath) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Nightshift read failed", cause).pipe(
            Effect.as<Read<never>>({
              problem: {
                path: `.nightshift/${relativePath}`,
                reason: isNightshiftError(cause) ? cause.detail : "Could not be read.",
              },
            }),
          ),
        ),
      ),
  );

  const readAll = Effect.fn("NightshiftStore.readAll")(
    function* <A>(
      root: string,
      directory: string,
      schema: Schema.Decoder<A>,
      idOf: (value: A) => string,
    ) {
      const directoryPath = yield* resolve(root, directory);
      if (!(yield* fs.exists(directoryPath))) return [] as Array<Read<A>>;
      const names = (yield* fs.readDirectory(directoryPath)).filter(
        (name) => name.endsWith(".json") && FILE_ID.test(name.slice(0, -5)),
      );
      // shortcut: every run file is read per snapshot; page or index runs once projects keep thousands.
      return yield* Effect.forEach(
        names,
        (name) => readJson(root, `${directory}/${name}`, schema, idOf),
        {
          concurrency: 8,
        },
      );
    },
    (effect, _root, directory) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Nightshift listing failed", cause).pipe(
            Effect.as<Array<Read<never>>>([
              { problem: { path: `.nightshift/${directory}/`, reason: "Could not be listed." } },
            ]),
          ),
        ),
      ),
  );

  const writeText = Effect.fn("NightshiftStore.writeText")(
    function* (root: string, relativePath: string, contents: string) {
      const filePath = yield* resolve(root, relativePath);
      yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
      // The folders may have just been created, so check again before the write follows them.
      yield* resolve(root, relativePath);
      yield* writeFileStringAtomically({ filePath, contents }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
    },
    (effect, _root, relativePath) =>
      orStorage(`Could not write .nightshift/${relativePath}.`)(effect),
  );
  const writeJson = (root: string, relativePath: string, value: unknown) =>
    writeText(root, relativePath, `${JSON.stringify(value, null, 2)}\n`);

  const remove = Effect.fn("NightshiftStore.remove")(
    function* (root: string, relativePath: string) {
      yield* fs.remove(yield* resolve(root, relativePath), { force: true });
    },
    (effect, _root, relativePath) =>
      orStorage(`Could not remove .nightshift/${relativePath}.`)(effect),
  );

  const readScene = (root: string, sceneId: string) =>
    requireFileId(sceneId).pipe(
      Effect.andThen(
        readJson(root, `scenes/${sceneId}.json`, NightshiftScene, (scene) => scene.id),
      ),
    );

  return { resolve, readJson, readAll, writeText, writeJson, remove, readScene, fs, path };
});
