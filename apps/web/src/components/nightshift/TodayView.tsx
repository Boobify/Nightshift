import { NightshiftFocus, type NightshiftRecommendation } from "@t3tools/contracts";
import { formatRef } from "@t3tools/shared/nightshift/askAbout";
import { snapshotRuns, staleCause } from "@t3tools/shared/nightshift/checks";
import { latestMemory } from "@t3tools/shared/nightshift/memory";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { useState, type ReactNode } from "react";

import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { ChecksList } from "./ChecksList";
import { DecisionCard, UpNextItem } from "./DecisionCard";
import { NightshiftCommandButton } from "./NightshiftCommandButton";
import { FOCUS_LABELS, WRITE_SCOPE_REASON } from "./nightshiftLabels";
import { AskButton } from "./AskAboutThis";
import { PinToThread } from "./PinToThread";
import { PlanFixDialog } from "./PlanFixDialog";
import { ScopedTaskDialog } from "./ScopedTaskDialog";
import type { NightshiftTabProps } from "./NightshiftPanel";
import { STUDIO_STATUS_LABELS } from "./StudioView";
import { useNightshiftPanelStore } from "./nightshiftPanelStore";
import { checkRows, latestChange, runsSince } from "./today.logic";

const isFocus = (value: unknown): value is NightshiftFocus =>
  NightshiftFocus.literals.some((focus) => focus === value);

function Section(props: { readonly title: ReactNode; readonly children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {props.title}
      </h3>
      {props.children}
    </section>
  );
}

