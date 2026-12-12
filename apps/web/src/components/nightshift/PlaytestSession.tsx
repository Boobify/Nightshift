import type {
  NightshiftPlaytest,
  NightshiftPlaytestEvent,
  NightshiftScene,
  ProjectId,
  ScopedProjectRef,
} from "@t3tools/contracts";
import { formatRef } from "@t3tools/shared/nightshift/askAbout";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useId, useState, useSyncExternalStore } from "react";

import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { m } from "../../i18n/messages";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle } from "../ui/toggle";
import { AskButton } from "./AskAboutThis";
import { NightshiftCommandButton, type NightshiftCommands } from "./NightshiftCommandButton";
import {
  environmentText,
  evidenceText,
  incompleteReason,
  reproductionDraft,
} from "@t3tools/shared/nightshift/playtest";
import { MediaEvidenceLabel, MediaPicker } from "./MediaLibrary";
import { filterEvents, scrubTo, timelineMarks } from "./playtest.logic";
import { SignalsSection } from "./PlaytestSignals";

export const PLAYTEST_STATUS_LABELS = {
  running: msg({ context: "playtest status" })`Running`,
  passed: msg({ context: "playtest status" })`Passed`,
  failed: msg({ context: "playtest status" })`Failed`,
  cancelled: msg({ context: "playtest status" })`Cancelled`,
  incomplete: msg({ context: "playtest status" })`Incomplete`,
} satisfies Record<NightshiftPlaytest["status"], unknown>;

const OUTCOME_LABELS = {
  done: msg({ context: "playtest step outcome" })`Done`,
  failed: msg({ context: "playtest step outcome" })`Failed`,
  skipped: msg({ context: "playtest step outcome" })`Skipped`,
  pass: msg({ context: "playtest assertion outcome" })`Pass`,
  fail: msg({ context: "playtest assertion outcome" })`Fail`,
} as const;

const SIDES = [
  { side: "server", label: msg({ context: "log side" })`Server` },
  { side: "client", label: msg({ context: "log side" })`Client` },
  { side: "manual", label: msg({ context: "log side" })`Manual` },
  { side: "agent", label: msg({ context: "log side" })`Agent` },
] as const satisfies ReadonlyArray<{ side: NightshiftPlaytestEvent["side"]; label: unknown }>;

// The log list shows this many filtered events around the cursor.
const LOG_WINDOW = 100;

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

