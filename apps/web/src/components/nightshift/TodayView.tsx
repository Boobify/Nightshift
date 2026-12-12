import { NightshiftFocus } from "@t3tools/contracts";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { useOwnerWindow } from "../../lib/ownerWindow";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { ChecksList } from "./ChecksList";
import { DecisionCard, UpNextItem } from "./DecisionCard";
import { NightshiftCommandButton } from "./NightshiftCommandButton";
import { FOCUS_LABELS } from "./nightshiftLabels";
import type { NightshiftTabProps } from "./NightshiftPanel";
import { useNightshiftPanelStore } from "./nightshiftPanelStore";
import { checkRows, hiddenOverrides, latestChange, runsSince, seenMarker } from "./today.logic";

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
  const view = useOwnerWindow();
  const { state, commands, projectId, projectKey } = props;
  const [showHidden, setShowHidden] = useState(false);
  const lastSeen = useNightshiftPanelStore(
    (store) => store.lastSeenByProjectKey[projectKey] ?? null,
  );

  const markSeen = useEffectEvent(() =>
    useNightshiftPanelStore
      .getState()
      .markSeen(projectKey, seenMarker(state.runs, new Date().toISOString())),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the persisted "last worked" marker when the view stops being seen: hidden, unmounted, or its window hidden
  useEffect(() => {
    if (!props.visible) return;
    const doc = view.document;
    const onVisibilityChange = () => {
      if (doc.visibilityState === "hidden") markSeen();
    };
    doc.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      doc.removeEventListener("visibilitychange", onVisibilityChange);
      markSeen();
    };
  }, [props.visible, view]);

  const [decision, ...upNext] = state.recommendations;
  const hidden = showHidden ? hiddenOverrides(state.overrides) : [];
  const rows = checkRows({
    rules: state.rules,
    runs: state.runs,
    sceneId: state.scene?.id ?? null,
    sceneRevision: state.sceneRevision,
  });
  const change = latestChange(state.changes);
  const newRuns = runsSince(state.runs, lastSeen);
  const focusBlocked = !commands.canWrite || commands.pending !== null;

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

      {decision ? (
        <DecisionCard
          recommendation={decision}
          runs={state.runs}
          projectId={projectId}
          openTab={props.openTab}
          commands={commands}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          <T>Nothing needs a decision right now.</T>
        </p>
      )}
      {state.scene === null ? (
        <p className="text-sm text-muted-foreground">
          <T>Studio connection: not set up</T>
        </p>
      ) : null}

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
                  commands={commands}
                />
              ))}
            </ul>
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
                  {hidden.map(({ key, override }) => (
                    <li key={key} className="flex min-w-0 items-center gap-2 text-xs">
                      <span className="min-w-0 flex-1 wrap-anywhere text-muted-foreground">
                        <code>{key}</code>{" "}
                        {override.state === "dismissed" ? gt`dismissed` : gt`snoozed`}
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
        <ChecksList rows={rows} />
      </Section>

      <Section title={<T>Since you last worked</T>}>
        <ul className="flex flex-col gap-1 text-sm text-foreground">
          <li>
            {change === null
              ? gt`No change has been applied yet.`
              : change.kind === "applied"
                ? gt`Applied "${{ title: change.record.change.title }}" ${{ time: formatRelativeTimeLabel(change.at, undefined, messages) }}.`
                : gt`Reverted "${{ title: change.record.change.title }}" ${{ time: formatRelativeTimeLabel(change.at, undefined, messages) }}.`}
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
    </div>
  );
}
