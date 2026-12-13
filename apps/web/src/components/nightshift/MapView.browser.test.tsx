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
import { assignLabels, planViews } from "@t3tools/shared/nightshift/sceneViews";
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

const commands = {
  canWrite: true,
  canStartStudio: true,
  pending: null,
  run: async () => null,
  refresh: () => {},
  append: async () => true,
};

function renderMap(state: NightshiftEnabledState, thread: string) {
  const ref = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make(thread));
  return render(
    <MapView
      state={state}
      projectId={ProjectId.make("project")}
      projectKey="environment:project"
      threadRef={ref}
      visible
      composerDraftTarget={ref}
      commands={commands}
      openTab={() => {}}
    />,
  );
}

// The sample's geometry as if Studio had captured it, with pictures of an older revision.
function picturedState(): NightshiftEnabledState {
  const state = sampleState();
  const scene = { ...state.scene!, sample: false, source: "studio-native" as const };
  const top = planViews(scene.objects, 70)[0]!;
  return {
    ...state,
    scene,
    views: {
      folder: "C:/game/.nightshift/scenes/zoo-sample/views/older",
      manifest: {
        schemaVersion: 1,
        sceneId: scene.id,
        sceneRevision: "older",
        capturedAt: NOW,
        studioId: "s-1",
        projection: "computed",
        fieldOfViewSource: "assumed",
        topDown: "screen-up is world -Z (north), screen-right is world +X (east)",
        views: [
          {
            name: "top",
            file: "top.jpg",
            cameraPosition: [...top.position],
            lookAt: [...top.lookAt],
            fieldOfView: 70,
            width: 160,
            height: 100,
            sizeBytes: 10,
          },
        ],
        labels: assignLabels(scene.objects, []),
      },
    },
  };
}

describe("MapView pictures", () => {
  it("says a sample has no pictures", async () => {
    await using screen = await renderMap(sampleState(), "map-pictures-sample");
    await screen.getByRole("button", { name: "Picture" }).click();
    await expect
      .element(screen.getByText("Pictures need a place captured from Studio"))
      .toBeVisible();
  });

  it("says how to take pictures when there are none", async () => {
    const state = picturedState();
    await using screen = await renderMap({ ...state, views: null }, "map-pictures-empty");
    await screen.getByRole("button", { name: "Picture" }).click();
    await expect.element(screen.getByText("No pictures yet")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Capture views" })).toBeVisible();
    await expect
      .element(screen.getByText("Pictures need the Studio window visible on screen."))
      .toBeVisible();
  });

  it("numbers the objects over the picture and selects them like the plan", async () => {
    await using screen = await renderMap(picturedState(), "map-pictures");
    const picture = screen.getByRole("button", { name: "Picture" });
    (picture.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(picture).toHaveAttribute("aria-pressed", "true");
    await expect
      .element(screen.getByText("Label positions are computed, not read from Studio"))
      .toBeVisible();
    await expect.element(screen.getByText("STALE", { exact: true })).toBeVisible();

    const mark = screen.getByRole("button", { name: /^Number \d+: the east jewel, Jewel$/ });
    await expect.element(mark).toBeVisible();
    (mark.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(mark).toHaveAttribute("aria-pressed", "true");
    await expect.element(screen.getByRole("heading", { name: "the east jewel" })).toBeVisible();
  });
});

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

describe("MapView Roblox pathfinding", () => {
  it("draws the measured path apart from the straight line, with its length and time", async () => {
    const state = sampleState();
    // The sample's objects as a Studio capture with no walkable graph.
    const scene = { ...state.scene!, sample: false, source: "studio-native" as const, edges: [] };
    const revision = sceneRevision(scene);
    const run = {
      id: "r-path",
      ruleId: "earliest-pickup",
      sceneId: scene.id,
      sceneRevision: revision,
      subjectId: "east",
      state: "pass" as const,
      method: "simulated" as const,
      estimateKind: "pathfinding" as const,
      value: 30,
      walkSpeed: 16,
      geometryDigest: "4-00000001-00000002",
      path: [
        [0, 0, 0],
        [40, 0, 80],
        [60, 0, 60],
      ] as Array<[number, number, number]>,
      environment: "Offline scene graph",
      source: "studio-native" as const,
      sample: false,
      startedAt: NOW,
      finishedAt: NOW,
      summary: "",
      missing: [],
      recordedBy: "rule" as const,
    };
    await using screen = await renderMap(
      { ...state, scene, sceneRevision: revision, latestByCheck: [run] },
      "map-pathfinding",
    );
    const pickup = scene.objects.find((o) => o.id === "east")?.pickupSeconds ?? 0;
    const seconds = (30 - pickup).toFixed(1);
    await expect
      .element(
        screen.getByText(
          new RegExp(`Roblox pathfinding to .*: [0-9.]+ studs, ${seconds} s at 16 studs/s`),
        ),
      )
      .toBeVisible();
    expect(
      screen.container.querySelector("polyline")?.getAttribute("points")?.split(" "),
    ).toHaveLength(3);
    expect(screen.container.textContent).toContain(`Roblox pathfinding: ${seconds} s`);
  });
});
