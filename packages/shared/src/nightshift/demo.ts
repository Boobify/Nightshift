import type {
  NightshiftCheckRun,
  NightshiftCheckState,
  NightshiftChecklistItem,
  NightshiftChecklistStatus,
  NightshiftDemoState,
  NightshiftMediaItem,
  NightshiftMediaTruth,
  NightshiftPlaytestStatus,
  NightshiftRunSheet,
} from "@t3tools/contracts";

import { demoStatusLine } from "./recommend.ts";

export const DEMO_BUDGET_SECONDS = 90;
const DEMO_MARKERS = ["Fish feint", "Grille slam", "Tiger", "Van escape"] as const;

const starter = (
  id: string,
  label: string,
  nextCapture: string,
  gameplay = true,
): NightshiftChecklistItem => ({ id, label, nextCapture, gameplay, evidence: [] });

/** The demo checklist a project starts with until the person saves their own. */
export const STARTER_CHECKLIST: ReadonlyArray<NightshiftChecklistItem> = [
  starter(
    "cold-join",
    "Cold join to round two proven",
    "Record a cold join on a second account through to round two",
  ),
  starter(
    "both-roles",
    "Both roles playable",
    "Record one round as the thief and one as the guard",
  ),
  starter(
    "rematch",
    "Rematch under five seconds",
    "Record the end screen through to the rematch with a visible clock",
  ),
  starter(
    "fish-feint",
    "Fish feint readable on a phone-size capture",
    "Capture the fish feint at phone resolution",
  ),
  starter("grille-slam", "Grille slam", "Capture a guard slamming a grille on a crawling thief"),
  starter("tiger-tell", "Tiger tell", "Capture the tiger's tell before it moves"),
  starter("van-escape", "Van escape", "Capture a thief reaching the van with a jewel"),
  starter(
    "fallback",
    "Fallback recording present",
    "Import one clean full take to play if the live demo fails",
  ),
  starter(
    "reset-steps",
    "Reset steps written",
    "Write the reset steps and import them as a Markdown note",
    false,
  ),
];

const TRUTH_TEXT: Record<NightshiftMediaTruth, string> = {
  "actual-gameplay": "Actual gameplay",
  simulation: "Simulation",
  "draft-copy": "Draft copy",
  concept: "Concept",
};

const CHECKLIST_STATUS_TEXT: Record<NightshiftChecklistStatus, string> = {
  ready: "Ready",
  missing: "Missing",
  stale: "Evidence is stale",
  "did-not-pass": "Evidence did not pass",
  "not-gameplay": "Not gameplay evidence",
};

/** What the evidence ids point at now; `undefined` when the record no longer exists. */
export interface EvidenceLookup {
  /** The run's effective state, staleness included. */
  readonly runState: (id: string) => NightshiftCheckState | undefined;
  /** Whether the run could prove gameplay: see `isGameplayRun`. */
  readonly runIsGameplay: (id: string) => boolean;
  readonly playtest: (
    id: string,
  ) =>
    | { readonly status: NightshiftPlaytestStatus; readonly sceneRevision: string | null }
    | undefined;
  /** The item's truth, or `undefined` when it left the library or its file is gone. */
  readonly mediaTruth: (id: string) => NightshiftMediaTruth | undefined;
  /** The active scene's revision: a playtest played on another one is stale. */
  readonly currentRevision: string | null;
}

/**
 * A run that can stand for gameplay: someone played the real build. Not sample data, measured or
 * recorded by hand, and recorded by a person, or by an agent with a value and its units.
 */
export const isGameplayRun = (
  run: Pick<NightshiftCheckRun, "sample" | "method" | "recordedBy" | "value" | "units">,
) =>
  !run.sample &&
  (run.method === "measured" || run.method === "manual") &&
  (run.recordedBy === "user" ||
    (run.recordedBy === "agent" && run.value !== undefined && run.units !== undefined));

