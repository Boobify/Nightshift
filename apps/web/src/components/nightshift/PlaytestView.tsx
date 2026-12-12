import type {
  NightshiftCheckRun,
  NightshiftEnvironmentDetail,
  NightshiftPlaytestSummary,
  ProjectId,
  ScopedProjectRef,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { useId, useState, type ReactNode } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { NightshiftCommandButton, type NightshiftCommands } from "./NightshiftCommandButton";
import { VERDICT_LABELS } from "./ChangeComparison";
import { CHECK_STATE_LABELS } from "./nightshiftLabels";
import type { NightshiftTabProps } from "./NightshiftPanel";
import { useNightshiftPanelStore, useNightshiftView } from "./nightshiftPanelStore";
import { snapshotRuns } from "@t3tools/shared/nightshift/checks";
import { environmentText, ZOO_CROSSING_SCENARIO } from "@t3tools/shared/nightshift/playtest";
import {
  compareSessions,
  parseScenarioDraft,
  scenarioDraft,
  type ScenarioDraft,
} from "./playtest.logic";
import { PLAYTEST_STATUS_LABELS, PlaytestSessionLoader } from "./PlaytestSession";
import { RoundsSummary } from "./PlaytestSignals";

// Enough to hold a whole log's index, so a comparison reads only the records.
const PAST_EVERY_EVENT = 20_000;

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

type Editing = { readonly draft: ScenarioDraft } | { readonly scenarioId: string } | null;

export function PlaytestView(props: NightshiftTabProps) {
  const { state, projectId, commands, threadRef } = props;
  const view = useNightshiftView(threadRef);
  const projectRef: ScopedProjectRef = { environmentId: threadRef.environmentId, projectId };
  const running = state.playtests.find((p) => p.status === "running");
  const openId = view.selectedPlaytestId ?? running?.id ?? null;
  const [editing, setEditing] = useState<Editing>(null);
  const [environment, setEnvironment] = useState<NightshiftEnvironmentDetail>({});
  const [compare, setCompare] = useState<ReadonlyArray<string>>([]);
  const select = (playtestId: string | null) =>
    useNightshiftPanelStore.getState().setView(threadRef, { selectedPlaytestId: playtestId });
  const hasStarter = state.scenarios.some((s) => s.id === ZOO_CROSSING_SCENARIO.id);
  const compared = compare
    .map((id) => state.playtests.find((p) => p.id === id))
    .filter((p): p is NightshiftPlaytestSummary => p !== undefined);

  return (
    <div className="flex min-w-0 flex-col gap-5 p-3">
      {openId !== null ? (
        <PlaytestSessionLoader
          key={openId}
          playtestId={openId}
          projectId={projectId}
          projectRef={projectRef}
          commands={commands}
          onClose={() => select(null)}
          scene={state.scene}
          closeCallSeconds={state.project.closeCallSeconds}
        />
      ) : null}
      {editing !== null ? (
        "draft" in editing ? (
          <ScenarioEditor
            draft={editing.draft}
            projectId={projectId}
            commands={commands}
            onDone={() => setEditing(null)}
          />
        ) : (
          <ScenarioLoader
            scenarioId={editing.scenarioId}
            projectRef={projectRef}
            commands={commands}
            onDone={() => setEditing(null)}
          />
        )
      ) : null}
      <Section title={<T>Scenarios</T>}>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              setEditing({
                draft: {
                  ...scenarioDraft({
                    ...ZOO_CROSSING_SCENARIO,
                    id: `scenario-${Date.now().toString(36)}`,
                    name: "",
                    venue: state.scene?.venue ?? "",
                    startConditions: [],
                    steps: [],
                    stopConditions: [],
                    assertions: [],
                  }),
                },
              })
            }
          >
            <T>New scenario</T>
          </Button>
          {state.scene?.sample && !hasStarter ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEditing({ draft: scenarioDraft(ZOO_CROSSING_SCENARIO) })}
            >
              <T>Use the starter scenario: Zoo crossing: quiet, noisy, feint</T>
            </Button>
          ) : null}
        </div>
        <EnvironmentFields value={environment} onChange={setEnvironment} />
        {state.scenarios.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>No scenarios yet. A scenario lists the steps to play and what must hold.</T>
          </p>
        ) : (
          <ul className="flex min-w-0 flex-col divide-y divide-border">
            {state.scenarios.map((scenario) => (
              <li key={scenario.id} className="flex min-w-0 flex-wrap items-center gap-2 py-2">
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium text-foreground">
                    {scenario.name}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    <T>
                      <Var>{scenario.venue || "-"}</Var> · <Var>{scenario.role}</Var> ·{" "}
                      <Var>{scenario.steps}</Var> steps · <Var>{scenario.assertions}</Var>{" "}
                      assertions
                    </T>
                  </span>
                </div>
                <Button
                  size="sm"
                  disabled={
                    running !== undefined || !commands.canWrite || commands.pending !== null
                  }
                  onClick={() =>
                    void commands.run(
                      {
                        type: "startPlaytest",
                        projectId,
                        scenarioId: scenario.id,
                        environmentDetail: environment,
                      },
                      // The new session stays open after it ends, until it is closed.
                      (result) =>
                        select(
                          (result.state.enabled &&
                            result.state.playtests.find((p) => p.status === "running")?.id) ||
                            null,
                        ),
                    )
                  }
                >
                  <T>Start</T>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setEditing({ scenarioId: scenario.id })}
                >
                  <T>Edit</T>
                </Button>
                <NightshiftCommandButton
                  size="sm"
                  variant="ghost"
                  commands={commands}
                  command={{ type: "deleteScenario", projectId, scenarioId: scenario.id }}
                >
                  <T>Delete</T>
                </NightshiftCommandButton>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={<T>Sessions</T>}>
        {state.playtests.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>No sessions yet.</T>
          </p>
        ) : (
          <SessionList
            playtests={state.playtests}
            compare={compare}
            onCompare={setCompare}
            onOpen={select}
          />
        )}
        {compared.length === 2 ? (
          compared[0]!.scenarioId === compared[1]!.scenarioId ? (
            <SessionComparison
              ids={[compared[0]!.id, compared[1]!.id]}
              projectRef={projectRef}
              runs={snapshotRuns(state)}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              <T>Pick two sessions of the same scenario to compare them.</T>
            </p>
          )
        ) : null}
      </Section>
      <Section title={<T>Rounds</T>}>
        <RoundsSummary
          playtests={state.playtests}
          closeCallSeconds={state.project.closeCallSeconds}
        />
      </Section>
    </div>
  );
}

