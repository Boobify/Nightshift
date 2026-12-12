import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  NIGHTSHIFT_SCHEMA_VERSION,
  type NightshiftChangeRecord,
  NightshiftError,
  type NightshiftCheckRun,
  NightshiftProjectState,
  type NightshiftScene,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { applySceneChange } from "@t3tools/shared/nightshift/change";
import { runChecks } from "@t3tools/shared/nightshift/checks";
import { sceneFromFixture, ZOO_SAMPLE_FIXTURE } from "@t3tools/shared/nightshift/fixture";
import { sceneRevision } from "@t3tools/shared/nightshift/revision";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ChangesView } from "./ChangesView";
import type { NightshiftCommands } from "./NightshiftCommandButton";

const NOW = "2026-01-01T00:00:00.000Z";
const decodeState = Schema.decodeSync(NightshiftProjectState);
const { scene, rules, proposedChange } = Result.getOrThrow(
  sceneFromFixture(ZOO_SAMPLE_FIXTURE, { sceneId: "zoo-sample", capturedAt: NOW }),
);
const change = proposedChange!;
const { scene: moved, inverse } = Result.getOrThrow(applySceneChange(scene, change));
let runCount = 0;
const measure = (on: NightshiftScene, now: string) =>
  runChecks(on, rules, { now, newId: () => `run-${++runCount}` });

function stateWith(
  current: NightshiftScene,
  changes: NightshiftChangeRecord[],
  runs: NightshiftCheckRun[],
  evidence?: {
    readonly before: NightshiftCheckRun[];
    readonly after: NightshiftCheckRun[];
  },
) {
  const state = decodeState({
    enabled: true,
    project: {
      schemaVersion: NIGHTSHIFT_SCHEMA_VERSION,
      enabled: true,
      name: "After Hours",
      focus: "demo-tonight",
      activeSceneId: current.id,
      createdAt: NOW,
      updatedAt: NOW,
    },
    scene: current,
    sceneRevision: sceneRevision(current),
    rules,
    runs,
    changes,
    recommendations: [],
    hiddenRecommendationCount: 0,
    overrides: {},
    restoreBoundary: "Restores cover the sample scene only.",
    problems: [],
    // The server sends a change's before runs apart from the newest runs once they fall out.
    ...(evidence
      ? {
          changeEvidence: [
            {
              changeId: change.id,
              before: evidence.before.map((run) => run.id),
              after: evidence.after.map((run) => run.id),
            },
          ],
          evidenceRuns: evidence.before,
        }
      : {}),
  });
  if (!state.enabled) throw new Error("expected an enabled state");
  return state;
}

const renderView = (
  state: ReturnType<typeof stateWith>,
  commands: NightshiftCommands = {
    canWrite: true,
    canStartStudio: true,
    pending: null,
    run: async () => null,
    refresh: () => {},
    append: async () => true,
  },
) => {
  const threadRef = scopeThreadRef(EnvironmentId.make("environment"), ThreadId.make("changes"));
  return render(
    <ChangesView
      state={state}
      projectId={ProjectId.make("project")}
      projectKey="environment:project"
      threadRef={threadRef}
      visible
      composerDraftTarget={threadRef}
      commands={commands}
      openTab={() => {}}
    />,
  );
};

describe("ChangesView", () => {
  it("computes the consequence, compares before and after, and holds back a stale change", async () => {
    const before = measure(scene, "2026-01-01T00:01:00.000Z");
    {
      await using screen = await renderView(
        stateWith(scene, [{ change, status: "proposed" }], before),
      );
      await expect
        .element(
          screen.getByText(
            "Moves the east jewel 180.3 studs; fastest route changes from 12.4 s to 28.3 s (estimated).",
          ),
        )
        .toBeVisible();
      await expect.element(screen.getByRole("button", { name: "Apply to sample" })).toBeEnabled();
    }
    {
      const stale = new NightshiftError({ reason: "stale-change", detail: "The scene moved on." });
      const run = vi
        .fn<NightshiftCommands["run"]>()
        .mockResolvedValueOnce(stale)
        .mockResolvedValueOnce(stale)
        .mockResolvedValue(null);
      const refresh = vi.fn();
      const state = stateWith(scene, [{ change, status: "proposed" }], before);
      await using screen = await renderView(state, {
        canWrite: true,
        canStartStudio: true,
        pending: null,
        run,
        refresh,
        append: async () => true,
      });
      const apply = screen.getByRole("button", { name: "Apply to sample" });
      const inline = screen.getByText("The scene moved on.");

      await userEvent.click(apply);
      expect(run).toHaveBeenLastCalledWith({
        type: "applyChange",
        projectId: ProjectId.make("project"),
        changeId: change.id,
        expectedRevision: state.sceneRevision,
      });
      await expect.element(inline).toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
      expect(refresh).toHaveBeenCalledOnce();
      await expect.element(inline).not.toBeInTheDocument();

      await userEvent.click(apply);
      await expect.element(inline).toBeVisible();
      await userEvent.click(apply);
      await expect.element(inline).not.toBeInTheDocument();
      expect(run).toHaveBeenCalledTimes(3);
    }
    {
      const after = measure(moved, "2026-01-01T00:02:00.000Z");
      await using screen = await renderView(
        stateWith(
          moved,
          [{ change, status: "applied", inverse, appliedAt: "2026-01-01T00:01:30.000Z" }],
          after,
          { before, after },
        ),
      );
      const table = screen.getByRole("table");
      await expect.element(table.getByRole("cell", { name: "Improved" })).toBeVisible();
      await expect.element(screen.getByText("None found")).toBeVisible();
      const missing = screen.getByRole("list", { name: "Still missing" });
      await expect.element(missing.getByText("Vent continuity")).toBeVisible();
      await expect.element(missing.getByText("Guard sightlines")).toBeVisible();
    }
    {
      // A change older than the evidence the snapshot carries says so instead of a wrong table.
      await using screen = await renderView(
        stateWith(
          moved,
          [{ change, status: "applied", inverse, appliedAt: "2026-01-01T00:01:30.000Z" }],
          [],
        ),
      );
      await expect
        .element(screen.getByText("Evidence for this comparison is older than what is loaded"))
        .toBeVisible();
    }
    {
      await using screen = await renderView(
        stateWith(
          scene,
          [{ change: { ...change, baseRevision: "older-revision" }, status: "proposed" }],
          before,
        ),
      );
      await expect.element(screen.getByText("Stale", { exact: true })).toBeVisible();
      await expect.element(screen.getByRole("button", { name: "Apply to sample" })).toBeDisabled();
    }
  });
});
