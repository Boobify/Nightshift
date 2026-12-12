import {
  NIGHTSHIFT_SCHEMA_VERSION,
  NightshiftChangeRecord,
  NightshiftCheckRule,
  NightshiftOverrides,
  NightshiftScene,
  NightshiftStudioLease,
  type NightshiftProjectConfig,
  type NightshiftSceneChange,
  type NightshiftSceneSummary,
  type NightshiftStudioBinding,
  type NightshiftScenePlace,
  type ThreadId,
} from "@t3tools/contracts";
import { applySceneChange } from "@t3tools/shared/nightshift/change";
import { canonicalRuleId, values } from "@t3tools/shared/nightshift/checks";
import { defaultRules, ZOO_SAMPLE_FIXTURE } from "@t3tools/shared/nightshift/fixture";
import { sceneRevision } from "@t3tools/shared/nightshift/revision";
import type { NightshiftProjectExport } from "@t3tools/shared/nightshift/sceneImport";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type * as NightshiftStore from "./NightshiftStore.ts";
import { fail, FILE_ID, type Read } from "./NightshiftStore.ts";
import { readAllRuns, readRunIndex, writeRuns } from "./nightshiftRuns.ts";

type Store = Effect.Success<typeof NightshiftStore.make>;

const LEASE_FILE = "lease.json";
const LEASE_DURATION = Duration.minutes(30);

const SAMPLE_RULE_PREFIX = "zoo-sample:";
const MAX_SCENES = 20;

// Rules the sample wrote before goals carried a source still say whose goal they are.
const canonicalRule = (rule: NightshiftCheckRule): NightshiftCheckRule => ({
  ...rule,
  id: canonicalRuleId(rule.id),
  ...(rule.designGoal.source === undefined && rule.id.startsWith(SAMPLE_RULE_PREFIX)
    ? { designGoal: { ...rule.designGoal, source: "sample" as const } }
    : {}),
});

export const readRules = (store: Store, root: string) =>
  store
    .readJson(root, "rules.json", Schema.Array(NightshiftCheckRule))
    .pipe(
      Effect.map((read): Read<ReadonlyArray<NightshiftCheckRule>> =>
        read.value ? { value: read.value.map(canonicalRule) } : read,
      ),
    );

/**
 * Overrides, with keys saved under a `<sceneId>:` rule id read as the plain rule's. The file is not
 * rewritten here; a key already in the plain form wins.
 */
export const readOverrides = Effect.fn("NightshiftRecords.readOverrides")(function* (
  store: Store,
  root: string,
) {
  const read = yield* store.readJson(root, "overrides.json", NightshiftOverrides);
  if (!read.value) return read;
  const ruleIds = new Set(((yield* readRules(store, root)).value ?? []).map((rule) => rule.id));
  const canonical = (key: string) => {
    const [kind, scene, rule, ...rest] = key.split(":");
    return kind === "check" && rule !== undefined && !ruleIds.has(scene!) && ruleIds.has(rule)
      ? ["check", rule, ...rest].join(":")
      : key;
  };
  const entries = Object.entries(read.value);
  const plain = new Set(entries.map(([key]) => key));
  const value: Record<string, NightshiftOverrides[string]> = {};
  for (const [key, override] of entries) {
    const next = canonical(key);
    if (next === key || !plain.has(next)) value[next] = override;
  }
  const { kept, dropped } = newestOverrides(value);
  return {
    value: kept,
    ...(dropped === 0
      ? {}
      : {
          problem: {
            path: ".nightshift/overrides.json",
            reason: `${dropped} older overrides are not applied: at most ${MAX_OVERRIDES} are kept.`,
          },
        }),
  } as Read<NightshiftOverrides>;
});

const MAX_OVERRIDES = 500;

