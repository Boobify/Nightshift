import type { NightshiftChangeRecord } from "@t3tools/contracts";
import { formatRef } from "@t3tools/shared/nightshift/askAbout";
import { describeSceneChange, sceneSourceDiff } from "@t3tools/shared/nightshift/changeDiff";
import type { NightshiftContextItem } from "@t3tools/shared/nightshift/contextBlock";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useId, useState } from "react";

import { cn } from "../../lib/utils";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ChangeComparison } from "./ChangeComparison";
import { changeComparison, changeConsequence } from "./changes.logic";
import { NightshiftCommandButton } from "./NightshiftCommandButton";
import type { NightshiftTabProps } from "./NightshiftPanel";
import { AskButton } from "./AskAboutThis";
import { PinToThread } from "./PinToThread";

const STATUS_LABELS = {
  proposed: msg({ context: "change status" })`Proposed`,
  applied: msg({ context: "change status" })`Applied`,
  reverted: msg({ context: "change status" })`Reverted`,
} satisfies Record<NightshiftChangeRecord["status"], unknown>;

const PROPOSED_BY_LABELS = {
  fixture: msg("Proposed by the sample fixture"),
  user: msg("Proposed by you"),
  agent: msg("Proposed by an agent"),
} satisfies Record<NightshiftChangeRecord["change"]["proposedBy"], unknown>;

const studs = (value: number) => value.toFixed(1);
const point = ([x, z]: readonly [number, number]) => `(${x}, ${z})`;

/** Every change on record, newest first, with what it does and how to undo it. */
export function ChangesView(props: NightshiftTabProps) {
  const { state } = props;
  return (
    <div className="flex min-w-0 flex-col gap-4 p-3">
      {state.changes.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>No change has been proposed yet.</T>
        </p>
      ) : (
        state.changes.map((record) => (
          <ChangeCard key={record.change.id} record={record} {...props} />
        ))
      )}
      <p className="text-xs text-muted-foreground">{state.restoreBoundary}</p>
    </div>
  );
}

