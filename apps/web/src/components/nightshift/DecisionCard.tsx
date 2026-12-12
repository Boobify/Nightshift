import type {
  NightshiftCheckRun,
  NightshiftCommand,
  NightshiftRecommendation,
  NightshiftRecommendationTier,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, EllipsisIcon } from "lucide-react";
import { useId } from "react";

import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { NightshiftCommandButton, WriteScopeMenuNote } from "./NightshiftCommandButton";
import {
  ACTION_LABELS,
  EFFORT_LABELS,
  howObtained,
  TIER_DESCRIPTIONS,
  TIER_LABELS,
} from "./nightshiftLabels";
import type { NightshiftTabProps } from "./NightshiftPanel";

const TIER_ORDER: ReadonlyArray<NightshiftRecommendationTier> = [
  "data-loss",
  "goal-blocker",
  "regression",
  "untested-change",
  "polish",
];
const DAY_MS = 24 * 60 * 60 * 1000;

type ActionContext = Pick<NightshiftTabProps, "projectId" | "openTab"> & {
  /** Opens the editable fix request for a finding. */
  readonly onPlanFix: (recommendation: NightshiftRecommendation) => void;
  /** Opens the editable scoped-task draft for a recommendation. */
  readonly onTurnIntoTask: (recommendation: NightshiftRecommendation) => void;
};

/** Runs a command directly, or opens the view where the user acts on it. */
function primaryAction(recommendation: NightshiftRecommendation, context: ActionContext) {
  const { action } = recommendation;
  const command: NightshiftCommand | null =
    action.kind === "run-checks"
      ? { type: "runChecks", projectId: context.projectId }
      : action.kind === "load-sample"
        ? { type: "loadSample", projectId: context.projectId }
        : null;
  const tab =
    action.kind === "record-observation"
      ? "map"
      : action.kind === "open-studio"
        ? "studio"
        : "changes";
  return {
    command,
    open: () =>
      action.kind === "plan-fix"
        ? context.onPlanFix(recommendation)
        : context.openTab(tab, {
            selectedObjectId: action.subjectId ?? null,
            selectedRunId: recommendation.runIds[0] ?? null,
          }),
  };
}

const overrideCommand = (
  recommendation: NightshiftRecommendation,
  context: ActionContext,
  state: "pinned" | "snoozed" | "dismissed" | "clear",
): NightshiftCommand => ({
  type: "setRecommendationOverride",
  projectId: context.projectId,
  key: recommendation.key,
  state,
});

const snoozeForADay = (command: NightshiftCommand): NightshiftCommand =>
  command.type === "setRecommendationOverride"
    ? { ...command, until: new Date(Date.now() + DAY_MS).toISOString() }
    : command;

const showOnMap = (recommendation: NightshiftRecommendation, context: ActionContext) =>
  context.openTab("map", { selectedObjectId: recommendation.action.subjectId ?? null });