/** The newest 500 overrides, and how many older ones are left out. */
export function newestOverrides(overrides: NightshiftOverrides) {
  const entries = Object.entries(overrides).sort(
    ([a, x], [b, y]) => y.updatedAt.localeCompare(x.updatedAt) || a.localeCompare(b),
  );
  return {
    kept: Object.fromEntries(entries.slice(0, MAX_OVERRIDES)) as NightshiftOverrides,
    dropped: Math.max(0, entries.length - MAX_OVERRIDES),
  };
}

/** The lease while it lasts; an expired one reads as none. */
export const readLease = Effect.fn("NightshiftRecords.readLease")(function* (
  store: Store,
  root: string,
) {
  const lease = yield* store.readJson(root, LEASE_FILE, NightshiftStudioLease);
  const now = yield* DateTime.now;
  return lease.value && Date.parse(lease.value.expiresAt) > DateTime.toEpochMillis(now)
    ? lease.value
    : null;
});

const leaseOwner = (lease: NightshiftStudioLease) =>
  `"${lease.threadTitle}" (thread ${lease.threadId}) until ${lease.expiresAt}`;

/** `force` is the person in the app: they may release any holder's lease. */
export const changeLease = Effect.fn("NightshiftRecords.changeLease")(function* (
  store: Store,
  root: string,
  input: {
    readonly action: "acquire" | "release";
    readonly threadId: ThreadId;
    readonly threadTitle: string;
    readonly force: boolean;
  },
) {
  const current = yield* readLease(store, root);
  const heldByOther = current !== null && current.threadId !== input.threadId;
  if (heldByOther && !(input.action === "release" && input.force)) {
    return yield* fail(
      "lease-held",
      `Studio writes are held by ${leaseOwner(current)}. Wait for it to be released, or ask the user to release it in the Nightshift panel.`,
    );
  }
  if (input.action === "release") return yield* store.remove(root, LEASE_FILE);
  const now = yield* DateTime.now;
  return yield* store.writeJson(root, LEASE_FILE, {
    threadId: input.threadId,
    threadTitle: input.threadTitle.slice(0, 256),
    // Renewing keeps when this thread first took it.
    acquiredAt: current?.acquiredAt ?? DateTime.formatIso(now),
    expiresAt: DateTime.formatIso(DateTime.addDuration(now, LEASE_DURATION)),
  } satisfies NightshiftStudioLease);
});

/**
 * Makes `scene` the active one. A previous file with its id moves to history, never overwritten.
 * Rules are written only where none exist yet, so a capture or import never resets the user's.
 */
export const storeScene = Effect.fn("NightshiftRecords.storeScene")(function* (
  store: Store,
  root: string,
  project: NightshiftProjectConfig,
  scene: NightshiftScene,
  extra: {
    readonly now: string;
    readonly rules?: ReadonlyArray<NightshiftCheckRule> | null;
    readonly proposedChange?: NightshiftSceneChange | null;
  },
) {
  const previous = yield* store.readScene(root, scene.id);
  if (previous.problem) {
    return yield* fail(
      "storage",
      `The previous scene ${previous.problem.path} could not be read, so it was not replaced.`,
    );
  }
  const rules = yield* store.readJson(root, "rules.json", Schema.Array(NightshiftCheckRule));
  if (previous.value) {
    // The capture time keeps two scenes of the same geometry apart.
    const capturedAt = previous.value.capturedAt.replace(/[^0-9A-Za-z]/g, "");
    yield* store.writeJson(
      root,
      `scenes/history/${scene.id}-${capturedAt}-${sceneRevision(previous.value)}.json`,
      previous.value,
    );
  }
  if (!rules.value && !rules.problem) {
    yield* store.writeJson(
      root,
      "rules.json",
      // A real place starts without a target: the sample's 25 s is not its design goal.
      extra.rules ??
        (scene.sample ? defaultRules(ZOO_SAMPLE_FIXTURE.minimumSeconds) : defaultRules()),
    );
  }
  const change = extra.proposedChange;
  // A change already on disk keeps its status: importing again must not un-apply it.
  if (
    change &&
    (yield* store.readJson(root, `changes/${change.id}.json`, Schema.Unknown)).value === undefined
  ) {
    yield* store.writeJson(root, `changes/${extra.proposedChange.id}.json`, {
      change,
      status: "proposed",
    } satisfies NightshiftChangeRecord);
  }
  yield* store.writeJson(root, `scenes/${scene.id}.json`, scene);
  yield* store.writeJson(root, "project.json", {
    ...project,
    activeSceneId: scene.id,
    updatedAt: extra.now,
  } satisfies NightshiftProjectConfig);
  return scene.id;
});

