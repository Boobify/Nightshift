import {
  NIGHTSHIFT_MODEL_LIMITS,
  type NightshiftError,
  type NightshiftSandbox,
  type NightshiftSceneObject,
  type NightshiftStudioBinding,
  type NightshiftStudioSession,
} from "@t3tools/contracts";
import { isSamePlace } from "@t3tools/shared/nightshift/models";
import { planViews, type Vec3 } from "@t3tools/shared/nightshift/sceneViews";
import * as Effect from "effect/Effect";

import { fail } from "./NightshiftStore.ts";
import { checkBinding } from "./studioCapture.ts";
import {
  StudioInspectResult,
  positionOf,
  sizeOf,
  studioExcerpt,
  type StudioInstance,
} from "./studioScene.ts";
import { BLANK_PICTURES, captureStudioViews, type ViewPlan } from "./studioViews.ts";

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

const SAME_AS_GAME =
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

/** Where an instance is and how big, from `inspect_instance` properties; null if either is missing. */
export const boundsOf = (properties: Record<string, unknown>) => {
  const center = positionOf(properties);
  const size = sizeOf(properties);
  return center && size ? { center, size } : null;
};

/** The four corner cameras around a box, from the map's own camera plan. */
const modelViewPlan =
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

/** A generated instance's own attributes, not Roblox's `RBX_` ones, as plain text. */
const editableAttributes = (instance: StudioInstance) =>
  Object.entries(instance.attributes ?? {})
    .filter(([name]) => !name.startsWith("RBX_"))
    .map(([name, value]) => ({
      name: studioExcerpt(name, 100),
      value: studioExcerpt(
        typeof value === "string" ? value : (JSON.stringify(value) ?? String(value)),
        200,
      ),
    }))
    .filter((attribute) => attribute.name !== "")
    .slice(0, NIGHTSHIFT_MODEL_LIMITS.attributes);

/**
 * Four angled pictures around an instance in the sandbox, and its own attributes. With a
 * `generationId`, the instance must carry it in `RBX_AI_GENERATION_ID`, or `found` is false.
 * Pictures that cannot be taken give a note, not a failure.
 */
export const sandboxPictures = Effect.fn("NightshiftStudio.sandboxPictures")(function* (
  reader: Omit<ViewsReader, "checkBound"> & {
    readonly listStudios: Effect.Effect<ReadonlyArray<NightshiftStudioSession>, NightshiftError>;
  },
  guard: SandboxGuard,
  instancePath: string,
  generationId?: string,
) {
  const checkBound = Effect.flatMap(reader.listStudios, (open) => requireSandbox(guard, open));
  const session = yield* checkBound;
  const found = yield* reader.callJson(
    "inspect_instance",
    { studio_id: session.id, path: instancePath },
    StudioInspectResult,
  );
  const instance =
    generationId === undefined
      ? "matches" in found
        ? undefined
        : found
      : ("matches" in found ? found.matches : [found]).find(
          (candidate) => candidate.attributes?.RBX_AI_GENERATION_ID === generationId,
        );
  if (generationId !== undefined && !instance) {
    return { found: false, shots: [], note: NO_BOUNDS, attributes: [] };
  }
  const attributes = instance ? editableAttributes(instance) : [];
  const bounds = instance ? boundsOf(instance.properties) : null;
  if (!bounds) return { found: true, shots: [], note: NO_BOUNDS, attributes };
  return yield* captureStudioViews({ ...reader, checkBound }, modelViewPlan(bounds)).pipe(
    Effect.map((captured) => ({
      found: true,
      shots: captured.shots,
      note: undefined as string | undefined,
      attributes,
    })),
    Effect.catch((error) =>
      Effect.succeed({
        found: true,
        shots: [],
        note:
          error.detail === BLANK_PICTURES
            ? BLANK_PICTURES
            : `No pictures: ${error.detail}`.slice(0, 500),
        attributes,
      }),
    ),
  );
});

const GENERATION_NAME = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * The generation a procedural job reports when it names no instance path: Studio puts the
 * model at `Workspace.<generationName>`, tagged with `generationId`.
 */
export const generationFrom = (text: string) => {
  const parsed = parseJson(text);
  const name = findValue(parsed, ["generationName"], 4);
  const id = findValue(parsed, ["generationId"], 4);
  return name !== undefined && GENERATION_NAME.test(name) && id !== undefined && JOB_ID.test(id)
    ? { path: `Workspace.${name}`, id }
    : undefined;
};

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
