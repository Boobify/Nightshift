import {
  NightshiftError,
  type NightshiftSourceUpdateState,
  type NightshiftSourceUpdateStatus,
} from "@t3tools/contracts";
import {
  type SourceUpdateFacts,
  sourceUpdateState,
  sourceUpdateUnavailable,
} from "@t3tools/shared/nightshift/sourceUpdate";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

// No tty: a credential prompt would hang until the timeout, so git must fail instead.
const GIT_ENV = {
  GCM_INTERACTIVE: "never",
  GIT_ASKPASS: "",
  GIT_TERMINAL_PROMPT: "0",
  SSH_ASKPASS: "",
  SSH_ASKPASS_REQUIRE: "never",
  LANGUAGE: "C",
} satisfies NodeJS.ProcessEnv;
const LOCAL_TIMEOUT_MS = 15_000;
const NETWORK_TIMEOUT_MS = 60_000;
const FIRST_CHECK_DELAY = "20 seconds";
const CHECK_INTERVAL = "30 minutes";
// Git refuses branch names starting with "-"; checked anyway, since they become arguments.
const SAFE_BRANCH = /^(?!-)[\w./-]+$/;

/**
 * Updates the source checkout Nightshift runs from, from its `origin` remote only, by
 * fast-forward. Never touches `upstream`; never resets, stashes, rebases or forces.
 */
export class NightshiftSourceUpdate extends Context.Service<
  NightshiftSourceUpdate,
  {
    readonly subscribe: Stream.Stream<NightshiftSourceUpdateStatus>;
    readonly check: Effect.Effect<NightshiftSourceUpdateStatus>;
    readonly apply: Effect.Effect<NightshiftSourceUpdateStatus, NightshiftError>;
  }
>()("t3/nightshift/NightshiftSourceUpdate") {}

const REFUSALS: Record<Exclude<NightshiftSourceUpdateState["state"], "available">, string> = {
  unavailable: "This copy of Nightshift has no GitHub remote to update from.",
  "check-failed": "Could not reach GitHub to check for updates. Try again later.",
  "up-to-date": "There is no update to apply.",
  blocked: "",
  applied: "The update is already applied. Close Nightshift and start it again to finish.",
};
const BLOCKED: Record<
  Extract<NightshiftSourceUpdateState, { state: "blocked" }>["reason"],
  string
> = {
  "uncommitted-changes":
    "This copy has uncommitted changes. Commit or remove them, then update again.",
  "local-commits":
    "This copy has local commits that are not on GitHub. Push or remove them, then update again.",
  diverged: "This copy's history does not match GitHub's. Update it by hand with git.",
};

const refusal = (state: Exclude<NightshiftSourceUpdateState, { state: "available" }>) =>
  new NightshiftError({
    reason: "update-refused",
    detail: state.state === "blocked" ? BLOCKED[state.reason] : REFUSALS[state.state],
  });

