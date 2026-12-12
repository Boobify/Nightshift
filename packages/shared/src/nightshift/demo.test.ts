import type { NightshiftChecklistItem, NightshiftMediaItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildManifest,
  checklistMarkdown,
  checklistStatus,
  contactSheetHtml,
  markerLinks,
  referencedMedia,
  runSheetMarkdown,
  runSheetTotal,
  STARTER_CHECKLIST,
  type EvidenceLookup,
} from "./demo.ts";

const media = (
  id: string,
  truth: NightshiftMediaItem["truth"],
  extra: Partial<NightshiftMediaItem> = {},
): NightshiftMediaItem => ({
  id,
  file: `${id}.png`,
  name: `${id}.png`,
  kind: "screenshot",
  truth,
  importedAt: "2026-12-12T10:00:00.000Z",
  sizeBytes: 10,
  sha256: "a".repeat(64),
  markers: [],
  ...extra,
});

const lookup: EvidenceLookup = {
  runState: (id) =>
    ({ "run-pass": "pass", "run-stale": "stale", "run-fail": "fail", "run-sim": "pass" })[
      id
    ] as never,
  runIsGameplay: (id) => id !== "run-sim",
  playtest: (id) =>
    ({
      "pt-passed": { status: "passed", sceneRevision: "rev-now" },
      "pt-failed": { status: "failed", sceneRevision: "rev-now" },
      "pt-old": { status: "passed", sceneRevision: "rev-old" },
      "pt-no-scene": { status: "passed", sceneRevision: null },
    })[id] as never,
  mediaTruth: (id) =>
    ({
      "m-game": "actual-gameplay",
      "m-sim": "simulation",
      "m-concept": "concept",
      "m-draft": "draft-copy",
    })[id] as never,
  currentRevision: "rev-now",
};

const item = (
  evidence: NightshiftChecklistItem["evidence"],
  extra: Partial<NightshiftChecklistItem> = {},
): NightshiftChecklistItem => ({
  id: "grille",
  label: "Grille slam",
  nextCapture: "Capture a guard slamming a grille",
  gameplay: true,
  evidence,
  ...extra,
});

describe("checklistStatus", () => {
  it("never ticks an item without evidence, whatever the person ticked", () => {
    expect(checklistStatus(item([]), lookup)).toBe("missing");
    expect(checklistStatus(item([], { ticked: true }), lookup)).toBe("missing");
    // A link to something that no longer exists is no evidence either.
    expect(checklistStatus(item([{ kind: "run", ref: "gone" }]), lookup)).toBe("missing");
  });

  it("says exactly why linked evidence does not count", () => {
    expect(checklistStatus(item([{ kind: "run", ref: "run-stale" }]), lookup)).toBe("stale");
    expect(checklistStatus(item([{ kind: "run", ref: "run-fail" }]), lookup)).toBe("did-not-pass");
    expect(checklistStatus(item([{ kind: "playtest", ref: "pt-failed" }]), lookup)).toBe(
      "did-not-pass",
    );
    expect(checklistStatus(item([{ kind: "media", ref: "m-sim" }]), lookup)).toBe("not-gameplay");
    expect(checklistStatus(item([{ kind: "media", ref: "m-concept" }]), lookup)).toBe(
      "not-gameplay",
    );
  });

  it("is ready when one link is a pass, a passed playtest or gameplay footage", () => {
    expect(checklistStatus(item([{ kind: "run", ref: "run-pass" }]), lookup)).toBe("ready");
    // A computed or sample pass is not gameplay evidence for a gameplay item.
    expect(checklistStatus(item([{ kind: "run", ref: "run-sim" }]), lookup)).toBe("not-gameplay");
    expect(
      checklistStatus(item([{ kind: "run", ref: "run-sim" }], { gameplay: false }), lookup),
    ).toBe("ready");
    expect(checklistStatus(item([{ kind: "playtest", ref: "pt-passed" }]), lookup)).toBe("ready");
    expect(
      checklistStatus(
        item([
          { kind: "media", ref: "m-sim" },
          { kind: "media", ref: "m-game" },
        ]),
        lookup,
      ),
    ).toBe("ready");
  });

  it("reads a passed playtest from another scene revision, or none, as stale", () => {
    expect(checklistStatus(item([{ kind: "playtest", ref: "pt-old" }]), lookup)).toBe("stale");
    expect(checklistStatus(item([{ kind: "playtest", ref: "pt-no-scene" }]), lookup)).toBe("stale");
  });

  it("lets draft copy, but never a concept or a simulation, prove a written item", () => {
    const written = (ref: string) =>
      checklistStatus(item([{ kind: "media", ref }], { gameplay: false }), lookup);
    expect(written("m-draft")).toBe("ready");
    expect(written("m-game")).toBe("ready");
    expect(written("m-concept")).toBe("not-gameplay");
    expect(written("m-sim")).toBe("not-gameplay");
    // A gameplay item takes only gameplay footage.
    expect(checklistStatus(item([{ kind: "media", ref: "m-draft" }]), lookup)).toBe("not-gameplay");
  });

  it("starts with the nine demo items, each with a next capture", () => {
    expect(STARTER_CHECKLIST).toHaveLength(9);
    expect(
      STARTER_CHECKLIST.every((i) => i.nextCapture.length > 0 && i.evidence.length === 0),
    ).toBe(true);
  });
});

