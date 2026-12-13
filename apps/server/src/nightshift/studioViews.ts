import {
  NightshiftSceneViews,
  type NightshiftProjectConfig,
  type NightshiftSceneView,
  type NightshiftViewName,
} from "@t3tools/contracts";
import { sceneRevision } from "@t3tools/shared/nightshift/revision";
import {
  ASSUMED_FIELD_OF_VIEW,
  assignLabels,
  planViews,
  type Vec3,
} from "@t3tools/shared/nightshift/sceneViews";
import * as Effect from "effect/Effect";

import type * as NightshiftStore from "./NightshiftStore.ts";
import { fail, FILE_ID, orStorage } from "./NightshiftStore.ts";
import type { NightshiftStudio } from "./NightshiftStudio.ts";
import { prepareTarget } from "./nightshiftMedia.ts";
import { activeScene, samePlace } from "./nightshiftRecords.ts";
import { STUDIO_LIMITS, type StudioReader } from "./studioCapture.ts";
import { StudioInspectResult, dataModelFromState } from "./studioScene.ts";

type Store = Effect.Success<typeof NightshiftStore.make>;

const SCREEN_CAPTURE_TOOL = "screen_capture";
// shortcut: the MCP client drops replies over 2 MiB, so a picture over 1.5 MiB never arrives
// anyway; raise both together if real captures come close.
const MAX_VIEW_BYTES = 1.5 * 1024 * 1024;
const MAX_REVISIONS = 5;
const MANIFEST = "views.json";
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_SIDE = 16384;

const u16 = (bytes: Uint8Array, at: number) => (bytes[at]! << 8) | bytes[at + 1]!;
const u32 = (bytes: Uint8Array, at: number) => u16(bytes, at) * 65536 + u16(bytes, at + 2);

/** Reads a PNG's or JPEG's type and size from its header; anything else is null. */
export function imageInfo(bytes: Uint8Array) {
  const sized = (extension: "png" | "jpg", width: number, height: number) =>
    width >= 1 && height >= 1 && width <= MAX_SIDE && height <= MAX_SIDE
      ? { extension, width, height }
      : null;
  if (bytes.length >= 24 && PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)) {
    const ihdr = String.fromCharCode(...bytes.subarray(12, 16));
    return ihdr === "IHDR" ? sized("png", u32(bytes, 16), u32(bytes, 20)) : null;
  }
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at++;
      continue;
    }
    // Markers without a length: TEM and the restart markers.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    // Start-of-frame markers carry the size; C4, C8 and CC are other tables.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return at + 9 <= bytes.length ? sized("jpg", u16(bytes, at + 7), u16(bytes, at + 5)) : null;
    }
    at += 2 + u16(bytes, at + 2);
  }
  return null;
}

/** Decodes and checks one picture from Studio: base64, size, and a PNG or JPEG header. */
export function decodePicture(base64: string) {
  if (base64.length > Math.ceil(MAX_VIEW_BYTES / 3) * 4) {
    return { error: "The picture was larger than 1.5 MiB." } as const;
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
    return { error: "The picture was not valid base64." } as const;
  }
  const bytes = Buffer.from(base64, "base64");
  const info = imageInfo(bytes);
  return info ? { bytes, ...info } : ({ error: "The picture was not a PNG or JPEG." } as const);
}

export const NOT_DRAWING =
  "Studio's 3D view is not drawing, so no picture could be taken. Bring the Studio window to the front (it is hidden behind other windows or minimized) and try again.";

/** Studio's own `screen_capture` error when its viewport does not render (a hidden window). */
export const isNotRendering = (text: string) =>
  /did not complete within|viewport may not be rendering/i.test(text);

// A minimized Studio returns a near-empty frame: about 0.007 bytes per pixel, where real
// frames of that size are 0.14 or more.
const isBlank = (picture: { bytes: Uint8Array; width: number; height: number }) =>
  picture.bytes.length < 0.02 * picture.width * picture.height;

const round = (value: number) => Math.round(value * 1000) / 1000;
const rounded = ([x, y, z]: Vec3): [number, number, number] => [round(x), round(y), round(z)];

const fieldOfViewOf = (value: unknown) => {
  const number = typeof value === "string" ? Number(value.trim()) : value;
  return typeof number === "number" && number >= 1 && number <= 120 ? number : null;
};

