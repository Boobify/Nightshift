import {
  canonicalJsonDigest,
  NightshiftBaseline,
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftDesignReference,
  NightshiftInvalidation,
  type NightshiftCommand,
  type NightshiftObservation,
  type NightshiftProjectConfig,
  type NightshiftScene,
  type NightshiftStaleCause,
  type NightshiftUserObservation,
} from "@t3tools/contracts";
import {
  canonicalRuleId,
  CHECK_KINDS,
  goalText,
  meetsTarget,
  paramsProblem,
  ruleTarget,
  ruleUnits,
  targetText,
  values,
} from "@t3tools/shared/nightshift/checks";
import {
  designSections,
  designSha256,
  resolveDesignRef,
} from "@t3tools/shared/nightshift/designReference";
import { defaultRules, ZOO_SAMPLE_FIXTURE } from "@t3tools/shared/nightshift/fixture";
import {
  afterHoursSuite,
  findAfterHoursBrief,
  knownRules,
  mergeRules,
  sampleRouteRules,
} from "@t3tools/shared/nightshift/suite";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type * as NightshiftStore from "./NightshiftStore.ts";
import { fail, FILE_ID, orStorage } from "./NightshiftStore.ts";
import { activeScene, readRules, staleRevision } from "./nightshiftRecords.ts";
import { writeRuns } from "./nightshiftRuns.ts";

type Store = Effect.Success<typeof NightshiftStore.make>;

const BRIEF_FILE = "After-Hours-Full-Revamp.md";
const DESIGN_INDEX = "design/index.json";
const MAX_DESIGN_BYTES = 512 * 1024;
const MAX_BASELINES = 5;
const MAX_AGENT_INVALIDATIONS = 50;
const MAX_RULES = 200;
// Entry variant, then intro variant, such as `garage+without-intro`.
const FIRST_SESSION_VARIANT = /^(immediate-play|play-screen|garage)\+(with-intro|without-intro)$/;

const readDesignReferences = (store: Store, root: string) =>
  store.readJson(root, DESIGN_INDEX, Schema.Array(NightshiftDesignReference));

export const readInvalidations = Effect.fn("NightshiftChecks.readInvalidations")(function* (
  store: Store,
  root: string,
) {
  const reads = yield* store.readAll(root, "invalidations", NightshiftInvalidation, (i) => i.id);
  return {
    reads,
    invalidations: values(reads).sort(
      (a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id),
    ),
  };
});

const readBaselines = Effect.fn("NightshiftChecks.readBaselines")(function* (
  store: Store,
  root: string,
) {
  const reads = yield* store.readAll(root, "baselines", NightshiftBaseline, (b) => b.id);
  return {
    reads,
    baselines: values(reads)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .slice(0, MAX_BASELINES),
  };
});

/** Whether the workspace root holds the After Hours brief as a plain file. */
const briefAvailable = Effect.fn("NightshiftChecks.briefAvailable")(function* (
  store: Store,
  root: string,
) {
  const { fs, path } = store;
  const info = yield* fs.stat(path.join(root, BRIEF_FILE)).pipe(Effect.option);
  return info._tag === "Some" && info.value.type === "File";
});

export const recordInvalidation = Effect.fn("NightshiftChecks.recordInvalidation")(function* (
  store: Store,
  root: string,
  entry: {
    readonly id: string;
    readonly dependency: NightshiftStaleCause;
    readonly reason: string;
    readonly at: string;
    readonly by: NightshiftInvalidation["by"];
    readonly revision?: string;
  },
) {
  yield* store.writeJson(root, `invalidations/${entry.id}.json`, {
    ...entry,
    reason: entry.reason.slice(0, 4000),
  } satisfies NightshiftInvalidation);
  if (entry.by !== "agent") return;
  // An agent keeps at most 50. Only one a newer entry of its dependency covers is removed, so
  // removing it makes no result current again.
  const { invalidations } = yield* readInvalidations(store, root);
  const agents = invalidations.filter((i) => i.by === "agent");
  const removable = agents
    .slice(MAX_AGENT_INVALIDATIONS)
    .filter((old) =>
      invalidations.some(
        (newer) => newer.dependency === old.dependency && Date.parse(newer.at) > Date.parse(old.at),
      ),
    );
  yield* Effect.forEach(removable, (old) => store.remove(root, `invalidations/${old.id}.json`), {
    discard: true,
  });
});

