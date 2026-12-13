import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  NIGHTSHIFT_SCHEMA_VERSION,
  ProjectId,
  ThreadId,
  type NightshiftProjectState,
  type NightshiftStudioState,
} from "@t3tools/contracts";
import { runChecks } from "@t3tools/shared/nightshift/checks";
import { sceneFromFixture, ZOO_SAMPLE_FIXTURE } from "@t3tools/shared/nightshift/fixture";
import { recommend } from "@t3tools/shared/nightshift/recommend";
import { sceneRevision } from "@t3tools/shared/nightshift/revision";
import * as Result from "effect/Result";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { toastManager } from "../ui/toast";
import type { NightshiftCommands } from "./NightshiftCommandButton";
import { NightshiftInspector } from "./NightshiftPanel";

const NOW = "2026-01-01T00:00:00.000Z";
const projectId = ProjectId.make("project");

// The sample scene measured from its geometry, the way the server builds a snapshot.
function sampleState({ targets = true } = {}): NightshiftProjectState {
  const { scene, rules: sampleRules } = Result.getOrThrow(
    sceneFromFixture(ZOO_SAMPLE_FIXTURE, { sceneId: "zoo-sample", capturedAt: NOW }),
  );
  const rules = targets ? sampleRules : sampleRules.map((rule) => ({ ...rule, params: {} }));
  let next = 0;
  const runs = runChecks(scene, rules, { now: NOW, newId: () => `run-${(next += 1)}` });
  const revision = sceneRevision(scene);
  const { recommendations, hiddenCount } = recommend({
    focus: "demo-tonight",
    scene,
    sceneRevision: revision,
    rules,
    runs,
    changes: [],
    overrides: {},
    problems: [],
    now: NOW,
  });
  return {
    enabled: true,
    project: {
      schemaVersion: NIGHTSHIFT_SCHEMA_VERSION,
      enabled: true,
      name: "After Hours",
      focus: "demo-tonight",
      activeSceneId: scene.id,
      createdAt: NOW,
      updatedAt: NOW,
    },
    scene,
    sceneRevision: revision,
    rules,
    runs,
    changes: [],
    recommendations,
    hiddenRecommendationCount: hiddenCount,
    hiddenRecommendations: [],
    overrides: {},
    restoreBoundary: "Nothing to restore yet.",
    problems: [],
    studio: {
      status: "not-configured",
      studios: [],
      bindingStatus: "none",
      capabilities: (
        [
          "reading",
          "selection",
          "script inspection",
          "screenshots",
          "play control",
          "multiplayer",
          "device and network simulation",
          "profiling",
          "saving",
          "undo",
        ] as const
      ).map((capability) => ({
        capability,
        support: "unknown" as const,
        tools: [],
        verified: false,
        note: "Unknown until connected.",
      })),
      liveVerified: false,
    },
    lease: null,
    latestByCheck: [],
    designReferences: [],
    invalidations: [],
    baselines: [],
    briefAvailable: false,
    scenarios: [],
    playtests: [],
    media: [],
    mediaFolder: "",
    demo: { checklist: [], runSheet: { rows: [], resetSteps: "" }, drafts: "", include: [] },
    memory: [],
    memoryOmitted: 0,
    contextLog: [],
    changeEvidence: [],
    evidenceRuns: [],
    scenes: [],
    views: null,
    recommendationsOmitted: 0,
  };
}

const renderInspector = (
  state: NightshiftProjectState,
  commands: Partial<NightshiftCommands> = {},
) =>
  render(
    <NightshiftInspector
      threadRef={scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("thread"))}
      environmentId={EnvironmentId.make("environment")}
      projectId={projectId}
      projectName="After Hours"
      visible
      composerDraftTarget={scopeThreadRef(
        EnvironmentId.make("environment"),
        ThreadId.make("thread"),
      )}
      state={state}
      error={null}
      commands={{
        canWrite: true,
        canStartStudio: true,
        pending: null,
        run: async () => null,
        refresh: () => {},
        append: async () => true,
        ...commands,
      }}
    />,
  );

const withStudio = (patch: Partial<NightshiftStudioState>): NightshiftProjectState => {
  const state = sampleState();
  if (!state.enabled) throw new Error("expected an enabled state");
  return { ...state, studio: { ...state.studio, ...patch } };
};