function ChangeCard(props: NightshiftTabProps & { readonly record: NightshiftChangeRecord }) {
  const gt = useGT();
  const messages = useMessages();
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  const { record, state, commands, projectId } = props;
  const { change, status } = record;
  const scene = state.scene?.id === change.sceneId ? state.scene : null;
  const stale = status === "proposed" && change.baseRevision !== state.sceneRevision;
  const consequence = scene ? changeConsequence(scene, record) : null;
  const moves = consequence?.kind === "moves" ? consequence.moves : null;
  const diff =
    consequence?.kind === "moves" ? sceneSourceDiff(consequence.before, consequence.after) : [];
  const comparison = changeComparison(record, state);
  const clearError = () => setError(null);
  const onFailure = (failure: { readonly reason: string; readonly detail: string }) => {
    if (failure.reason === "stale-change") setError(failure.detail);
  };
  const pinItems: NightshiftContextItem[] = [
    { kind: "change", record },
    ...(scene?.objects ?? [])
      .filter((o) => change.ops.some((op) => op.objectId === o.id))
      .map((object) => ({ kind: "object" as const, object })),
  ];
  const seconds = (value: number | null) => (value === null ? gt`no route` : value.toFixed(1));

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border p-3"
    >
      <header className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 id={`${id}-title`} className="min-w-0 text-sm font-semibold wrap-anywhere">
            {change.title}
          </h3>
          <Badge variant="outline">{messages(STATUS_LABELS[status])}</Badge>
          {stale ? (
            <Badge variant="warning">
              <T>Stale</T>
            </Badge>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">
          {messages(PROPOSED_BY_LABELS[change.proposedBy])} ·{" "}
          {gt`base revision ${{ revision: change.baseRevision.slice(0, 8) }}`}
        </p>
        {stale ? (
          <p id={`${id}-stale`} className="text-xs text-warning-foreground">
            <T>
              Refresh and re-plan: the scene changed after this change was proposed, so it no longer
              matches what you see.
            </T>
          </p>
        ) : null}
      </header>

      {error !== null ? (
        <Alert variant="error" size="compact">
          <AlertDescription>{error}</AlertDescription>
          <AlertAction>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                setError(null);
                commands.refresh();
              }}
            >
              <T>Refresh</T>
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      <section className="flex min-w-0 flex-col gap-1">
        <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          <T>Scene changes</T>
        </h4>
        <p className="text-xs font-medium text-foreground">{scene?.venue ?? change.sceneId}</p>
        <ul className="flex flex-col gap-0.5 ps-2 text-xs text-foreground">
          {(moves ?? describeSceneChange(scene ?? { objects: [] }, change)).map((row) => (
            <li key={row.objectId} className="wrap-anywhere">
              <T>
                <Var>{row.name}</Var>: <Var>{point(row.from)}</Var> → <Var>{point(row.to)}</Var>,
                moved <Var>{studs(row.distance)}</Var> studs
              </T>
            </li>
          ))}
        </ul>
        {consequence?.kind === "moves" ? (
          <p className="text-sm text-foreground">
            {consequence.moves.length === 1
              ? gt`Moves ${{ name: consequence.moves[0]!.name }} ${{ distance: studs(consequence.moves[0]!.distance) }} studs; fastest route changes from ${{ before: seconds(consequence.beforeSeconds) }} s to ${{ after: seconds(consequence.afterSeconds) }} s (estimated).`
              : gt`Moves ${{ count: consequence.moves.length }} objects; fastest route changes from ${{ before: seconds(consequence.beforeSeconds) }} s to ${{ after: seconds(consequence.afterSeconds) }} s (estimated).`}
          </p>
        ) : consequence?.kind === "stale" ? (
          <p className="text-sm text-warning-foreground">
            {gt`This change does not apply to the current scene: ${{ reason: consequence.reason }} Refresh and re-plan.`}
          </p>
        ) : null}
      </section>

      <section className="flex min-w-0 flex-col gap-1">
        <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          <T>Source diff</T>
        </h4>
        {diff.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No diff: the change does not apply to the current scene.</T>
          </p>
        ) : (
          <pre className="max-h-64 overflow-auto rounded-md border border-border bg-muted p-2 font-mono text-xs">
            {diff.map((line, index) => (
              <span
                // Lines repeat, so their position is their identity.
                // oxlint-disable-next-line react/no-array-index-key
                key={index}
                className={cn(
                  "block",
                  line.startsWith("+") && "text-success-foreground",
                  line.startsWith("-") && "text-destructive-foreground",
                  line.startsWith("@@") && "text-muted-foreground",
                )}
              >
                {line}
              </span>
            ))}
          </pre>
        )}
      </section>

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {status === "proposed" ? (
          scene?.source === "fixture" && !stale && state.sceneRevision !== null ? (
            <NightshiftCommandButton
              size="sm"
              commands={commands}
              onRun={clearError}
              onFailure={onFailure}
              command={{
                type: "applyChange",
                projectId,
                changeId: change.id,
                expectedRevision: state.sceneRevision,
              }}
            >
              <T>Apply to sample</T>
            </NightshiftCommandButton>
          ) : (
            <>
              <Button size="sm" disabled aria-describedby={`${id}-apply`}>
                <T>Apply to sample</T>
              </Button>
              <p id={`${id}-apply`} className="text-xs text-muted-foreground">
                {stale ? (
                  <T>Refresh and re-plan before applying.</T>
                ) : (
                  <T>
                    Nightshift does not write to real places in this build. Ask an agent with Studio
                    access, in a thread, with a verified checkpoint.
                  </T>
                )}
              </p>
            </>
          )
        ) : status === "applied" ? (
          <>
            <NightshiftCommandButton
              size="sm"
              commands={commands}
              onRun={clearError}
              command={{ type: "runChecks", projectId }}
            >
              <T>Rerun checks</T>
            </NightshiftCommandButton>
            <NightshiftCommandButton
              size="sm"
              variant="outline"
              commands={commands}
              onRun={clearError}
              onFailure={onFailure}
              command={{ type: "revertChange", projectId, changeId: change.id }}
            >
              <T>Restore original</T>
            </NightshiftCommandButton>
          </>
        ) : record.restoreVerified ? (
          <p className="text-sm text-success-foreground">
            <T>Restored and verified</T>
          </p>
        ) : (
          <Alert variant="warning" size="compact">
            <AlertDescription>
              <T>Restored, but the result does not match the original revision</T>
            </AlertDescription>
          </Alert>
        )}
        <PinToThread
          state={state}
          items={pinItems}
          composerDraftTarget={props.composerDraftTarget}
        />
        <AskButton
          reference={formatRef({
            kind: "change",
            id: [change.id],
            at: state.sceneRevision ?? change.baseRevision,
          })}
          name={change.title}
        />
      </div>

      {comparison === "not-loaded" ? (
        <p className="text-xs text-muted-foreground">
          <T>Evidence for this comparison is older than what is loaded</T>
        </p>
      ) : comparison ? (
        <ChangeComparison record={record} state={state} comparison={comparison} />
      ) : status !== "proposed" ? (
        <p className="text-xs text-muted-foreground">
          <T>Rerun checks after applying to compare before and after.</T>
        </p>
      ) : null}
    </section>
  );
}
