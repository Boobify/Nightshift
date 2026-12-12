import {
  NightshiftMemoryKind,
  type NightshiftError,
  type NightshiftMemoryEntry,
  type ProjectId,
} from "@t3tools/contracts";
import { formatRef } from "@t3tools/shared/nightshift/askAbout";
import { designRef } from "@t3tools/shared/nightshift/designReference";
import { searchMemory } from "@t3tools/shared/nightshift/memory";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useId, useState, type ReactNode } from "react";

import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { AskButton } from "./AskAboutThis";
import { parseEvidence } from "./checks.logic";
import { NightshiftCommandButton, type NightshiftCommands } from "./NightshiftCommandButton";
import type { NightshiftTabProps } from "./NightshiftPanel";
import { PinToThread } from "./PinToThread";

const MEMORY_KIND_LABELS = {
  decision: msg({ context: "memory kind" })`Decision`,
  "rejected-approach": msg({ context: "memory kind" })`Rejected approach`,
  "open-question": msg({ context: "memory kind" })`Open question`,
  "test-recipe": msg({ context: "memory kind" })`Test recipe`,
  "last-good-build": msg({ context: "memory kind" })`Last good build`,
  "next-action": msg({ context: "memory kind" })`Next action`,
  fact: msg({ context: "memory kind" })`Fact`,
} satisfies Record<NightshiftMemoryKind, unknown>;

const KINDS = NightshiftMemoryKind.literals;
const ALL = "all";
const isKind = (value: unknown): value is NightshiftMemoryKind =>
  KINDS.some((kind) => kind === value);

function Section(props: { readonly title: ReactNode; readonly children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="text-sm font-medium text-foreground">{props.title}</h3>
      {props.children}
    </section>
  );
}

