import {
  NightshiftChecklistItem,
  NightshiftRunSheet,
  type NightshiftCommand,
  type NightshiftDemoState,
  type NightshiftMediaItem,
  type NightshiftProjectState,
} from "@t3tools/contracts";
import {
  buildManifest,
  checklistMarkdown,
  checklistStatus,
  contactSheetHtml,
  referencedMedia,
  runSheetMarkdown,
  STARTER_CHECKLIST,
  type EvidenceLookup,
  type ManifestFile,
  type ManifestMissing,
} from "@t3tools/shared/nightshift/demo";
import { designSha256 } from "@t3tools/shared/nightshift/designReference";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type * as NightshiftStore from "./NightshiftStore.ts";
import { fail } from "./NightshiftStore.ts";
import { copyHashed, MAX_IMPORT_BYTES, mediaPath, prepareTarget } from "./nightshiftMedia.ts";

type Store = Effect.Success<typeof NightshiftStore.make>;
type EnabledState = Extract<NightshiftProjectState, { enabled: true }>;

const CHECKLIST_FILE = "demo/checklist.json";
const RUN_SHEET_FILE = "demo/runsheet.json";
const DRAFTS_FILE = "demo/drafts.json";
const INCLUDE_FILE = "demo/include.json";
const Drafts = Schema.Struct({ text: Schema.String.check(Schema.isMaxLength(4000)) });
const Include = Schema.Array(Schema.String.check(Schema.isMaxLength(128))).check(
  Schema.isMaxLength(500),
);
// Starter items about play: saving one cannot make it accept written material instead.
const GAMEPLAY_STARTERS = new Set(STARTER_CHECKLIST.filter((i) => i.gameplay).map((i) => i.id));

const fileExists = (store: Store, root: string, item: NightshiftMediaItem) => {
  const relative = mediaPath(item);
  return relative === null
    ? Effect.succeed(false)
    : store.resolve(root, relative).pipe(
        Effect.flatMap((file) => store.fs.exists(file)),
        Effect.orElseSucceed(() => false),
      );
};

/**
 * The checklist with each item's status, the run sheet, the drafts and the handoff picks;
 * starters until saved. Linked media counts only while its file is still in the library.
 */
export const readDemo = Effect.fn("NightshiftDemo.readDemo")(function* (
  store: Store,
  root: string,
  lookup: Omit<EvidenceLookup, "mediaTruth">,
  media: ReadonlyArray<NightshiftMediaItem>,
) {
  const [checklist, runSheet, drafts, include] = yield* Effect.all(
    [
      store.readJson(root, CHECKLIST_FILE, Schema.Array(NightshiftChecklistItem)),
      store.readJson(root, RUN_SHEET_FILE, NightshiftRunSheet),
      store.readJson(root, DRAFTS_FILE, Drafts),
      store.readJson(root, INCLUDE_FILE, Include),
    ],
    { concurrency: "unbounded" },
  );
  const items = checklist.value ?? STARTER_CHECKLIST;
  // Only linked items are checked on disk: existence, never a hash.
  const linked = new Set(
    items.flatMap((item) => item.evidence.filter((l) => l.kind === "media").map((l) => l.ref)),
  );
  const present = new Map<string, NightshiftMediaItem>();
  for (const item of media) {
    if (linked.has(item.id) && (yield* fileExists(store, root, item))) present.set(item.id, item);
  }
  const full: EvidenceLookup = { ...lookup, mediaTruth: (id) => present.get(id)?.truth };
  const demo: NightshiftDemoState = {
    checklist: items.map((item) => ({ item, status: checklistStatus(item, full) })),
    runSheet: runSheet.value ?? { rows: [], resetSteps: "" },
    drafts: drafts.value?.text ?? "",
    include: include.value ?? [],
  };
  return { demo, reads: [checklist, runSheet, drafts, include] };
});

