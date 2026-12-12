#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, t3code/no-global-process-runtime -- a plain launcher that must start before anything else is built.
// Starts the built Nightshift desktop app, building it first when the build is missing or was made
// from another commit. `--rebuild` always builds; `--dev` runs the development desktop app instead.
import * as NodeChildProcess from "node:child_process";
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
const stampPath = NodePath.join(desktopDir, "dist-electron/.nightshift-built-commit");
const INSTALL_COMMAND = String.raw`..\tools\pnpm\node_modules\.bin\pnpm install --frozen-lockfile`;

function fail(message: string): never {
  console.error(`\nNightshift: ${message}`);
  process.exit(1);
}

// A shell needs the path quoted; a direct spawn takes it as is.
const executable = (path: string) => (process.platform === "win32" ? `"${path}"` : path);

function run(command: string, args: ReadonlyArray<string>, cwd = repoRoot): number {
  const result = NodeChildProcess.spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    // vp is a .cmd shim on Windows, which only a shell can start.
    shell: process.platform === "win32",
  });
  if (result.error) fail(`could not run ${command}: ${result.error.message}`);
  return result.status ?? 1;
}

function headCommit(): string | null {
  const result = NodeChildProcess.spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

/** Why a build is needed, or null when the existing build is current. */
export function buildReason(input: {
  readonly rebuild: boolean;
  readonly missing: ReadonlyArray<string>;
  readonly builtCommit: string | null;
  readonly head: string | null;
}): string | null {
  if (input.rebuild) return "--rebuild was passed";
  if (input.missing.length > 0) return `${input.missing.join(", ")} is missing`;
  if (input.head !== null && input.builtCommit !== input.head) {
    return input.builtCommit === null
      ? "the build has no commit stamp"
      : `the build is from ${input.builtCommit.slice(0, 8)}, HEAD is ${input.head.slice(0, 8)}`;
  }
  return null;
}

function main(): void {
  const args = process.argv.slice(2);
  const requiredMajor = 26;
  const major = Number(process.versions.node.split(".")[0]);
  if (major < requiredMajor) {
    fail(`Node ${requiredMajor} or later is required; this is Node ${process.versions.node}.`);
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

  const home =
    process.env.NIGHTSHIFT_HOME?.trim() || NodePath.join(NodeOS.homedir(), ".nightshift");
  console.log(`Nightshift data directory: ${home}`);

  if (args.includes("--dev")) {
    process.exit(run(executable(vp), ["run", "dev:desktop"]));
  }

  const head = headCommit();
  const reason = buildReason({
    rebuild: args.includes("--rebuild"),
    missing: builtEntries
      .filter((entry) => !NodeFS.existsSync(entry))
      .map((entry) => NodePath.relative(repoRoot, entry)),
    builtCommit: NodeFS.existsSync(stampPath)
      ? NodeFS.readFileSync(stampPath, "utf8").trim()
      : null,
    head,
  });
  if (reason !== null) {
    console.log(`Building Nightshift (${reason})...`);
    if (run(executable(vp), ["run", "build:desktop"]) !== 0) fail("the desktop build failed.");
    if (head !== null) NodeFS.writeFileSync(stampPath, `${head}\n`);
  }

  console.log("Starting Nightshift...");
  process.exit(run(executable(process.execPath), ["scripts/start-electron.mjs"], desktopDir));
}

if (import.meta.main) main();
