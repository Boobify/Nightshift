import {
  type NightshiftError,
  type NightshiftProjectState,
  type NightshiftSubmission,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import { effectiveState, isAgentReported } from "@t3tools/shared/nightshift/checks";
import { inlineData } from "@t3tools/shared/nightshift/fixRequest";
import { memoryExcerpt } from "@t3tools/shared/nightshift/memory";
import { modelViewPaths } from "@t3tools/shared/nightshift/models";
import { signalsLines } from "@t3tools/shared/nightshift/playtestSignals";
import { viewFilePaths } from "@t3tools/shared/nightshift/sceneViews";
import * as Effect from "effect/Effect";

import * as NightshiftService from "../../../nightshift/NightshiftService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import { NightshiftToolkit } from "./tools.ts";

const STATUS_MAX_CHARS = 6000;
const MAX_OBJECTS = 200;

type EnabledState = Extract<NightshiftProjectState, { enabled: true }>;

const text = (value: string) => inlineData(value, 160);

/** The newest run per rule, subject, variant and environment on the active scene. */
const latestChecks = (state: EnabledState) =>
  state.latestByCheck.map((run) => ({
    ruleId: run.ruleId,
    ...(run.subjectId === undefined ? {} : { subjectId: run.subjectId }),
    ...(run.variant === undefined ? {} : { variant: text(run.variant) }),
    state:
      state.sceneRevision === null ? run.state : effectiveState(run, state.sceneRevision, state),
    ...(run.value === undefined ? {} : { value: Number(run.value.toFixed(2)) }),
    ...(run.units === undefined ? {} : { units: text(run.units) }),
    ...(run.target === undefined
      ? {}
      : {
          target:
            run.target.op === "between"
              ? `${run.target.value}..${run.target.max}`
              : `${run.target.op} ${run.target.value}`,
        }),
    method: run.method,
    ...(run.estimateKind === undefined ? {} : { estimateKind: run.estimateKind }),
    ...(isAgentReported(run) ? { reportedBy: "agent" } : {}),
    ...(run.missing.length === 0 ? {} : { missing: run.missing.slice(0, 2).map(text) }),
  }));

/** Each enabled launch readiness rule as `<ruleId>: <state>`, so "launch-ready" is a concrete list. */
const launchItems = (state: EnabledState) =>
  state.rules
    .filter((rule) => rule.enabled && rule.kind === "launch-readiness")
    .map((rule) => {
      const run = state.latestByCheck.find((candidate) => candidate.ruleId === rule.id);
      const now = !run
        ? "unknown"
        : state.sceneRevision === null
          ? run.state
          : effectiveState(run, state.sceneRevision, state);
      return `${rule.id}: ${now}`;
    });

/**
 * A compact view of the state for an agent, under `STATUS_MAX_CHARS`: lists are cut from the end
 * until it fits, and `omitted` says how many items each list lost.
 */
function nightshiftStatus(state: EnabledState, sceneObjects: boolean) {
  // Its own 1500-character budget, so the lists below never crowd it out.
  const memory = memoryExcerpt(state.memory, 1500);
  const lists = {
    recommendations: state.recommendations.slice(0, 5).map((r) => ({
      key: text(r.key),
      tier: r.tier,
      title: text(r.title),
      action: r.action.kind,
    })),
    checks: latestChecks(state),
    launch: launchItems(state),
    gaps: (state.scene?.gaps ?? []).map(text),
    // So an agent can find the session whose log to submit.
    playtests: state.playtests.slice(0, 5).map((p) => ({
      id: p.id,
      name: text(p.name),
      status: p.status,
    })),
    problems: state.problems.map((p) => `${text(p.path)}: ${text(p.reason)}`),
    labels: (state.views?.manifest.labels ?? []).map((l) => ({
      n: l.number,
      id: l.objectId,
      name: text(l.name),
      role: l.role,
      at: l.position,
    })),
    models: (state.models?.models ?? []).map(({ model, versions }) => {
      const current = versions.find((version) => version.version === model.currentVersion);
      return {
        id: model.id,
        name: text(model.name),
        kind: model.kind,
        version: model.currentVersion,
        state: current?.state ?? "unknown",
        ...(current?.instancePath === undefined ? {} : { path: text(current.instancePath) }),
        views: current ? modelViewPaths(state.models!.folder, current) : [],
      };
    }),
    objects: sceneObjects
      ? (state.scene?.objects ?? []).slice(0, MAX_OBJECTS).map((o) => ({
          id: o.id,
          role: o.role,
          position: o.position,
          ...(o.instancePath === undefined ? {} : { path: text(o.instancePath) }),
        }))
      : [],
  };
  const omitted: Record<string, number> = {};
  // Counted before any list is cut, so what was left out can be said.
  const totals: Record<keyof typeof lists, number> = {
    recommendations: state.recommendations.length,
    checks: lists.checks.length,
    launch: lists.launch.length,
    gaps: lists.gaps.length,
    playtests: lists.playtests.length,
    problems: lists.problems.length,
    labels: lists.labels.length,
    models: state.models?.models.length ?? 0,
    objects: sceneObjects ? (state.scene?.objects.length ?? 0) : 0,
  };
  const build = () => {
    for (const key of Object.keys(lists) as Array<keyof typeof lists>) {
      const dropped = totals[key] - lists[key].length;
      if (dropped > 0) omitted[key] = dropped;
    }
    if (memory.omitted > 0) omitted.memory = memory.omitted;
    const binding = state.project.studioBinding;
    const views = state.views;
    const signalled = state.playtests.find((p) => p.signals !== undefined);
    return {
      project: text(state.project.name),
      focus: state.project.focus,
      scene: state.scene
        ? {
            id: state.scene.id,
            revision: state.sceneRevision,
            venue: text(state.scene.venue),
            source: state.scene.source,
            sample: state.scene.sample,
            objectCount: state.scene.objects.length,
            gaps: lists.gaps,
          }
        : null,
      studio: {
        status: state.studio.status,
        binding: binding
          ? {
              name: text(binding.name),
              studioId: binding.studioId,
              ...(binding.placeId === undefined ? {} : { placeId: binding.placeId }),
              status: state.studio.bindingStatus,
            }
          : null,
        // The owner allowed Nightshift's own path script; agents cannot run it.
        pathScript: state.project.allowPathScript === true,
      },
      lease: state.lease
        ? {
            threadId: state.lease.threadId,
            threadTitle: text(state.lease.threadTitle),
            expiresAt: state.lease.expiresAt,
          }
        : null,
      recommendations: lists.recommendations,
      checks: lists.checks,
      ...(lists.launch.length === 0 ? {} : { launch: lists.launch }),
      playtests: lists.playtests,
      // The newest session with [NS] markers: what its log showed when it ended.
      ...(signalled?.signals
        ? { signals: { playtestId: signalled.id, lines: signalsLines(signalled.signals) } }
        : {}),
      memory: memory.entries,
      problems: lists.problems,
      views: views
        ? {
            stale: views.manifest.sceneRevision !== state.sceneRevision,
            files: viewFilePaths(views),
            note: "label positions are computed from the cameras, not read from Studio",
            labels: lists.labels,
          }
        : null,
      // Built only in the sandbox place, never the game; agents get no write tool for it.
      sandbox: state.models?.sandbox ? text(state.models.sandbox.name) : null,
      models: lists.models,
      ...(sceneObjects ? { objects: lists.objects } : {}),
      ...(Object.keys(omitted).length === 0 ? {} : { omitted: { ...omitted } }),
    };
  };
  let summary = build();
  while (JSON.stringify(summary).length > STATUS_MAX_CHARS) {
    const longest = (Object.keys(lists) as Array<keyof typeof lists>)
      .filter((key) => lists[key].length > 0)
      .sort((a, b) => JSON.stringify(lists[b]).length - JSON.stringify(lists[a]).length)[0];
    if (longest === undefined) break;
    lists[longest].pop();
    summary = build();
  }
  return summary;
}

const refusal = (error: NightshiftError) =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message:
      error.reason === "not-enabled"
        ? "Nightshift is not enabled for this thread's project. Only the user can enable it, in the Nightshift panel."
        : error.detail,
  });

