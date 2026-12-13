import type {
  NightshiftCheckParams,
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftCheckState,
  NightshiftMapCheck,
} from "@t3tools/contracts";
import { formatRef } from "@t3tools/shared/nightshift/askAbout";
import { CHECK_KINDS, ruleTarget, ruleUnits } from "@t3tools/shared/nightshift/checks";
import { resolveDesignRef } from "@t3tools/shared/nightshift/designReference";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { AskButton } from "./AskAboutThis";
import { VERDICT_LABELS } from "./ChangeComparison";
import {
  baselineRevisionNote,
  baselineRows,
  checksByArea,
  environmentText,
  evidenceLabel,
  launchDetails,
  sceneBaselines,
} from "./checks.logic";
import { ValueAgainstTarget } from "./ChecksList";
import { MediaEvidenceLabel } from "./MediaLibrary";
import { NightshiftCommandButton, type NightshiftCommands } from "./NightshiftCommandButton";
import { CHECK_AREA_LABELS, CHECK_STATE_LABELS, howObtained } from "./nightshiftLabels";
import type { NightshiftEnabledState, NightshiftTabProps } from "./NightshiftPanel";
import { useNightshiftView } from "./nightshiftPanelStore";
import { RecordObservationDialog } from "./RecordObservationDialog";
import { wallsConfirmedAt } from "./studio.logic";

/** The numeric params a person can edit per kind, with their labels. */
const TARGET_FIELDS = {
  "earliest-pickup": [["minimumSeconds", msg("At least (s)")]],
  "pair-escape": [
    ["minimumSeconds", msg("At least (s)")],
    ["maximumSeconds", msg("At most (s)")],
  ],
  "route-alternatives": [["maxGapPercent", msg("Largest gap (%)")]],
  "first-session-milestone": [["milestoneSeconds", msg("Reached within (s)")]],
} as const satisfies Partial<
  Record<
    NightshiftCheckRule["kind"],
    ReadonlyArray<readonly [keyof NightshiftCheckParams, unknown]>
  >
>;

function Heading(props: { readonly children: ReactNode }) {
  return (
    <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
      {props.children}
    </h3>
  );
}

/** Every rule, grouped by area, with its goal, results, history and controls. */
export function ChecksView(props: NightshiftTabProps) {
  const { state, projectId, commands } = props;
  const [observing, setObserving] = useState<NightshiftCheckRule | null>(null);
  const view = useNightshiftView(props.threadRef);
  const groups = checksByArea(state);

  return (
    <div className="flex min-w-0 flex-col gap-5 p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <NightshiftCommandButton
          size="sm"
          variant="outline"
          commands={commands}
          command={{ type: "installSuite", projectId, suite: "after-hours" }}
        >
          <T>Install the After Hours checks</T>
        </NightshiftCommandButton>
        <NightshiftCommandButton
          size="sm"
          variant="outline"
          commands={commands}
          command={{ type: "loadSample", projectId, sample: "five-jewel" }}
        >
          <T>Load the five-jewel sample</T>
        </NightshiftCommandButton>
        {state.briefAvailable ? (
          <NightshiftCommandButton
            size="sm"
            variant="outline"
            commands={commands}
            command={{
              type: "importDesignReference",
              projectId,
              name: "After-Hours-Full-Revamp.md",
              fromWorkspace: true,
            }}
          >
            <T>Import as design reference</T>
          </NightshiftCommandButton>
        ) : null}
        <NightshiftCommandButton
          size="sm"
          variant="outline"
          commands={commands}
          command={{
            type: "invalidate",
            projectId,
            dependency: "scripts",
            reason: "Marked in the Checks tab",
          }}
        >
          <T>Mark scripts changed</T>
        </NightshiftCommandButton>
        <NightshiftCommandButton
          size="sm"
          variant="outline"
          commands={commands}
          command={{
            type: "invalidate",
            projectId,
            dependency: "tunables",
            reason: "Marked in the Checks tab",
          }}
        >
          <T>Mark tunables changed</T>
        </NightshiftCommandButton>
      </div>
      {state.briefAvailable ? null : (
        <PasteDesignReference projectId={projectId} commands={commands} />
      )}
      <LastInvalidation state={state} />
      {state.scene?.sample ? (
        <p className="text-xs text-warning-foreground">
          <T>SAMPLE: these results come from synthetic fixture data, not a live build.</T>
        </p>
      ) : null}

      {groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>No checks yet. Install the After Hours checks to start.</T>
        </p>
      ) : null}
      {groups.map((group) => (
        <AreaSection key={group.area} area={group.area}>
          {group.rules.map((entry) => (
            <RuleCard
              key={entry.rule.id}
              entry={entry}
              state={state}
              projectId={projectId}
              commands={commands}
              selected={view.selectedRuleId === entry.rule.id}
              onObserve={() => setObserving(entry.rule)}
            />
          ))}
        </AreaSection>
      ))}

      <Baselines state={state} projectId={projectId} commands={commands} />
      <RecordObservationDialog
        rule={observing}
        projectId={projectId}
        commands={commands}
        onClose={() => setObserving(null)}
      />
    </div>
  );
}

