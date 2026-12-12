#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, t3code/no-global-process-runtime -- a plain launcher that must start before anything else is built.
// Starts the built Nightshift desktop app, building it first when the build is missing or was made
// from another source tree. `--rebuild` always builds; `--dev` runs the development desktop app
// instead; `--stamp` records the current tree as built (`build:desktop` runs it after each build).
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const repoRoot = NodePath.resolve(import.meta.dirname, "..");
const desktopDir = NodePath.join(repoRoot, "apps/desktop");
const builtEntries = [
  NodePath.join(desktopDir, "dist-electron/main.cjs"),
  NodePath.join(repoRoot, "apps/web/dist/index.html"),
];
// Inside dist-electron, which is untracked and emptied by every desktop build.
const stampPath = NodePath.join(desktopDir, "dist-electron/.nightshift-built-tree");
const INSTALL_COMMAND = String.raw`..\tools\pnpm\node_modules\.bin\pnpm install --frozen-lockfile`;
const lockfilePath = NodePath.join(repoRoot, "pnpm-lock.yaml");
// Inside node_modules, so a fresh install starts without it: the lockfile the last install used.
const installStampPath = NodePath.join(repoRoot, "node_modules/.nightshift-installed-lockfile");
const REQUIRED_NODE = [26, 14] as const;

function fail(message: string): never {
  console.error(`\nNightshift: ${message}`);
  process.exit(1);
}

function run(command: string, args: ReadonlyArray<string>, cwd = repoRoot): number {
  // vp is a .cmd shim on Windows, which only a shell can start, and a shell takes one command line.
  const result =
    process.platform === "win32"
      ? NodeChildProcess.spawnSync(`"${command}" ${args.join(" ")}`, {
          cwd,
          stdio: "inherit",
          shell: true,
        })
      : NodeChildProcess.spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.error) fail(`could not run ${command}: ${result.error.message}`);
  return result.status ?? 1;
}

function git(args: ReadonlyArray<string>): string | null {
  const result = NodeChildProcess.spawnSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
  });
  return result.status === 0 ? result.stdout : null;
}

/** HEAD plus a hash of the uncommitted changes, so local edits also count as a new tree. */
function treeState(): string | null {
  const head = git(["rev-parse", "HEAD"]);
  const status = git(["status", "--porcelain"]);
  const diff = git(["diff", "HEAD"]);
  if (head === null || status === null || diff === null) return null;
  const changes = NodeCrypto.createHash("sha256").update(status).update(diff).digest("hex");
  return `${head.trim()} ${changes.slice(0, 16)}`;
}

/** Why a build is needed, or null when the existing build is current. */
export function buildReason(input: {
  readonly rebuild: boolean;
  readonly missing: ReadonlyArray<string>;
  readonly builtTree: string | null;
  readonly currentTree: string | null;
}): string | null {
  if (input.rebuild) return "--rebuild was passed";
  if (input.missing.length > 0) return `${input.missing.join(", ")} is missing`;
  if (input.currentTree === null || input.builtTree === input.currentTree) return null;
  if (input.builtTree === null) return "the build has no stamp";
  return input.builtTree.split(" ")[0] === input.currentTree.split(" ")[0]
    ? "uncommitted changes since the build"
    : `the build is from ${input.builtTree.slice(0, 8)}, HEAD is ${input.currentTree.slice(0, 8)}`;
}

function writeStamp(): void {
  const tree = treeState();
  if (tree !== null && NodeFS.existsSync(NodePath.dirname(stampPath))) {
    NodeFS.writeFileSync(stampPath, `${tree}\n`);
  }
}

/** A pulled update can change dependencies: reinstall from the lockfile whenever it changed. */
function installDependencies(): void {
  if (!NodeFS.existsSync(lockfilePath)) return;
  const lockHash = NodeCrypto.createHash("sha256")
    .update(NodeFS.readFileSync(lockfilePath))
    .digest("hex");
  const installed = NodeFS.existsSync(installStampPath)
    ? NodeFS.readFileSync(installStampPath, "utf8").trim()
    : null;
  if (installed === lockHash) return;
  console.log("Installing dependencies from pnpm-lock.yaml...");
  const bundled = NodePath.join(
    repoRoot,
    "../tools/pnpm/node_modules/.bin",
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
  );
  const pnpm = NodeFS.existsSync(bundled) ? bundled : "pnpm";
  if (run(pnpm, ["install", "--frozen-lockfile"]) !== 0) {
    fail(
      `installing dependencies failed. From ${repoRoot} run:\n  ${INSTALL_COMMAND}\n(or any pnpm 12: pnpm install --frozen-lockfile)`,
    );
  }
  NodeFS.writeFileSync(installStampPath, `${lockHash}\n`);
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.includes("--stamp")) {
    writeStamp();
    return;
  }

  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  if (major < REQUIRED_NODE[0] || (major === REQUIRED_NODE[0] && minor < REQUIRED_NODE[1])) {
    fail(
      `Nightshift needs Node ${REQUIRED_NODE.join(".")} or newer (found v${process.versions.node}).`,
    );
  }

  const vp = NodePath.join(
    repoRoot,
    "node_modules/.bin",
    process.platform === "win32" ? "vp.cmd" : "vp",
  );
  if (!NodeFS.existsSync(NodePath.join(repoRoot, "node_modules")) || !NodeFS.existsSync(vp)) {
    fail(
      `dependencies are not installed. From ${repoRoot} run:\n  ${INSTALL_COMMAND}\n(or any pnpm 12: pnpm install --frozen-lockfile)`,
    );
  }

  installDependencies();

  const home =
    process.env.NIGHTSHIFT_HOME?.trim() || NodePath.join(NodeOS.homedir(), ".nightshift");
  console.log(`Nightshift data directory: ${home}`);

  if (args.includes("--dev")) {
    process.exit(run(vp, ["run", "dev:desktop"]));
  }

  const reason = buildReason({
    rebuild: args.includes("--rebuild"),
    missing: builtEntries
      .filter((entry) => !NodeFS.existsSync(entry))
      .map((entry) => NodePath.relative(repoRoot, entry)),
    builtTree: NodeFS.existsSync(stampPath) ? NodeFS.readFileSync(stampPath, "utf8").trim() : null,
    currentTree: treeState(),
  });
  if (reason !== null) {
    console.log(`Building Nightshift (${reason})...`);
    // build:desktop writes the stamp itself (`--stamp`).
    if (run(vp, ["run", "build:desktop"]) !== 0) fail("the desktop build failed.");
  }

  console.log("Starting Nightshift...");
  process.exit(run(process.execPath, ["scripts/start-electron.mjs"], desktopDir));
}

if (import.meta.main) main();
