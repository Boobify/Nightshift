import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as NightshiftSourceUpdate from "./NightshiftSourceUpdate.ts";

const layerTest = GitVcsDriver.layer.pipe(
  Layer.provideMerge(
    ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-nightshift-update-" }),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const IDENTITY = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];

// Real git against temp repositories only: a bare "GitHub" and clones of it.
const fixture = Effect.fn("NightshiftSourceUpdateTest.fixture")(function* () {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "nightshift-update-" });
  const run = (cwd: string, ...args: ReadonlyArray<string>) =>
    git
      .execute({ operation: "test", cwd, args, timeoutMs: 30_000 })
      .pipe(Effect.map((result) => result.stdout.trim()));
  const bare = path.join(dir, "remote.git");
  yield* fs.makeDirectory(bare);
  yield* run(bare, "init", "--bare", "--quiet", "--initial-branch=after-hours");
  const clone = Effect.fn("clone")(function* (name: string) {
    yield* run(dir, "clone", "--quiet", bare, name);
    return path.join(dir, name);
  });
  const commit = Effect.fn("commit")(function* (cwd: string, file: string, subject: string) {
    yield* fs.writeFileString(path.join(cwd, file), `${subject}\n`);
    yield* run(cwd, "add", "--", file);
    yield* run(cwd, ...IDENTITY, "commit", "--quiet", "-m", subject);
  });
  return { dir, bare, run, clone, commit, fs, path };
});

const service = (dir: string) => NightshiftSourceUpdate.make(dir);

describe("NightshiftSourceUpdate", () => {
  it.effect("checks origin, applies a fast-forward and then asks for a restart", () =>
    Effect.gen(function* () {
      const { run, clone, commit, fs, path } = yield* fixture();
      // The remote is empty at first, as a fresh GitHub repository is.
      const running = yield* clone("running");
      expect((yield* (yield* service(running)).check).update).toEqual({ state: "up-to-date" });

      const author = yield* clone("author");
      yield* commit(author, "readme.md", "first");
      yield* run(author, "push", "--quiet", "origin", "HEAD:after-hours");
      yield* run(running, "pull", "--quiet", "--ff-only", "origin", "after-hours");
      yield* run(running, "branch", "--set-upstream-to=origin/after-hours");

      const updates = yield* service(running);
      const first = yield* updates.check;
      expect(first.update).toEqual({ state: "up-to-date" });
      expect(first.lastCheckedAt).not.toBeNull();

      yield* commit(author, "two.md", "feat: second");
      yield* commit(author, "three.md", "feat: third\n\nbody line");
      yield* run(author, "push", "--quiet", "origin", "HEAD:after-hours");
      const remoteHead = yield* run(author, "rev-parse", "HEAD");

      expect((yield* updates.check).update).toEqual({
        state: "available",
        count: 2,
        newestSubject: "feat: third",
        remoteSha: remoteHead,
      });
      expect((yield* updates.apply).update).toEqual({ state: "applied" });
      expect(yield* run(running, "rev-parse", "HEAD")).toBe(remoteHead);
      expect(yield* fs.readFileString(path.join(running, "three.md"))).toContain("feat: third");
      // The running code is the old one until a restart, whatever origin says now.
      yield* commit(author, "four.md", "feat: fourth");
      yield* run(author, "push", "--quiet", "origin", "HEAD:after-hours");
      expect((yield* updates.check).update).toEqual({ state: "applied" });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("refuses uncommitted changes and local commits, and leaves them alone", () =>
    Effect.gen(function* () {
      const { run, clone, commit, fs, path } = yield* fixture();
      const author = yield* clone("author");
      yield* commit(author, "readme.md", "first");
      yield* run(author, "push", "--quiet", "origin", "HEAD:after-hours");
      const dirty = yield* clone("dirty");
      const ahead = yield* clone("ahead");
      yield* commit(author, "two.md", "feat: second");
      yield* run(author, "push", "--quiet", "origin", "HEAD:after-hours");

      yield* fs.writeFileString(path.join(dirty, "readme.md"), "my edit\n");
      const dirtyHead = yield* run(dirty, "rev-parse", "HEAD");
      const dirtyUpdates = yield* service(dirty);
      expect((yield* dirtyUpdates.check).update).toEqual({
        state: "blocked",
        reason: "uncommitted-changes",
        count: 1,
        newestSubject: "feat: second",
      });
      const dirtyRefusal = yield* dirtyUpdates.apply.pipe(Effect.flip);
      expect(dirtyRefusal.reason).toBe("update-refused");
      expect(dirtyRefusal.detail).toContain("uncommitted changes");
      expect(yield* fs.readFileString(path.join(dirty, "readme.md"))).toBe("my edit\n");
      expect(yield* run(dirty, "rev-parse", "HEAD")).toBe(dirtyHead);

      yield* commit(ahead, "mine.md", "local work");
      const aheadHead = yield* run(ahead, "rev-parse", "HEAD");
      const aheadUpdates = yield* service(ahead);
      expect((yield* aheadUpdates.check).update).toMatchObject({
        state: "blocked",
        reason: "local-commits",
        count: 1,
      });
      expect((yield* aheadUpdates.apply.pipe(Effect.flip)).detail).toContain("local commits");
      expect(yield* run(ahead, "rev-parse", "HEAD")).toBe(aheadHead);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("never fetches from the official T3 Code repository or outside a checkout", () =>
    Effect.gen(function* () {
      const { run, clone, commit, dir, fs, path } = yield* fixture();
      const author = yield* clone("author");
      yield* commit(author, "readme.md", "first");
      yield* run(author, "remote", "set-url", "origin", "git@github.com:PingDotGG/t3code.git");
      // A fetch would fail offline and read check-failed; unavailable means none was tried.
      expect((yield* (yield* service(author)).check).update).toEqual({ state: "unavailable" });

      const plain = path.join(dir, "plain");
      yield* fs.makeDirectory(plain);
      expect((yield* (yield* service(plain)).apply.pipe(Effect.flip)).reason).toBe(
        "update-refused",
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});