function linkStatus(
  link: NightshiftChecklistItem["evidence"][number],
  gameplay: boolean,
  lookup: EvidenceLookup,
): NightshiftChecklistStatus {
  switch (link.kind) {
    case "run": {
      const state = lookup.runState(link.ref);
      if (state === undefined) return "missing";
      if (gameplay && !lookup.runIsGameplay(link.ref)) return "not-gameplay";
      return state === "pass" ? "ready" : state === "stale" ? "stale" : "did-not-pass";
    }
    case "playtest": {
      const playtest = lookup.playtest(link.ref);
      if (playtest === undefined) return "missing";
      if (playtest.sceneRevision === null || playtest.sceneRevision !== lookup.currentRevision) {
        return "stale";
      }
      return playtest.status === "passed" ? "ready" : "did-not-pass";
    }
    case "media": {
      const truth = lookup.mediaTruth(link.ref);
      if (truth === undefined) return "missing";
      // Written material such as reset steps may be draft copy; concepts and simulations never count.
      return truth === "actual-gameplay" || (!gameplay && truth === "draft-copy")
        ? "ready"
        : "not-gameplay";
    }
  }
}

/**
 * Ready only when a linked record exists and proves the item: a passing current run, a passed
 * playtest at the current revision, or footage labelled actual gameplay. Otherwise the first link's reason. A person's
 * tick never makes an item ready.
 */
export function checklistStatus(
  item: NightshiftChecklistItem,
  lookup: EvidenceLookup,
): NightshiftChecklistStatus {
  let reason: NightshiftChecklistStatus = "missing";
  for (const link of item.evidence) {
    const status = linkStatus(link, item.gameplay, lookup);
    if (status === "ready") return "ready";
    if (reason === "missing") reason = status;
  }
  return reason;
}

const statusText = ({ item, status }: NightshiftDemoState["checklist"][number]) =>
  status !== "ready" && item.ticked
    ? `${CHECKLIST_STATUS_TEXT[status]} (Ticked without evidence)`
    : CHECKLIST_STATUS_TEXT[status];

export function runSheetTotal(sheet: NightshiftRunSheet) {
  const seconds = sheet.rows.reduce((sum, row) => sum + row.seconds, 0);
  return { seconds, over: seconds > DEMO_BUDGET_SECONDS };
}

export interface MarkerLink {
  readonly label: (typeof DEMO_MARKERS)[number];
  readonly media?: NightshiftMediaItem;
  readonly atSeconds?: number;
}

/** Each demo moment with the first media item marked with it, or none. */
export function markerLinks(media: ReadonlyArray<NightshiftMediaItem>): MarkerLink[] {
  return DEMO_MARKERS.map((label) => {
    for (const item of media) {
      const marker = item.markers.find((m) => m.label === label);
      if (marker) {
        return {
          label,
          media: item,
          ...(marker.atSeconds === undefined ? {} : { atSeconds: marker.atSeconds }),
        };
      }
    }
    return { label };
  });
}

const oneLine = (text: string) => text.replace(/[\r\n|]+/g, " ").trim();

export function runSheetMarkdown(
  sheet: NightshiftRunSheet,
  media: ReadonlyArray<NightshiftMediaItem>,
) {
  const total = runSheetTotal(sheet);
  const fallback = media.find((m) => m.id === sheet.fallbackMediaId);
  const lines = [
    "# Demo run sheet",
    "",
    "| Time (s) | Starting state | Exact inputs | Audience sees | Other player's decision | Recovery if caught |",
    "| --- | --- | --- | --- | --- | --- |",
    ...sheet.rows.map(
      (row) =>
        `| ${row.seconds} | ${[row.startingState, row.inputs, row.audienceSees, row.otherPlayer, row.recovery].map(oneLine).join(" | ")} |`,
    ),
    "",
    `Total: ${total.seconds} s${total.over ? ` (over the ${DEMO_BUDGET_SECONDS} s budget)` : ""}`,
    "",
    "## Reset",
    "",
    sheet.resetSteps.trim() || "Missing: no reset steps are written.",
    "",
    fallback
      ? `Fallback take: ${JSON.stringify(fallback.name)} (${TRUTH_TEXT[fallback.truth]})`
      : "Fallback take: missing",
    "",
  ];
  return lines.join("\n");
}

export function checklistMarkdown(checklist: NightshiftDemoState["checklist"]) {
  return [
    "# Demo readiness checklist",
    "",
    demoStatusLine(checklist),
    "",
    ...checklist.flatMap((entry) => [
      `- [${entry.status === "ready" ? "x" : " "}] ${oneLine(entry.item.label)}: ${statusText(entry)}`,
      ...entry.item.evidence.map((link) => `  - ${link.kind} ${link.ref}`),
    ]),
    "",
    "Nightshift never posts anywhere. Retention and reach: unknown.",
    "",
  ].join("\n");
}

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );

