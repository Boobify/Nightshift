import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type NightshiftMediaItem,
  type NightshiftPlaytest,
} from "@t3tools/contracts";
import { ZOO_CROSSING_SCENARIO } from "@t3tools/shared/nightshift/playtest";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { MediaLibraryContext } from "./MediaLibrary";
import type { NightshiftCommands } from "./NightshiftCommandButton";
import { PlaytestSession } from "./PlaytestSession";

const projectId = ProjectId.make("project");
const START = "2026-01-01T00:00:00.000Z";
const running: NightshiftPlaytest = {
  id: "p-1",
  scenario: ZOO_CROSSING_SCENARIO,
  sceneId: "zoo-sample",
  sceneRevision: "0123456789abcdef",
  environmentDetail: { device: "Phone" },
  status: "running",
  startedAt: START,
  steps: [{ stepId: "step-1", outcome: "done", at: "2026-01-01T00:00:30.000Z" }],
  assertions: [],
  evidence: [],
  source: "manual",
  eventCount: 2,
};
const events = [
  { t: 1000, at: START, side: "server" as const, level: "info" as const, text: "Spawned thief" },
  {
    t: 2000,
    at: START,
    side: "client" as const,
    level: "error" as const,
    text: "<b>not markup</b>",
    sideInferred: true as const,
  },
];

describe("the guided runner", () => {
  it("shows the current step, marks it with a note, and filters the log as plain text", async () => {
    const run = vi.fn<NightshiftCommands["run"]>().mockResolvedValue(null);
    await using screen = await render(
      <PlaytestSession
        playtest={running}
        events={events}
        projectId={projectId}
        projectRef={{ environmentId: EnvironmentId.make("environment"), projectId }}
        commands={{
          canWrite: true,
          canStartStudio: true,
          pending: null,
          run,
          refresh: () => {},
          append: async () => true,
        }}
        onClose={() => {}}
      />,
    );

    // The first step is done, so the runner asks for the second one.
    await expect.element(screen.getByText("Step 2 of 3")).toBeVisible();
    await expect
      .element(
        screen.getByRole("paragraph").filter({
          hasText: "Cross the yard again at a sprint, making noise the whole way.",
        }),
      )
      .toBeVisible();
    await userEvent.fill(screen.getByLabelText("Note (optional)"), "Guard never turned");
    await userEvent.click(screen.getByRole("button", { name: "Failed", exact: true }));
    expect(run.mock.calls[0]![0]).toEqual({
      type: "setStepOutcome",
      projectId,
      playtestId: "p-1",
      stepId: "step-2",
      outcome: "failed",
      note: "Guard never turned",
    });

    await userEvent.click(
      screen.getByRole("button", {
        name: "Fail: The guard post can see the crossing from the bridge",
      }),
    );
    expect(run.mock.calls[1]![0]).toMatchObject({
      type: "setAssertionOutcome",
      assertionId: "assertion-1",
      outcome: "fail",
    });

    await expect
      .element(
        screen.getByText(
          "Console capture: not available natively. Ask an agent to submit the log, or paste it.",
        ),
      )
      .toBeVisible();
    // Log text is untrusted: it is shown as text, never as markup.
    await expect.element(screen.getByText("<b>not markup</b>")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Client (1)" }));
    await expect.element(screen.getByText("<b>not markup</b>")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Spawned thief")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Cancel run" }));
    expect(run.mock.calls[2]![0]).toEqual({ type: "cancelPlaytest", projectId, playtestId: "p-1" });
  });
});

describe("the signals section", () => {
  const props = (run: NightshiftCommands["run"]) => ({
    projectId,
    projectRef: { environmentId: EnvironmentId.make("environment"), projectId },
    commands: {
      canWrite: true,
      canStartStudio: true,
      pending: null,
      run,
      refresh: () => {},
      append: async () => true,
    },
    onClose: () => {},
  });

  it("says when a log has no markers", async () => {
    await using screen = await render(
      <PlaytestSession playtest={running} events={events} {...props(async () => null)} />,
    );
    await expect
      .element(screen.getByText("No [NS] markers in this log.", { exact: false }))
      .toBeVisible();
    await expect.element(screen.getByRole("link", { name: "How to add markers" })).toBeVisible();
  });

  it("shows the first round against the windows, the rounds, and attaches a clip to a close call", async () => {
    const run = vi.fn<NightshiftCommands["run"]>().mockResolvedValue(null);
    const line = (text: string) => ({
      t: 0,
      at: START,
      side: "manual" as const,
      level: "info" as const,
      text,
    });
    const clip: NightshiftMediaItem = {
      id: "m-1",
      file: "round1.mp4",
      name: "round1.mp4",
      kind: "clip",
      truth: "actual-gameplay",
      importedAt: START,
      sizeBytes: 10,
      sha256: "abc",
      markers: [],
    };
    await using screen = await render(
      <MediaLibraryContext
        value={{
          media: [clip],
          mediaFolder: "",
          environmentId: EnvironmentId.make("environment"),
          threadId: ThreadId.make("thread"),
        }}
      >
        <PlaytestSession
          playtest={{ ...running, status: "passed", finishedAt: "2026-01-01T00:05:00.000Z" }}
          events={[
            line("[NS] player_joined player=Ana t=10"),
            line("[NS] round_start round=1 t=85"),
            line("[NS] round_end round=1 winner=red margin=0.8 reason=caught t=120"),
            line("Spawned thief"),
          ]}
          closeCallSeconds={1}
          {...props(run)}
        />
      </MediaLibraryContext>,
    );
    await expect
      .element(
        screen.getByText(
          "75.0 s from joining to the first round: inside the 61–180 s bounce window. From [NS] t markers, on the game's clock.",
        ),
      )
      .toBeVisible();
    await expect.element(screen.getByText("3 markers · 1 lines were not markers")).toBeVisible();
    await expect.element(screen.getByRole("cell", { name: "caught" })).toBeVisible();
    await expect.element(screen.getByText("Close calls (won by under 1 s): 1")).toBeVisible();

    await userEvent.click(screen.getByRole("combobox", { name: "Clip of round 1, margin 0.8 s" }));
    await userEvent.click(screen.getByRole("option", { name: /round1\.mp4/ }));
    await userEvent.click(
      screen.getByRole("button", { name: "Attach a clip of round 1, margin 0.8 s" }),
    );
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    expect(run.mock.calls.map((call) => call[0])).toEqual([
      expect.objectContaining({ evidence: { kind: "media", ref: "m-1" } }),
      expect.objectContaining({
        evidence: { kind: "note", ref: "Clip of the close call in round 1 (margin 0.80 s)" },
      }),
    ]);
  });
});