/** Without the brief in the workspace, a design reference can be pasted in as text. */
function PasteDesignReference(props: {
  readonly projectId: NightshiftTabProps["projectId"];
  readonly commands: NightshiftCommands;
}) {
  const id = useId();
  const [name, setName] = useState("After-Hours-Full-Revamp.md");
  const [markdown, setMarkdown] = useState("");
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground">
        <T>Paste a design reference</T>
      </summary>
      <div className="mt-2 flex min-w-0 flex-col gap-2">
        <p className="text-xs text-muted-foreground">
          <T>The text is stored as data: only its headings are read, to link checks to sections.</T>
        </p>
        <Label htmlFor={`${id}-name`}>
          <T>Name</T>
        </Label>
        <Input
          id={`${id}-name`}
          size="sm"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Label htmlFor={`${id}-markdown`}>
          <T>Markdown</T>
        </Label>
        <Textarea
          id={`${id}-markdown`}
          rows={6}
          value={markdown}
          onChange={(event) => setMarkdown(event.target.value)}
        />
        {name.trim() && markdown.trim() ? (
          <NightshiftCommandButton
            size="sm"
            variant="outline"
            className="self-start"
            commands={props.commands}
            command={{
              type: "importDesignReference",
              projectId: props.projectId,
              name: name.trim(),
              markdown,
            }}
            onSuccess={() => setMarkdown("")}
          >
            <T>Import as design reference</T>
          </NightshiftCommandButton>
        ) : null}
      </div>
    </details>
  );
}

function LastInvalidation(props: { readonly state: NightshiftEnabledState }) {
  const gt = useGT();
  const last = props.state.invalidations[0];
  if (!last) return null;
  return (
    <Alert variant="info" size="compact">
      <AlertDescription>
        {gt`Last marked change: ${{ dependency: last.dependency }} at ${{ at: last.at }} (${{ reason: last.reason }})`}
      </AlertDescription>
    </Alert>
  );
}

// A rule with many results shows this many, most relevant first, until asked for all.
const SHOWN_RESULTS = 5;

function AreaSection(props: {
  readonly area: ReturnType<typeof checksByArea>[number]["area"];
  readonly children: ReactNode;
}) {
  const messages = useMessages();
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <Heading>{messages(CHECK_AREA_LABELS[props.area])}</Heading>
      {props.area === "first-session" ? (
        <p className="text-xs text-muted-foreground">
          <T>Studio timings show friction, not retention</T>
        </p>
      ) : null}
      <ul className="flex min-w-0 flex-col divide-y divide-border">{props.children}</ul>
    </section>
  );
}