export const saveDemo = Effect.fn("NightshiftDemo.saveDemo")(function* (
  store: Store,
  root: string,
  command: Extract<NightshiftCommand, { type: "saveDemo" }>,
) {
  const loosened = command.checklist?.find((i) => !i.gameplay && GAMEPLAY_STARTERS.has(i.id));
  if (loosened) {
    return yield* fail(
      "invalid-input",
      `"${loosened.label}" is about play, so only actual gameplay footage can prove it.`,
    );
  }
  if (command.checklist) yield* store.writeJson(root, CHECKLIST_FILE, command.checklist);
  if (command.include) yield* store.writeJson(root, INCLUDE_FILE, command.include);
  if (command.runSheet) yield* store.writeJson(root, RUN_SHEET_FILE, command.runSheet);
  if (command.drafts !== undefined) {
    yield* store.writeJson(root, DRAFTS_FILE, { text: command.drafts });
  }
});

const textFile = (path: string, text: string, now: string): ManifestFile => ({
  path,
  sizeBytes: Buffer.byteLength(text, "utf8"),
  sha256: designSha256(text),
  modifiedAt: now,
});

/**
 * Writes `.nightshift/exports/<time>-<suffix>-handoff/` from a state read under the lock: the media
 * the demo references, the run sheet and checklist as Markdown, a static contact sheet and a
 * manifest. It runs without the project lock, so a long copy stalls nothing. Nothing is uploaded.
 */
export const exportHandoff = Effect.fn("NightshiftDemo.exportHandoff")(function* (
  store: Store,
  root: string,
  state: EnabledState,
  context: { readonly now: string; readonly suffix: string },
) {
  const { now } = context;
  const folder = `exports/${now.replace(/[^0-9A-Za-z]/g, "")}-${context.suffix}-handoff`;
  const folderPath = yield* store.resolve(root, folder);
  if (yield* store.fs.exists(folderPath).pipe(Effect.orElseSucceed(() => true))) {
    return yield* fail("storage", `.nightshift/${folder} already exists. Export again.`);
  }
  const wanted = referencedMedia(state.demo, state.media);
  const files: ManifestFile[] = [];
  const missing: ManifestMissing[] = [];
  const copied: NightshiftMediaItem[] = [];
  for (const item of state.media.filter((entry) => wanted.has(entry.id))) {
    const relative = mediaPath(item);
    const from = relative === null ? null : yield* store.resolve(root, relative);
    if (from === null || !(yield* store.fs.exists(from).pipe(Effect.orElseSucceed(() => false)))) {
      missing.push({
        what: "media-file",
        label: item.name,
        reason: "The file is not in .nightshift/media.",
      });
      continue;
    }
    const target = `media/${item.file}`;
    // The library can change meanwhile, as the lock is not held: a failed copy is reported.
    const result = yield* prepareTarget(store, root, `${folder}/${target}`).pipe(
      Effect.flatMap((to) => copyHashed(store, from, to, MAX_IMPORT_BYTES)),
      Effect.option,
    );
    if (result._tag === "None") {
      missing.push({
        what: "media-file",
        label: item.name,
        reason: "The file could not be copied.",
      });
      continue;
    }
    const { sizeBytes, sha256 } = result.value;
    if (sha256 !== item.sha256) {
      missing.push({
        what: "media-file",
        label: item.name,
        reason: "The file changed since it was imported: its sha256 differs from the library's.",
      });
    }
    copied.push(item);
    files.push({
      path: target,
      sizeBytes,
      sha256,
      mediaId: item.id,
      truth: item.truth,
      ...(item.capturedAt === undefined ? {} : { capturedAt: item.capturedAt }),
      importedAt: item.importedAt,
    });
  }
  const documents = [
    ["runsheet.md", runSheetMarkdown(state.demo.runSheet, state.media)],
    ["checklist.md", checklistMarkdown(state.demo.checklist)],
    ["contact-sheet.html", contactSheetHtml(copied)],
  ] as const;
  for (const [name, text] of documents) {
    yield* store.writeText(root, `${folder}/${name}`, text);
    files.push(textFile(name, text, now));
  }
  yield* store.writeJson(
    root,
    `${folder}/manifest.json`,
    buildManifest({
      exportedAt: now,
      project: state.project.name,
      sceneRevision: state.sceneRevision,
      files,
      checklist: state.demo.checklist,
      media: state.media,
      runSheet: state.demo.runSheet,
      extraMissing: missing,
      notIncluded: state.media.filter((item) => !wanted.has(item.id)),
    }),
  );
  return `.nightshift/${folder}`;
});