function EnvironmentFields(props: {
  readonly value: NightshiftEnvironmentDetail;
  readonly onChange: (value: NightshiftEnvironmentDetail) => void;
}) {
  const id = useId();
  const field = (key: "device" | "network" | "build", label: ReactNode) => (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={`${id}-${key}`}>{label}</Label>
      <Input
        id={`${id}-${key}`}
        size="sm"
        value={props.value[key] ?? ""}
        onChange={(event) => {
          const text = event.target.value.slice(0, 256);
          const next = { ...props.value };
          if (text.trim() === "") delete next[key];
          else next[key] = text;
          props.onChange(next);
        }}
      />
    </div>
  );
  return (
    <fieldset className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(8rem,1fr))] gap-2">
      <legend className="mb-1 text-xs text-muted-foreground">
        <T>Environment for the next run</T>
      </legend>
      {field("device", <T>Device</T>)}
      {field("network", <T>Network</T>)}
      {field("build", <T>Build</T>)}
      <label className="flex items-center gap-2 self-end text-sm">
        <Checkbox
          checked={props.value.emulator === true}
          onCheckedChange={(checked) => {
            const { emulator: _previous, ...rest } = props.value;
            props.onChange(checked === true ? { ...rest, emulator: true } : rest);
          }}
        />
        <T>Emulator</T>
      </label>
    </fieldset>
  );
}

