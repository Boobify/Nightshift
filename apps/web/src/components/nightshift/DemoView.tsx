import type {
  NightshiftChecklistItem,
  NightshiftChecklistStatus,
  NightshiftDemoEvidence,
  NightshiftMediaItem,
  NightshiftMediaTruth,
  NightshiftRunSheet,
} from "@t3tools/contracts";
import {
  DEMO_BUDGET_SECONDS,
  markerLinks,
  referencedMedia,
  runSheetTotal,
} from "@t3tools/shared/nightshift/demo";
import { effectiveState } from "@t3tools/shared/nightshift/checks";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { m } from "../../i18n/messages";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import {
  ImportMediaForm,
  MediaEvidenceLabel,
  MediaPicker,
  MediaThumb,
  TRUTH_LABELS,
} from "./MediaLibrary";
import { NightshiftCommandButton } from "./NightshiftCommandButton";
import { CHECK_STATE_LABELS } from "./nightshiftLabels";
import type { NightshiftTabProps } from "./NightshiftPanel";
import { PLAYTEST_STATUS_LABELS } from "./PlaytestSession";

const STATUS_LABELS = {
  ready: msg({ context: "demo checklist status" })`Ready`,
  missing: msg({ context: "demo checklist status" })`Missing`,
  stale: msg({ context: "demo checklist status" })`Evidence is stale`,
  "did-not-pass": msg({ context: "demo checklist status" })`Evidence did not pass`,
  "not-gameplay": msg({ context: "demo checklist status" })`Not gameplay evidence`,
} satisfies Record<NightshiftChecklistStatus, unknown>;

const EMPTY_ROW: NightshiftRunSheet["rows"][number] = {
  seconds: 10,
  startingState: "",
  inputs: "",
  audienceSees: "",
  otherPlayer: "",
  recovery: "",
};

function Section(props: { readonly title: ReactNode; readonly children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="text-sm font-medium text-foreground">{props.title}</h3>
      {props.children}
    </section>
  );
}

/** The demo: what is proven, the 90-second script, the footage, and a handoff folder. */
export function DemoView(props: NightshiftTabProps) {
  const { state } = props;
  const ready = state.demo.checklist.filter((entry) => entry.status === "ready").length;
  const total = state.demo.checklist.length;
  return (
    <div className="flex min-w-0 flex-col gap-6 p-3">
      <Alert variant="info" size="compact">
        <AlertDescription>
          <T>
            Nightshift never posts anywhere and holds no audience metrics. Retention and reach:
            unknown.
          </T>
        </AlertDescription>
      </Alert>
      <Section title={<T>Readiness checklist</T>}>
        <p className="text-xs text-muted-foreground" data-numeric>
          <T>
            Footage ready: <Var>{ready}</Var>/<Var>{total}</Var> items. Retention is unknown.
          </T>
        </p>
        <Checklist {...props} />
      </Section>
      <Section title={<T>90-second run sheet</T>}>
        <RunSheetEditor key={JSON.stringify(state.demo.runSheet)} {...props} />
      </Section>
      <Section title={<T>Clip markers</T>}>
        <ClipMarkers {...props} />
      </Section>
      <Section title={<T>Media library and contact sheet</T>}>
        <ImportMediaForm commands={props.commands} projectId={props.projectId} />
        <ContactSheet {...props} />
      </Section>
      <Section title={<T>Drafts (not posted)</T>}>
        <DraftsEditor key={state.demo.drafts} {...props} />
      </Section>
      <Section title={<T>Handoff</T>}>
        <NightshiftCommandButton
          variant="outline"
          className="self-start"
          commands={props.commands}
          command={{ type: "exportHandoff", projectId: props.projectId }}
          onSuccess={(result) =>
            toastManager.add({
              type: "info",
              title: m(msg("Handoff folder written. Nothing was uploaded.")),
              description: result.exportPath ?? "",
            })
          }
        >
          <T>Export handoff folder</T>
        </NightshiftCommandButton>
        <p className="text-xs text-muted-foreground">
          <T>
            Writes the media the demo uses and the media you include, the run sheet, the checklist,
            a contact sheet and a manifest with every file's hash and what is missing into
            .nightshift/exports/.
          </T>
        </p>
      </Section>
    </div>
  );
}