type Observation = NightshiftObservation | NightshiftUserObservation;

/**
 * Why an observation cannot be stored, or null. Both paths: the rule must take results, the
 * subject must exist, a lower bound never proves a pass, and a judged value must agree with the
 * rule's target. Agents may not claim a person's recording; a person's manual pass needs evidence
 * or an explicit acknowledgement that there is none.
 */
function observationProblem(
  observation: Observation,
  rule: NightshiftCheckRule | undefined,
  scene: NightshiftScene,
  rules: ReadonlyArray<NightshiftCheckRule>,
  by: "agent" | "user",
) {
  const ruleId = canonicalRuleId(observation.ruleId);
  if (!rule) {
    return `There is no rule "${ruleId}". Use one of: ${rules.map((r) => r.id).join(", ") || "none"}.`;
  }
  if (!rule.enabled) return `The rule "${ruleId}" is turned off; it takes no results.`;
  if (
    by === "agent" &&
    (observation.method === "manual" || observation.estimateKind === "human-recording")
  ) {
    return `Agents submit method "measured" or "simulated"; "manual" and "human-recording" are for a person's own recording.`;
  }
  if (
    observation.subjectId !== undefined &&
    !scene.objects.some((object) => object.id === observation.subjectId)
  ) {
    return `subjectId "${observation.subjectId}" is not an object in the current scene.`;
  }
  if (
    rule.kind === "first-session-milestone" &&
    !FIRST_SESSION_VARIANT.test(observation.variant ?? "")
  ) {
    return "A first-session result needs its variant: <entry>+<intro>, with entry immediate-play, play-screen or garage, and intro with-intro or without-intro.";
  }
  if (observation.state === "pass" && observation.estimateKind === "straight-line-lower-bound") {
    return "A straight-line lower bound cannot prove a pass: it only shows the fastest the route could be.";
  }
  const target = ruleTarget(rule);
  const units = ruleUnits(rule);
  const judged = observation.state === "pass" || observation.state === "fail";
  if (target && judged && (observation.value === undefined || observation.units !== units)) {
    return `A ${observation.state} for "${ruleId}" needs the measured value in ${units === "s" ? "seconds" : units}: send value and units "${units}".`;
  }
  if (
    target &&
    judged &&
    meetsTarget(observation.value!, target) !== (observation.state === "pass")
  ) {
    return `state "${observation.state}" contradicts value ${observation.value} against the target ${targetText(target, units ?? "")}. Send the state the value supports.`;
  }
  if (
    observation.summary.trim() === "" &&
    (by === "user" || (!target && observation.state === "pass"))
  ) {
    return by === "user"
      ? "Say what was observed in the summary."
      : `A pass for "${ruleId}" needs a summary of what was observed.`;
  }
  if (by === "user") {
    const user = observation as NightshiftUserObservation;
    const evidence = user.evidence ?? [];
    if (user.estimateKind === "human-recording" && evidence.length === 0) {
      return "A human recording needs at least one evidence item: the recording, a note or a run.";
    }
    // A computed rule with no target has nothing to hold a pass against, as a manual one has not.
    if (
      user.state === "pass" &&
      (!CHECK_KINDS[rule.kind].compute || !target) &&
      evidence.length === 0 &&
      user.noEvidenceAcknowledged !== true
    ) {
      return CHECK_KINDS[rule.kind].compute
        ? `A pass for "${ruleId}" has no target to hold it against, so it needs evidence, or the "No evidence attached" acknowledgement.`
        : 'A pass for a manual check needs evidence, or the "No evidence attached" acknowledgement.';
    }
  }
  return null;
}