/** What taking pictures needs from the live connection. */
interface StudioViewsReader extends StudioReader {
  readonly callImage: (
    tool: string,
    args: Record<string, unknown>,
  ) => ReturnType<StudioReader["callText"]>;
  readonly hasTool: (tool: string) => boolean;
}

export type ViewPlan = (fieldOfView: number) => ReadonlyArray<{
  readonly name: NightshiftViewName;
  readonly position: Vec3;
  readonly lookAt: Vec3;
}>;

/**
 * Takes the planned pictures of the bound place in Edit mode. Studio moves only its own temporary
 * capture camera; Nightshift sends no write. Nothing is stored here.
 */
export const captureStudioViews = Effect.fn("NightshiftStudio.captureViews")(function* (
  reader: StudioViewsReader,
  plan: ViewPlan,
) {
  if (!reader.hasTool(SCREEN_CAPTURE_TOOL)) {
    return yield* fail(
      "tool-not-allowed",
      "This Studio MCP server has no screen_capture tool, so Nightshift cannot take pictures.",
    );
  }
  const body = Effect.gen(function* () {
    const bound = yield* reader.checkBound;
    const studio_id = bound.id;
    const state = dataModelFromState(yield* reader.callText("get_studio_state", { studio_id }));
    if ("error" in state) return yield* fail("studio-failed", state.error);
    if (!/^edit$/i.test(state.mode) || state.dataModel !== "Edit") {
      return yield* fail(
        "studio-failed",
        `Pictures are taken only in Edit mode, and Studio is in ${state.mode.slice(0, 40)} mode. Stop the playtest and try again.`,
      );
    }
    // The capture camera is assumed to keep the current camera's field of view.
    const camera = yield* reader
      .callJson("inspect_instance", { studio_id, path: "Workspace.Camera" }, StudioInspectResult)
      .pipe(
        Effect.map((found) =>
          "matches" in found ? null : fieldOfViewOf(found.properties.FieldOfView),
        ),
        Effect.catchIf(
          (error) => error.reason === "studio-failed" && reader.isConnected(),
          () => Effect.succeed(null),
        ),
      );
    const fieldOfView = camera ?? ASSUMED_FIELD_OF_VIEW;
    const shots = [];
    for (const camera of plan(fieldOfView)) {
      const position = rounded(camera.position);
      const lookAt = rounded(camera.lookAt);
      const reply = yield* reader.callImage(SCREEN_CAPTURE_TOOL, {
        studio_id,
        capture_id: `nightshift-${camera.name}`,
        camera_position: position,
        look_at_position: lookAt,
      });
      const picture = decodePicture(reply);
      if ("error" in picture) {
        return yield* fail("studio-failed", `The ${camera.name} picture: ${picture.error}`);
      }
      if (isBlank(picture)) return yield* fail("studio-failed", NOT_DRAWING);
      shots.push({ name: camera.name, position, lookAt, ...picture });
    }
    yield* reader.checkBound;
    return {
      session: bound,
      fieldOfView,
      fieldOfViewSource: camera === null ? ("assumed" as const) : ("studio" as const),
      shots,
    };
  });
  // A slow picture keeps the connection: a call that hung has already dropped it on its own.
  return yield* body.pipe(
    Effect.timeoutOrElse({
      duration: STUDIO_LIMITS.viewsTimeout,
      orElse: () => fail("studio-failed", "Taking pictures took longer than 60 seconds."),
    }),
  );
});

const viewsFolder = (sceneId: string) => `scenes/${sceneId}/views`;

/** Every stored set of pictures for a scene, newest first; a damaged manifest is a problem. */
const readAllViews = Effect.fn("NightshiftViews.readAll")(function* (
  store: Store,
  root: string,
  sceneId: string,
) {
  const folder = yield* store.resolve(root, viewsFolder(sceneId));
  if (!(yield* store.fs.exists(folder))) return { sets: [], reads: [] };
  const revisions = (yield* store.fs.readDirectory(folder)).filter((name) => FILE_ID.test(name));
  const reads = yield* Effect.forEach(
    revisions,
    (revision) =>
      store
        .readJson(root, `${viewsFolder(sceneId)}/${revision}/${MANIFEST}`, NightshiftSceneViews)
        .pipe(Effect.map((read) => ({ revision, read }))),
    { concurrency: 8 },
  );
  const sets = reads
    .flatMap(({ revision, read }) =>
      read.value &&
      read.value.sceneId === sceneId &&
      read.value.sceneRevision === revision &&
      read.value.views.every((view) => view.file.startsWith(`${view.name}.`))
        ? [{ revision, manifest: read.value }]
        : [],
    )
    .sort((a, b) => b.manifest.capturedAt.localeCompare(a.manifest.capturedAt));
  return { sets, reads: reads.map(({ read }) => read) };
}, orStorage("Could not list the stored pictures."));