const SESSION = { id: "s-1", name: "Heist", file: "Heist.rbxl", mode: "Edit" };

describe("NightshiftInspector", () => {
  it("offers only the opt-in and the disclosure to a project that is not enabled", async () => {
    await using screen = await renderInspector({ enabled: false });
    await expect
      .element(screen.getByRole("button", { name: "Enable Nightshift for this project" }))
      .toBeVisible();
    await expect
      .element(screen.getByText(/is an unofficial fork based on the T3 Code source code/))
      .toBeVisible();
    await expect.element(screen.getByRole("tablist")).not.toBeInTheDocument();
  });

  it("labels sample data and leads with the measured decision", async () => {
    await using screen = await renderInspector(sampleState());
    await expect.element(screen.getByText("SAMPLE", { exact: true })).toBeVisible();
    await expect
      .element(
        screen.getByRole("heading", {
          name: "The east jewel is reachable in 12.4 s. Your goal is at least 25 s.",
        }),
      )
      .toBeVisible();
  });

  it("picks the active scene from the scenes on record", async () => {
    const state = sampleState();
    if (!state.enabled) throw new Error("expected an enabled state");
    const run = vi.fn<NightshiftCommands["run"]>(async () => null);
    await using screen = await renderInspector(
      {
        ...state,
        scenes: [
          { id: "capture-1", venue: "Museum", source: "studio-native", sample: false },
          { id: "zoo-sample", venue: state.scene!.venue, source: "fixture", sample: true },
        ],
      },
      { run },
    );
    await userEvent.click(screen.getByRole("button", { name: /^Active scene: / }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: /Museum/ }));
    expect(run).toHaveBeenCalledWith({ type: "setActiveScene", projectId, sceneId: "capture-1" });
  });

  it("shows what is missing for an unknown check and never calls it a pass", async () => {
    await using screen = await renderInspector(sampleState());
    const unknownRows = screen.container.querySelectorAll('[data-check-state="unknown"]');
    expect(unknownRows.length).toBeGreaterThan(0);
    const vent = [...unknownRows].find((row) => row.textContent?.includes("Vent continuity"));
    expect(vent?.textContent).toContain(
      "A real crawl through each vent in both directions in Play mode",
    );
    for (const row of unknownRows) expect(row.textContent).not.toMatch(/pass/i);
  });

  it("links Today's Studio line to the Studio tab, which guesses nothing before connecting", async () => {
    await using screen = await renderInspector(sampleState());
    await userEvent.click(screen.getByRole("tab", { name: "Today" }));
    await userEvent.click(screen.getByRole("button", { name: "Studio connection: Not set up" }));
    await expect
      .element(screen.getByRole("tab", { name: "Studio" }))
      .toHaveAttribute("aria-selected", "true");
    await expect
      .element(screen.getByText("Live integration: not verified in this session"))
      .toBeVisible();
    await expect.element(screen.getByText("Set up the Studio MCP server")).toBeVisible();
    const rows = screen.container.querySelectorAll("tbody tr");
    expect(rows).toHaveLength(10);
    for (const row of rows) expect(row.textContent).toContain("Unknown until connected");
    await expect.element(screen.getByRole("button", { name: "Connect" })).toBeVisible();
  });

  it("keeps Connect unavailable, with the reason, without the host scope", async () => {
    const run = vi.fn(async () => null);
    await using screen = await renderInspector(withStudio({}), { canStartStudio: false, run });
    await userEvent.click(screen.getByRole("tab", { name: "Studio" }));
    const connect = screen.getByRole("button", { name: "Connect" });
    await expect.element(connect).toHaveAttribute("aria-disabled", "true");
    // The browser driver refuses to click an aria-disabled control, so the click is sent directly.
    (connect.element() as HTMLElement).click();
    expect(run).not.toHaveBeenCalled();
  });

  it("asks before letting the path script run, and shows the script", async () => {
    const run = vi.fn(async () => null);
    await using screen = await renderInspector(withStudio({}), { run });
    await userEvent.click(screen.getByRole("tab", { name: "Studio" }));
    const toggle = screen.getByRole("switch", {
      name: "Let Nightshift run its own path-measuring script in the game place",
    });
    // Below the panel's fold, where the driver will not scroll to; the click is sent directly.
    (toggle.element() as HTMLElement).click();
    await expect
      .element(
        screen.getByText(
          "This runs a fixed script in Studio that reads the map and computes paths. It creates, changes and saves nothing.",
        ),
      )
      .toBeVisible();
    expect(run).not.toHaveBeenCalled();
    (
      screen.getByRole("button", { name: "Allow the path script" }).element() as HTMLElement
    ).click();
    expect((run.mock.calls as unknown[][])[0]?.[0]).toEqual({
      type: "setPathScript",
      projectId,
      allow: true,
    });
    expect(screen.container.ownerDocument.body.textContent).toContain(
      "PathfindingService:CreatePath",
    );
  });

  it("does not offer to read a binding whose place changed, and offers Rebind", async () => {
    await using screen = await renderInspector(
      withStudio({
        status: "connected",
        studios: [{ ...SESSION, name: "Gallery" }],
        binding: { studioId: "s-1", name: "Heist", file: "Heist.rbxl", boundAt: NOW },
        bindingStatus: "mismatch",
      }),
    );
    await userEvent.click(screen.getByRole("tab", { name: "Studio" }));
    await expect.element(screen.getByText("Bound, place changed")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Rebind" })).toBeVisible();
    await expect
      .element(screen.getByText("Reads the Edit data model under Workspace."))
      .not.toBeInTheDocument();
    expect(screen.container.textContent).not.toMatch(/Bound(?!, place changed)/);
  });

  it("moves focus and selection to the next tab with ArrowRight", async () => {
    await using screen = await renderInspector(sampleState());
    const today = screen.getByRole("tab", { name: "Today" });
    await userEvent.click(today);
    await userEvent.keyboard("{ArrowRight}");
    const checks = screen.getByRole("tab", { name: "Checks" });
    await expect.element(checks).toHaveAttribute("aria-selected", "true");
    await expect.element(checks).toHaveFocus();
    await expect.element(today).toHaveAttribute("tabindex", "-1");
  });

  it("shows the Checks tab by area with honest labels, and records an observation as data", async () => {
    const state = sampleState();
    if (!state.enabled) throw new Error("expected an enabled state");
    const vent = state.runs.find((run) => run.ruleId === "vent-continuity")!;
    const recorded = {
      ...vent,
      id: "user-run",
      state: "pass" as const,
      recordedBy: "user" as const,
      source: "manual-import" as const,
      environment: "Phone test",
      environmentDetail: { device: "Phone A", emulator: true },
      noEvidenceAcknowledged: true as const,
      summary: "Crawled both ways.",
      missing: [],
    };
    const run = vi.fn(async () => null);
    const sections = [{ anchor: "goals", title: "Goals", level: 2, line: 3 }];
    const older = {
      id: "aaaaaaaaaaaa",
      name: "brief.md",
      sha256: "a".repeat(64),
      importedAt: NOW,
      sections,
    };
    const newer = {
      ...older,
      id: "bbbbbbbbbbbb",
      sha256: "b".repeat(64),
      importedAt: "2026-02-01T00:00:00.000Z",
    };
    const rules = state.rules.map((rule) =>
      rule.id === "vent-continuity"
        ? { ...rule, designGoal: { ...rule.designGoal, ref: "design:aaaaaaaaaaaa#goals" } }
        : rule,
    );
    await using screen = await renderInspector(
      {
        ...state,
        rules,
        latestByCheck: [recorded, ...state.runs],
        briefAvailable: true,
        designReferences: [older, newer],
      },
      { run },
    );
    await userEvent.click(screen.getByRole("tab", { name: "Checks" }));
    await expect.element(screen.getByRole("heading", { name: "Routes and timing" })).toBeVisible();
    await expect
      .element(screen.getByRole("heading", { name: "Vents and guard play" }))
      .toBeVisible();
    await expect.element(screen.getByText("No evidence attached").first()).toBeVisible();
    await expect
      .element(screen.getByText("Emulator: cannot prove phone performance").first())
      .toBeVisible();
    await expect.element(screen.getByText("Manual").first()).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Import as design reference" }))
      .toBeVisible();
    await expect.element(screen.getByText("brief.md › Goals", { exact: true })).toBeVisible();
    await userEvent.click(screen.getByText("Where is this stored?").first());
    await expect.element(screen.getByText(/\.md:3$/).first()).toBeVisible();
    await expect
      .element(
        screen.getByText("A newer version of this design reference was imported", { exact: false }),
      )
      .toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Mark scripts changed" }));
    expect(run.mock.calls[0]).toEqual([
      expect.objectContaining({ type: "invalidate", dependency: "scripts" }),
    ]);
  });

  it("shows a launch item with its why line, a plain docs link and the static check label", async () => {
    const state = sampleState();
    if (!state.enabled) throw new Error("expected an enabled state");
    const rule = {
      id: "launch-invite-prompt",
      kind: "launch-readiness" as const,
      title: "Invite prompt",
      designGoal: { text: "Playing with friends is a ranking signal." },
      params: { launchItem: "invite-prompt" },
      enabled: true,
    };
    const { estimateKind: _e, value: _v, target: _t, subjectId: _s, ...base } = state.runs[0]!;
    const found = {
      ...base,
      id: "launch-run",
      ruleId: rule.id,
      state: "pass" as const,
      method: "static" as const,
      environment: "Project scripts",
      summary: "Found in src/Invite.luau:2 (1 match in 1 Luau file on disk): <b>x</b>.",
      missing: [],
    };
    await using screen = await renderInspector({
      ...state,
      rules: [...state.rules, rule],
      latestByCheck: [found, ...state.runs],
    });
    await userEvent.click(screen.getByRole("tab", { name: "Checks" }));
    await expect.element(screen.getByRole("heading", { name: "Launch" })).toBeVisible();
    await expect
      .element(screen.getByText("Playing with friends is a ranking signal.", { exact: false }))
      .toBeVisible();
    const docs = screen.getByRole("link", { name: "Roblox docs" });
    await expect
      .element(docs)
      .toHaveAttribute(
        "href",
        "https://create.roblox.com/docs/production/promotion/invite-prompts",
      );
    await expect.element(docs).toHaveAttribute("rel", "noreferrer noopener");
    await expect
      .element(screen.getByText("Static code check: the call exists, not proof it runs").first())
      .toBeVisible();
    // Script text is shown as text, never as markup.
    await expect.element(screen.getByText("<b>x</b>", { exact: false })).toBeVisible();
  });

  it("opens the Checks tab at the target field from a rule with no target", async () => {
    await using screen = await renderInspector(sampleState({ targets: false }));
    await userEvent.click(screen.getByRole("tab", { name: "Today" }));
    await userEvent.click(screen.getByRole("button", { name: "Set a target" }).first());
    await expect
      .element(screen.getByRole("tab", { name: "Checks" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByRole("spinbutton", { name: "At least (s)" })).toHaveFocus();
  });

  it("shows who holds Studio writes, says it is advisory, and releases it", async () => {
    const state = sampleState();
    if (!state.enabled) throw new Error("expected an enabled state");
    const run = vi.fn(async () => null);
    await using screen = await renderInspector(
      {
        ...state,
        lease: {
          threadId: ThreadId.make("thread-alpha"),
          threadTitle: "Alpha",
          acquiredAt: NOW,
          expiresAt: "2026-01-01T00:30:00.000Z",
        },
      },
      { run },
    );
    await expect.element(screen.getByText(/^Studio writes:/).first()).toBeVisible();
    await expect.element(screen.getByText("Alpha", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByText("Agents are asked to hold this before changing the place"))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Release" }));
    expect(run).toHaveBeenCalledWith({
      type: "studioLease",
      projectId,
      action: "release",
      threadId: ThreadId.make("thread-alpha"),
    });
  });

  it("turns a recommendation into a draft in the composer, sending nothing", async () => {
    const target = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("thread"));
    const run = vi.fn(async () => null);
    await using screen = await renderInspector(sampleState(), { run });
    // The panel remembers the last tab per thread; the task starts from Today.
    await userEvent.click(screen.getByRole("tab", { name: "Today" }));
    await userEvent.click(screen.getByRole("button", { name: "Turn into a task" }).first());
    const request = screen.getByRole("textbox", { name: "Request" });
    await expect
      .element(request)
      .toHaveValue(expect.stringMatching(/Reply with a plan\. Change nothing\.$/));
    await userEvent.click(screen.getByText("Bounded", { exact: true }));
    await expect
      .element(request)
      .toHaveValue(expect.stringMatching(/Stop at the first stop condition\.$/));
    // Base UI's modal layer sits over the footer in the test frame, so press it from the keyboard.
    (
      screen.getByRole("button", { name: "Add to this thread's composer" }).element() as HTMLElement
    ).focus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(useComposerDraftStore.getState().getComposerDraft(target)?.prompt).toContain(
        "Stop at the first stop condition.",
      ),
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("asks about a selected check: preview, then add the question and log it", async () => {
    const target = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("thread"));
    // Another command is in flight: the record is an independent append, sent anyway.
    const run = vi.fn(async () => null);
    const append = vi.fn(async () => false);
    await using screen = await renderInspector(sampleState(), {
      run,
      append,
      pending: { type: "runChecks", projectId },
    });
    using toast = vi.spyOn(toastManager, "add");
    await userEvent.click(screen.getByRole("tab", { name: "Today" }));
    await userEvent.click(
      screen.getByRole("button", { name: /^Ask about The east jewel is reachable/ }).first(),
    );
    const bar = screen.getByRole("region", { name: "Ask about this" });
    await expect.element(bar.getByText("Check result")).toBeVisible();
    await userEvent.click(bar.getByRole("button", { name: "What could break?" }));
    const preview = screen.getByLabelText("Preview of the question");
    await expect.element(preview).toBeVisible();
    const text = preview.element().textContent ?? "";
    expect(text.split("\n")[0]).toBe(
      'What could break if the check result "The east jewel is reachable in 12.4 s. Your goal is at least 25 s." changed? List the risks and how to check each one.',
    );
    expect(text).toContain("SAMPLE DATA");
    expect(text).toMatch(/reference: ns:run\/run-1@/);
    // Base UI's modal layer sits over the footer in the test frame, so press it from the keyboard.
    (screen.getByRole("button", { name: "Add to composer" }).element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(useComposerDraftStore.getState().getComposerDraft(target)?.prompt).toContain(
        "What could break if the check result",
      ),
    );
    expect(run).not.toHaveBeenCalled();
    expect(append).toHaveBeenCalledWith({
      type: "recordContext",
      projectId,
      entries: [
        {
          reference: expect.stringMatching(/^ns:run\/run-1@/),
          label: "The east jewel is reachable in 12.4 s. Your goal is at least 25 s.",
          threadId: ThreadId.make("thread"),
        },
      ],
    });
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Added to the thread, but not recorded in Recent context",
        }),
      ),
    );
  });

  it("shows the demo honestly: nothing posted, no tick counted, media named by truth", async () => {
    const state = sampleState();
    if (!state.enabled) throw new Error("expected an enabled state");
    const plan = {
      id: "m-plan",
      file: "m-plan.png",
      name: "plan.png",
      kind: "screenshot" as const,
      truth: "simulation" as const,
      importedAt: NOW,
      sizeBytes: 10,
      sha256: "a".repeat(64),
      markers: [],
    };
    const item = { nextCapture: "Capture it", gameplay: true };
    await using screen = await renderInspector({
      ...state,
      media: [plan],
      demo: {
        checklist: [
          {
            item: { ...item, id: "tiger", label: "Tiger tell", evidence: [], ticked: true },
            status: "missing",
          },
          {
            item: {
              ...item,
              id: "grille",
              label: "Grille slam",
              evidence: [{ kind: "media", ref: "m-plan" }],
            },
            status: "not-gameplay",
          },
        ],
        runSheet: { rows: [], resetSteps: "" },
        drafts: "",
        include: [],
      },
    });
    await userEvent.click(screen.getByRole("tab", { name: "Demo" }));
    await expect
      .element(screen.getByText(/Nightshift never posts anywhere and holds no audience metrics/))
      .toBeVisible();
    await expect
      .element(screen.getByText("Footage ready: 0/2 items. Retention is unknown."))
      .toBeVisible();
    await expect.element(screen.getByText("Ticked without evidence")).toBeVisible();
    await expect.element(screen.getByText("Not gameplay evidence")).toBeVisible();
    await expect.element(screen.getByText(/“plan\.png” · Simulation/).first()).toBeVisible();
    // Every demo moment without a marked clip says so.
    await expect.poll(() => screen.getByText("Missing", { exact: true }).all().length).toBe(5);
  });
});