export const samePlace = (
  binding: NightshiftStudioBinding,
  place: NightshiftScenePlace | undefined,
) =>
  place !== undefined &&
  (binding.placeId !== undefined
    ? place.placeId === binding.placeId
    : place.placeName === binding.name &&
      place.file === binding.file &&
      // An unsaved place has neither a place id nor a file: only its session tells it apart.
      (binding.file !== undefined || place.studioId === binding.studioId));

/** The active scene and its revision; agents may only add to the geometry they measured. */
export const activeScene = Effect.fn("NightshiftRecords.activeScene")(function* (
  store: Store,
  root: string,
  project: NightshiftProjectConfig,
) {
  if (project.activeSceneId === undefined || !FILE_ID.test(project.activeSceneId)) {
    return yield* fail("no-scene", "No scene is loaded. Submit a scene first.");
  }
  const scene = yield* store.readScene(root, project.activeSceneId);
  if (!scene.value) return yield* fail("no-scene", "The active scene could not be read.");
  return { scene: scene.value, revision: sceneRevision(scene.value) };
});

export const staleRevision = (current: string, given: string) =>
  fail(
    "stale-scene",
    `The scene is at revision ${current.slice(0, 8)} now, not ${given.slice(0, 8)}. Read nightshift_status and measure again at the current revision.`,
  );

export const storeProposal = Effect.fn("NightshiftRecords.storeProposal")(function* (
  store: Store,
  root: string,
  project: NightshiftProjectConfig,
  proposal: NightshiftSceneChange,
) {
  const { scene, revision } = yield* activeScene(store, root, project);
  if (proposal.sceneId !== scene.id) {
    return yield* fail(
      "stale-scene",
      `The active scene is "${scene.id}", not "${proposal.sceneId}". Read nightshift_status and plan against it.`,
    );
  }
  if (proposal.baseRevision !== revision) {
    return yield* staleRevision(revision, proposal.baseRevision);
  }
  if (!FILE_ID.test(proposal.id)) {
    return yield* fail(
      "invalid-import",
      "Change ids may use only letters, digits, '.', '_' and '-' (at most 128).",
    );
  }
  const existing = yield* store.readJson(root, `changes/${proposal.id}.json`, Schema.Unknown);
  if (existing.value !== undefined || existing.problem) {
    return yield* fail("invalid-import", `A change "${proposal.id}" already exists. Use a new id.`);
  }
  const change = { ...proposal, proposedBy: "agent" as const };
  const applied = applySceneChange(scene, change);
  if (Result.isFailure(applied)) {
    return yield* fail(
      "invalid-import",
      `${applied.failure.reason} Fix the ops and send it again.`,
    );
  }
  yield* store.writeJson(root, `changes/${change.id}.json`, {
    change,
    status: "proposed",
  } satisfies NightshiftChangeRecord);
  return change;
});

