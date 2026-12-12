import type { NightshiftPlaytestEvent, NightshiftProjectState } from "@t3tools/contracts";

import { effectiveState, snapshotRuns, staleCause } from "./checks.ts";
import type { NightshiftContextItem } from "./contextBlock.ts";
import { inlineData, quote } from "./fixRequest.ts";
import { fastestRoute } from "./route.ts";

type EnabledState = Extract<NightshiftProjectState, { enabled: true }>;

// How many id parts each kind's reference holds.
const PARTS = {
  object: 1,
  route: 2, // scene id, jewel id
  run: 1,
  change: 1,
  event: 2, // playtest id, event index: a timeline moment
  log: 2, // playtest id, event index: a console error line
  media: 1,
  region: 2, // media id, "x,y,w,h" as fractions of the image
  memory: 1,
} as const;
export type NightshiftRefKind = keyof typeof PARTS;

export interface NightshiftRef {
  readonly kind: NightshiftRefKind;
  readonly id: ReadonlyArray<string>;
  /** The scene revision it was selected at, or a timestamp for records outside the scene. */
  readonly at: string;
}

/** `ns:<kind>/<id>@<scene revision or timestamp>`, each part URI-encoded. */
export const formatRef = (ref: NightshiftRef) =>
  `ns:${ref.kind}/${ref.id.map(encodeURIComponent).join("/")}@${encodeURIComponent(ref.at)}`;

const decode = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
};

export function parseRef(text: string): NightshiftRef | null {
  const match = /^ns:([a-z]+)\/([^@]+)@([^@]+)$/.exec(text);
  if (!match) return null;
  const kind = match[1] as NightshiftRefKind;
  if (!Object.hasOwn(PARTS, kind)) return null;
  const id = match[2]!.split("/").map(decode);
  const at = decode(match[3]!);
  if (id.length !== PARTS[kind] || at === null || id.some((part) => !part)) return null;
  return { kind, id: id as ReadonlyArray<string>, at };
}

/**
 * The label a reference is logged under. A memory entry is logged by its short id, never its
 * text: the text may be forgotten later, and the log must not keep it.
 */
export const contextLabel = (ref: NightshiftRef, label: string) =>
  ref.kind === "memory" ? `Memory entry ${ref.id[0]!.slice(0, 8)}` : label;

export type NightshiftRefTab = "map" | "checks" | "changes" | "playtest" | "demo" | "memory";

export interface ResolvedRef {
  readonly ref: NightshiftRef;
  /**
   * `stale`: found, but selected at another scene revision or edited since. `not-loaded`: a run
   * older than the snapshot's window; runs are never deleted, so it exists but is not quoted.
   */
  readonly status: "current" | "stale" | "missing" | "forgotten" | "not-loaded";
  /** The target's own name or text: data, never translated. */
  readonly label: string;
  /** What enters the context block; null when there is nothing to quote. */
  readonly item: NightshiftContextItem | null;
  readonly open: {
    readonly tab: NightshiftRefTab;
    readonly objectId?: string;
    readonly ruleId?: string;
    readonly runId?: string;
    readonly playtestId?: string;
  };
  /** The object's Studio instance path, when it has one. */
  readonly studioPath?: string;
}

const parseRect = (text: string) => {
  const values = text.split(",").map(Number);
  return values.length === 4 && values.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)
    ? (values as unknown as readonly [number, number, number, number])
    : null;
};

/**
 * What a reference points at in the current state. A missing target is `missing`, never another
 * record; objects are found by their stable id, so a renamed object still resolves.
 */
