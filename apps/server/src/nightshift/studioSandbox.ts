import type {
  NightshiftError,
  NightshiftSandbox,
  NightshiftSceneObject,
  NightshiftStudioBinding,
  NightshiftStudioSession,
} from "@t3tools/contracts";
import { isSamePlace } from "@t3tools/shared/nightshift/models";
import { planViews, type Vec3 } from "@t3tools/shared/nightshift/sceneViews";
import * as Effect from "effect/Effect";

import { fail } from "./NightshiftStore.ts";
import { checkBinding } from "./studioCapture.ts";
import { StudioInspectResult } from "./studioScene.ts";
import { captureStudioViews, type ViewPlan } from "./studioViews.ts";

/** What every sandbox write is checked against: the designated sandbox, and the game it must not be. */
export interface SandboxGuard {
  readonly sandbox: NightshiftSandbox;
  readonly game: NightshiftStudioBinding | undefined;
}

export const asBinding = (sandbox: NightshiftSandbox): NightshiftStudioBinding => ({
  studioId: sandbox.studioId,
  name: sandbox.name,
  ...(sandbox.file === undefined ? {} : { file: sandbox.file }),
  ...(sandbox.placeId === undefined ? {} : { placeId: sandbox.placeId }),
  boundAt: sandbox.designatedAt,
});

export const SAME_AS_GAME =
  "The sandbox is the same place as the bound game. Nightshift does not write to your game: mark a scratch place as the sandbox.";

/**
 * Fails closed unless the sandbox session is open with the same place, in Edit mode, and is not
 * the bound game place. Never falls back to another session.
 */
export const requireSandbox = Effect.fn("NightshiftStudio.requireSandbox")(function* (
  guard: SandboxGuard,
  studios: ReadonlyArray<NightshiftStudioSession>,
) {
  if (guard.game && isSamePlace(guard.sandbox, guard.game)) {
    return yield* fail("wrong-place", SAME_AS_GAME);
  }
  const checked = checkBinding(asBinding(guard.sandbox), studios);
  if (checked.status === "stale") {
    return yield* fail(
      "binding-stale",
      "The sandbox Studio session is not open. Open the sandbox place and mark it again.",
    );
  }
  if (checked.status === "mismatch") {
    return yield* fail(
      "binding-mismatch",
      "The sandbox Studio session now has a different place open.",
    );
  }
  const session = checked.session;
  if (guard.game && isSamePlace({ ...session, studioId: session.id }, guard.game)) {
    return yield* fail("wrong-place", SAME_AS_GAME);
  }
  if (!/^edit$/i.test(session.mode)) {
    return yield* fail(
      "studio-failed",
      `The sandbox place is in ${session.mode.slice(0, 40)} mode. Nightshift builds only in Edit mode.`,
    );
  }
  return session;
});

const vectorOf = (value: unknown): Vec3 | null => {
  const parts =
    typeof value === "string"
      ? value.split(",").map((part) => Number(part.trim()))
      : Array.isArray(value)
        ? value.map(Number)
        : null;
  return parts && parts.length === 3 && parts.every(Number.isFinite)
    ? (parts as unknown as Vec3)
    : null;
};
const firstVector = (properties: Record<string, unknown>, keys: ReadonlyArray<string>) => {
  for (const key of keys) {
    const vector = vectorOf(properties[key]);
    if (vector) return vector;
  }
  return null;
};

/** Where an instance is and how big, from `inspect_instance` properties; null if either is missing. */
export const boundsOf = (properties: Record<string, unknown>) => {
  const center = firstVector(properties, ["CFrame.Position", "Position", "WorldPivot.Position"]);
  const size = firstVector(properties, ["Size", "ExtentsSize"]);
  if (!center || !size || size.some((side) => side < 0)) return null;
  return { center, size };
};

/** The four corner cameras around a box, from the map's own camera plan. */
export const modelViewPlan =
  (bounds: { readonly center: Vec3; readonly size: Vec3 }): ViewPlan =>
  (fieldOfView) => {
    const [x, y, z] = bounds.center;
    const [w, h, d] = bounds.size;
    // The box's bottom and top faces, as the scene objects the plan fits its cameras to.
    const face = (dy: number): NightshiftSceneObject => ({
      id: "model",
      name: "model",
      role: "obstruction",
      position: [x, z],
      elevation: y + dy,
      size: [w, d],
      basis: "observed",
    });
    return planViews([face(-h / 2), face(h / 2)], fieldOfView).filter(
      (view) => view.name !== "top",
    );
  };