/** `sourceDir` is any folder inside the checkout; the layer uses this file's own folder. */
export const make = Effect.fn("NightshiftSourceUpdate.make")(function* (sourceDir: string) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const status = yield* SubscriptionRef.make<NightshiftSourceUpdateStatus>({
    update: { state: "unavailable" },
    busy: "idle",
    lastCheckedAt: null,
  });
  // Checks and the apply never overlap.
  const lock = yield* Semaphore.make(1);
  let applied = false;

  const run = (cwd: string, args: ReadonlyArray<string>, timeoutMs = LOCAL_TIMEOUT_MS) =>
    git.execute({
      operation: "NightshiftSourceUpdate.git",
      cwd,
      args,
      env: GIT_ENV,
      timeoutMs,
      allowNonZeroExit: true,
    });
  const output = (cwd: string, args: ReadonlyArray<string>) =>
    run(cwd, args).pipe(
      Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : null)),
    );

  const gather = Effect.gen(function* () {
    const none = {
      applied,
      fetchOk: false,
      remoteBranchExists: false,
      dirty: false,
      ahead: 0,
      behind: 0,
      sharesHistory: true,
      newestSubject: null,
      remoteSha: null,
    };
    const root = yield* output(sourceDir, ["rev-parse", "--show-toplevel"]);
    if (root === null) {
      return {
        root: null,
        remote: null,
        facts: { ...none, isGitCheckout: false, originUrl: null, branch: null },
      };
    }
    const originUrl = yield* output(root, ["remote", "get-url", "origin"]);
    const head = yield* output(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    const tracked = yield* output(root, [
      "rev-parse",
      "--abbrev-ref",
      "--symbolic-full-name",
      "@{upstream}",
    ]);
    const name = tracked?.startsWith("origin/") ? tracked.slice("origin/".length) : head;
    const branch = name !== null && SAFE_BRANCH.test(name) ? name : null;
    const local = { ...none, isGitCheckout: true, originUrl, branch };
    if (branch === null || sourceUpdateUnavailable(local)) {
      return { root, remote: null, facts: local };
    }
    const remote = `refs/remotes/origin/${branch}`;
    const listed = yield* run(
      root,
      ["ls-remote", "--heads", "origin", `refs/heads/${branch}`],
      NETWORK_TIMEOUT_MS,
    );
    if (listed.exitCode !== 0) return { root, remote, facts: local };
    if (listed.stdout.trim() === "") {
      return { root, remote, facts: { ...local, fetchOk: true } };
    }
    const fetched = yield* run(
      root,
      ["fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${branch}:${remote}`],
      NETWORK_TIMEOUT_MS,
    );
    if (fetched.exitCode !== 0) return { root, remote, facts: local };
    const counts = (yield* output(root, [
      "rev-list",
      "--left-right",
      "--count",
      `HEAD...${remote}`,
    ]))
      ?.split(/\s+/)
      .map(Number);
    const dirty = yield* output(root, ["status", "--porcelain", "--untracked-files=no"]);
    const facts: SourceUpdateFacts = {
      ...local,
      fetchOk: true,
      remoteBranchExists: true,
      // Unreadable status counts as dirty: refusing is the safe side.
      dirty: dirty !== "",
      ahead: counts?.[0] ?? 0,
      behind: counts?.[1] ?? 0,
      sharesHistory: (yield* run(root, ["merge-base", "HEAD", remote])).exitCode === 0,
      newestSubject: yield* output(root, ["log", "-1", "--format=%s", remote]),
      remoteSha: yield* output(root, ["rev-parse", "--verify", remote]),
    };
    return { root, remote, facts };
  });

  const settle = Effect.fn("NightshiftSourceUpdate.settle")(function* (
    state: NightshiftSourceUpdateState,
    reachedRemote: boolean,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    return yield* SubscriptionRef.updateAndGet(status, (current) => ({
      update: state,
      busy: "idle" as const,
      lastCheckedAt: reachedRemote ? now : current.lastCheckedAt,
    }));
  });

  const checkOnce = gather.pipe(
    Effect.map((result) => ({ ...result, state: sourceUpdateState(result.facts) })),
    // git missing, or a local command timing out, is a failed check like a failed fetch.
    Effect.orElseSucceed(() => ({
      root: null,
      remote: null,
      facts: null,
      state: { state: "check-failed" } as NightshiftSourceUpdateState,
    })),
  );

  const busy = (value: NightshiftSourceUpdateStatus["busy"]) =>
    SubscriptionRef.update(status, (current) => ({ ...current, busy: value }));
  const idle = busy("idle");

  const check = lock.withPermits(1)(
    Effect.gen(function* () {
      if (applied) return yield* SubscriptionRef.get(status);
      yield* busy("checking");
      const result = yield* checkOnce;
      return yield* settle(result.state, result.facts?.fetchOk === true);
    }).pipe(Effect.onInterrupt(() => idle)),
  );

  const apply = lock.withPermits(1)(
    Effect.gen(function* () {
      yield* busy("applying");
      const result = yield* checkOnce;
      yield* settle(result.state, result.facts?.fetchOk === true);
      const { state, root, remote } = result;
      if (state.state !== "available") return yield* refusal(state);
      if (root === null || remote === null) return yield* refusal({ state: "check-failed" });
      yield* busy("applying");
      const merged = yield* run(root, ["merge", "--ff-only", "--quiet", remote]).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (merged === null || merged.exitCode !== 0) {
        yield* settle(state, true);
        return yield* new NightshiftError({
          reason: "update-failed",
          detail:
            `git could not fast-forward this copy: ${(merged?.stderr ?? "it did not finish").trim()}`.slice(
              0,
              500,
            ),
        });
      }
      applied = true;
      return yield* settle({ state: "applied" }, true);
    }).pipe(Effect.onInterrupt(() => idle)),
  );

  return NightshiftSourceUpdate.of({ subscribe: SubscriptionRef.changes(status), check, apply });
});

export const layer = Layer.effect(
  NightshiftSourceUpdate,
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const sourceDir = path.dirname(
      yield* path.fromFileUrl(new URL(import.meta.url)).pipe(Effect.orDie),
    );
    const service = yield* make(sourceDir);
    // Never holds up startup: the first check runs a little after the server is up.
    yield* Effect.sleep(FIRST_CHECK_DELAY).pipe(
      Effect.andThen(
        service.check.pipe(Effect.andThen(Effect.sleep(CHECK_INTERVAL)), Effect.forever),
      ),
      Effect.forkScoped,
    );
    return service;
  }),
);