/** Everything but media, in one file under `.nightshift/exports/<time>/`. */
export const exportProject = Effect.fn("NightshiftRecords.exportProject")(function* (
  store: Store,
  root: string,
  project: NightshiftProjectConfig,
  now: string,
) {
  const scene =
    project.activeSceneId !== undefined && FILE_ID.test(project.activeSceneId)
      ? (yield* store.readScene(root, project.activeSceneId)).value
      : undefined;
  const relative = `exports/${now.replace(/[^0-9A-Za-z]/g, "")}/nightshift-export.json`;
  yield* store.writeJson(root, relative, {
    schemaVersion: NIGHTSHIFT_SCHEMA_VERSION,
    exportedAt: now,
    config: project,
    rules: (yield* readRules(store, root)).value ?? [],
    scene: scene ?? null,
    runs: values(yield* readAllRuns(store, root)),
    changes: values(
      yield* store.readAll(root, "changes", NightshiftChangeRecord, (record) => record.change.id),
    ),
  });
  return `.nightshift/${relative}`;
});

/**
 * The scenes on record, newest capture first, for the scene picker.
 * shortcut: each scene file is read whole per snapshot; keep a summary index once a project holds
 * many large scenes.
 */
export const readSceneSummaries = Effect.fn("NightshiftRecords.readSceneSummaries")(function* (
  store: Store,
  root: string,
) {
  const reads = yield* store.readAll(root, "scenes", NightshiftScene, (scene) => scene.id);
  const scenes = values(reads)
    .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt) || a.id.localeCompare(b.id))
    .slice(0, MAX_SCENES)
    .map((scene): NightshiftSceneSummary => ({
      id: scene.id,
      venue: scene.venue,
      source: scene.source,
      sample: scene.sample,
    }));
  return { scenes, reads };
});

const IMPORTED_NOTE = "Imported from an export";

/**
 * Restores an export: its focus, rules, scene (made active) and changes, and its runs as immutable
 * files with their own ids. Everything is checked before anything is written; a run or change
 * already on record is kept as it is. A scene id already used by different geometry is refused.
 */
export const importProjectExport = Effect.fn("NightshiftRecords.importProjectExport")(function* (
  store: Store,
  root: string,
  project: NightshiftProjectConfig,
  exported: NightshiftProjectExport,
  now: string,
) {
  const { scene } = exported;
  const badId = [
    ...(scene ? [scene.id] : []),
    ...exported.runs.map((run) => run.id),
    ...exported.changes.map((record) => record.change.id),
  ].find((id) => !FILE_ID.test(id));
  if (badId !== undefined) {
    return yield* fail("invalid-import", `'${badId.slice(0, 64)}' is not a valid id.`);
  }
  const existing = scene ? yield* store.readScene(root, scene.id) : {};
  if (existing.problem) {
    return yield* fail("storage", `${existing.problem.path} could not be read. Fix it first.`);
  }
  if (scene && existing.value && sceneRevision(existing.value) !== sceneRevision(scene)) {
    return yield* fail(
      "invalid-import",
      `A different scene "${scene.id}" is already on record. Nothing was imported.`,
    );
  }
  const known = new Set((yield* readRunIndex(store, root)).entries.map((entry) => entry.id));
  const changes = yield* Effect.filter(exported.changes, (record) =>
    store
      .readJson(root, `changes/${record.change.id}.json`, Schema.Unknown)
      .pipe(Effect.map((read) => read.value === undefined && !read.problem)),
  );

  if (scene && !existing.value) yield* store.writeJson(root, `scenes/${scene.id}.json`, scene);
  yield* store.writeJson(root, "rules.json", exported.rules);
  yield* Effect.forEach(
    changes,
    (record) => store.writeJson(root, `changes/${record.change.id}.json`, record),
    { discard: true },
  );
  // "index" names the run index file, so no run may use it.
  yield* writeRuns(
    store,
    root,
    exported.runs
      .filter((run) => !known.has(run.id) && run.id !== "index")
      .map((run) => ({
        ...run,
        evidence: [
          ...(run.evidence ?? []).slice(0, 99),
          { kind: "note" as const, ref: IMPORTED_NOTE },
        ],
      })),
  );
  yield* store.writeJson(root, "project.json", {
    ...project,
    focus: exported.config.focus,
    ...(scene ? { activeSceneId: scene.id } : {}),
    updatedAt: now,
  } satisfies NightshiftProjectConfig);
});