export function TodayView(props: NightshiftTabProps) {
  const gt = useGT();
  const messages = useMessages();
  const { state, commands, projectId, projectKey } = props;
  const [showHidden, setShowHidden] = useState(false);
  const [planFor, setPlanFor] = useState<NightshiftRecommendation | null>(null);
  const [taskFor, setTaskFor] = useState<NightshiftRecommendation | null>(null);
  const lastSeen = useNightshiftPanelStore(
    (store) => store.lastSeenByProjectKey[projectKey] ?? null,
  );

  const [decision, ...upNext] = state.recommendations;
  const hidden = showHidden ? state.hiddenRecommendations : [];
  const rows = checkRows({
    rules: state.rules,
    runs: snapshotRuns(state),
    invalidations: state.invalidations,
    sceneId: state.scene?.id ?? null,
    sceneRevision: state.sceneRevision,
  });
  const change = latestChange(state.changes);
  // A live clock: the compiler caches inline formatting, so a label would only change on new data.
  const changedAgo = useRelativeTimeState(change?.at ?? null);
  const changedAgoLabel = changedAgo.status === "relative" ? changedAgo.label : "";
  const newRuns = runsSince(state.runs, lastSeen);
  const focusBlocked = !commands.canWrite || commands.pending !== null;
  // Accepted entries only: an agent's proposal waits in the Memory tab.
  const nextAction = latestMemory(state.memory, "next-action");
  const lastGoodBuild = latestMemory(state.memory, "last-good-build");

  const focusSwitch = (
    <ToggleGroup
      aria-label={gt`Focus`}
      className="w-full flex-wrap"
      value={[state.project.focus]}
      disabled={focusBlocked}
      onValueChange={(values) => {
        const focus = values[0];
        if (isFocus(focus) && focus !== state.project.focus) {
          void commands.run({ type: "setFocus", projectId, focus });
        }
      }}
    >
      {NightshiftFocus.literals.map((focus) => (
        <Toggle key={focus} value={focus}>
          {messages(FOCUS_LABELS[focus])}
        </Toggle>
      ))}
    </ToggleGroup>
  );

  return (
    <div className="flex min-w-0 flex-col gap-5 p-3">
      {state.problems.length > 0 ? (
        <Alert variant="warning">
          <AlertTitle>
            <T>Some Nightshift records could not be read</T>
          </AlertTitle>
          <AlertDescription>
            <ul className="flex flex-col gap-1">
              {state.problems.map((problem) => (
                <li key={problem.path} className="wrap-anywhere">
                  <code>{problem.path}</code>: {problem.reason}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      {commands.canWrite ? (
        focusSwitch
      ) : (
        // A disabled group takes no hover or focus, so the wrapper carries the reason.
        <SharedTooltipTrigger
          render={
            <div
              tabIndex={0}
              className="w-full rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            />
          }
          disabled={false}
          label={messages(WRITE_SCOPE_REASON)}
        >
          {focusSwitch}
        </SharedTooltipTrigger>
      )}

      {state.project.focus === "demo-tonight" ? (
        <p className="text-sm" data-numeric>
          <T>
            Footage ready:{" "}
            <Var>{state.demo.checklist.filter((entry) => entry.status === "ready").length}</Var>/
            <Var>{state.demo.checklist.length}</Var> items. Retention is unknown.
          </T>
        </p>
      ) : null}

      {decision ? (
        <DecisionCard
          recommendation={decision}
          runs={snapshotRuns(state)}
          projectId={projectId}
          openTab={props.openTab}
          onPlanFix={setPlanFor}
          onTurnIntoTask={setTaskFor}
          commands={commands}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          <T>Nothing needs a decision right now.</T>
        </p>
      )}
      {upNext.length > 0 || state.hiddenRecommendationCount > 0 ? (
        <Section title={<T>Up next</T>}>
          {upNext.length > 0 ? (
            <ul className="flex min-w-0 flex-col divide-y divide-border">
              {upNext.map((recommendation) => (
                <UpNextItem
                  key={recommendation.key}
                  recommendation={recommendation}
                  projectId={projectId}
                  openTab={props.openTab}
                  onPlanFix={setPlanFor}
                  onTurnIntoTask={setTaskFor}
                  commands={commands}
                />
              ))}
            </ul>
          ) : null}
          {state.recommendationsOmitted > 0 ? (
            <p className="text-xs text-muted-foreground">
              {gt`${{ count: state.recommendationsOmitted }} more are not shown.`}
            </p>
          ) : null}
          {state.hiddenRecommendationCount > 0 ? (
            <div className="flex min-w-0 flex-col gap-1">
              <div className="flex items-center gap-2">
                <p className="text-xs text-muted-foreground">
                  {gt`${{ count: state.hiddenRecommendationCount }} hidden`}
                </p>
                <Button
                  size="xs"
                  variant="ghost-muted"
                  aria-expanded={showHidden}
                  onClick={() => setShowHidden(!showHidden)}
                >
                  {showHidden ? <T>Hide them</T> : <T>Show hidden</T>}
                </Button>
              </div>
              {hidden.length > 0 ? (
                <ul className="flex flex-col gap-1">
                  {hidden.map(({ key, title }) => (
                    <li key={key} className="flex min-w-0 items-center gap-2 text-xs">
                      <span className="min-w-0 flex-1 wrap-anywhere text-foreground">
                        {title}{" "}
                        <span className="text-muted-foreground">
                          {state.overrides[key]?.state === "dismissed"
                            ? gt`(dismissed)`
                            : gt`(snoozed)`}
                        </span>
                      </span>
                      <NightshiftCommandButton
                        size="xs"
                        variant="outline"
                        commands={commands}
                        command={{
                          type: "setRecommendationOverride",
                          projectId,
                          key,
                          state: "clear",
                        }}
                      >
                        <T>Show again</T>
                      </NightshiftCommandButton>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </Section>
      ) : null}

      <Section title={<T>Checks</T>}>
        <ChecksList
          rows={rows}
          renderActions={({ run, state: runState }) => {
            const subject = state.scene?.objects.find((o) => o.id === run.subjectId);
            return (
              <>
                {subject ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => props.openTab("map", { selectedObjectId: subject.id })}
                  >
                    <T>Show on map</T>
                  </Button>
                ) : null}
                <AskButton
                  reference={formatRef({ kind: "run", id: [run.id], at: run.sceneRevision })}
                  name={run.summary}
                />
                <PinToThread
                  state={state}
                  items={[
                    {
                      kind: "run",
                      run,
                      state: runState,
                      staleCause:
                        state.sceneRevision === null
                          ? null
                          : staleCause(run, state.sceneRevision, state),
                    },
                    ...(subject ? [{ kind: "object" as const, object: subject }] : []),
                  ]}
                  composerDraftTarget={props.composerDraftTarget}
                />
              </>
            );
          }}
        />
        <Button
          size="xs"
          variant="link"
          className="self-start"
          onClick={() => props.openTab("checks")}
        >
          <T>Open the Checks tab</T>
        </Button>
      </Section>

      {nextAction || lastGoodBuild ? (
        <Section title={<T>From memory</T>}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            {nextAction ? (
              <>
                <dt className="text-muted-foreground">
                  <T>Next action</T>
                </dt>
                <dd className="min-w-0 whitespace-pre-wrap wrap-anywhere text-foreground">
                  {nextAction.text}
                </dd>
              </>
            ) : null}
            {lastGoodBuild ? (
              <>
                <dt className="text-muted-foreground">
                  <T>Last good build</T>
                </dt>
                <dd className="min-w-0 whitespace-pre-wrap wrap-anywhere text-foreground">
                  {lastGoodBuild.text}
                </dd>
              </>
            ) : null}
          </dl>
          <Button
            size="xs"
            variant="link"
            className="self-start"
            onClick={() => props.openTab("memory")}
          >
            <T>Open memory</T>
          </Button>
        </Section>
      ) : null}

      <Section title={<T>Since you last worked</T>}>
        <ul className="flex flex-col gap-1 text-sm text-foreground">
          <li>
            {change === null
              ? gt`No change has been applied yet.`
              : change.kind === "applied"
                ? gt`Applied "${{ title: change.record.change.title }}" ${{ time: changedAgoLabel }}.`
                : gt`Reverted "${{ title: change.record.change.title }}" ${{ time: changedAgoLabel }}.`}
          </li>
          <li>
            {newRuns === null
              ? gt`This is your first session here; new runs are counted from when you leave.`
              : gt`${plural(
                  { count: newRuns },
                  {
                    "=0": "No new runs since your last session.",
                    one: "1 new run since your last session.",
                    other: part`${{ count: newRuns }} new runs since your last session.`,
                  },
                )}`}
          </li>
          <li className="text-muted-foreground">{state.restoreBoundary}</li>
        </ul>
      </Section>

      <footer className="flex min-w-0 flex-wrap items-center gap-x-3 border-t border-border pt-2 text-xs text-muted-foreground">
        <Button variant="link" size="xs" onClick={() => props.openTab("studio")}>
          <T>
            Studio connection: <Var>{messages(STUDIO_STATUS_LABELS[state.studio.status])}</Var>
          </T>
        </Button>
        <span>
          {state.lease ? (
            <T>
              Studio writes held by <Var>{state.lease.threadTitle}</Var>
            </T>
          ) : (
            <T>No thread holds Studio writes</T>
          )}
        </span>
      </footer>

      <PlanFixDialog
        state={state}
        recommendation={planFor}
        composerDraftTarget={props.composerDraftTarget}
        onClose={() => setPlanFor(null)}
      />
      <ScopedTaskDialog
        state={state}
        recommendation={taskFor}
        projectRef={{ environmentId: props.threadRef.environmentId, projectId }}
        composerDraftTarget={props.composerDraftTarget}
        onClose={() => setTaskFor(null)}
      />
    </div>
  );
}
