import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  NIGHTSHIFT_SCHEMA_VERSION,
  NightshiftProjectState,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { sceneFromFixture, ZOO_SAMPLE_FIXTURE } from "@t3tools/shared/nightshift/fixture";
import { sceneRevision } from "@t3tools/shared/nightshift/revision";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { MapView } from "./MapView";
import type { NightshiftEnabledState } from "./NightshiftPanel";

const NOW = "2026-01-01T00:00:00.000Z";
// Decoded like the wire state, so defaults the schema adds are filled in.
const decodeState = Schema.decodeSync(NightshiftProjectState);

function sampleState(): NightshiftEnabledState {
  const { scene, rules } = Result.getOrThrow(
    sceneFromFixture(ZOO_SAMPLE_FIXTURE, { sceneId: "zoo-sample", capturedAt: NOW }),
  );
  const state = decodeState({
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
    sceneRevision: sceneRevision(scene),
    rules,
    runs: [],
    changes: [],
    recommendations: [],
    hiddenRecommendationCount: 0,
    overrides: {},
    restoreBoundary: "Nothing to restore yet.",
    problems: [],
  });
  if (!state.enabled) throw new Error("expected an enabled state");
  return state;
}

describe("MapView", () => {
  it("marks roles guessed from a name on the plan and in the legend", async () => {
    const state = sampleState();
    const guessed = {
      ...state,
      scene: state.scene && {
        ...state.scene,
        objects: state.scene.objects.map((o) =>
          o.role === "vent" ? { ...o, roleInferred: true } : o,
        ),
      },
    };
    await using screen = await render(
      <MapView
        state={guessed}
        projectId={ProjectId.make("project")}
        projectKey="environment:project"
        threadRef={scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("map-guess"))}
        visible
        composerDraftTarget={scopeThreadRef(
          EnvironmentId.make("environment"),
          ThreadId.make("map-guess"),
        )}
        commands={{
          canWrite: true,
          canStartStudio: true,
          pending: null,
          run: async () => null,
          refresh: () => {},
          append: async () => true,
        }}
        openTab={() => {}}
      />,
    );
    await expect.element(screen.getByText("Role guessed from the name")).toBeVisible();
  });

  it("draws the sample as a sample, keeps its gaps visible and selects by keyboard", async () => {
    await using screen = await render(
      <MapView
        state={sampleState()}
        projectId={ProjectId.make("project")}
        projectKey="environment:project"
        threadRef={scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("map-thread"))}
        visible
        composerDraftTarget={scopeThreadRef(
          EnvironmentId.make("environment"),
          ThreadId.make("map-thread"),
        )}
        commands={{
          canWrite: true,
          canStartStudio: true,
          pending: null,
          run: async () => null,
          refresh: () => {},
          append: async () => true,
        }}
        openTab={() => {}}
      />,
    );
    const plan = screen.getByRole("group", { name: "Game map" });
    await expect.element(plan.getByText("SAMPLE", { exact: true })).toBeInTheDocument();
    await expect.element(plan.getByText("Estimated route (simulated): 12.4 s")).toBeInTheDocument();
    await expect.element(screen.getByText("No elevation captured", { exact: true })).toBeVisible();

    const jewel = screen.getByRole("button", { name: "Jewel: the east jewel, at 60, 60 studs" });
    (plan.element() as HTMLElement).focus();
    for (let step = 0; step < 4; step += 1) await userEvent.tab();
    await expect.element(jewel).toHaveFocus();
    await userEvent.keyboard("{Enter}");

    await expect.element(jewel).toHaveAttribute("aria-pressed", "true");
    await expect.element(screen.getByRole("heading", { name: "the east jewel" })).toBeVisible();
    await expect.element(screen.getByText("Not captured")).toBeVisible();
    await expect.element(screen.getByText("Unknown until Studio is connected.")).toBeVisible();
  });
});
