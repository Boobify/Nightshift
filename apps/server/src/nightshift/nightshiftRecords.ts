import {
  NIGHTSHIFT_SCHEMA_VERSION,
  NightshiftChangeRecord,
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftStudioLease,
  type NightshiftCheckTarget,
  type NightshiftObservation,
  type NightshiftProjectConfig,
  type NightshiftScene,
  type NightshiftSceneChange,
  type NightshiftStudioBinding,
  type NightshiftScenePlace,
  type ThreadId,
} from "@t3tools/contracts";
import { applySceneChange } from "@t3tools/shared/nightshift/change";
import { canonicalRuleId } from "@t3tools/shared/nightshift/checks";
import { defaultRules, ZOO_SAMPLE_FIXTURE } from "@t3tools/shared/nightshift/fixture";
import { sceneRevision } from "@t3tools/shared/nightshift/revision";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type * as NightshiftStore from "./NightshiftStore.ts";
import { fail, FILE_ID, type Read } from "./NightshiftStore.ts";

type Store = Effect.Success<typeof NightshiftStore.make>;

const LEASE_FILE = "lease.json";
const LEASE_DURATION = Duration.minutes(30);

export const readRules = (store: Store, root: string) =>
  store
    .readJson(root, "rules.json", Schema.Array(NightshiftCheckRule))
    .pipe(
      Effect.map((read): Read<ReadonlyArray<NightshiftCheckRule>> =>
        read.value
          ? { value: read.value.map((rule) => ({ ...rule, id: canonicalRuleId(rule.id) })) }
          : read,
      ),
    );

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
      extra.rules ?? defaultRules(ZOO_SAMPLE_FIXTURE.minimumSeconds),
    );
  }
  if (extra.proposedChange) {
    yield* store.writeJson(root, `changes/${extra.proposedChange.id}.json`, {
      change: extra.proposedChange,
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
    : place.studioId === binding.studioId || place.placeName === binding.name);

const contradicts = (
  observation: NightshiftObservation,
  target: NightshiftCheckTarget | undefined,
) => {
  if (!target || observation.value === undefined) return false;
  if (observation.state !== "pass" && observation.state !== "fail") return false;
  const meets =
    target.op === ">=" ? observation.value >= target.value : observation.value <= target.value;
  return meets !== (observation.state === "pass");
};

/** The active scene and its revision; agents may only add to the geometry they measured. */
const activeScene = Effect.fn("NightshiftRecords.activeScene")(function* (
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

const staleRevision = (current: string, given: string) =>
  fail(
    "stale-scene",
    `The scene is at revision ${current.slice(0, 8)} now, not ${given.slice(0, 8)}. Read nightshift_status and measure again at the current revision.`,
  );

export const storeObservation = Effect.fn("NightshiftRecords.storeObservation")(function* (
  store: Store,
  root: string,
  project: NightshiftProjectConfig,
  observation: NightshiftObservation,
  ids: { readonly runId: string; readonly now: string },
) {
  const { scene, revision } = yield* activeScene(store, root, project);
  if (observation.sceneRevision !== revision) {
    return yield* staleRevision(revision, observation.sceneRevision);
  }
  const rules = (yield* readRules(store, root)).value ?? [];
  const ruleId = canonicalRuleId(observation.ruleId);
  const rule = rules.find((candidate) => candidate.id === ruleId);
  if (!rule) {
    return yield* fail(
      "invalid-import",
      `There is no rule "${ruleId}". Use one of: ${rules.map((r) => r.id).join(", ") || "none"}.`,
    );
  }
  if (
    observation.subjectId !== undefined &&
    !scene.objects.some((object) => object.id === observation.subjectId)
  ) {
    return yield* fail(
      "invalid-import",
      `subjectId "${observation.subjectId}" is not an object in the current scene.`,
    );
  }
  const target =
    rule.kind === "earliest-pickup" && rule.params.minimumSeconds !== undefined
      ? ({ op: ">=", value: rule.params.minimumSeconds } as const)
      : undefined;
  if (contradicts(observation, target)) {
    return yield* fail(
      "invalid-import",
      `state "${observation.state}" contradicts value ${observation.value} against the target ${target!.op} ${target!.value}. Send the state the value supports.`,
    );
  }
  const run: NightshiftCheckRun = {
    id: ids.runId,
    ruleId,
    sceneId: scene.id,
    sceneRevision: revision,
    ...(observation.subjectId === undefined ? {} : { subjectId: observation.subjectId }),
    state: observation.state,
    method: observation.method,
    ...(observation.estimateKind === undefined ? {} : { estimateKind: observation.estimateKind }),
    ...(observation.value === undefined ? {} : { value: observation.value }),
    ...(observation.units === undefined ? {} : { units: observation.units }),
    ...(target === undefined ? {} : { target }),
    environment: observation.environment,
    source: "studio-agent",
    sample: scene.sample,
    startedAt: ids.now,
    finishedAt: ids.now,
    summary: observation.summary,
    missing: observation.missing ?? [],
  };
  yield* store.writeJson(root, `runs/${run.id}.json`, run);
  return run;
});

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
  const values = <A>(reads: ReadonlyArray<Read<A>>) =>
    reads.flatMap((read) => (read.value ? [read.value] : []));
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
    runs: values(yield* store.readAll(root, "runs", NightshiftCheckRun, (run) => run.id)),
    changes: values(
      yield* store.readAll(root, "changes", NightshiftChangeRecord, (record) => record.change.id),
    ),
  });
  return `.nightshift/${relative}`;
});