/** An agent's result for the revision it measured, stored as the agent's. */
export const storeObservation = Effect.fn("NightshiftChecks.storeObservation")(function* (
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
  const problem = observationProblem(observation, rule, scene, rules, "agent");
  if (problem) return yield* fail("invalid-import", problem);
  const target = ruleTarget(rule!);
  const run: NightshiftCheckRun = {
    id: ids.runId,
    ruleId,
    sceneId: scene.id,
    sceneRevision: revision,
    ...(observation.subjectId === undefined ? {} : { subjectId: observation.subjectId }),
    ...(observation.variant === undefined ? {} : { variant: observation.variant }),
    state: observation.state,
    method: observation.method,
    ...(observation.estimateKind === undefined ? {} : { estimateKind: observation.estimateKind }),
    ...(observation.value === undefined ? {} : { value: observation.value }),
    ...(observation.units === undefined ? {} : { units: observation.units }),
    ...(target === undefined ? {} : { target }),
    environment: observation.environment,
    ...(observation.environmentDetail === undefined
      ? {}
      : { environmentDetail: observation.environmentDetail }),
    source: "studio-agent",
    sample: scene.sample,
    startedAt: ids.now,
    finishedAt: ids.now,
    summary: observation.summary,
    missing: observation.missing ?? [],
    recordedBy: "agent",
  };
  yield* writeRuns(store, root, [run]);
  return run;
});

/** A person's own result for a check, stored as theirs and never rewritten. */
export const recordObservation = Effect.fn("NightshiftChecks.recordObservation")(function* (
  store: Store,
  root: string,
  current: { readonly scene: NightshiftScene; readonly revision: string },
  observation: NightshiftUserObservation,
  ids: {
    readonly runId: string;
    readonly now: string;
    // Where a measurement came from, such as a playtest's console capture; a form is an import.
    readonly source?: NightshiftCheckRun["source"];
  },
) {
  const rules = (yield* readRules(store, root)).value ?? [];
  const ruleId = canonicalRuleId(observation.ruleId);
  const rule = rules.find((candidate) => candidate.id === ruleId);
  const problem = observationProblem(observation, rule, current.scene, rules, "user");
  if (problem) return yield* fail("invalid-input", problem);
  const target = ruleTarget(rule!);
  const evidence = observation.evidence ?? [];
  const run: NightshiftCheckRun = {
    id: ids.runId,
    ruleId,
    sceneId: current.scene.id,
    sceneRevision: current.revision,
    ...(observation.subjectId === undefined ? {} : { subjectId: observation.subjectId }),
    ...(observation.variant === undefined ? {} : { variant: observation.variant }),
    state: observation.state,
    method: observation.method,
    ...(observation.estimateKind === undefined ? {} : { estimateKind: observation.estimateKind }),
    ...(observation.value === undefined ? {} : { value: observation.value }),
    ...(observation.units === undefined ? {} : { units: observation.units }),
    ...(target === undefined || observation.value === undefined ? {} : { target }),
    environment: observation.environment,
    ...(observation.environmentDetail === undefined
      ? {}
      : { environmentDetail: observation.environmentDetail }),
    ...(observation.distribution === undefined ? {} : { distribution: observation.distribution }),
    ...(observation.denominator === undefined ? {} : { denominator: observation.denominator }),
    ...(evidence.length === 0 ? {} : { evidence }),
    ...(observation.state === "pass" && evidence.length === 0 && observation.noEvidenceAcknowledged
      ? { noEvidenceAcknowledged: true as const }
      : {}),
    source: ids.source ?? "manual-import",
    sample: current.scene.sample,
    startedAt: ids.now,
    finishedAt: ids.now,
    summary: observation.summary,
    missing: [],
    recordedBy: "user",
  };
  yield* writeRuns(store, root, [run]);
  return run;
});

/**
 * Stores a Markdown design document by its hash. The text is data: only its headings are read, to
 * link rules to sections. The same content again is a no-op; changed content is a new version.
 */