function RuleCard(props: {
  readonly entry: ReturnType<typeof checksByArea>[number]["rules"][number];
  readonly state: NightshiftEnabledState;
  readonly projectId: NightshiftTabProps["projectId"];
  readonly commands: NightshiftCommands;
  readonly selected: boolean;
  readonly onObserve: () => void;
}) {
  const gt = useGT();
  const { rule, latest, history } = props.entry;
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? latest : latest.slice(0, SHOWN_RESULTS);
  const kind = CHECK_KINDS[rule.kind];
  const target = ruleTarget(rule);
  const launch = launchDetails(rule);
  return (
    <li className="flex min-w-0 flex-col gap-2 py-3" data-rule-id={rule.id}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h4 className="min-w-0 flex-1 text-sm font-medium text-foreground">{rule.title}</h4>
        {kind.compute && !launch?.manual ? null : (
          <Badge variant="outline" size="sm">
            <T>Manual</T>
          </Badge>
        )}
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <T>Enabled</T>
          <Switch
            size="sm"
            checked={rule.enabled}
            disabled={!props.commands.canWrite || props.commands.pending !== null}
            onCheckedChange={(enabled) =>
              void props.commands.run({
                type: "updateRule",
                projectId: props.projectId,
                id: rule.id,
                enabled,
              })
            }
            aria-label={gt`Enable ${{ title: rule.title }}`}
          />
        </label>
      </div>
      {launch ? (
        <p className="text-xs text-foreground">
          <span className="text-muted-foreground">
            <T>Why it matters:</T>{" "}
          </span>
          {launch.why}{" "}
          <a
            href={launch.docs}
            target="_blank"
            rel="noreferrer noopener"
            className="text-muted-foreground underline underline-offset-4"
          >
            <T>Roblox docs</T>
          </a>
        </p>
      ) : (
        <DesignGoal rule={rule} state={props.state} />
      )}
      {launch?.manual ? <p className="text-xs text-muted-foreground">{launch.manual}</p> : null}
      {kind.instruction ? (
        <p className="text-xs text-muted-foreground">{kind.instruction}</p>
      ) : null}
      {rule.kind in TARGET_FIELDS ? (
        <TargetEditor
          rule={rule}
          projectId={props.projectId}
          commands={props.commands}
          focus={props.selected}
        />
      ) : null}
      {!target && kind.targeted ? (
        <p className="text-xs text-foreground">
          <T>Missing: a target for this check.</T>
        </p>
      ) : null}
      {latest.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No result yet on this scene.</T>
        </p>
      ) : (
        <>
          <ul className="flex min-w-0 flex-col gap-1.5">
            {shown.map(({ run, state }) => (
              <ResultLine key={run.id} run={run} state={state} mapCheck={props.state.mapCheck} />
            ))}
          </ul>
          {latest.length > SHOWN_RESULTS ? (
            <Button
              size="xs"
              variant="link"
              className="self-start"
              aria-expanded={showAll}
              onClick={() => setShowAll(!showAll)}
            >
              {showAll
                ? gt`Show the ${{ count: SHOWN_RESULTS }} most relevant`
                : gt`Show all ${{ count: latest.length }}`}
            </Button>
          ) : null}
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="xs"
          variant="outline"
          disabled={!rule.enabled || props.state.scene === null}
          onClick={props.onObserve}
        >
          <T>Record observation</T>
        </Button>
      </div>
      {history.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-muted-foreground">
            {gt`History (${{ count: history.length }}), newest first`}
          </summary>
          <ul className="mt-1 flex flex-col gap-1.5">
            {history.map((run) => (
              <HistoryLine key={run.id} run={run} />
            ))}
          </ul>
        </details>
      ) : null}
    </li>
  );
}