describe("runSheetTotal", () => {
  const row = (seconds: number) => ({
    seconds,
    startingState: "",
    inputs: "",
    audienceSees: "",
    otherPlayer: "",
    recovery: "",
  });

  it("adds the rows and warns only past 90 seconds", () => {
    expect(runSheetTotal({ rows: [row(30), row(60)], resetSteps: "" })).toEqual({
      seconds: 90,
      over: false,
    });
    expect(runSheetTotal({ rows: [row(30), row(60.5)], resetSteps: "" })).toEqual({
      seconds: 90.5,
      over: true,
    });
    expect(runSheetTotal({ rows: [], resetSteps: "" })).toEqual({ seconds: 0, over: false });
  });

  it("writes the run sheet with its total, reset steps and fallback take", () => {
    const text = runSheetMarkdown(
      { rows: [row(95)], resetSteps: "Rejoin both accounts", fallbackMediaId: "m-game" },
      [media("m-game", "actual-gameplay", { name: "take.mp4" })],
    );
    expect(text).toContain("Total: 95 s");
    expect(text).toContain("over the 90 s budget");
    expect(text).toContain("Rejoin both accounts");
    expect(text).toContain('Fallback take: "take.mp4" (Actual gameplay)');
  });
});

describe("markerLinks", () => {
  it("links each demo moment to the first media item marked with it, or none", () => {
    const links = markerLinks([
      media("m-1", "actual-gameplay", { markers: [{ label: "Tiger", atSeconds: 12 }] }),
      media("m-2", "simulation", { markers: [{ label: "Tiger", atSeconds: 3 }] }),
    ]);
    expect(links.map((l) => [l.label, l.media?.id ?? null, l.atSeconds ?? null])).toEqual([
      ["Fish feint", null, null],
      ["Grille slam", null, null],
      ["Tiger", "m-1", 12],
      ["Van escape", null, null],
    ]);
  });
});

