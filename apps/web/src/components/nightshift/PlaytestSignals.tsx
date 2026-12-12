import type {
  NightshiftPlaytest,
  NightshiftPlaytestEvent,
  NightshiftPlaytestSummary,
  NightshiftScene,
  ProjectId,
} from "@t3tools/contracts";
import {
  CLOSE_CALL_SECONDS,
  roundsOverview,
  sceneBounds,
  sessionSignals,
  type SignalRound,
} from "@t3tools/shared/nightshift/playtestSignals";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { MediaPicker } from "./MediaLibrary";
import type { NightshiftCommands } from "./NightshiftCommandButton";
import {
  balanceText,
  clipNote,
  firstRoundText,
  MARKERS_DOC,
  medianText,
} from "./playtestSignals.logic";

const seconds = (value: number | null | undefined) =>
  value === null || value === undefined ? "-" : `${value.toFixed(1)} s`;

function MarkersDocLink() {
  return (
    <a
      href={MARKERS_DOC}
      target="_blank"
      rel="noreferrer noopener"
      className="text-muted-foreground underline underline-offset-4"
    >
      <T>How to add markers</T>
    </a>
  );
}

/** What the session's `[NS]` markers show, worked out from the log as it is loaded. */
export function SignalsSection(props: {
  readonly playtest: NightshiftPlaytest;
  readonly events: ReadonlyArray<NightshiftPlaytestEvent>;
  readonly scene: NightshiftScene | null;
  readonly closeCallSeconds: number | undefined;
  readonly commands: NightshiftCommands;
  readonly projectId: ProjectId;
}) {
  const messages = useMessages();
  const { playtest } = props;
  // Positions are held against the scene this session played on, or not at all.
  const scene = props.scene?.id === playtest.sceneId ? props.scene : null;
  const signals = sessionSignals(props.events, {
    closeCallSeconds: props.closeCallSeconds,
    bounds: sceneBounds(scene),
  });
  const threshold = signals.closeCallSeconds;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h4 className="text-xs font-medium text-muted-foreground">
        <T>Signals</T>
      </h4>
      {signals.markers === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No [NS] markers in this log.</T> <MarkersDocLink />
        </p>
      ) : (
        <>
          <p className="text-sm break-words text-foreground">
            {firstRoundText(signals.firstRound, messages)}
          </p>
          <p className="text-xs text-muted-foreground">
            <T>
              <Var>{signals.markers}</Var> markers · <Var>{signals.ignored}</Var> lines were not
              markers
            </T>
            {signals.capped ? (
              <>
                {" "}
                <T>· only the first 5000 markers were read</T>
              </>
            ) : null}
          </p>
          {signals.rounds.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No rounds in this log.</T>
            </p>
          ) : (
            <div className="min-w-0 overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-muted-foreground">
                    <th scope="col" className="py-1 pr-2 font-normal">
                      <T>Round</T>
                    </th>
                    <th scope="col" className="py-1 pr-2 font-normal">
                      <T>Duration</T>
                    </th>
                    <th scope="col" className="py-1 pr-2 font-normal">
                      <T>Winner</T>
                    </th>
                    <th scope="col" className="py-1 pr-2 font-normal">
                      <T>Margin</T>
                    </th>
                    <th scope="col" className="py-1 font-normal">
                      <T>Reason</T>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {signals.rounds.map((round, index) => (
                    // oxlint-disable-next-line react/no-array-index-key -- rounds are in log order and a number can repeat
                    <tr key={index}>
                      <td className="py-1 pr-2 tabular-nums">{round.round}</td>
                      <td className="py-1 pr-2 tabular-nums">
                        {round.ended ? seconds(round.seconds) : <T>not ended</T>}
                      </td>
                      <td className="py-1 pr-2">{round.winner ?? "-"}</td>
                      <td className="py-1 pr-2 tabular-nums">{seconds(round.margin)}</td>
                      <td className="py-1">{round.reason ?? "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <h5 className="text-xs text-muted-foreground">
            <T>
              Close calls (won by under <Var>{threshold}</Var> s):{" "}
              <Var>{signals.closeCalls.length}</Var>
            </T>
          </h5>
          {signals.closeCalls.length > 0 ? (
            <ul className="flex min-w-0 flex-col gap-2 text-xs">
              {signals.closeCalls.map((round, index) => (
                <CloseCall
                  // oxlint-disable-next-line react/no-array-index-key -- rounds are in log order and a number can repeat
                  key={index}
                  playtest={playtest}
                  commands={props.commands}
                  projectId={props.projectId}
                  round={round}
                />
              ))}
            </ul>
          ) : null}
          {signals.stuck.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>
                No player stood still for more than <Var>{signals.stuckSeconds}</Var> s inside a
                round.
              </T>
            </p>
          ) : (
            <ul className="flex min-w-0 flex-col gap-1 text-xs text-warning-foreground">
              {signals.stuck.map((entry) => (
                <li key={`${entry.round}:${entry.player}`} className="break-words">
                  <T>
                    Stuck: <Var>{entry.player}</Var> stayed within 1 stud for{" "}
                    <Var>{seconds(entry.seconds)}</Var> in round <Var>{entry.round}</Var>
                  </T>
                </li>
              ))}
            </ul>
          )}
          {signals.outOfBounds === null ? (
            <p className="text-xs text-muted-foreground">
              <T>Out of bounds: not evaluated, no scene with bounds for this session.</T>
            </p>
          ) : signals.outOfBounds.count === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>Out of bounds: no position past the scene's extent and 20 studs.</T>
            </p>
          ) : (
            <p className="text-xs break-words text-warning-foreground">
              <T>
                Out of bounds: <Var>{signals.outOfBounds.count}</Var> positions past the scene's
                extent and 20 studs, first at{" "}
                <Var>
                  {signals.outOfBounds.first
                    .slice(0, 3)
                    .map((p) => `${p.player ?? "?"} (${p.x}, ${p.z})`)
                    .join(", ")}
                </Var>
              </T>
            </p>
          )}
        </>
      )}
      {playtest.signals?.checkRuns?.map((entry) => (
        <p key={entry.ruleId} className="text-xs break-words text-muted-foreground">
          {entry.runId ? (
            <T>
              Stored as measured run <Var>{entry.runId.slice(0, 8)}</Var> for{" "}
              <Var>{entry.ruleId}</Var>
            </T>
          ) : (
            <T>
              Not stored for <Var>{entry.ruleId}</Var>: <Var>{entry.problem}</Var>
            </T>
          )}
        </p>
      ))}
    </div>
  );
}

function CloseCall(props: {
  readonly playtest: NightshiftPlaytest;
  readonly commands: NightshiftCommands;
  readonly projectId: ProjectId;
  readonly round: SignalRound;
}) {
  const gt = useGT();
  const { commands, projectId, playtest, round } = props;
  const [mediaId, setMediaId] = useState<string | null>(null);
  const margin = seconds(round.margin);
  const attach = async (ref: string) => {
    const evidence = (kind: "media" | "note", value: string) => ({
      type: "attachPlaytestEvidence" as const,
      projectId,
      playtestId: playtest.id,
      evidence: { kind, ref: value },
    });
    if ((await commands.run(evidence("media", ref))) === null) {
      await commands.run(evidence("note", clipNote(round)), () => setMediaId(null));
    }
  };
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="min-w-0">
        <T>
          Round <Var>{round.round}</Var>, won by <Var>{round.winner ?? "-"}</Var> by{" "}
          <Var>{margin}</Var>
        </T>
      </span>
      <MediaPicker
        label={gt`Clip of round ${{ round: round.round }}, margin ${{ margin }}`}
        value={mediaId}
        onChange={setMediaId}
        filter={(item) => item.kind === "clip"}
      />
      <Button
        size="sm"
        variant="outline"
        disabled={mediaId === null || !commands.canWrite || commands.pending !== null}
        aria-label={gt`Attach a clip of round ${{ round: round.round }}, margin ${{ margin }}`}
        onClick={() => {
          if (mediaId !== null) void attach(mediaId);
        }}
      >
        <T>Attach a clip</T>
      </Button>
    </li>
  );
}

/** Rounds across the listed sessions that kept signals when they ended. */
export function RoundsSummary(props: {
  readonly playtests: ReadonlyArray<NightshiftPlaytestSummary>;
  readonly closeCallSeconds: number | undefined;
}) {
  const messages = useMessages();
  const overview = roundsOverview(props.playtests);
  if (overview.sessions === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>No ended session has [NS] markers yet.</T> <MarkersDocLink />
      </p>
    );
  }
  const threshold = props.closeCallSeconds ?? CLOSE_CALL_SECONDS;
  return (
    <ul className="flex min-w-0 flex-col gap-1 text-xs text-foreground">
      <li>
        <T>
          <Var>{overview.rounds}</Var> rounds in <Var>{overview.sessions}</Var> sessions with
          markers
        </T>
      </li>
      <li>{balanceText(overview.balance, messages)}</li>
      <li>
        <T>
          Close calls (won by under <Var>{threshold}</Var> s): <Var>{overview.closeCalls}</Var>
        </T>
      </li>
      <li>{medianText(overview.firstRound, messages)}</li>
    </ul>
  );
}
