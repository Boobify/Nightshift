import { canonicalJsonDigest, type NightshiftError } from "@t3tools/contracts";
import {
  hitFromLines,
  launchPatterns,
  scanFiles,
  type ScriptHit,
  type ScriptScan,
} from "@t3tools/shared/nightshift/checks";
import * as Effect from "effect/Effect";

import type * as NightshiftStore from "./NightshiftStore.ts";

type Store = Effect.Success<typeof NightshiftStore.make>;

const SCRIPT_LIMITS = { maxFiles: 5000, maxFileBytes: 1024 * 1024, grepCap: 50 } as const;
const SKIPPED = new Set(["node_modules", ".git", ".nightshift", "Packages", "_Index"]);
const LUAU = /\.(luau|lua)$/i;

interface ScriptFile {
  readonly path: string;
  readonly size: number;
  readonly mtime: number;
}

/**
 * The workspace's Luau files, relative paths with `/`, at most `maxFiles`. Links and junctions are
 * never followed: an entry whose real path is not where it sits is skipped, so nothing outside the
 * workspace (or a loop inside it) is read.
 */
const listLuauFiles = Effect.fn("NightshiftScripts.listLuauFiles")(function* (
  store: Store,
  root: string,
  maxFiles: number,
) {
  const { fs, path } = store;
  const files: ScriptFile[] = [];
  let capped = false;
  const realRoot = yield* fs.realPath(root).pipe(Effect.orElseSucceed(() => root));
  const pending = [{ dir: realRoot, relative: "" }];
  while (pending.length > 0 && !capped) {
    const { dir, relative } = pending.shift()!;
    const names = [...(yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => [])))].sort();
    for (const name of names) {
      if (SKIPPED.has(name)) continue;
      const full = path.join(dir, name);
      const real = yield* fs.realPath(full).pipe(Effect.option);
      if (real._tag === "None" || real.value !== full) continue;
      const info = yield* fs.stat(full).pipe(Effect.option);
      if (info._tag === "None") continue;
      const rel = relative === "" ? name : `${relative}/${name}`;
      if (info.value.type === "Directory") {
        pending.push({ dir: full, relative: rel });
      } else if (
        info.value.type === "File" &&
        LUAU.test(name) &&
        Number(info.value.size) <= SCRIPT_LIMITS.maxFileBytes
      ) {
        if (files.length >= maxFiles) {
          capped = true;
          break;
        }
        const mtime = info.value.mtime;
        files.push({
          path: rel,
          size: Number(info.value.size),
          mtime: mtime._tag === "Some" ? mtime.value.getTime() : 0,
        });
      }
    }
  }
  return { files, capped, realRoot };
});

const scan = (value: ScriptScan) => value;

/** One script line from a search reply; JSON rows or `path:line: text` lines, anything else dropped. */
const LINE = /^(.+?):(\d+):\s?(.*)$/;
export function parseGrepReply(text: string) {
  const rows: Array<{ path: string; line: number; text: string }> = [];
  const add = (path: unknown, line: unknown, content: unknown) => {
    const n = Number(line);
    if (typeof path === "string" && path !== "" && Number.isInteger(n) && n > 0) {
      rows.push({ path: path.slice(0, 512), line: n, text: String(content ?? "").slice(0, 2000) });
    }
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  const list = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" && parsed !== null && "matches" in parsed
      ? (parsed as { matches: unknown }).matches
      : null;
  if (Array.isArray(list)) {
    for (const row of list) {
      if (typeof row !== "object" || row === null) continue;
      const r = row as Record<string, unknown>;
      add(r.path ?? r.script, r.line ?? r.lineNumber, r.text ?? r.content ?? r.match);
    }
  } else {
    for (const raw of text.split(/\r?\n/)) {
      const match = LINE.exec(raw.trim());
      if (match) add(match[1], match[2], match[3]);
    }
  }
  return rows.slice(0, SCRIPT_LIMITS.grepCap);
}

/**
 * The scripts launch checks read, in order: Luau files on disk, else the bound Studio place via
 * `grep` (null when Studio may not be read), else none. Script text is data: only searched for
 * the launch API names, never run.
 */
export const readScripts = Effect.fn("NightshiftScripts.readScripts")(function* (
  store: Store,
  root: string,
  grep:
    | ((
        patterns: ReadonlyArray<string>,
      ) => Effect.Effect<
        ReadonlyArray<{ readonly pattern: string; readonly text: string }>,
        NightshiftError
      >)
    | null,
  maxFiles: number = SCRIPT_LIMITS.maxFiles,
) {
  const patterns = launchPatterns();
  const { files, capped, realRoot } = yield* listLuauFiles(store, root, maxFiles);
  if (files.length > 0) {
    const texts = yield* Effect.forEach(
      files,
      (file) =>
        store.fs.readFileString(store.path.join(realRoot, file.path)).pipe(
          Effect.orElseSucceed(() => ""),
          Effect.map((text) => ({ path: file.path, text })),
        ),
      { concurrency: 8 },
    );
    return scan({
      source: "disk",
      files: files.length,
      capped,
      digest: canonicalJsonDigest(files),
      hits: scanFiles(texts, patterns),
    });
  }
  if (grep === null) return scan({ source: "none", files: null, capped: false, hits: {} });
  const replies = yield* grep(patterns).pipe(Effect.result);
  if (replies._tag === "Failure") {
    return scan({
      source: "none",
      files: null,
      capped: false,
      hits: {},
      problem: `Studio's script search failed: ${replies.failure.detail.slice(0, 200)}`,
    });
  }
  const hits: Record<string, ScriptHit> = {};
  let grepCapped = false;
  for (const { pattern, text } of replies.success) {
    const rows = parseGrepReply(text);
    if (rows.length >= SCRIPT_LIMITS.grepCap) grepCapped = true;
    const hit = hitFromLines(rows, pattern);
    if (hit) hits[pattern] = hit;
  }
  return scan({
    source: "studio",
    files: null,
    capped: grepCapped,
    digest: canonicalJsonDigest(hits),
    hits,
  });
});