export function resolveRef(
  ref: NightshiftRef,
  state: EnabledState,
  extras: { readonly event?: NightshiftPlaytestEvent } = {},
): ResolvedRef {
  const [first = "", second = ""] = ref.id;
  const missing = (label: string, open: ResolvedRef["open"]): ResolvedRef => ({
    ref,
    status: "missing",
    label,
    item: null,
    open,
  });
  const bySceneRevision = state.sceneRevision === ref.at ? "current" : "stale";
  const reference = formatRef(ref);
  switch (ref.kind) {
    case "object": {
      const object = state.scene?.objects.find((o) => o.id === first);
      if (!object) return missing(first, { tab: "map" });
      return {
        ref,
        status: bySceneRevision,
        label: object.name,
        item: { kind: "object", object, selectedAt: ref.at, reference },
        open: { tab: "map", objectId: object.id },
        ...(object.instancePath === undefined ? {} : { studioPath: object.instancePath }),
      };
    }
    case "route": {
      const scene = state.scene;
      const jewel = scene?.id === first ? scene.objects.find((o) => o.id === second) : undefined;
      const spawn = scene?.objects.find((o) => o.role === "spawn");
      if (!scene || !jewel) return missing(second, { tab: "map" });
      return {
        ref,
        status: bySceneRevision,
        label: jewel.name,
        // Recomputed from the current geometry every time it is shown.
        item: {
          kind: "route",
          jewel,
          route: spawn ? fastestRoute(scene, spawn.id, jewel.id) : null,
          speed: scene.speed,
          selectedAt: ref.at,
          reference,
        },
        open: { tab: "map", objectId: jewel.id },
      };
    }
    case "run": {
      const run = snapshotRuns(state).find((r) => r.id === first);
      if (!run) {
        return { ref, status: "not-loaded", label: first, item: null, open: { tab: "checks" } };
      }
      const now =
        state.sceneRevision === null ? "stale" : effectiveState(run, state.sceneRevision, state);
      const cause =
        state.sceneRevision === null ? null : staleCause(run, state.sceneRevision, state);
      return {
        ref,
        status: now === "stale" ? "stale" : "current",
        label: run.summary,
        item: { kind: "run", run, state: now, staleCause: cause, reference },
        open: { tab: "checks", ruleId: run.ruleId, runId: run.id },
      };
    }
    case "change": {
      const record = state.changes.find((c) => c.change.id === first);
      if (!record) return missing(first, { tab: "changes" });
      return {
        ref,
        status: bySceneRevision,
        label: record.change.title,
        item: { kind: "change", record, selectedAt: ref.at, reference },
        open: { tab: "changes" },
      };
    }
    case "event":
    case "log": {
      const playtest = state.playtests.find((p) => p.id === first);
      const index = Number(second);
      const open = { tab: "playtest" as const, playtestId: first };
      if (!playtest || !Number.isInteger(index) || index < 0 || index >= playtest.events) {
        return missing(first, open);
      }
      return {
        ref,
        status: "current",
        label: playtest.name,
        item: {
          kind: "event",
          playtest: { id: playtest.id, name: playtest.name },
          index,
          console: ref.kind === "log",
          ...(extras.event ? { event: extras.event } : {}),
          reference,
        },
        open,
      };
    }
    case "media":
    case "region": {
      const media = state.media.find((item) => item.id === first);
      const rect = ref.kind === "region" ? parseRect(second) : null;
      if (!media || (ref.kind === "region" && !rect)) return missing(first, { tab: "demo" });
      return {
        ref,
        status: "current",
        label: media.name,
        item: rect
          ? { kind: "region", media, rect, reference }
          : { kind: "media", media, reference },
        open: { tab: "demo" },
      };
    }
    case "memory": {
      const entry = state.memory.find((e) => e.id === first);
      if (!entry) return missing(first, { tab: "memory" });
      if (entry.status === "forgotten") {
        return { ref, status: "forgotten", label: entry.kind, item: null, open: { tab: "memory" } };
      }
      return {
        ref,
        status: entry.provenance.updatedAt === ref.at ? "current" : "stale",
        label: inlineData(entry.text, 80),
        item: { kind: "memory", entry, reference },
        open: { tab: "memory" },
      };
    }
  }
}

export type NightshiftAskAction = "explain" | "code" | "break" | "test";

const NOUNS: Record<NightshiftRefKind, string> = {
  object: "the object",
  route: "the route to",
  run: "the check result",
  change: "the change",
  event: "the playtest moment in",
  log: "the console error in",
  media: "the media item",
  region: "the marked region of",
  memory: "the project note",
};

/** The one-line question for an action; every stored string in it is quoted on one line. */
function askQuestion(action: NightshiftAskAction, target: ResolvedRef) {
  const subject = `${NOUNS[target.ref.kind]} ${quote(target.label)}`;
  switch (action) {
    case "explain":
      return `Explain simply what ${subject} is and why it matters in the game.`;
    case "code":
      // The agent searches the scripts; Nightshift never reads them itself.
      return target.studioPath === undefined
        ? `Show the code responsible for ${subject}. Read only: do not change anything.`
        : `Find the scripts that reference the instance path ${quote(target.studioPath, 1000)} (${subject}) and show the relevant code. Read only: do not change anything.`;
    case "break":
      return `What could break if ${subject} changed? List the risks and how to check each one.`;
    case "test":
      return `How should I test ${subject}? Give the steps and the result that would show it works.`;
  }
}

/** `<one-line question>`, a blank line, then the context block. */
export const askPrompt = (action: NightshiftAskAction, target: ResolvedRef, block: string) =>
  `${askQuestion(action, target)}\n\n${block}`;