function DesignGoal(props: {
  readonly rule: NightshiftCheckRule;
  readonly state: NightshiftEnabledState;
}) {
  const gt = useGT();
  const { rule, state } = props;
  const resolved = resolveDesignRef(rule.designGoal.ref, state.designReferences);
  const label =
    rule.designGoal.source === "sample"
      ? gt`Sample target`
      : rule.designGoal.source === "design-reference"
        ? gt`From the design reference`
        : rule.designGoal.source === "user"
          ? gt`Set by you`
          : gt`Design goal`;
  return (
    <div className="flex min-w-0 flex-col gap-0.5 text-xs">
      <p className="text-foreground">
        <span className="text-muted-foreground">{label}: </span>
        {rule.designGoal.text}
      </p>
      {resolved === null ? null : resolved.missing ? (
        <p className="text-warning-foreground">
          {gt`The reference ${{ id: resolved.referenceId }} is not imported in this project.`}
        </p>
      ) : (
        <>
          <p className="text-muted-foreground">
            {resolved.section
              ? `${resolved.reference.name} › ${resolved.section.title}`
              : gt`${{ name: resolved.reference.name }}: section not found`}
          </p>
          <details className="text-muted-foreground">
            <summary className="cursor-pointer">
              <T>Where is this stored?</T>
            </summary>
            <code className="break-all">
              .nightshift/design/{resolved.reference.sha256}.md
              {resolved.section ? `:${resolved.section.line}` : ""}
            </code>
          </details>
          {resolved.isNewest ? null : (
            <p className="text-warning-foreground">
              <T>
                A newer version of this design reference was imported; this rule still points at the
                older one.
              </T>
            </p>
          )}
        </>
      )}
    </div>
  );
}

function TargetEditor(props: {
  readonly rule: NightshiftCheckRule;
  readonly projectId: NightshiftTabProps["projectId"];
  readonly commands: NightshiftCommands;
  readonly focus: boolean;
}) {
  const messages = useMessages();
  const id = useId();
  const { rule } = props;
  const fields = TARGET_FIELDS[rule.kind as keyof typeof TARGET_FIELDS];
  const [draft, setDraft] = useState(() =>
    Object.fromEntries(fields.map(([key]) => [key, rule.params[key]?.toString() ?? ""])),
  );
  const first = useRef<HTMLInputElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves focus to the target field when a recommendation opens this rule
  useEffect(() => {
    if (!props.focus) return;
    first.current?.scrollIntoView({ block: "center" });
    first.current?.focus();
  }, [props.focus]);
  const params: { -readonly [K in keyof NightshiftCheckParams]: NightshiftCheckParams[K] } = {
    ...rule.params,
  };
  let valid = true;
  for (const [key] of fields) {
    const text = draft[key]?.trim() ?? "";
    if (text === "") {
      delete params[key];
      continue;
    }
    const value = Number(text);
    if (!Number.isFinite(value) || value < 0) valid = false;
    else params[key] = value;
  }
  return (
    <div className="flex min-w-0 flex-wrap items-end gap-2">
      {fields.map(([key, label], index) => (
        <div key={key} className="flex flex-col gap-1">
          <Label htmlFor={`${id}-${key}`}>{messages(label)}</Label>
          <Input
            id={`${id}-${key}`}
            ref={index === 0 ? first : undefined}
            type="number"
            min={0}
            size="sm"
            className="w-28"
            value={draft[key] ?? ""}
            onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
          />
        </div>
      ))}
      {valid ? (
        <NightshiftCommandButton
          size="sm"
          variant="outline"
          commands={props.commands}
          command={{ type: "updateRule", projectId: props.projectId, id: rule.id, params }}
        >
          <T>Save target</T>
        </NightshiftCommandButton>
      ) : (
        <p role="alert" className="text-xs text-destructive">
          <T>Targets are numbers of zero or more.</T>
        </p>
      )}
      <span className="text-xs text-muted-foreground">{ruleUnits(rule) ?? ""}</span>
    </div>
  );
}

function RunFacts(props: { readonly run: NightshiftCheckRun }) {
  const messages = useMessages();
  const { run } = props;
  return (
    <>
      {run.value !== undefined ? (
        <span data-numeric className="text-foreground">
          <ValueAgainstTarget run={run} />
        </span>
      ) : null}
      <span className="text-muted-foreground">{howObtained(run, messages)}</span>
      <span className="text-muted-foreground">{environmentText(run)}</span>
      {run.environmentDetail?.emulator ? (
        <span className="text-warning-foreground">
          <T>Emulator: cannot prove phone performance</T>
        </span>
      ) : null}
      {run.distribution ? (
        <span data-numeric className="text-muted-foreground">
          p50 {run.distribution.p50} · p95 {run.distribution.p95} · p99 {run.distribution.p99} · n=
          {run.distribution.samples}
        </span>
      ) : null}
      {run.denominator ? (
        <span data-numeric className="text-muted-foreground">
          {run.denominator.value} {run.denominator.label}
        </span>
      ) : null}
      {run.noEvidenceAcknowledged ? (
        <span className="text-warning-foreground">
          <T>No evidence attached</T>
        </span>
      ) : null}
      {(run.evidence ?? []).map((item) => (
        <span key={`${item.kind}:${item.ref}`} className="text-muted-foreground">
          {item.kind === "media" ? <MediaEvidenceLabel mediaId={item.ref} /> : evidenceLabel(item)}
        </span>
      ))}
    </>
  );
}