describe("handoff documents", () => {
  const checklist = [
    { item: item([{ kind: "media", ref: "m-game" }]), status: "ready" as const },
    {
      item: item([], { id: "tiger", label: "Tiger tell", ticked: true }),
      status: "missing" as const,
    },
    {
      item: item([{ kind: "run", ref: "run-stale" }], { id: "van", label: "Van escape" }),
      status: "stale" as const,
    },
  ];

  it("lists the checklist with each item's reason and the tick without evidence", () => {
    const text = checklistMarkdown(checklist);
    expect(text).toContain("Footage ready: 1/3 items. Retention is unknown.");
    expect(text).toContain("- [x] Grille slam: Ready");
    expect(text).toContain("- [ ] Tiger tell: Missing (Ticked without evidence)");
    expect(text).toContain("- [ ] Van escape: Evidence is stale");
  });

  it("builds a static contact sheet that only references copied files by relative path", () => {
    const html = contactSheetHtml([
      media("m-1", "actual-gameplay", {
        name: '<img src=x onerror="alert(1)">',
        capturedAt: "2026-12-11T21:00:00.000Z",
      }),
      media("m-2", "concept"),
    ]);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toContain("<img src=x");
    expect(html).not.toMatch(/https?:/);
    expect(html).toContain('src="media/m-1.png"');
    expect(html).toContain("Actual gameplay");
    expect(html).toContain("Captured 2026-12-11T21:00:00.000Z");
    expect(html).toContain("Concept");
    expect(html).toContain("Capture time unknown");
  });

  it("lists every file and says explicitly what is missing", () => {
    const manifest = buildManifest({
      exportedAt: "2026-12-12T12:00:00.000Z",
      project: "After Hours",
      sceneRevision: "0123456789abcdef",
      files: [
        { path: "runsheet.md", sizeBytes: 5, sha256: "b".repeat(64), modifiedAt: "x" },
        {
          path: "media/m-game.png",
          sizeBytes: 10,
          sha256: "a".repeat(64),
          mediaId: "m-game",
          truth: "actual-gameplay",
          importedAt: "2026-12-12T10:00:00.000Z",
        },
      ],
      checklist,
      media: [media("m-game", "actual-gameplay", { markers: [{ label: "Tiger", atSeconds: 4 }] })],
      runSheet: { rows: [], resetSteps: "" },
      extraMissing: [
        { what: "media-file", label: "m-lost", reason: "The file is not in .nightshift/media." },
      ],
      notIncluded: [media("m-spare", "concept")],
    });
    expect(manifest.notIncluded).toEqual([
      { mediaId: "m-spare", name: "m-spare.png", truth: "concept" },
    ]);
    expect(manifest.files.map((f) => f.path)).toEqual(["media/m-game.png", "runsheet.md"]);
    expect(manifest.missing).toEqual([
      { what: "checklist-item", label: "Tiger tell", reason: "Missing (Ticked without evidence)" },
      { what: "checklist-item", label: "Van escape", reason: "Evidence is stale" },
      { what: "clip-marker", label: "Fish feint", reason: "No media item has this marker." },
      { what: "clip-marker", label: "Grille slam", reason: "No media item has this marker." },
      { what: "clip-marker", label: "Van escape", reason: "No media item has this marker." },
      { what: "fallback-take", label: "Fallback take", reason: "No fallback take is picked." },
      { what: "media-file", label: "m-lost", reason: "The file is not in .nightshift/media." },
    ]);
    expect(manifest.posted).toBe(false);
    expect(manifest.retentionAndReach).toBe("unknown");
  });

  it("carries only the media the demo references, plus the person's picks", () => {
    const library = [
      media("m-evidence", "actual-gameplay"),
      media("m-marked", "actual-gameplay", { markers: [{ label: "Tiger" }] }),
      media("m-fallback", "actual-gameplay"),
      media("m-picked", "concept"),
      media("m-spare", "concept"),
    ];
    const picked = referencedMedia(
      {
        checklist: [{ item: item([{ kind: "media", ref: "m-evidence" }]), status: "ready" }],
        runSheet: { rows: [], resetSteps: "", fallbackMediaId: "m-fallback" },
        include: ["m-picked"],
      },
      library,
    );
    expect([...picked].sort()).toEqual(["m-evidence", "m-fallback", "m-marked", "m-picked"]);
  });
});