function useElapsedMs(startedAt: string, ticking: boolean) {
  const subscribe = (onChange: () => void) => {
    if (!ticking) return () => {};
    const timer = setInterval(onChange, 1000);
    return () => clearInterval(timer);
  };
  // Whole seconds, so the snapshot only changes when the shown time does.
  const snapshot = () => Math.floor((Date.now() - Date.parse(startedAt)) / 1000) * 1000;
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export interface PlaytestSessionProps {
  readonly playtest: NightshiftPlaytest;
  readonly events: ReadonlyArray<NightshiftPlaytestEvent>;
  readonly projectId: ProjectId;
  readonly projectRef: ScopedProjectRef;
  readonly commands: NightshiftCommands;
  readonly onClose: () => void;
  /** The active scene, for out-of-bounds positions, and the project's close-call threshold. */
  readonly scene?: NightshiftScene | null;
  readonly closeCallSeconds?: number | undefined;
}

/** One session, read through its log stream: the guided runner while it runs, then its record. */
export function PlaytestSessionLoader(
  props: Omit<PlaytestSessionProps, "playtest" | "events"> & { readonly playtestId: string },
) {
  const messages = useMessages();
  const query = useEnvironmentQuery(
    serverEnvironment.nightshiftPlaytestLog({
      environmentId: props.projectRef.environmentId,
      input: { projectId: props.projectId, playtestId: props.playtestId, fromIndex: 0 },
    }),
    messages,
  );
  const playtest = query.data?.playtest;
  if (!playtest) {
    return query.error !== null ? (
      <Alert variant="error">
        <AlertDescription>{query.error}</AlertDescription>
      </Alert>
    ) : (
      <Spinner size="md" tone="muted" />
    );
  }
  return <PlaytestSession {...props} playtest={playtest} events={query.data?.events ?? []} />;
}

export function PlaytestSession(props: PlaytestSessionProps) {
  const { playtest, commands, projectId } = props;
  const messages = useMessages();
  const running = playtest.status === "running";
  const elapsed = useElapsedMs(playtest.startedAt, running);
  const duration =
    playtest.finishedAt === undefined
      ? elapsed
      : Date.parse(playtest.finishedAt) - Date.parse(playtest.startedAt);
  const newThread = useNewThreadHandler();
  const environment = environmentText(playtest.environmentDetail);

  return (
    <section className="flex min-w-0 flex-col gap-4 rounded-lg border border-border p-3">
      <header className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
          {playtest.scenario.name}
        </h3>
        <Badge variant={playtest.status === "failed" ? "error" : "outline"}>
          {messages(PLAYTEST_STATUS_LABELS[playtest.status])}
        </Badge>
        <span className="text-xs text-muted-foreground tabular-nums" aria-live="off">
          {seconds(duration)}
        </span>
        <Button size="sm" variant="ghost" onClick={props.onClose}>
          <T>Close</T>
        </Button>
      </header>
      <p className="text-xs text-muted-foreground">
        <T>
          Environment: <Var>{environment || "-"}</Var> · Scene revision:{" "}
          <Var>{playtest.sceneRevision?.slice(0, 8) ?? "-"}</Var>
        </T>
      </p>
      {running ? (
        <GuidedRunner playtest={playtest} commands={commands} projectId={projectId} />
      ) : (
        <Outcomes playtest={playtest} />
      )}
      <SignalsSection
        playtest={playtest}
        events={props.events}
        scene={props.scene ?? null}
        closeCallSeconds={props.closeCallSeconds}
        commands={commands}
        projectId={projectId}
      />
      <EvidenceSection playtest={playtest} commands={commands} projectId={projectId} />
      <ConsoleSection playtest={playtest} commands={commands} projectId={projectId} />
      <LogViewer playtest={playtest} events={props.events} duration={duration} />
      {playtest.status === "failed" ? (
        <Button
          variant="outline"
          className="self-start"
          onClick={() =>
            void newThread(props.projectRef, {
              prompt: reproductionDraft(playtest, props.events),
            }).then(
              () =>
                toastManager.add({
                  type: "info",
                  title: m(msg("Draft started in a new thread. Nothing was sent.")),
                }),
              () =>
                toastManager.add({
                  type: "error",
                  title: m(msg("The new thread could not be started")),
                }),
            )
          }
        >
          <T>Open a reproduction thread</T>
        </Button>
      ) : null}
    </section>
  );
}

type SessionPart = Pick<PlaytestSessionProps, "playtest" | "commands" | "projectId">;

function GuidedRunner({ playtest, commands, projectId }: SessionPart) {
  const gt = useGT();
  const messages = useMessages();
  const noteId = useId();
  const [note, setNote] = useState("");
  const marked = new Map(playtest.steps.map((step) => [step.stepId, step]));
  const current = playtest.scenario.steps.find((step) => !marked.has(step.id));
  const onMarked = () => setNote("");

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {current ? (
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-xs text-muted-foreground">
            <T>
              Step <Var>{playtest.scenario.steps.indexOf(current) + 1}</Var> of{" "}
              <Var>{playtest.scenario.steps.length}</Var>
            </T>
          </p>
          <p className="text-lg font-medium break-words text-foreground">{current.instruction}</p>
          {current.expected ? (
            <p className="text-sm break-words text-muted-foreground">
              <T>
                Expected: <Var>{current.expected}</Var>
              </T>
            </p>
          ) : null}
          <Label htmlFor={noteId}>
            <T>Note (optional)</T>
          </Label>
          <Input id={noteId} value={note} onChange={(event) => setNote(event.target.value)} />
          <div className="flex flex-wrap gap-2">
            {(["done", "failed", "skipped"] as const).map((outcome) => (
              <NightshiftCommandButton
                key={outcome}
                commands={commands}
                command={{
                  type: "setStepOutcome",
                  projectId,
                  playtestId: playtest.id,
                  stepId: current.id,
                  outcome,
                  ...(note.trim() ? { note: note.trim().slice(0, 4000) } : {}),
                }}
                variant={outcome === "done" ? "default" : "outline"}
                onSuccess={onMarked}
              >
                {outcome === "done" ? (
                  <T>Done</T>
                ) : outcome === "failed" ? (
                  <T>Failed</T>
                ) : (
                  <T>Skip</T>
                )}
              </NightshiftCommandButton>
            ))}
          </div>
        </div>
      ) : (
        <p className="text-sm text-foreground">
          <T>Every step is marked. Check the assertions, then finish the run.</T>
        </p>
      )}
      <StepList playtest={playtest} />
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="text-xs font-medium text-muted-foreground">
          <T>Assertions</T>
        </legend>
        {playtest.scenario.assertions.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>This scenario has no assertions.</T>
          </p>
        ) : null}
        {playtest.scenario.assertions.map((assertion) => {
          const outcome = playtest.assertions.find((a) => a.assertionId === assertion.id);
          return (
            <div key={assertion.id} className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 break-words">{assertion.text}</span>
              {outcome ? (
                <Badge variant={outcome.outcome === "fail" ? "error" : "success"}>
                  {messages(OUTCOME_LABELS[outcome.outcome])}
                </Badge>
              ) : null}
              {(["pass", "fail"] as const).map((value) => (
                <NightshiftCommandButton
                  key={value}
                  size="sm"
                  variant="outline"
                  commands={commands}
                  aria-label={
                    value === "pass" ? gt`Pass: ${assertion.text}` : gt`Fail: ${assertion.text}`
                  }
                  command={{
                    type: "setAssertionOutcome",
                    projectId,
                    playtestId: playtest.id,
                    assertionId: assertion.id,
                    outcome: value,
                  }}
                >
                  {value === "pass" ? <T>Pass</T> : <T>Fail</T>}
                </NightshiftCommandButton>
              ))}
            </div>
          );
        })}
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <NightshiftCommandButton
          commands={commands}
          command={{ type: "finishPlaytest", projectId, playtestId: playtest.id }}
        >
          <T>Finish run</T>
        </NightshiftCommandButton>
        <NightshiftCommandButton
          commands={commands}
          variant="outline"
          command={{ type: "cancelPlaytest", projectId, playtestId: playtest.id }}
        >
          <T>Cancel run</T>
        </NightshiftCommandButton>
      </div>
      <p className="text-xs text-muted-foreground">
        <T>
          Cancelling keeps everything recorded so far. A cancelled run is never a pass; only its
          failed assertions are stored as results.
        </T>
      </p>
    </div>
  );
}