const callerThread = loadCaller().pipe(
  Effect.flatMap(({ caller }) =>
    caller === undefined
      ? Effect.fail(
          new OrchestratorMcpFailure({
            code: "thread_credential_required",
            message: "Call this from a thread.",
          }),
        )
      : Effect.succeed(caller),
  ),
);

type SubmitInput = {
  readonly kind: NightshiftSubmission["kind"];
  readonly scene?: Extract<NightshiftSubmission, { kind: "scene" }>["scene"];
  readonly observation?: Extract<NightshiftSubmission, { kind: "observation" }>["observation"];
  readonly change?: Extract<NightshiftSubmission, { kind: "proposal" }>["change"];
  readonly action?: "acquire" | "release";
  readonly dependency?: Extract<NightshiftSubmission, { kind: "invalidate" }>["dependency"];
  readonly reason?: string;
  readonly playtestId?: string;
  readonly log?: string;
  readonly memory?: Extract<NightshiftSubmission, { kind: "memory" }>["memory"];
};

const submission = (input: SubmitInput): NightshiftSubmission | string => {
  switch (input.kind) {
    case "scene":
      return input.scene ? { kind: "scene", scene: input.scene } : "kind scene needs `scene`.";
    case "observation":
      return input.observation
        ? { kind: "observation", observation: input.observation }
        : "kind observation needs `observation`.";
    case "proposal":
      return input.change
        ? { kind: "proposal", change: input.change }
        : "kind proposal needs `change`.";
    case "lease":
      return input.action
        ? { kind: "lease", action: input.action }
        : "kind lease needs `action`: acquire or release.";
    case "invalidate":
      return input.dependency && input.reason?.trim()
        ? { kind: "invalidate", dependency: input.dependency, reason: input.reason }
        : "kind invalidate needs `dependency` (geometry, scripts or tunables) and a `reason`.";
    case "playtest-log":
      return input.playtestId && input.log?.trim()
        ? { kind: "playtest-log", playtestId: input.playtestId, log: input.log }
        : "kind playtest-log needs `playtestId` (from nightshift_status) and the `log` text.";
    case "memory":
      return input.memory
        ? { kind: "memory", memory: input.memory }
        : "kind memory needs `memory`: { kind, text }.";
  }
};

export const layer = McpToolAccess.toLayer(NightshiftToolkit, {
  nightshift_status: McpToolAccess.readsAsCaller(({ sceneObjects }) =>
    Effect.gen(function* () {
      const caller = yield* callerThread;
      const nightshift = yield* NightshiftService.NightshiftService;
      const state = yield* nightshift.status(caller.projectId).pipe(Effect.mapError(refusal));
      if (!state.enabled) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "Nightshift is not enabled for this thread's project. Only the user can enable it, in the Nightshift panel.",
        });
      }
      return nightshiftStatus(state, sceneObjects === true);
    }),
  ),
  // Everything in the payload is stored as data; nothing in it can run another command.
  nightshift_submit: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* callerThread;
      const payload = submission(input);
      if (typeof payload === "string") {
        return yield* new OrchestratorMcpFailure({ code: "invalid_request", message: payload });
      }
      const nightshift = yield* NightshiftService.NightshiftService;
      const { message } = yield* nightshift
        .submit(caller.projectId, payload, { threadId: caller.id, threadTitle: caller.title })
        .pipe(Effect.mapError(refusal));
      return { message };
    }),
  ),
});
