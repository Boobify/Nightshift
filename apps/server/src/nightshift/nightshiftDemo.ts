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
import { copyHashed, MAX_IMPORT_BYTES, mediaPath, prepareTarget } from "./nightshiftMedia.ts";

type Store = Effect.Success<typeof NightshiftStore.make>;
type EnabledState = Extract<NightshiftProjectState, { enabled: true }>;

const CHECKLIST_FILE = "demo/checklist.json";
const RUN_SHEET_FILE = "demo/runsheet.json";
const DRAFTS_FILE = "demo/drafts.json";
const Drafts = Schema.Struct({ text: Schema.String.check(Schema.isMaxLength(4000)) });

/** The checklist with each item's status, the run sheet and the drafts; starters until saved. */
export const readDemo = Effect.fn("NightshiftDemo.readDemo")(function* (
  store: Store,
  root: string,
  lookup: EvidenceLookup,
) {
  const [checklist, runSheet, drafts] = yield* Effect.all(
    [
      store.readJson(root, CHECKLIST_FILE, Schema.Array(NightshiftChecklistItem)),
      store.readJson(root, RUN_SHEET_FILE, NightshiftRunSheet),
      store.readJson(root, DRAFTS_FILE, Drafts),
    ],
    { concurrency: "unbounded" },
  );
  const demo: NightshiftDemoState = {
    checklist: (checklist.value ?? STARTER_CHECKLIST).map((item) => ({
      item,
      status: checklistStatus(item, lookup),
    })),
    runSheet: runSheet.value ?? { rows: [], resetSteps: "" },
    drafts: drafts.value?.text ?? "",
  };
  return { demo, reads: [checklist, runSheet, drafts] };
});

export const saveDemo = Effect.fn("NightshiftDemo.saveDemo")(function* (
  store: Store,
  root: string,
  command: Extract<NightshiftCommand, { type: "saveDemo" }>,
) {
  if (command.checklist) yield* store.writeJson(root, CHECKLIST_FILE, command.checklist);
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
 * Writes `.nightshift/exports/<time>-handoff/`: the media files themselves, the run sheet and
 * checklist as Markdown, a static contact sheet and a manifest. Nothing is posted or uploaded.
 */
export const exportHandoff = Effect.fn("NightshiftDemo.exportHandoff")(function* (
  store: Store,
  root: string,
  state: EnabledState,
  now: string,
) {
  const folder = `exports/${now.replace(/[^0-9A-Za-z]/g, "")}-handoff`;
  const files: ManifestFile[] = [];
  const missing: ManifestMissing[] = [];
  const copied: NightshiftMediaItem[] = [];
  for (const item of state.media) {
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
    const { sizeBytes, sha256 } = yield* copyHashed(
      store,
      from,
      yield* prepareTarget(store, root, `${folder}/${target}`),
      MAX_IMPORT_BYTES,
    );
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
    }),
  );
  return `.nightshift/${folder}`;
});