function StepList({ playtest }: Pick<SessionPart, "playtest">) {
  const messages = useMessages();
  return (
    <ol className="flex min-w-0 list-decimal flex-col gap-1 pl-5 text-xs">
      {playtest.scenario.steps.map((step) => {
        const outcome = playtest.steps.find((s) => s.stepId === step.id);
        return (
          <li key={step.id} className="break-words">
            {step.instruction}
            {outcome ? (
              <span className="text-muted-foreground">
                {" "}
                · {messages(OUTCOME_LABELS[outcome.outcome])}
                {outcome.note ? ` · ${outcome.note}` : ""}
              </span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

const INCOMPLETE_LABELS = {
  "no-assertions": msg("No assertions were checked"),
  steps: msg("Some steps were skipped or not marked done"),
  assertions: msg("Some assertions were not checked"),
} satisfies Record<NonNullable<ReturnType<typeof incompleteReason>>, unknown>;

function Outcomes({ playtest }: Pick<SessionPart, "playtest">) {
  const messages = useMessages();
  const reason = playtest.status === "incomplete" ? incompleteReason(playtest) : null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {reason ? (
        <p className="text-xs text-warning-foreground">{messages(INCOMPLETE_LABELS[reason])}</p>
      ) : null}
      <StepList playtest={playtest} />
      <ul className="flex min-w-0 flex-col gap-1 text-xs">
        {playtest.scenario.assertions.map((assertion) => {
          const outcome = playtest.assertions.find((a) => a.assertionId === assertion.id);
          const check = playtest.checkRuns?.find((entry) => entry.assertionId === assertion.id);
          return (
            <li key={assertion.id} className="break-words">
              {assertion.text} ·{" "}
              {outcome ? messages(OUTCOME_LABELS[outcome.outcome]) : <T>not marked</T>}
              {check?.runId ? (
                <span className="text-muted-foreground">
                  {" "}
                  <T>
                    · stored as run <Var>{check.runId.slice(0, 8)}</Var> for{" "}
                    <Var>{check.ruleId}</Var>
                  </T>
                </span>
              ) : null}
              {check?.problem ? (
                <span className="text-warning-foreground">
                  {" "}
                  <T>
                    · not stored as a result: <Var>{check.problem}</Var>
                  </T>
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function EvidenceSection({ playtest, commands, projectId }: SessionPart) {
  const gt = useGT();
  const id = useId();
  const [note, setNote] = useState("");
  const [mediaId, setMediaId] = useState<string | null>(null);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h4 className="text-xs font-medium text-muted-foreground">
        <T>Evidence</T>
      </h4>
      {playtest.evidence.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No evidence attached</T>
        </p>
      ) : (
        <ul className="flex min-w-0 flex-col gap-1 text-xs">
          {playtest.evidence.map((item, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- evidence is append-only, so its index is stable
            <li key={index} className="break-words">
              {item.kind === "media" ? (
                <MediaEvidenceLabel mediaId={item.ref} />
              ) : (
                evidenceText(item)
              )}
              {playtest.addedAfterRun?.includes(index) ? (
                <span className="text-muted-foreground">
                  {" "}
                  <T>(added after the run)</T>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <MediaPicker label={gt`Media to attach`} value={mediaId} onChange={setMediaId} />
        <NightshiftCommandButton
          variant="outline"
          disabled={mediaId === null}
          commands={commands}
          command={{
            type: "attachPlaytestEvidence",
            projectId,
            playtestId: playtest.id,
            evidence: { kind: "media", ref: mediaId ?? "" },
          }}
          onSuccess={() => setMediaId(null)}
        >
          <T>Attach media</T>
        </NightshiftCommandButton>
      </div>
      <Label htmlFor={id}>
        <T>Attach evidence: a note</T>
      </Label>
      <div className="flex min-w-0 gap-2">
        <Input id={id} value={note} onChange={(event) => setNote(event.target.value)} />
        <Button
          variant="outline"
          disabled={note.trim() === "" || !commands.canWrite || commands.pending !== null}
          onClick={() =>
            void commands.run(
              {
                type: "attachPlaytestEvidence",
                projectId,
                playtestId: playtest.id,
                evidence: { kind: "note", ref: note.trim().slice(0, 4000) },
              },
              () => setNote(""),
            )
          }
        >
          <T>Attach evidence</T>
        </Button>
      </div>
    </div>
  );
}

function ConsoleSection({ playtest, commands, projectId }: SessionPart) {
  const id = useId();
  const [text, setText] = useState("");
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="text-xs text-muted-foreground">
        {playtest.source === "studio-native" ? (
          <T>
            Console capture: reading the bound Studio session's console every 2 s while this run
            records. Server and client sides are inferred from the data model unless a line names
            its side.
          </T>
        ) : (
          <T>
            Console capture: not available natively. Ask an agent to submit the log, or paste it.
          </T>
        )}
      </p>
      <Label htmlFor={id}>
        <T>Paste log lines</T>
      </Label>
      <Textarea id={id} rows={3} value={text} onChange={(event) => setText(event.target.value)} />
      <Button
        variant="outline"
        className="self-start"
        disabled={text.trim() === "" || !commands.canWrite || commands.pending !== null}
        onClick={() =>
          void commands.run(
            {
              type: "recordPlaytestEvent",
              projectId,
              playtestId: playtest.id,
              text: text.slice(0, 1_000_000),
            },
            () => setText(""),
          )
        }
      >
        <T>Add to the log</T>
      </Button>
    </div>
  );
}

function LogViewer(props: {
  readonly playtest: NightshiftPlaytest;
  readonly events: ReadonlyArray<NightshiftPlaytestEvent>;
  readonly duration: number;
}) {
  const gt = useGT();
  const messages = useMessages();
  const searchId = useId();
  const scrubId = useId();
  const [sides, setSides] = useState<ReadonlySet<NightshiftPlaytestEvent["side"]>>(
    () => new Set(["server", "client", "manual", "agent"]),
  );
  const [query, setQuery] = useState("");
  // null follows the newest event.
  const [cursor, setCursor] = useState<number | null>(null);
  const { events } = props;
  const visible = filterEvents(events, { sides, query });
  const marks = timelineMarks(props.playtest);
  const end = Math.max(props.duration, events.at(-1)?.t ?? 0, marks.at(-1)?.t ?? 0);
  const at = cursor ?? end;
  const index = scrubTo(
    visible.map((i) => events[i]!.t),
    at,
  );
  const mark =
    marks[
      scrubTo(
        marks.map((m) => m.t),
        at,
      )
    ];
  const shown = visible.slice(Math.max(0, index - LOG_WINDOW), index + 1 + LOG_WINDOW);
  const currentIndex = visible[index];
  const currentEvent = currentIndex === undefined ? undefined : events[currentIndex];
  const inferred = events.some((event) => event.sideInferred);

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h4 className="text-xs font-medium text-muted-foreground">
        <T>
          Log (<Var>{events.length}</Var> events)
        </T>
      </h4>
      {props.playtest.logTruncated ? (
        <Alert variant="warning" size="compact">
          <AlertDescription>
            <T>This log reached 20000 events; later lines were not kept.</T>
          </AlertDescription>
        </Alert>
      ) : null}
      {inferred ? (
        <p className="text-xs text-muted-foreground">
          <T>Sides of console lines without a [Server] or [Client] marker are inferred.</T>
        </p>
      ) : null}
      <div
        className="flex min-w-0 flex-wrap items-center gap-1"
        role="group"
        aria-label={gt`Sides`}
      >
        {SIDES.map(({ side, label }) => (
          <Toggle
            key={side}
            size="sm"
            variant="outline"
            pressed={sides.has(side)}
            onPressedChange={(pressed) => {
              const next = new Set(sides);
              if (pressed) next.add(side);
              else next.delete(side);
              setSides(next);
            }}
          >
            {messages(label)} ({events.filter((e) => e.side === side).length})
          </Toggle>
        ))}
      </div>
      <Label htmlFor={searchId} className="sr-only">
        <T>Search the log</T>
      </Label>
      <Input
        id={searchId}
        type="search"
        placeholder={gt`Search the log`}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <Label htmlFor={scrubId}>
        <T>
          Timeline: <Var>{seconds(at)}</Var> of <Var>{seconds(end)}</Var>
        </T>
      </Label>
      <input
        id={scrubId}
        type="range"
        min={0}
        max={Math.max(1, end)}
        step={100}
        value={at}
        onChange={(event) => {
          const value = Number(event.target.value);
          setCursor(value >= end ? null : value);
        }}
        className="w-full accent-nightshift-select"
      />
      {mark ? (
        <p className="text-xs break-words text-muted-foreground">
          <T>
            Last mark: <Var>{seconds(mark.t)}</Var> · <Var>{mark.label}</Var> ·{" "}
            <Var>{messages(OUTCOME_LABELS[mark.outcome as keyof typeof OUTCOME_LABELS])}</Var>
          </T>
        </p>
      ) : null}
      {currentIndex !== undefined && currentEvent ? (
        <div className="flex min-w-0 items-center gap-2">
          <AskButton
            // An error line is asked about as a console error; any other line as a moment.
            reference={formatRef({
              kind: currentEvent.level === "error" ? "log" : "event",
              id: [props.playtest.id, String(currentIndex)],
              at: currentEvent.at,
            })}
            event={currentEvent}
            name={`+${seconds(currentEvent.t)} ${currentEvent.text.slice(0, 60)}`}
          />
          <span className="min-w-0 truncate text-xs text-muted-foreground">
            <T>The highlighted line</T>
          </span>
        </div>
      ) : null}
      {shown.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No log lines match.</T>
        </p>
      ) : (
        <ol className="flex max-h-80 min-w-0 flex-col overflow-y-auto rounded-md border border-border font-mono text-xs">
          {shown.map((i) => {
            const event = events[i]!;
            const current = i === visible[index];
            return (
              <li
                key={i}
                aria-current={current ? "true" : undefined}
                className={
                  current
                    ? "flex min-w-0 gap-2 bg-accent px-2 py-0.5"
                    : "flex min-w-0 gap-2 px-2 py-0.5"
                }
              >
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  +{seconds(event.t)}
                </span>
                <span className="shrink-0 text-muted-foreground">{event.side}</span>
                <span
                  className={
                    event.level === "error"
                      ? "min-w-0 break-words whitespace-pre-wrap text-destructive-foreground"
                      : "min-w-0 break-words whitespace-pre-wrap"
                  }
                >
                  {event.text}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