const IMAGE_FILE = /\.(png|jpe?g|webp|gif)$/i;

/** A static page: no scripts, nothing external, only the copied files under `media/`. */
export function contactSheetHtml(media: ReadonlyArray<NightshiftMediaItem>) {
  const figures = media.map((item) => {
    const src = `media/${encodeURIComponent(item.file)}`;
    const name = escapeHtml(item.name);
    const body = IMAGE_FILE.test(item.file)
      ? `<img src="${src}" alt="${name}">`
      : `<a href="${src}">${name}</a>`;
    const captured = item.capturedAt
      ? `Captured ${escapeHtml(item.capturedAt)}`
      : "Capture time unknown";
    return `<figure>${body}<figcaption><strong>${escapeHtml(TRUTH_TEXT[item.truth])}</strong><br>${name}<br>${captured}</figcaption></figure>`;
  });
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    "<title>Contact sheet</title>",
    "<style>body{font-family:sans-serif;margin:16px}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:16px}img{width:100%;height:auto}figure{margin:0}</style>",
    "</head>",
    "<body>",
    "<h1>Contact sheet</h1>",
    "<p>Each item carries its truth label. Only actual gameplay shows the game as it plays.</p>",
    `<main>${figures.join("")}</main>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

export interface ManifestFile {
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly mediaId?: string;
  readonly truth?: NightshiftMediaTruth;
  readonly capturedAt?: string;
  readonly importedAt?: string;
  readonly modifiedAt?: string;
}

export interface ManifestMissing {
  readonly what: "checklist-item" | "clip-marker" | "fallback-take" | "media-file";
  readonly label: string;
  readonly reason: string;
}

/** The handoff's own record: every file with its hash, and everything that is not there. */
export function buildManifest(input: {
  readonly exportedAt: string;
  readonly project: string;
  readonly sceneRevision: string | null;
  readonly files: ReadonlyArray<ManifestFile>;
  readonly checklist: NightshiftDemoState["checklist"];
  readonly media: ReadonlyArray<NightshiftMediaItem>;
  readonly runSheet: NightshiftRunSheet;
  readonly extraMissing: ReadonlyArray<ManifestMissing>;
  /** Library items the handoff left out: the demo does not reference them. */
  readonly notIncluded: ReadonlyArray<NightshiftMediaItem>;
}) {
  const missing: ManifestMissing[] = [
    ...input.checklist
      .filter((entry) => entry.status !== "ready")
      .map((entry) => ({
        what: "checklist-item" as const,
        label: entry.item.label,
        reason: statusText(entry),
      })),
    ...markerLinks(input.media)
      .filter((link) => !link.media)
      .map((link) => ({
        what: "clip-marker" as const,
        label: link.label,
        reason: "No media item has this marker.",
      })),
    ...(input.media.some((m) => m.id === input.runSheet.fallbackMediaId)
      ? []
      : [
          {
            what: "fallback-take" as const,
            label: "Fallback take",
            reason: "No fallback take is picked.",
          },
        ]),
    ...input.extraMissing,
  ];
  return {
    schemaVersion: 1,
    kind: "nightshift-demo-handoff",
    exportedAt: input.exportedAt,
    project: input.project,
    sceneRevision: input.sceneRevision,
    posted: false,
    retentionAndReach: "unknown",
    files: [...input.files].sort((a, b) => a.path.localeCompare(b.path)),
    missing,
    notIncluded: input.notIncluded.map((item) => ({
      mediaId: item.id,
      name: item.name,
      truth: item.truth,
    })),
  };
}

/**
 * The media a handoff carries: checklist evidence, marked clips, the fallback take and the
 * person's own picks. The rest of the library stays out.
 */
export function referencedMedia(
  demo: Pick<NightshiftDemoState, "checklist" | "runSheet" | "include">,
  media: ReadonlyArray<NightshiftMediaItem>,
) {
  return new Set([
    ...demo.checklist.flatMap(({ item }) =>
      item.evidence.filter((link) => link.kind === "media").map((link) => link.ref),
    ),
    ...markerLinks(media).flatMap((link) => (link.media ? [link.media.id] : [])),
    ...(demo.runSheet.fallbackMediaId === undefined ? [] : [demo.runSheet.fallbackMediaId]),
    ...demo.include,
  ]);
}