/** The one thing to do next: the page's strongest element. */
export function DecisionCard(
  props: ActionContext & {
    readonly recommendation: NightshiftRecommendation;
    readonly runs: ReadonlyArray<NightshiftCheckRun>;
    readonly commands: NightshiftTabProps["commands"];
  },
) {
  const gt = useGT();
  const messages = useMessages();
  const { recommendation, commands } = props;
  const primary = primaryAction(recommendation, props);
  const cited = recommendation.runIds.flatMap(
    (id) => props.runs.find((run) => run.id === id) ?? [],
  );
  const pinned = recommendation.override === "pinned";
  const primaryLabel = messages(ACTION_LABELS[recommendation.action.kind]);
  const titleId = useId();

  return (
    <section
      aria-labelledby={titleId}
      className="flex min-w-0 flex-col gap-3 rounded-xl border-2 border-nightshift-decision bg-nightshift-decision/8 p-4"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          <T>The next decision</T>
        </p>
        <Badge variant="outline">{messages(TIER_LABELS[recommendation.tier])}</Badge>
        {pinned ? (
          <Badge variant="outline">
            <T>Pinned</T>
          </Badge>
        ) : null}
      </div>
      <h3 id={titleId} className="text-base font-semibold text-foreground">
        {recommendation.title}
      </h3>
      <p className="text-sm text-foreground">{recommendation.reason}</p>
      <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
        {cited.length === 0 ? (
          <li>
            <T>No check run is cited for this yet.</T>
          </li>
        ) : (
          cited.map((run) => (
            <li key={run.id} data-numeric className="wrap-anywhere">
              {howObtained(run, messages)} · {run.environment} ·{" "}
              <RelativeTime timestamp={run.finishedAt} /> ·{" "}
              {gt`revision ${{ revision: run.sceneRevision.slice(0, 8) }}`}
            </li>
          ))
        )}
      </ul>
      <dl className="grid min-w-0 gap-2 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">
            <T>Effort</T>
          </dt>
          <dd>{messages(EFFORT_LABELS[recommendation.effort])}</dd>
        </div>
        {recommendation.prerequisite ? (
          <div>
            <dt className="text-xs text-muted-foreground">
              <T>Prerequisite</T>
            </dt>
            <dd>{recommendation.prerequisite}</dd>
          </div>
        ) : null}
        <div>
          <dt className="text-xs text-muted-foreground">
            <T>Smallest next experiment</T>
          </dt>
          <dd>{recommendation.nextExperiment}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">
            <T>What would change this</T>
          </dt>
          <dd>{recommendation.wouldChange}</dd>
        </div>
      </dl>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {recommendation.action.kind === "set-target" ? (
          <p className="text-sm text-foreground">
            <T>
              Set the target in <code>.nightshift/rules.json</code>, then rerun the checks.
            </T>
          </p>
        ) : primary.command ? (
          <NightshiftCommandButton size="sm" commands={commands} command={primary.command}>
            {primaryLabel}
          </NightshiftCommandButton>
        ) : (
          <Button size="sm" onClick={primary.open}>
            {primaryLabel}
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={() => showOnMap(recommendation, props)}>
          <T>Show on map</T>
        </Button>
        <Button size="sm" variant="outline" onClick={() => props.onTurnIntoTask(recommendation)}>
          <T>Turn into a task</T>
        </Button>
        <NightshiftCommandButton
          size="sm"
          variant="ghost"
          commands={commands}
          command={overrideCommand(recommendation, props, pinned ? "clear" : "pinned")}
        >
          {pinned ? <T>Unpin</T> : <T>Pin</T>}
        </NightshiftCommandButton>
        <NightshiftCommandButton
          size="sm"
          variant="ghost"
          commands={commands}
          command={overrideCommand(recommendation, props, "snoozed")}
          prepare={snoozeForADay}
        >
          <T>Snooze for a day</T>
        </NightshiftCommandButton>
        <NightshiftCommandButton
          size="sm"
          variant="ghost"
          commands={commands}
          command={overrideCommand(recommendation, props, "dismissed")}
        >
          <T>Dismiss</T>
        </NightshiftCommandButton>
      </div>
      <Collapsible>
        <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          <T>Ranking is rule-based, not a model's judgment.</T>
          <CollapsibleTrigger className="inline-flex items-center gap-0.5 underline underline-offset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none">
            <T>Why this order</T>
            <ChevronDownIcon className="size-3" aria-hidden />
          </CollapsibleTrigger>
        </p>
        <CollapsiblePanel>
          <ol className="mt-2 flex list-decimal flex-col gap-1 ps-5 text-xs text-muted-foreground">
            {TIER_ORDER.map((tier) => (
              <li key={tier}>
                <span className="font-medium text-foreground">{messages(TIER_LABELS[tier])}</span>
                {": "}
                {messages(TIER_DESCRIPTIONS[tier])}
              </li>
            ))}
          </ol>
          <p className="mt-1 text-xs text-muted-foreground">
            <T>
              Pinned items come first. Within a tier, the larger shortfall against its goal wins.
            </T>
          </p>
        </CollapsiblePanel>
      </Collapsible>
    </section>
  );
}

/** A compact "Up next" row: the same actions as the decision card, in a menu. */
export function UpNextItem(
  props: ActionContext & {
    readonly recommendation: NightshiftRecommendation;
    readonly commands: NightshiftTabProps["commands"];
  },
) {
  const gt = useGT();
  const messages = useMessages();
  const { recommendation, commands } = props;
  const primary = primaryAction(recommendation, props);
  const pinned = recommendation.override === "pinned";
  const writeBlocked = !commands.canWrite || commands.pending !== null;
  const run = (command: NightshiftCommand) => void commands.run(command);

  return (
    <li className="flex min-w-0 items-start gap-2 py-2">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-sm text-foreground">{recommendation.title}</p>
        <p className="text-xs text-muted-foreground">
          {messages(TIER_LABELS[recommendation.tier])} ·{" "}
          {messages(EFFORT_LABELS[recommendation.effort])}
          {pinned ? ` · ${gt`Pinned`}` : null}
        </p>
      </div>
      <Menu>
        <MenuTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Actions for ${{ title: recommendation.title }}`}
            />
          }
        >
          <EllipsisIcon aria-hidden />
        </MenuTrigger>
        <MenuPopup align="end">
          <WriteScopeMenuNote commands={commands} />
          {recommendation.action.kind === "set-target" ? null : (
            <MenuItem
              disabled={primary.command !== null && writeBlocked}
              onClick={() => (primary.command ? run(primary.command) : primary.open())}
            >
              {messages(ACTION_LABELS[recommendation.action.kind])}
            </MenuItem>
          )}
          <MenuItem onClick={() => showOnMap(recommendation, props)}>
            <T>Show on map</T>
          </MenuItem>
          <MenuItem onClick={() => props.onTurnIntoTask(recommendation)}>
            <T>Turn into a task</T>
          </MenuItem>
          <MenuItem
            disabled={writeBlocked}
            onClick={() => run(overrideCommand(recommendation, props, pinned ? "clear" : "pinned"))}
          >
            {pinned ? <T>Unpin</T> : <T>Pin</T>}
          </MenuItem>
          <MenuItem
            disabled={writeBlocked}
            onClick={() => run(snoozeForADay(overrideCommand(recommendation, props, "snoozed")))}
          >
            <T>Snooze for a day</T>
          </MenuItem>
          <MenuItem
            disabled={writeBlocked}
            onClick={() => run(overrideCommand(recommendation, props, "dismissed"))}
          >
            <T>Dismiss</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </li>
  );
}