export const NO_BOUNDS = "No pictures: Studio did not report where the model is";

type ViewsReader = Parameters<typeof captureStudioViews>[0];

/** Four angled pictures around an instance in the sandbox; none, with a note, when it has no bounds. */
export const sandboxPictures = Effect.fn("NightshiftStudio.sandboxPictures")(function* (
  reader: Omit<ViewsReader, "checkBound"> & {
    readonly listStudios: Effect.Effect<ReadonlyArray<NightshiftStudioSession>, NightshiftError>;
  },
  guard: SandboxGuard,
  instancePath: string,
) {
  const checkBound = Effect.flatMap(reader.listStudios, (open) => requireSandbox(guard, open));
  const session = yield* checkBound;
  const found = yield* reader.callJson(
    "inspect_instance",
    { studio_id: session.id, path: instancePath },
    StudioInspectResult,
  );
  const bounds = "matches" in found ? null : boundsOf(found.properties);
  if (!bounds) return { shots: [], note: NO_BOUNDS };
  const captured = yield* captureStudioViews({ ...reader, checkBound }, modelViewPlan(bounds));
  return { shots: captured.shots, note: undefined };
});

const JOB_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const PATH = /^(?:game\.)?(Workspace(?:\.[A-Za-z0-9_-]{1,100}){1,20})$/;

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** The first string or number under one of `keys`, searching nested objects a few levels deep. */
const findValue = (value: unknown, keys: ReadonlyArray<string>, depth = 3): string | undefined => {
  if (depth < 0 || typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  for (const key of keys) {
    const found = record[key];
    if (typeof found === "string" || typeof found === "number") return String(found);
  }
  for (const nested of Object.values(record)) {
    const found = findValue(nested, keys, depth - 1);
    if (found !== undefined) return found;
  }
  return undefined;
};

// Studio's replies to the generate tools are not documented: each reader accepts JSON or text and
// gives up rather than guess.

export const jobIdFrom = (text: string) => {
  const found =
    findValue(parseJson(text), ["jobId", "job_id", "jobID"]) ??
    /\bjob[ _-]?id\b["']?\s*[:=]\s*["']?([A-Za-z0-9._:-]{1,128})/i.exec(text)?.[1];
  return found !== undefined && JOB_ID.test(found) ? found : undefined;
};

const STATUSES = [
  ["completed", /^(completed?|done|finished|succeeded|success)$/i],
  ["failed", /^(failed|failure|error|errored)$/i],
  ["cancelled", /^(cancell?ed)$/i],
  ["running", /^(running|pending|queued|in[ _-]?progress|started)$/i],
] as const;
type JobStatus = (typeof STATUSES)[number][0] | "unknown";

const classify = (word: string): JobStatus =>
  STATUSES.find(([, pattern]) => pattern.test(word.trim()))?.[0] ?? "unknown";

/** `wait_job_finished`'s status; anything it cannot read is `unknown`, never a success. */
export const jobStatusFrom = (text: string): JobStatus => {
  const field =
    findValue(parseJson(text), ["status", "state"]) ??
    /\b(?:status|state)\b["']?\s*[:=]\s*["']?([A-Za-z _-]{2,20}?)["',.\n}]/i.exec(`${text}\n`)?.[1];
  if (field !== undefined) return classify(field);
  // No labelled status: only a reply naming exactly one of the four is read.
  const named = new Set(
    [...text.matchAll(/\b(Completed|Failed|Cancell?ed|Running)\b/gi)].map((m) => classify(m[1]!)),
  );
  return named.size === 1 ? [...named][0]! : "unknown";
};

/** The one instance path a reply names under Workspace; none when it names zero or several. */
export const instancePathFrom = (text: string) => {
  const keyed = findValue(parseJson(text), ["instancePath", "instance_path", "path", "fullPath"]);
  const candidates =
    keyed !== undefined
      ? [keyed]
      : (text.match(/\b(?:game\.)?Workspace(?:\.[A-Za-z0-9_-]+)+/g) ?? []);
  const paths = new Set(candidates.flatMap((candidate) => PATH.exec(candidate.trim())?.[1] ?? []));
  return paths.size === 1 ? [...paths][0]! : undefined;
};