/** The active scene's newest pictures with their absolute folder, for the snapshot. */
export const readLatestViews = Effect.fn("NightshiftViews.readLatest")(
  function* (store: Store, root: string, sceneId: string | undefined) {
    if (sceneId === undefined || !FILE_ID.test(sceneId)) return { views: null, reads: [] };
    const { sets, reads } = yield* readAllViews(store, root, sceneId);
    const newest = sets[0];
    return {
      views: newest
        ? {
            folder: yield* store.resolve(root, `${viewsFolder(sceneId)}/${newest.revision}`),
            manifest: newest.manifest,
          }
        : null,
      reads,
    };
  },
  (effect) =>
    effect.pipe(
      Effect.orElseSucceed(() => ({
        views: null,
        reads: [
          { problem: { path: ".nightshift/scenes/", reason: "Pictures could not be listed." } },
        ],
      })),
    ),
);

/** `captureViews`: pictures of the active Studio scene, stored with their manifest. */
export const runCaptureViews = Effect.fn("NightshiftService.captureViews")(function* (
  store: Store,
  studio: NightshiftStudio["Service"],
  root: string,
  project: NightshiftProjectConfig,
  now: string,
) {
  const { scene } = yield* activeScene(store, root, project).pipe(
    Effect.catchTags({
      NightshiftError: () =>
        fail("no-scene", "Pictures need a place captured from Studio. Capture the scene first."),
    }),
  );
  if (scene.sample || scene.source === "fixture" || scene.place === undefined) {
    return yield* fail("no-scene", "Pictures need a place captured from Studio.");
  }
  const binding = project.studioBinding;
  if (!binding) {
    return yield* fail(
      "binding-stale",
      "No Studio session is bound to this project. Bind one first.",
    );
  }
  if (!samePlace(binding, scene.place)) {
    return yield* fail(
      "wrong-place",
      "The active scene is not from the bound place. Capture the scene again, or bind its place.",
    );
  }
  const revision = sceneRevision(scene);
  const previous = (yield* readAllViews(store, root, scene.id)).sets;
  const captured = yield* studio.captureViews(binding, (fieldOfView) =>
    planViews(scene.objects, fieldOfView),
  );

  // Written only after every picture arrived and checked out; a recapture replaces its revision.
  const folder = `${viewsFolder(scene.id)}/${revision}`;
  yield* store.fs
    .remove(yield* store.resolve(root, folder), { recursive: true, force: true })
    .pipe(orStorage("Could not replace the earlier pictures."));
  const views: NightshiftSceneView[] = [];
  for (const shot of captured.shots) {
    const file = `${shot.name}.${shot.extension}`;
    const target = yield* prepareTarget(store, root, `${folder}/${file}`);
    yield* store.fs.writeFile(target, shot.bytes).pipe(orStorage("A picture could not be saved."));
    views.push({
      name: shot.name,
      file,
      cameraPosition: [...shot.position],
      lookAt: [...shot.lookAt],
      fieldOfView: captured.fieldOfView,
      width: shot.width,
      height: shot.height,
      sizeBytes: shot.bytes.length,
    });
  }
  yield* store.writeJson(root, `${folder}/${MANIFEST}`, {
    schemaVersion: 1,
    sceneId: scene.id,
    sceneRevision: revision,
    capturedAt: now,
    studioId: captured.session.id.slice(0, 128),
    projection: "computed",
    fieldOfViewSource: captured.fieldOfViewSource,
    topDown: "screen-up is world -Z (north), screen-right is world +X (east)",
    views,
    labels: assignLabels(scene.objects, previous[0]?.manifest.labels ?? []),
  } satisfies NightshiftSceneViews);

  const kept = new Set([revision]);
  for (const set of previous) {
    if (kept.size < MAX_REVISIONS) kept.add(set.revision);
  }
  for (const set of previous.filter((entry) => !kept.has(entry.revision))) {
    yield* store.fs
      .remove(yield* store.resolve(root, `${viewsFolder(scene.id)}/${set.revision}`), {
        recursive: true,
        force: true,
      })
      .pipe(Effect.ignore({ log: true }));
  }
});