function Checklist(props: NightshiftTabProps) {
  const gt = useGT();
  const messages = useMessages();
  const { state, commands, projectId } = props;
  const items = state.demo.checklist.map((entry) => entry.item);
  const save = (checklist: ReadonlyArray<NightshiftChecklistItem>) =>
    commands.run({ type: "saveDemo", projectId, checklist });
  const update = (id: string, patch: Partial<NightshiftChecklistItem>) =>
    save(items.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  const busy = !commands.canWrite || commands.pending !== null;

  // Every record an item can link to: current results, sessions and the library.
  const candidates: ReadonlyArray<{
    readonly link: NightshiftDemoEvidence;
    readonly text: string;
  }> = [
    ...state.latestByCheck.map((run) => ({
      link: { kind: "run" as const, ref: run.id },
      // The state it has now, stale included, not the state it was recorded with.
      text: `${gt`Run`}: ${state.rules.find((r) => r.id === run.ruleId)?.title ?? run.ruleId}${run.subjectId ? ` · ${run.subjectId}` : ""} · ${messages(CHECK_STATE_LABELS[state.sceneRevision === null ? "stale" : effectiveState(run, state.sceneRevision, state)])}`,
    })),
    ...state.playtests.map((playtest) => ({
      link: { kind: "playtest" as const, ref: playtest.id },
      text: `${gt`Playtest`}: ${playtest.name} · ${messages(PLAYTEST_STATUS_LABELS[playtest.status])}`,
    })),
    ...state.media.map((item) => ({
      link: { kind: "media" as const, ref: item.id },
      text: `${gt`Media`}: ${item.name} · ${messages(TRUTH_LABELS[item.truth])}`,
    })),
  ];
  const linkText = (link: NightshiftDemoEvidence) =>
    link.kind === "media" ? (
      <MediaEvidenceLabel mediaId={link.ref} />
    ) : (
      (candidates.find((c) => c.link.kind === link.kind && c.link.ref === link.ref)?.text ??
      gt`${{ kind: link.kind }} ${{ ref: link.ref.slice(0, 8) }} (not found)`)
    );

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ul className="flex min-w-0 flex-col gap-3">
        {state.demo.checklist.map(({ item, status }) => (
          <li key={item.id} className="flex min-w-0 flex-col gap-1.5 rounded-md border p-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 text-sm break-words">{item.label}</span>
              <Badge variant={status === "ready" ? "success" : "warning"}>
                {messages(STATUS_LABELS[status])}
              </Badge>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Remove ${{ item: item.label }}`}
                disabled={busy}
                onClick={() => void save(items.filter((entry) => entry.id !== item.id))}
              >
                <Trash2Icon aria-hidden />
              </Button>
            </div>
            {status === "missing" && item.nextCapture ? (
              <p className="text-xs text-muted-foreground">
                <T>
                  Smallest next capture: <Var>{item.nextCapture}</Var>
                </T>
              </p>
            ) : null}
            <label className="flex items-center gap-2 text-xs">
              <Checkbox
                checked={item.ticked === true}
                disabled={busy}
                onCheckedChange={(checked) => void update(item.id, { ticked: checked === true })}
              />
              {item.ticked && status !== "ready" ? (
                <span className="text-warning-foreground">
                  <T>Ticked without evidence</T>
                </span>
              ) : (
                <T>Ticked by you (never counts as evidence)</T>
              )}
            </label>
            {item.evidence.length > 0 ? (
              <ul className="flex min-w-0 flex-col gap-1 text-xs">
                {item.evidence.map((link) => (
                  <li key={`${link.kind}:${link.ref}`} className="flex min-w-0 items-center gap-1">
                    <span className="min-w-0 flex-1 break-words">{linkText(link)}</span>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Unlink this evidence`}
                      disabled={busy}
                      onClick={() =>
                        void update(item.id, {
                          evidence: item.evidence.filter(
                            (other) => other.kind !== link.kind || other.ref !== link.ref,
                          ),
                        })
                      }
                    >
                      <XIcon aria-hidden />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            <Select
              value=""
              disabled={busy || candidates.length === 0}
              onValueChange={(value) => {
                const picked = candidates.find((c) => `${c.link.kind}:${c.link.ref}` === value);
                if (picked && !item.evidence.some((l) => l.ref === picked.link.ref)) {
                  void update(item.id, { evidence: [...item.evidence, picked.link].slice(0, 20) });
                }
              }}
            >
              <SelectTrigger
                size="sm"
                className="min-w-0 max-w-full"
                aria-label={gt`Link evidence`}
              >
                <SelectValue>
                  {candidates.length === 0 ? gt`Nothing to link yet` : gt`Link evidence…`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {candidates.map((c) => (
                  <SelectItem
                    key={`${c.link.kind}:${c.link.ref}`}
                    value={`${c.link.kind}:${c.link.ref}`}
                  >
                    {c.text}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </li>
        ))}
      </ul>
      <AddChecklistItem onAdd={(item) => void save([...items, item])} disabled={busy} />
    </div>
  );
}

function AddChecklistItem(props: {
  readonly onAdd: (item: NightshiftChecklistItem) => void;
  readonly disabled: boolean;
}) {
  const id = useId();
  const [label, setLabel] = useState("");
  const [nextCapture, setNextCapture] = useState("");
  const [gameplay, setGameplay] = useState(true);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label htmlFor={`${id}-label`}>
        <T>New item</T>
      </Label>
      <Input id={`${id}-label`} value={label} onChange={(event) => setLabel(event.target.value)} />
      <Label htmlFor={`${id}-next`}>
        <T>Smallest next capture</T>
      </Label>
      <Input
        id={`${id}-next`}
        value={nextCapture}
        onChange={(event) => setNextCapture(event.target.value)}
      />
      <label className="flex items-center gap-2 text-xs">
        <Checkbox checked={gameplay} onCheckedChange={(checked) => setGameplay(checked === true)} />
        <T>Needs actual gameplay footage</T>
      </label>
      <Button
        size="sm"
        variant="outline"
        className="self-start"
        disabled={props.disabled || label.trim() === ""}
        onClick={() => {
          props.onAdd({
            id: `item-${Date.now().toString(36)}`,
            label: label.trim().slice(0, 256),
            nextCapture: nextCapture.trim().slice(0, 4000),
            gameplay,
            evidence: [],
          });
          setLabel("");
          setNextCapture("");
        }}
      >
        <PlusIcon aria-hidden />
        <T>Add item</T>
      </Button>
    </div>
  );
}

const ROW_FIELDS = [
  { key: "startingState", label: msg("Starting state") },
  { key: "inputs", label: msg("Exact inputs") },
  { key: "audienceSees", label: msg("What the audience sees") },
  { key: "otherPlayer", label: msg("The other player's decision") },
  { key: "recovery", label: msg("Recovery if caught") },
] as const;

function RunSheetEditor(props: NightshiftTabProps) {
  const gt = useGT();
  const messages = useMessages();
  const id = useId();
  const [sheet, setSheet] = useState<NightshiftRunSheet>(props.state.demo.runSheet);
  const total = runSheetTotal(sheet);
  const setRow = (index: number, patch: Partial<NightshiftRunSheet["rows"][number]>) =>
    setSheet({
      ...sheet,
      rows: sheet.rows.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    });
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ol className="flex min-w-0 flex-col gap-3">
        {sheet.rows.map((row, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- rows have no id; their order is the sheet
          <li key={index} className="flex min-w-0 flex-col gap-1.5 rounded-md border p-2">
            <div className="flex min-w-0 items-center gap-2">
              <Label htmlFor={`${id}-${index}-seconds`}>
                <T>Seconds</T>
              </Label>
              <Input
                id={`${id}-${index}-seconds`}
                type="number"
                min={0}
                className="w-20"
                value={row.seconds}
                onChange={(event) =>
                  setRow(index, { seconds: Math.max(0, Number(event.target.value) || 0) })
                }
              />
              <Button
                size="icon-xs"
                variant="ghost"
                className="ms-auto"
                aria-label={gt`Remove this row`}
                onClick={() =>
                  setSheet({ ...sheet, rows: sheet.rows.filter((_, i) => i !== index) })
                }
              >
                <Trash2Icon aria-hidden />
              </Button>
            </div>
            {ROW_FIELDS.map((field) => (
              <Textarea
                key={field.key}
                rows={1}
                aria-label={messages(field.label)}
                placeholder={messages(field.label)}
                value={row[field.key]}
                onChange={(event) => setRow(index, { [field.key]: event.target.value })}
              />
            ))}
          </li>
        ))}
      </ol>
      <Button
        size="sm"
        variant="outline"
        className="self-start"
        disabled={sheet.rows.length >= 100}
        onClick={() => setSheet({ ...sheet, rows: [...sheet.rows, EMPTY_ROW] })}
      >
        <PlusIcon aria-hidden />
        <T>Add row</T>
      </Button>
      <p className="text-sm" data-numeric>
        <T>
          Total: <Var>{total.seconds}</Var> s of <Var>{DEMO_BUDGET_SECONDS}</Var> s
        </T>
      </p>
      {total.over ? (
        <Alert variant="warning" size="compact">
          <AlertDescription>
            <T>The run sheet is past 90 seconds. Cut a beat or shorten one.</T>
          </AlertDescription>
        </Alert>
      ) : null}
      <Label htmlFor={`${id}-reset`}>
        <T>Reset instructions</T>
      </Label>
      <Textarea
        id={`${id}-reset`}
        rows={3}
        value={sheet.resetSteps}
        onChange={(event) => setSheet({ ...sheet, resetSteps: event.target.value })}
      />
      <MediaPicker
        label={gt`Fallback take`}
        value={sheet.fallbackMediaId ?? null}
        onChange={(mediaId) => {
          const { fallbackMediaId: _previous, ...rest } = sheet;
          setSheet(mediaId === null ? rest : { ...rest, fallbackMediaId: mediaId });
        }}
      />
      <NightshiftCommandButton
        size="sm"
        className="self-start"
        commands={props.commands}
        command={{ type: "saveDemo", projectId: props.projectId, runSheet: sheet }}
      >
        <T>Save run sheet</T>
      </NightshiftCommandButton>
    </div>
  );
}

function ClipMarkers(props: NightshiftTabProps) {
  return (
    <ul className="flex min-w-0 flex-col gap-3">
      {markerLinks(props.state.media).map((link) => (
        <MarkerRow
          key={`${link.label}:${link.media?.id ?? ""}:${link.atSeconds ?? ""}`}
          {...props}
          label={link.label}
          linked={link.media ?? null}
          atSeconds={link.atSeconds ?? null}
        />
      ))}
    </ul>
  );
}

function MarkerRow(
  props: NightshiftTabProps & {
    readonly label: string;
    readonly linked: NightshiftMediaItem | null;
    readonly atSeconds: number | null;
  },
) {
  const gt = useGT();
  const { state, commands, projectId, label } = props;
  const [mediaId, setMediaId] = useState(props.linked?.id ?? null);
  const [seconds, setSeconds] = useState(props.atSeconds === null ? "" : String(props.atSeconds));
  const parsed = seconds.trim() === "" ? undefined : Number(seconds);
  const busy = !commands.canWrite || commands.pending !== null;
  // One item holds each marker: it moves off any other item first.
  const assign = async () => {
    for (const item of state.media) {
      if (item.id === mediaId || !item.markers.some((marker) => marker.label === label)) continue;
      await commands.run({
        type: "updateMedia",
        projectId,
        mediaId: item.id,
        markers: item.markers.filter((marker) => marker.label !== label),
      });
    }
    const chosen = state.media.find((item) => item.id === mediaId);
    if (!chosen) return;
    await commands.run({
      type: "updateMedia",
      projectId,
      mediaId: chosen.id,
      markers: [
        ...chosen.markers.filter((marker) => marker.label !== label),
        { label, ...(parsed === undefined ? {} : { atSeconds: parsed }) },
      ],
    });
  };
  return (
    <li className="flex min-w-0 flex-col gap-1.5 rounded-md border p-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{label}</span>
        {props.linked ? (
          <span className="min-w-0 break-words text-xs">
            <MediaEvidenceLabel mediaId={props.linked.id} />
            {props.atSeconds === null ? null : gt` at ${{ seconds: props.atSeconds }} s`}
          </span>
        ) : (
          <Badge variant="warning">
            <T>Missing</T>
          </Badge>
        )}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <MediaPicker label={gt`Media for ${{ label }}`} value={mediaId} onChange={setMediaId} />
        <Input
          type="number"
          min={0}
          className="w-24"
          aria-label={gt`Seconds into the clip`}
          placeholder={gt`Seconds`}
          value={seconds}
          onChange={(event) => setSeconds(event.target.value)}
        />
        <Button
          size="sm"
          variant="outline"
          disabled={
            busy ||
            mediaId === null ||
            (parsed !== undefined && !(Number.isFinite(parsed) && parsed >= 0))
          }
          onClick={() => void assign()}
        >
          <T>Save marker</T>
        </Button>
      </div>
    </li>
  );
}

function ContactSheet(props: NightshiftTabProps) {
  const gt = useGT();
  const messages = useMessages();
  const { state, commands, projectId } = props;
  if (state.media.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>No media yet. Import a capture above.</T>
      </p>
    );
  }
  const busy = !commands.canWrite || commands.pending !== null;
  const { include } = state.demo;
  // What the handoff carries anyway: checklist evidence, marked clips and the fallback take.
  const used = referencedMedia({ ...state.demo, include: [] }, state.media);
  return (
    <ul className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3">
      {state.media.map((item) => (
        <li key={item.id} className="flex min-w-0 flex-col gap-1">
          <MediaThumb item={item} />
          <label className="flex items-center gap-2 text-xs">
            <Checkbox
              checked={used.has(item.id) || include.includes(item.id)}
              disabled={busy || used.has(item.id)}
              onCheckedChange={(checked) =>
                void commands.run({
                  type: "saveDemo",
                  projectId,
                  include:
                    checked === true
                      ? [...include, item.id]
                      : include.filter((id) => id !== item.id),
                })
              }
            />
            {used.has(item.id) ? (
              <T>In the handoff: the demo uses it</T>
            ) : (
              <T>Include in the handoff</T>
            )}
          </label>
          <Select
            value={item.truth}
            disabled={busy}
            onValueChange={(value) =>
              value &&
              value !== item.truth &&
              void commands.run({
                type: "updateMedia",
                projectId,
                mediaId: item.id,
                truth: value as NightshiftMediaTruth,
              })
            }
          >
            <SelectTrigger size="sm" aria-label={gt`What ${{ name: item.name }} shows`}>
              <SelectValue>{messages(TRUTH_LABELS[item.truth])}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {(Object.keys(TRUTH_LABELS) as NightshiftMediaTruth[]).map((truth) => (
                <SelectItem key={truth} value={truth}>
                  {messages(TRUTH_LABELS[truth])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <NightshiftCommandButton
            size="xs"
            variant="ghost"
            commands={commands}
            command={{ type: "removeMedia", projectId, mediaId: item.id }}
          >
            <T>Move to trash</T>
          </NightshiftCommandButton>
        </li>
      ))}
    </ul>
  );
}

function DraftsEditor(props: NightshiftTabProps) {
  const id = useId();
  const [text, setText] = useState(props.state.demo.drafts);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label htmlFor={id}>
        <T>Post copy you may publish yourself. Nightshift never posts it.</T>
      </Label>
      <Textarea
        id={id}
        rows={4}
        maxLength={4000}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <NightshiftCommandButton
        size="sm"
        variant="outline"
        className="self-start"
        commands={props.commands}
        command={{ type: "saveDemo", projectId: props.projectId, drafts: text }}
      >
        <T>Save drafts</T>
      </NightshiftCommandButton>
    </div>
  );
}
