import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  NIGHTSHIFT_SCHEMA_VERSION,
  NightshiftProjectState,
  ProjectId,
  ThreadId,
  type NightshiftModelsState,
  type NightshiftModelVersion,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ModelsView } from "./ModelsView";
import type { NightshiftEnabledState } from "./NightshiftPanel";
import type { NightshiftTab } from "./nightshiftPanelStore";

const NOW = "2026-01-01T00:00:00.000Z";
const decodeState = Schema.decodeSync(NightshiftProjectState);

const MODELS: NightshiftModelsState = {
  sandbox: null,
  sandboxStatus: "none",
  folder: "C:/game/.nightshift/models",
  artDirection: "",
  generationsToday: 3,
  dailyCap: 30,
  running: 0,
  models: [],
};
const SANDBOX = { studioId: "s-2", name: "Scratch", designatedAt: NOW };
const version = (
  n: number,
  fields: Partial<NightshiftModelVersion> = {},
): NightshiftModelVersion => ({
  schemaVersion: 1,
  modelId: "m-1",
  version: n,
  basePrompt: "A guard booth",
  changes: n > 1 ? ["taller roof"] : [],
  prompt: n > 1 ? "A guard booth. Changes: taller roof" : "A guard booth",
  parameters: {},
  tool: "generate_procedural_model",
  state: "ready",
  instancePath: "Workspace.GuardBooth",
  generatedBy: "user",
  studioId: "s-2",
  startedAt: NOW,
  views: [],
  viewsNote: "No pictures: Studio did not report where the model is",
  ...fields,
});

function stateWith(models: NightshiftModelsState): NightshiftEnabledState {
  const state = decodeState({
    enabled: true,
    project: {
      schemaVersion: NIGHTSHIFT_SCHEMA_VERSION,
      enabled: true,
      name: "After Hours",
      focus: "full-rebuild",
      createdAt: NOW,
      updatedAt: NOW,
    },
    scene: null,
    sceneRevision: null,
    rules: [],
    runs: [],
    changes: [],
    recommendations: [],
    hiddenRecommendationCount: 0,
    overrides: {},
    restoreBoundary: "Nothing to restore yet.",
    problems: [],
    models,
  });
  if (!state.enabled) throw new Error("expected an enabled state");
  return state;
}

function renderModels(
  models: NightshiftModelsState,
  thread: string,
  opened: NightshiftTab[] = [],
  sent: unknown[] = [],
) {
  const ref = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make(thread));
  return render(
    <ModelsView
      state={stateWith(models)}
      projectId={ProjectId.make("project")}
      projectKey="environment:project"
      threadRef={ref}
      visible
      composerDraftTarget={ref}
      commands={{
        canWrite: true,
        canStartStudio: true,
        pending: null,
        run: async (command) => {
          sent.push(command);
          return null;
        },
        refresh: () => {},
        append: async () => true,
      }}
      openTab={(tab) => opened.push(tab)}
    />,
  );
}

describe("ModelsView", () => {
  it("asks for a sandbox first and leads to the Studio tab", async () => {
    const opened: NightshiftTab[] = [];
    await using screen = await renderModels(MODELS, "models-no-sandbox", opened);
    await expect.element(screen.getByText("No sandbox place")).toBeVisible();
    const go = screen.getByRole("button", { name: "Go to the Studio tab" });
    (go.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    expect(opened).toEqual(["studio"]);
  });

  it("shows the empty library with the limits, the cost note and the prompt before sending", async () => {
    await using screen = await renderModels(
      { ...MODELS, sandbox: SANDBOX, artDirection: "boxy" },
      "models-empty",
    );
    await expect.element(screen.getByText("No models yet. Generate one above.")).toBeVisible();
    await expect.element(screen.getByText("3 of 30 generations today")).toBeVisible();
    await expect
      .element(screen.getByText("Roblox does not publish what generation costs."))
      .toBeVisible();
    await expect
      .element(screen.getByText("Pictures need the Studio window visible on screen."))
      .toBeVisible();
    await expect
      .element(screen.getByText("Save the sandbox place in Studio to keep generated models."))
      .toBeVisible();
    await expect
      .element(screen.getByText(/Nightshift does not write to your game\./))
      .toBeVisible();
    await screen.getByLabelText("What should it be?").fill("A red barn");
    await expect.element(screen.getByText("A red barn. Art direction: boxy")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Generate in the sandbox" }))
      .toBeDisabled();
  });

  it("opens a model from the grid and shows its versions side by side", async () => {
    const entry = {
      model: {
        schemaVersion: 1 as const,
        id: "m-1",
        name: "Guard booth",
        kind: "procedural" as const,
        createdAt: NOW,
        currentVersion: 2,
      },
      versions: [
        version(2, { attributes: [{ name: "GlowColor", value: "1, 0.66, 0.31" }] }),
        version(1),
      ],
      versionCount: 2,
    };
    await using screen = await renderModels(
      { ...MODELS, sandbox: SANDBOX, sandboxStatus: "ok", models: [entry] },
      "models-grid",
    );
    const card = screen.getByRole("button", { name: /Guard booth/ });
    await expect.element(card).toBeVisible();
    (card.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByRole("heading", { name: "Guard booth" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Copy instance path" })).toBeVisible();
    await expect.element(screen.getByText("In use")).toBeVisible();
    await expect
      .element(screen.getByText("Attributes you can change in Studio without regenerating"))
      .toBeVisible();
    await expect.element(screen.getByText("1, 0.66, 0.31")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Use this version" })).toBeVisible();
    await screen.getByLabelText("What should change?").fill("wider door");
    await expect
      .element(screen.getByText("A guard booth. Changes: taller roof; wider door"))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Make a new version" })).toBeEnabled();
    await expect
      .element(screen.getByRole("button", { name: "Ask an agent to change it" }))
      .toBeVisible();
  });

  it("offers to give versions their own spot and says when one could not be moved", async () => {
    const entry = {
      model: {
        schemaVersion: 1 as const,
        id: "m-1",
        name: "Guard booth",
        kind: "procedural" as const,
        createdAt: NOW,
        currentVersion: 2,
      },
      versions: [
        version(2, { pad: 0 }),
        version(1, {
          padNote: "Could not move this version to its own spot: Studio is in Play mode",
        }),
      ],
      versionCount: 2,
    };
    const sent: unknown[] = [];
    await using screen = await renderModels(
      { ...MODELS, sandbox: SANDBOX, sandboxStatus: "ok", models: [entry] },
      "models-pads",
      [],
      sent,
    );
    await expect.element(screen.getByText("Show the script")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Give every version its own spot" }));
    expect(sent).toEqual([{ type: "arrangeModels", projectId: "project" }]);
    await userEvent.click(screen.getByRole("button", { name: /Guard booth/ }));
    await expect.element(screen.getByText("Spot 1")).toBeVisible();
    await expect
      .element(
        screen.getByText("Could not move this version to its own spot: Studio is in Play mode"),
      )
      .toBeVisible();
    // Each version Studio confirmed can have its pictures taken again.
    await userEvent.click(screen.getByRole("button", { name: "Retake pictures" }).first());
    expect(sent.at(-1)).toEqual({
      type: "retakeModelPictures",
      projectId: "project",
      modelId: "m-1",
      version: 2,
    });
  });
});