export const importDesignReference = Effect.fn("NightshiftChecks.importDesignReference")(function* (
  store: Store,
  root: string,
  command: Extract<NightshiftCommand, { type: "importDesignReference" }>,
  now: string,
) {
  const { fs, path } = store;
  let markdown = command.markdown;
  if (command.fromWorkspace) {
    const file = path.join(root, BRIEF_FILE);
    const read = Effect.gen(function* () {
      // Only the file itself, never one a link leads to elsewhere.
      if ((yield* fs.realPath(file)) !== path.join(yield* fs.realPath(root), BRIEF_FILE)) {
        return yield* fail("invalid-input", `${BRIEF_FILE} leads outside the workspace.`);
      }
      const info = yield* fs.stat(file);
      if (Number(info.size) > MAX_DESIGN_BYTES) {
        return yield* fail("invalid-input", `${BRIEF_FILE} is larger than 512 KiB.`);
      }
      return yield* fs.readFileString(file);
    });
    markdown = yield* read.pipe(orStorage(`Could not read ${BRIEF_FILE} from the workspace.`));
  }
  if (markdown === undefined) {
    return yield* fail(
      "invalid-input",
      "Send the document's Markdown, or import from the workspace.",
    );
  }
  if (new TextEncoder().encode(markdown).length > MAX_DESIGN_BYTES) {
    return yield* fail("invalid-input", "Design references are limited to 512 KiB.");
  }
  const index = yield* readDesignReferences(store, root);
  if (index.problem) {
    return yield* fail("storage", `${index.problem.path} could not be read. Fix it first.`);
  }
  const sha256 = designSha256(markdown);
  const existing = index.value ?? [];
  if (existing.some((reference) => reference.sha256 === sha256)) return;
  yield* store.writeText(root, `design/${sha256}.md`, markdown);
  yield* store.writeJson(root, DESIGN_INDEX, [
    ...existing,
    {
      id: sha256.slice(0, 12),
      name: command.name,
      sha256,
      importedAt: now,
      sections: designSections(markdown),
    } satisfies NightshiftDesignReference,
  ]);
});

export const setBaseline = Effect.fn("NightshiftChecks.setBaseline")(function* (
  store: Store,
  root: string,
  project: NightshiftProjectConfig,
  command: Extract<NightshiftCommand, { type: "setBaseline" }>,
  ids: { readonly id: string; readonly now: string },
) {
  const { scene, revision } = yield* activeScene(store, root, project);
  const runs = new Map<string, NightshiftCheckRun>();
  for (const runId of new Set(command.runIds)) {
    if (!FILE_ID.test(runId))
      return yield* fail("invalid-id", `'${runId.slice(0, 64)}' is not a valid id.`);
    const read = yield* store.readJson(root, `runs/${runId}.json`, NightshiftCheckRun, (r) => r.id);
    if (!read.value) return yield* fail("invalid-input", `Run "${runId}" could not be read.`);
    if (read.value.sceneId !== scene.id) {
      return yield* fail(
        "invalid-input",
        `Run "${runId}" belongs to scene "${read.value.sceneId}", not the active scene "${scene.id}". A baseline holds one scene's results.`,
      );
    }
    runs.set(runId, { ...read.value, ruleId: canonicalRuleId(read.value.ruleId) });
  }
  yield* store.writeJson(root, `baselines/${ids.id}.json`, {
    id: ids.id,
    name: command.name,
    createdAt: ids.now,
    sceneId: scene.id,
    sceneRevision: revision,
    runs: [...runs.values()],
  } satisfies NightshiftBaseline);
});

const writeRules = (store: Store, root: string, rules: ReadonlyArray<NightshiftCheckRule>) =>
  store.writeJson(root, "rules.json", rules);

const currentRules = Effect.fn("NightshiftChecks.currentRules")(function* (
  store: Store,
  root: string,
) {
  const read = yield* readRules(store, root);
  if (read.problem)
    return yield* fail("storage", ".nightshift/rules.json could not be read. Fix it first.");
  return read.value;
});