/** The server's refusal, then why there is no way past it. */
function Refusal(props: { readonly error: NightshiftError | null }) {
  if (props.error === null) return null;
  return (
    <Alert variant="error" size="compact">
      <AlertDescription>
        {props.error.detail}{" "}
        {props.error.reason === "invalid-input" &&
        props.error.detail.startsWith("This looks like") ? (
          <T>Save anyway is not available: remove the secret and try again.</T>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function KindSelect(props: {
  readonly value: NightshiftMemoryKind;
  readonly onChange: (kind: NightshiftMemoryKind) => void;
  readonly label: string;
}) {
  const messages = useMessages();
  return (
    <Select value={props.value} onValueChange={(value) => isKind(value) && props.onChange(value)}>
      <SelectTrigger size="sm" className="w-44" aria-label={props.label}>
        <SelectValue>{messages(MEMORY_KIND_LABELS[props.value])}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {KINDS.map((kind) => (
          <SelectItem key={kind} value={kind}>
            {messages(MEMORY_KIND_LABELS[kind])}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** Project memory: what was decided, rejected, asked and proven, kept in `.nightshift/memory/`. */
export function MemoryView(props: NightshiftTabProps) {
  const gt = useGT();
  const messages = useMessages();
  const id = useId();
  const { state, commands, projectId } = props;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<NightshiftMemoryKind | typeof ALL>(ALL);
  const [kind, setKind] = useState<NightshiftMemoryKind>("decision");
  const [text, setText] = useState("");
  const [evidenceText, setEvidenceText] = useState("");
  const [refusal, setRefusal] = useState<NightshiftError | null>(null);
  const evidence = parseEvidence(evidenceText);
  const proposed = state.memory.filter((entry) => entry.status === "proposed");
  const shown = searchMemory(
    state.memory.filter((entry) => entry.status === "active"),
    query,
    filter === ALL ? null : filter,
  );

  return (
    <div className="flex min-w-0 flex-col gap-5 p-3">
      <Section title={<T>Add to memory</T>}>
        <KindSelect value={kind} onChange={setKind} label={gt`Kind of entry`} />
        <Label htmlFor={`${id}-text`}>
          <T>What to remember</T>
        </Label>
        <Textarea
          id={`${id}-text`}
          value={text}
          maxLength={2000}
          onChange={(event) => setText(event.target.value)}
        />
        <Label htmlFor={`${id}-evidence`}>
          <T>Evidence, one per line as kind and reference (note, run, media, thread)</T>
        </Label>
        <Textarea
          id={`${id}-evidence`}
          value={evidenceText}
          onChange={(event) => setEvidenceText(event.target.value)}
        />
        {evidence.invalid.length > 0 ? (
          <p role="alert" className="text-xs text-destructive">
            <T>
              Not understood: <Var>{evidence.invalid.join(", ")}</Var>
            </T>
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          <T>Never store secrets, keys, email addresses or player ids here.</T>
        </p>
        <Refusal error={refusal} />
        <NightshiftCommandButton
          className="self-start"
          size="sm"
          commands={commands}
          disabled={text.trim() === "" || evidence.invalid.length > 0}
          command={{
            type: "addMemory",
            projectId,
            kind,
            text: text.trim(),
            ...(evidence.items.length > 0 ? { evidence: evidence.items } : {}),
          }}
          onRun={() => setRefusal(null)}
          onFailure={setRefusal}
          onSuccess={() => {
            setText("");
            setEvidenceText("");
          }}
        >
          <T>Remember this</T>
        </NightshiftCommandButton>
      </Section>

      {proposed.length > 0 ? (
        <Section title={<T>Proposed by agents</T>}>
          <p className="text-xs text-muted-foreground">
            <T>An agent may only propose a next action or a last good build. You decide.</T>
          </p>
          <ul className="flex flex-col gap-2">
            {proposed.map((entry) => (
              <li key={entry.id} className="flex min-w-0 flex-col gap-1 rounded-md border p-2">
                <EntryHeader entry={entry} />
                <p className="text-sm whitespace-pre-wrap wrap-anywhere text-foreground">
                  {entry.text}
                </p>
                <div className="flex flex-wrap gap-1">
                  <NightshiftCommandButton
                    size="xs"
                    commands={commands}
                    command={{ type: "updateMemory", projectId, memoryId: entry.id, accept: true }}
                  >
                    <T>Accept</T>
                  </NightshiftCommandButton>
                  <NightshiftCommandButton
                    size="xs"
                    variant="outline"
                    commands={commands}
                    command={{ type: "forgetMemory", projectId, memoryId: entry.id }}
                  >
                    <T>Discard</T>
                  </NightshiftCommandButton>
                </div>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title={<T>Memory</T>}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Input
            type="search"
            size="sm"
            className="min-w-0 flex-1"
            aria-label={gt`Search memory`}
            placeholder={gt`Search memory`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Select value={filter} onValueChange={(value) => setFilter(isKind(value) ? value : ALL)}>
            <SelectTrigger size="sm" className="w-44" aria-label={gt`Filter by kind`}>
              <SelectValue>
                {filter === ALL ? gt`All kinds` : messages(MEMORY_KIND_LABELS[filter])}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={ALL}>{gt`All kinds`}</SelectItem>
              {KINDS.map((value) => (
                <SelectItem key={value} value={value}>
                  {messages(MEMORY_KIND_LABELS[value])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        {state.memoryOmitted > 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>
              <Var>{state.memoryOmitted}</Var> older entries are kept in .nightshift/memory/ but not
              shown.
            </T>
          </p>
        ) : null}
        {shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>Nothing in memory matches.</T>
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {shown.map((entry) => (
              <MemoryRow key={entry.id} entry={entry} {...props} />
            ))}
          </ul>
        )}
      </Section>

      <Section title={<T>Design references</T>}>
        {state.designReferences.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>No design reference imported. Import one from the Checks tab.</T>
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {state.designReferences.map((reference) => (
              <li key={reference.id} className="flex min-w-0 flex-col gap-1">
                <p className="text-sm font-medium text-foreground">{reference.name}</p>
                <ul className="flex flex-col gap-1 ps-2">
                  {reference.sections.map((section) => (
                    <li
                      key={section.anchor}
                      className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs"
                    >
                      <span className="text-foreground">{section.title}</span>
                      <code className="text-muted-foreground">
                        .nightshift/design/{reference.sha256}.md:{section.line}
                      </code>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          setEvidenceText(
                            `${evidenceText.trimEnd()}${evidenceText.trim() === "" ? "" : "\n"}note ${designRef(reference.id, section.anchor)}`,
                          )
                        }
                      >
                        <T>Cite in a new entry</T>
                      </Button>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

function EntryHeader(props: { readonly entry: NightshiftMemoryEntry }) {
  const messages = useMessages();
  const { entry } = props;
  const ago = useRelativeTimeState(entry.provenance.updatedAt);
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <Badge variant="outline">{messages(MEMORY_KIND_LABELS[entry.kind])}</Badge>
      <span>{entry.provenance.by === "agent" ? <T>By an agent</T> : <T>By you</T>}</span>
      {ago.status === "relative" ? <span>{ago.label}</span> : null}
    </p>
  );
}

function MemoryRow(props: NightshiftTabProps & { readonly entry: NightshiftMemoryEntry }) {
  const gt = useGT();
  const { entry, state, commands, projectId } = props;
  const [editing, setEditing] = useState<{ kind: NightshiftMemoryKind; text: string } | null>(null);
  const [refusal, setRefusal] = useState<NightshiftError | null>(null);
  const reference = formatRef({ kind: "memory", id: [entry.id], at: entry.provenance.updatedAt });
  return (
    <li className="flex min-w-0 flex-col gap-1 rounded-md border p-2">
      <EntryHeader entry={entry} />
      {editing ? (
        <EditEntry
          entry={entry}
          editing={editing}
          onChange={setEditing}
          commands={commands}
          projectId={projectId}
          refusal={refusal}
          onRefusal={setRefusal}
          onDone={() => setEditing(null)}
        />
      ) : (
        <>
          <p className="text-sm whitespace-pre-wrap wrap-anywhere text-foreground">{entry.text}</p>
          <div className="flex flex-wrap gap-1">
            <Button
              size="xs"
              variant="outline"
              onClick={() => setEditing({ kind: entry.kind, text: entry.text })}
            >
              <T>Edit</T>
            </Button>
            <PinToThread
              state={state}
              items={[{ kind: "memory", entry, reference }]}
              composerDraftTarget={props.composerDraftTarget}
            />
            <AskButton reference={reference} name={entry.text.slice(0, 80)} />
            <NightshiftCommandButton
              size="xs"
              variant="ghost"
              aria-label={gt`Forget this entry`}
              commands={commands}
              command={{ type: "forgetMemory", projectId, memoryId: entry.id }}
            >
              <T>Forget</T>
            </NightshiftCommandButton>
          </div>
        </>
      )}
    </li>
  );
}

function EditEntry(props: {
  readonly entry: NightshiftMemoryEntry;
  readonly editing: { kind: NightshiftMemoryKind; text: string };
  readonly onChange: (next: { kind: NightshiftMemoryKind; text: string }) => void;
  readonly commands: NightshiftCommands;
  readonly projectId: ProjectId;
  readonly refusal: NightshiftError | null;
  readonly onRefusal: (error: NightshiftError | null) => void;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const { editing } = props;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <KindSelect
        value={editing.kind}
        onChange={(kind) => props.onChange({ ...editing, kind })}
        label={gt`Kind of entry`}
      />
      <Textarea
        aria-label={gt`Entry text`}
        value={editing.text}
        maxLength={2000}
        onChange={(event) => props.onChange({ ...editing, text: event.target.value })}
      />
      <Refusal error={props.refusal} />
      <div className="flex flex-wrap gap-1">
        <NightshiftCommandButton
          size="xs"
          commands={props.commands}
          disabled={editing.text.trim() === ""}
          command={{
            type: "updateMemory",
            projectId: props.projectId,
            memoryId: props.entry.id,
            kind: editing.kind,
            text: editing.text.trim(),
          }}
          onRun={() => props.onRefusal(null)}
          onFailure={props.onRefusal}
          onSuccess={props.onDone}
        >
          <T>Save</T>
        </NightshiftCommandButton>
        <Button size="xs" variant="outline" onClick={props.onDone}>
          <T>Cancel</T>
        </Button>
      </div>
    </div>
  );
}
