import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  NIGHTSHIFT_SCHEMA_VERSION,
  ProjectId,
  ThreadId,
  type NightshiftProjectState,
} from "@t3tools/contracts";
import { runChecks } from "@t3tools/shared/nightshift/checks";
import { sceneFromFixture, ZOO_SAMPLE_FIXTURE } from "@t3tools/shared/nightshift/fixture";
import { recommend } from "@t3tools/shared/nightshift/recommend";
import { sceneRevision } from "@t3tools/shared/nightshift/revision";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { NightshiftInspector } from "./NightshiftPanel";

const NOW = "2026-01-01T00:00:00.000Z";
const projectId = ProjectId.make("project");

// The sample scene measured from its geometry, the way the server builds a snapshot.
function sampleState(): NightshiftProjectState {
  const { scene, rules } = Result.getOrThrow(
    sceneFromFixture(ZOO_SAMPLE_FIXTURE, { sceneId: "zoo-sample", capturedAt: NOW }),
  );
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
  };
}

const renderInspector = (state: NightshiftProjectState) =>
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
      commands={{ canWrite: true, pending: null, run: async () => null, refresh: () => {} }}
    />,
  );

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

  it("moves focus and selection to the next tab with ArrowRight", async () => {
    await using screen = await renderInspector(sampleState());
    const today = screen.getByRole("tab", { name: "Today" });
    await userEvent.click(today);
    await userEvent.keyboard("{ArrowRight}");
    const map = screen.getByRole("tab", { name: "Map" });
    await expect.element(map).toHaveAttribute("aria-selected", "true");
    await expect.element(map).toHaveFocus();
    await expect.element(today).toHaveAttribute("tabindex", "-1");
  });
});