/** Rule edits, additions and removals, and the suites. Results are never touched. */
export const changeRules = Effect.fn("NightshiftChecks.changeRules")(function* (
  store: Store,
  root: string,
  command: Extract<
    NightshiftCommand,
    { type: "updateRule" | "addRule" | "removeRule" | "installSuite" }
  >,
) {
  const rules = (yield* currentRules(store, root)) ?? [];
  const references = (yield* readDesignReferences(store, root)).value ?? [];
  switch (command.type) {
    case "updateRule": {
      const rule = rules.find((candidate) => candidate.id === command.id);
      if (!rule) return yield* fail("invalid-input", `There is no rule "${command.id}".`);
      if (command.designGoalRef) {
        const resolved = resolveDesignRef(command.designGoalRef, references);
        if (!resolved || resolved.missing || !resolved.section) {
          return yield* fail(
            "invalid-input",
            "That reference does not name a section of an imported design reference.",
          );
        }
      }
      const params = command.params ?? rule.params;
      const problem = paramsProblem(rule.kind, params);
      if (problem) return yield* fail("invalid-input", problem);
      const paramsChanged = canonicalJsonDigest(params) !== canonicalJsonDigest(rule.params);
      // The goal is rewritten from the target, so the two cannot disagree.
      const text = paramsChanged ? goalText({ kind: rule.kind, params }) : undefined;
      const { ref: _ref, ...goal } = rule.designGoal;
      const ref =
        command.designGoalRef === undefined
          ? rule.designGoal.ref
          : command.designGoalRef || undefined;
      const updated: NightshiftCheckRule = {
        ...rule,
        ...(command.enabled === undefined ? {} : { enabled: command.enabled }),
        params,
        designGoal: {
          ...goal,
          ...(text === undefined ? {} : { text }),
          ...(paramsChanged ? { source: "user" as const } : {}),
          ...(ref === undefined ? {} : { ref }),
        },
      };
      return yield* writeRules(
        store,
        root,
        rules.map((candidate) => (candidate.id === rule.id ? updated : candidate)),
      );
    }
    case "addRule": {
      if (!FILE_ID.test(command.id)) {
        return yield* fail(
          "invalid-id",
          "Rule ids may use only letters, digits, '.', '_' and '-'.",
        );
      }
      if (rules.some((rule) => rule.id === command.id)) {
        return yield* fail("invalid-input", `A rule "${command.id}" already exists.`);
      }
      if (rules.length >= MAX_RULES) {
        return yield* fail("invalid-input", `A project holds at most ${MAX_RULES} rules.`);
      }
      const params = command.params ?? CHECK_KINDS[command.kind].defaultParams;
      const problem = paramsProblem(command.kind, params);
      if (problem) return yield* fail("invalid-input", problem);
      return yield* writeRules(store, root, [
        ...rules,
        {
          id: command.id,
          kind: command.kind,
          title: command.title,
          designGoal: {
            text: goalText({ kind: command.kind, params }) ?? command.title,
            source: "user",
          },
          params,
          enabled: true,
        },
      ]);
    }
    case "removeRule":
      if (!rules.some((rule) => rule.id === command.id)) {
        return yield* fail("invalid-input", `There is no rule "${command.id}".`);
      }
      return yield* writeRules(
        store,
        root,
        rules.filter((rule) => rule.id !== command.id),
      );
    case "installSuite": {
      const brief = findAfterHoursBrief(references);
      const suite = afterHoursSuite(brief ? { kind: "brief", reference: brief } : null);
      const merged = mergeRules(rules, suite, {
        known: knownRules(brief),
        complete: true,
      });
      if (canonicalJsonDigest(merged) === canonicalJsonDigest(rules)) return;
      return yield* writeRules(store, root, merged);
    }
  }
});

/**
 * The rules a sample brings, merged in: a rule the user changed stays as it is. The zoo sample
 * brings the three defaults with its 25 s goal; the five-jewel sample adds the route rules.
 */
export const installSampleRules = Effect.fn("NightshiftChecks.installSampleRules")(function* (
  store: Store,
  root: string,
  sample: "zoo" | "five-jewel",
) {
  const existing = yield* currentRules(store, root);
  const references = (yield* readDesignReferences(store, root)).value ?? [];
  const sampleRules = defaultRules(ZOO_SAMPLE_FIXTURE.minimumSeconds);
  const incoming = sample === "zoo" ? sampleRules : sampleRouteRules();
  const merged = mergeRules(existing ?? (sample === "zoo" ? [] : sampleRules), incoming, {
    known: knownRules(findAfterHoursBrief(references)),
    complete: false,
  });
  if (existing && canonicalJsonDigest(merged) === canonicalJsonDigest(existing)) return;
  yield* writeRules(store, root, merged);
});

export const readProjectExtras = Effect.fn("NightshiftChecks.readProjectExtras")(function* (
  store: Store,
  root: string,
) {
  const [references, invalidations, baselines, available] = yield* Effect.all(
    [
      readDesignReferences(store, root),
      readInvalidations(store, root),
      readBaselines(store, root),
      briefAvailable(store, root),
    ],
    { concurrency: "unbounded" },
  );
  return {
    designReferences: references.value ?? [],
    invalidations: invalidations.invalidations,
    baselines: baselines.baselines,
    briefAvailable: available,
    reads: [references, ...invalidations.reads, ...baselines.reads],
  };
});