function SessionList(props: {
  readonly playtests: ReadonlyArray<NightshiftPlaytestSummary>;
  readonly compare: ReadonlyArray<string>;
  readonly onCompare: (ids: ReadonlyArray<string>) => void;
  readonly onOpen: (id: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <ul className="flex min-w-0 flex-col divide-y divide-border">
      {props.playtests.map((playtest) => {
        const checked = props.compare.includes(playtest.id);
        return (
          <li key={playtest.id} className="flex min-w-0 flex-wrap items-center gap-2 py-2 text-xs">
            <Checkbox
              aria-label={gt`Compare ${playtest.name}, ${playtest.startedAt}`}
              checked={checked}
              onCheckedChange={(next) =>
                props.onCompare(
                  next === true
                    ? [...props.compare, playtest.id].slice(-2)
                    : props.compare.filter((id) => id !== playtest.id),
                )
              }
            />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm text-foreground">{playtest.name}</span>
              <span className="text-muted-foreground">
                {new Date(playtest.startedAt).toLocaleString()} ·{" "}
                {environmentText(playtest.environmentDetail) || "-"}
              </span>
            </div>
            <Badge variant={playtest.status === "failed" ? "error" : "outline"}>
              {messages(PLAYTEST_STATUS_LABELS[playtest.status])}
            </Badge>
            <Button size="sm" variant="ghost" onClick={() => props.onOpen(playtest.id)}>
              <T>Open</T>
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

function SessionComparison(props: {
  readonly ids: readonly [string, string];
  readonly projectRef: ScopedProjectRef;
  readonly runs: ReadonlyArray<NightshiftCheckRun>;
}) {
  const messages = useMessages();
  const read = (playtestId: string) =>
    serverEnvironment.nightshiftPlaytestLog({
      environmentId: props.projectRef.environmentId,
      input: { projectId: props.projectRef.projectId, playtestId, fromIndex: PAST_EVERY_EVENT },
    });
  const before = useEnvironmentQuery(read(props.ids[0]), messages).data?.playtest;
  const after = useEnvironmentQuery(read(props.ids[1]), messages).data?.playtest;
  if (!before || !after) return <Spinner size="md" tone="muted" />;
  const comparison = compareSessions(before, after);
  const runState = (runId: string | undefined) => {
    const run = runId === undefined ? undefined : props.runs.find((r) => r.id === runId);
    return run ? messages(CHECK_STATE_LABELS[run.state]) : runId ? runId.slice(0, 8) : "-";
  };
  const duration = (ms: number | null) => (ms === null ? "-" : `${(ms / 1000).toFixed(1)} s`);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {comparison.comparable ? null : (
        <Alert variant="warning" size="compact">
          <AlertDescription>{messages(VERDICT_LABELS["not-comparable"])}</AlertDescription>
        </Alert>
      )}
      <div className="min-w-0 overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th scope="col" className="py-1 pr-2 font-normal">
                <T>Session</T>
              </th>
              <th scope="col" className="py-1 pr-2 font-normal">
                {new Date(before.startedAt).toLocaleString()}
              </th>
              <th scope="col" className="py-1 font-normal">
                {new Date(after.startedAt).toLocaleString()}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row" className="py-1 pr-2 text-left font-normal">
                <T>Duration</T>
              </th>
              <td className="py-1 pr-2">{duration(comparison.durations[0])}</td>
              <td className="py-1">{duration(comparison.durations[1])}</td>
            </tr>
            <tr>
              <th scope="row" className="py-1 pr-2 text-left font-normal">
                <T>Scene revision</T>
              </th>
              <td className="py-1 pr-2">{before.sceneRevision?.slice(0, 8) ?? "-"}</td>
              <td className="py-1">{after.sceneRevision?.slice(0, 8) ?? "-"}</td>
            </tr>
            <tr>
              <th scope="row" className="py-1 pr-2 text-left font-normal">
                <T>Environment</T>
              </th>
              <td className="py-1 pr-2">{environmentText(before.environmentDetail) || "-"}</td>
              <td className="py-1">{environmentText(after.environmentDetail) || "-"}</td>
            </tr>
            {comparison.rows.map((row) => (
              <tr key={`${row.kind}:${row.id}`}>
                <th scope="row" className="py-1 pr-2 text-left font-normal break-words">
                  {row.label}
                  {row.ruleId ? (
                    <span className="text-muted-foreground"> · {row.ruleId}</span>
                  ) : null}
                </th>
                <td className="py-1 pr-2">
                  {row.before ?? "-"}
                  {row.ruleId ? ` · ${runState(row.beforeRunId)}` : ""}
                </td>
                <td className="py-1">
                  {row.after ?? "-"}
                  {row.ruleId ? ` · ${runState(row.afterRunId)}` : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ScenarioLoader(props: {
  readonly scenarioId: string;
  readonly projectRef: ScopedProjectRef;
  readonly commands: NightshiftCommands;
  readonly onDone: () => void;
}) {
  const messages = useMessages();
  const query = useEnvironmentQuery(
    serverEnvironment.nightshiftScenario({
      environmentId: props.projectRef.environmentId,
      input: { projectId: props.projectRef.projectId, scenarioId: props.scenarioId },
    }),
    messages,
  );
  if (query.error !== null) {
    return (
      <Alert variant="error">
        <AlertDescription>{query.error}</AlertDescription>
      </Alert>
    );
  }
  if (query.data === null) return <Spinner size="md" tone="muted" />;
  return (
    <ScenarioEditor
      draft={scenarioDraft(query.data)}
      projectId={props.projectRef.projectId}
      commands={props.commands}
      onDone={props.onDone}
    />
  );
}

function ScenarioEditor(props: {
  readonly draft: ScenarioDraft;
  readonly projectId: ProjectId;
  readonly commands: NightshiftCommands;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const id = useId();
  const [draft, setDraft] = useState(props.draft);
  const [problem, setProblem] = useState<string | null>(null);
  const parsed = parseScenarioDraft(draft);
  const text = (key: "name" | "venue" | "seed" | "device" | "network", label: ReactNode) => (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={`${id}-${key}`}>{label}</Label>
      <Input
        id={`${id}-${key}`}
        value={draft[key]}
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value.slice(0, 256) })}
      />
    </div>
  );
  const area = (
    key: "startConditions" | "steps" | "stopConditions" | "assertions",
    label: ReactNode,
    hint: ReactNode,
  ) => (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={`${id}-${key}`}>{label}</Label>
      <Textarea
        id={`${id}-${key}`}
        rows={3}
        value={draft[key]}
        aria-describedby={`${id}-${key}-hint`}
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
      />
      <p id={`${id}-${key}-hint`} className="text-xs text-muted-foreground">
        {hint}
      </p>
    </div>
  );
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-3">
      <h3 className="text-sm font-medium text-foreground">
        <T>Scenario</T>
      </h3>
      {text("name", <T>Name</T>)}
      {text("venue", <T>Venue</T>)}
      <RadioGroup
        value={draft.role}
        onValueChange={(value) =>
          setDraft({ ...draft, role: value === "guard" ? "guard" : "thief" })
        }
        aria-label={gt`Role`}
      >
        <label className="flex items-center gap-2 text-sm">
          <Radio value="thief" />
          <T>Thief</T>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Radio value="guard" />
          <T>Guard</T>
        </label>
      </RadioGroup>
      {text("seed", <T>Seed (optional)</T>)}
      {text("device", <T>Device (optional)</T>)}
      {text("network", <T>Network (optional)</T>)}
      {area("startConditions", <T>Start conditions</T>, <T>One per line.</T>)}
      {area(
        "steps",
        <T>Steps</T>,
        <T>One per line: the instruction, then " | " and what should happen.</T>,
      )}
      {area("stopConditions", <T>Stop conditions</T>, <T>One per line.</T>)}
      {area(
        "assertions",
        <T>Assertions</T>,
        <T>
          One per line: what must hold, then " | " and a check rule id to record it as a result.
        </T>,
      )}
      {"error" in parsed ? (
        <p className="text-xs text-muted-foreground">
          {parsed.error === "name" ? (
            <T>Give the scenario a name.</T>
          ) : (
            <T>Add at least one step.</T>
          )}
        </p>
      ) : null}
      {problem !== null ? (
        <Alert variant="error">
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={
            "error" in parsed || !props.commands.canWrite || props.commands.pending !== null
          }
          onClick={() => {
            if ("error" in parsed) return;
            void props.commands
              .run(
                { type: "saveScenario", projectId: props.projectId, scenario: parsed.scenario },
                props.onDone,
              )
              .then((error) => setProblem(error?.detail ?? null));
          }}
        >
          <T>Save scenario</T>
        </Button>
        <Button variant="outline" onClick={props.onDone}>
          <T>Cancel</T>
        </Button>
      </div>
    </section>
  );
}