// The scene revision does not cover walls, so a pathfinding time says how old its map is.
function PathfindingNote(props: {
  readonly run: NightshiftCheckRun;
  readonly mapCheck: NightshiftMapCheck | undefined;
}) {
  const ago = useRelativeTimeState(wallsConfirmedAt(props.run, props.mapCheck));
  return (
    <p className="text-muted-foreground">
      {ago.status === "relative" ? (
        <T>
          Measured <Var>{ago.label}</Var>. Nightshift cannot see wall changes by itself: check for
          map changes before trusting this.
        </T>
      ) : (
        <T>
          Nightshift cannot see wall changes by itself: check for map changes before trusting this.
        </T>
      )}
    </p>
  );
}

function ResultLine(props: {
  readonly run: NightshiftCheckRun;
  readonly state: NightshiftCheckState;
  readonly mapCheck: NightshiftMapCheck | undefined;
}) {
  const messages = useMessages();
  const { run, state } = props;
  return (
    <li data-check-state={state} className="flex min-w-0 flex-col gap-0.5 text-xs">
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span className="font-medium text-foreground">{messages(CHECK_STATE_LABELS[state])}</span>
        <span className="text-foreground">
          {run.subjectId ?? null}
          {run.variant ? ` · ${run.variant}` : null}
        </span>
        <span className="min-w-0 text-foreground">{run.summary}</span>
      </p>
      <p className="flex min-w-0 flex-wrap gap-x-2">
        <RunFacts run={run} />
      </p>
      {run.estimateKind === "pathfinding" && state !== "stale" ? (
        <PathfindingNote run={run} mapCheck={props.mapCheck} />
      ) : null}
      <div className="flex">
        <AskButton
          reference={formatRef({ kind: "run", id: [run.id], at: run.sceneRevision })}
          name={run.summary}
        />
      </div>
      {state === "stale" ? (
        <p className="text-warning-foreground">
          <T>Stale: something it depends on changed since this was measured</T>
        </p>
      ) : null}
      {(state === "unknown" || state === "blocked") && run.missing.length > 0 ? (
        <ul className="ps-1 text-muted-foreground">
          {run.missing.map((line) => (
            <li key={line}>
              <T>
                Missing: <Var>{line}</Var>
              </T>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function HistoryLine(props: { readonly run: NightshiftCheckRun }) {
  const messages = useMessages();
  const { run } = props;
  return (
    <li className="flex min-w-0 flex-wrap gap-x-2 text-muted-foreground">
      <span>{run.finishedAt}</span>
      <span className="text-foreground">{messages(CHECK_STATE_LABELS[run.state])}</span>
      {run.subjectId ? <span>{run.subjectId}</span> : null}
      {run.variant ? <span>{run.variant}</span> : null}
      <RunFacts run={run} />
      <code>{run.id.slice(0, 8)}</code>
    </li>
  );
}

function Baselines(props: {
  readonly state: NightshiftEnabledState;
  readonly projectId: NightshiftTabProps["projectId"];
  readonly commands: NightshiftCommands;
}) {
  const gt = useGT();
  const messages = useMessages();
  const id = useId();
  const { state } = props;
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const baselines = sceneBaselines(state);
  const baseline = baselines.find((b) => b.id === chosen) ?? baselines[0] ?? null;
  const measuredAt = baseline ? baselineRevisionNote(baseline, state) : null;
  const current = state.latestByCheck.filter((run) => run.sceneId === state.scene?.id);
  const titleOf = (ruleId: string) => state.rules.find((r) => r.id === ruleId)?.title ?? ruleId;
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <Heading>
        <T>Baselines</T>
      </Heading>
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-name`}>
            <T>Name</T>
          </Label>
          <Input
            id={`${id}-name`}
            size="sm"
            className="w-48"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        {name.trim() && current.length > 0 ? (
          <NightshiftCommandButton
            size="sm"
            variant="outline"
            commands={props.commands}
            command={{
              type: "setBaseline",
              projectId: props.projectId,
              name: name.trim(),
              runIds: current.map((run) => run.id),
            }}
            onSuccess={() => setName("")}
          >
            <T>Save the current results as a baseline</T>
          </NightshiftCommandButton>
        ) : null}
      </div>
      {baselines.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No baseline yet.</T>
        </p>
      ) : (
        <>
          <div role="radiogroup" aria-label={gt`Baseline`} className="flex flex-wrap gap-1">
            {baselines.map((b) => (
              <Button
                key={b.id}
                size="xs"
                variant={b.id === baseline?.id ? "secondary" : "ghost"}
                role="radio"
                aria-checked={b.id === baseline?.id}
                onClick={() => setChosen(b.id)}
              >
                {b.name}
              </Button>
            ))}
          </div>
          {measuredAt ? (
            <p className="text-xs text-muted-foreground">
              {gt`Baseline measured at revision ${{ revision: measuredAt }}`}
            </p>
          ) : null}
          {baseline ? (
            <div className="min-w-0 overflow-x-auto">
              <table className="w-full text-start text-xs">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="py-1 pe-2 text-start font-normal">
                      <T>Check</T>
                    </th>
                    <th className="py-1 pe-2 text-start font-normal">{baseline.name}</th>
                    <th className="py-1 pe-2 text-start font-normal">
                      <T>Now</T>
                    </th>
                    <th className="py-1 text-start font-normal">
                      <T>Change</T>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {baselineRows(baseline, state).map((row) => (
                    <tr
                      key={JSON.stringify([row.ruleId, row.subjectId, row.variant])}
                      className="border-t border-border align-top"
                    >
                      <td className="py-1 pe-2">
                        {titleOf(row.ruleId)}
                        {row.subjectId ? ` · ${row.subjectId}` : null}
                        {row.variant ? ` · ${row.variant}` : null}
                      </td>
                      <td className="py-1 pe-2">
                        <BaselineCell run={row.before} />
                      </td>
                      <td className="py-1 pe-2">
                        <BaselineCell run={row.after} state={row.afterState} />
                      </td>
                      <td className="py-1">
                        {row.missing === "baseline" ? (
                          <T>Missing in the baseline</T>
                        ) : row.missing === "current" ? (
                          <T>Missing now</T>
                        ) : row.delta !== undefined ? (
                          `${row.delta > 0 ? "+" : ""}${row.delta.toFixed(1)} ${row.after?.units ?? ""}`
                        ) : (
                          messages(VERDICT_LABELS[row.verdict])
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

/** A result in the comparison; `state` is the state it has now, when it is a current result. */
function BaselineCell(props: {
  readonly run: NightshiftCheckRun | undefined;
  readonly state?: NightshiftCheckState | undefined;
}) {
  const messages = useMessages();
  const { run } = props;
  if (!run) {
    return (
      <span className="text-muted-foreground">
        <T>Missing</T>
      </span>
    );
  }
  return (
    <span className="flex flex-col">
      <span>
        {messages(CHECK_STATE_LABELS[props.state ?? run.state])}
        {run.value === undefined ? null : ` · ${run.value.toFixed(1)} ${run.units ?? ""}`}
      </span>
      <span className="text-muted-foreground">{environmentText(run)}</span>
      {run.environmentDetail?.emulator ? (
        <span className="text-warning-foreground">
          <T>Emulator: cannot prove phone performance</T>
        </span>
      ) : null}
    </span>
  );
}
