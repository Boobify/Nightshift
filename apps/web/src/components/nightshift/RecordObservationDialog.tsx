import type {
  NightshiftCheckRule,
  NightshiftError,
  NightshiftUserObservation,
  ProjectId,
} from "@t3tools/contracts";
import { CHECK_KINDS, ruleUnits } from "@t3tools/shared/nightshift/checks";
import { msg, T, useGT, useMessages } from "gt-react";
import { useId, useState, type ReactNode } from "react";

import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Textarea } from "../ui/textarea";
import { parseEvidence } from "./checks.logic";
import { MediaPicker } from "./MediaLibrary";
import type { NightshiftCommands } from "./NightshiftCommandButton";
import { CHECK_STATE_LABELS } from "./nightshiftLabels";

const STATES = ["pass", "fail", "unknown", "blocked"] as const;
const METHODS = [
  { value: "manual", label: msg({ context: "how a result was obtained" })`Manual` },
  { value: "measured", label: msg({ context: "how a result was obtained" })`Measured` },
] as const;
const ESTIMATES = [
  { value: "", label: msg("None") },
  { value: "human-recording", label: msg("human recording") },
  { value: "navigable-estimate", label: msg("navigable estimate") },
  { value: "straight-line-lower-bound", label: msg("straight-line lower bound") },
] as const;
const ENTRY_VARIANTS = ["immediate-play", "play-screen", "garage"] as const;
const INTRO_VARIANTS = ["with-intro", "without-intro"] as const;

const numberOrUndefined = (text: string) => {
  if (text.trim() === "") return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
};

/** A person's own result for one rule. Nothing is inferred: what is not filled in is not sent. */
export function RecordObservationDialog(props: {
  readonly rule: NightshiftCheckRule | null;
  readonly projectId: ProjectId;
  readonly commands: NightshiftCommands;
  readonly onClose: () => void;
}) {
  return (
    <Dialog
      open={props.rule !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        {props.rule ? <ObservationForm key={props.rule.id} {...props} rule={props.rule} /> : null}
      </DialogPopup>
    </Dialog>
  );
}

function Field(props: {
  readonly id: string;
  readonly label: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={props.id}>{props.label}</Label>
      {props.children}
    </div>
  );
}

function ObservationForm(props: {
  readonly rule: NightshiftCheckRule;
  readonly projectId: ProjectId;
  readonly commands: NightshiftCommands;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const id = useId();
  const { rule } = props;
  const firstSession = rule.kind === "first-session-milestone";
  const [form, setForm] = useState({
    state: "pass" as (typeof STATES)[number],
    method: "manual" as (typeof METHODS)[number]["value"],
    estimateKind: "" as (typeof ESTIMATES)[number]["value"],
    subjectId: "",
    variant: "",
    entry: "immediate-play" as (typeof ENTRY_VARIANTS)[number],
    intro: "with-intro" as (typeof INTRO_VARIANTS)[number],
    value: "",
    units: ruleUnits(rule) ?? "",
    environment: "",
    device: "",
    network: "",
    build: "",
    emulator: false,
    p50: "",
    p95: "",
    p99: "",
    samples: "",
    denominator: "",
    denominatorLabel: "",
    summary: "",
    evidence: "",
    noEvidence: false,
  });
  const [error, setError] = useState<string | null>(null);
  const update = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));
  const evidence = parseEvidence(form.evidence);
  const manualPass =
    form.state === "pass" && !CHECK_KINDS[rule.kind].compute && evidence.items.length === 0;
  const value = numberOrUndefined(form.value);
  const distribution = [form.p50, form.p95, form.p99, form.samples].map(numberOrUndefined);
  const denominator = numberOrUndefined(form.denominator);
  const detail = {
    ...(form.device.trim() ? { device: form.device.trim() } : {}),
    ...(form.network.trim() ? { network: form.network.trim() } : {}),
    ...(form.build.trim() ? { build: form.build.trim() } : {}),
    ...(form.emulator ? { emulator: true } : {}),
  };
  const variant = firstSession ? `${form.entry}+${form.intro}` : form.variant.trim();
  const observation: NightshiftUserObservation = {
    ruleId: rule.id,
    state: form.state,
    method: form.method,
    environment: form.environment.trim(),
    summary: form.summary.trim(),
    ...(form.subjectId.trim() ? { subjectId: form.subjectId.trim() } : {}),
    ...(variant ? { variant } : {}),
    ...(form.estimateKind ? { estimateKind: form.estimateKind } : {}),
    ...(value === undefined ? {} : { value, units: form.units.trim() }),
    ...(Object.keys(detail).length > 0 ? { environmentDetail: detail } : {}),
    ...(distribution.every((n) => n !== undefined)
      ? {
          distribution: {
            p50: distribution[0]!,
            p95: distribution[1]!,
            p99: distribution[2]!,
            samples: Math.round(distribution[3]!),
          },
        }
      : {}),
    ...(denominator !== undefined && form.denominatorLabel.trim()
      ? { denominator: { value: denominator, label: form.denominatorLabel.trim() } }
      : {}),
    ...(evidence.items.length > 0 ? { evidence: evidence.items } : {}),
    ...(manualPass && form.noEvidence ? { noEvidenceAcknowledged: true } : {}),
  };
  const incomplete =
    observation.environment === "" ||
    observation.summary === "" ||
    evidence.invalid.length > 0 ||
    (manualPass && !form.noEvidence);

  const submit = async () => {
    setError(null);
    let stored = false;
    const failure: NightshiftError | null = await props.commands.run(
      { type: "recordObservation", projectId: props.projectId, observation },
      () => {
        stored = true;
      },
    );
    if (stored) props.onClose();
    else if (failure) setError(failure.detail);
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Record observation</T>
        </DialogTitle>
        <DialogDescription>
          {rule.title}. {CHECK_KINDS[rule.kind].instruction ?? null}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-3">
          {firstSession ? (
            <p className="text-xs text-muted-foreground">
              <T>Studio timings show friction, not retention</T>
            </p>
          ) : null}
          <RadioGroup
            aria-label={gt`Result`}
            value={form.state}
            onValueChange={(next) => {
              const match = STATES.find((state) => state === next);
              if (match) update({ state: match });
            }}
          >
            {STATES.map((state) => (
              <label key={state} className="flex items-center gap-1.5 text-sm">
                <Radio value={state} />
                {messages(CHECK_STATE_LABELS[state])}
              </label>
            ))}
          </RadioGroup>
          <RadioGroup
            aria-label={gt`How it was obtained`}
            value={form.method}
            onValueChange={(next) => {
              const match = METHODS.find((method) => method.value === next);
              if (match) update({ method: match.value });
            }}
          >
            {METHODS.map((method) => (
              <label key={method.value} className="flex items-center gap-1.5 text-sm">
                <Radio value={method.value} />
                {messages(method.label)}
              </label>
            ))}
          </RadioGroup>
          <RadioGroup
            aria-label={gt`Kind of estimate`}
            value={form.estimateKind}
            onValueChange={(next) => {
              const match = ESTIMATES.find((estimate) => estimate.value === next);
              if (match) update({ estimateKind: match.value });
            }}
          >
            {ESTIMATES.map((estimate) => (
              <label key={estimate.value} className="flex items-center gap-1.5 text-sm">
                <Radio value={estimate.value} />
                {messages(estimate.label)}
              </label>
            ))}
          </RadioGroup>
          {firstSession ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <RadioGroup
                aria-label={gt`Entry variant`}
                value={form.entry}
                onValueChange={(next) => {
                  const match = ENTRY_VARIANTS.find((entry) => entry === next);
                  if (match) update({ entry: match });
                }}
              >
                {ENTRY_VARIANTS.map((entry) => (
                  <label key={entry} className="flex items-center gap-1.5 text-sm">
                    <Radio value={entry} />
                    {entry}
                  </label>
                ))}
              </RadioGroup>
              <RadioGroup
                aria-label={gt`Intro variant`}
                value={form.intro}
                onValueChange={(next) => {
                  const match = INTRO_VARIANTS.find((intro) => intro === next);
                  if (match) update({ intro: match });
                }}
              >
                {INTRO_VARIANTS.map((intro) => (
                  <label key={intro} className="flex items-center gap-1.5 text-sm">
                    <Radio value={intro} />
                    {intro}
                  </label>
                ))}
              </RadioGroup>
            </div>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={`${id}-subject`} label={<T>Subject object id (optional)</T>}>
              <Input
                id={`${id}-subject`}
                value={form.subjectId}
                onChange={(event) => update({ subjectId: event.target.value })}
              />
            </Field>
            {firstSession ? null : (
              <Field id={`${id}-variant`} label={<T>Variant (optional)</T>}>
                <Input
                  id={`${id}-variant`}
                  value={form.variant}
                  onChange={(event) => update({ variant: event.target.value })}
                />
              </Field>
            )}
            <Field id={`${id}-value`} label={<T>Value (optional)</T>}>
              <Input
                id={`${id}-value`}
                type="number"
                value={form.value}
                onChange={(event) => update({ value: event.target.value })}
              />
            </Field>
            <Field id={`${id}-units`} label={<T>Units</T>}>
              <Input
                id={`${id}-units`}
                value={form.units}
                onChange={(event) => update({ units: event.target.value })}
              />
            </Field>
            <Field id={`${id}-environment`} label={<T>Environment (required)</T>}>
              <Input
                id={`${id}-environment`}
                placeholder={gt`Studio Play mode, two players`}
                value={form.environment}
                onChange={(event) => update({ environment: event.target.value })}
              />
            </Field>
            <Field id={`${id}-device`} label={<T>Device</T>}>
              <Input
                id={`${id}-device`}
                value={form.device}
                onChange={(event) => update({ device: event.target.value })}
              />
            </Field>
            <Field id={`${id}-network`} label={<T>Network</T>}>
              <Input
                id={`${id}-network`}
                value={form.network}
                onChange={(event) => update({ network: event.target.value })}
              />
            </Field>
            <Field id={`${id}-build`} label={<T>Build</T>}>
              <Input
                id={`${id}-build`}
                value={form.build}
                onChange={(event) => update({ build: event.target.value })}
              />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={form.emulator}
              onCheckedChange={(checked) => update({ emulator: checked === true })}
            />
            <T>Recorded on an emulator</T>
          </label>
          {form.emulator ? (
            <p className="text-xs text-warning-foreground">
              <T>Emulator: cannot prove phone performance</T>
            </p>
          ) : null}
          <fieldset className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <legend className="mb-1 text-xs text-muted-foreground">
              <T>Distribution (optional, all four)</T>
            </legend>
            {(["p50", "p95", "p99", "samples"] as const).map((key) => (
              <Field key={key} id={`${id}-${key}`} label={key}>
                <Input
                  id={`${id}-${key}`}
                  type="number"
                  value={form[key]}
                  onChange={(event) => update({ [key]: event.target.value })}
                />
              </Field>
            ))}
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={`${id}-denominator`} label={<T>Denominator (optional)</T>}>
              <Input
                id={`${id}-denominator`}
                type="number"
                value={form.denominator}
                onChange={(event) => update({ denominator: event.target.value })}
              />
            </Field>
            <Field id={`${id}-denominator-label`} label={<T>Denominator label</T>}>
              <Input
                id={`${id}-denominator-label`}
                placeholder={gt`fresh joins`}
                value={form.denominatorLabel}
                onChange={(event) => update({ denominatorLabel: event.target.value })}
              />
            </Field>
          </div>
          <Field id={`${id}-summary`} label={<T>What you observed (required)</T>}>
            <Textarea
              id={`${id}-summary`}
              rows={3}
              value={form.summary}
              onChange={(event) => update({ summary: event.target.value })}
            />
          </Field>
          <Field
            id={`${id}-evidence`}
            label={<T>Evidence, one per line: media, note, run or thread, then its id or text</T>}
          >
            <Textarea
              id={`${id}-evidence`}
              rows={2}
              value={form.evidence}
              onChange={(event) => update({ evidence: event.target.value })}
            />
          </Field>
          <MediaPicker
            label={gt`Add media from the library`}
            value={null}
            onChange={(mediaId) => {
              if (mediaId === null) return;
              const lines = [form.evidence.trimEnd(), `media ${mediaId}`];
              update({ evidence: lines.filter(Boolean).join("\n") });
            }}
          />
          {evidence.invalid.length > 0 ? (
            <p role="alert" className="text-xs text-destructive">
              {gt`Not understood: ${{ lines: evidence.invalid.join(", ") }}`}
            </p>
          ) : null}
          {manualPass ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={form.noEvidence}
                onCheckedChange={(checked) => update({ noEvidence: checked === true })}
              />
              <T>No evidence attached: record this pass anyway</T>
            </label>
          ) : null}
          {error === null ? null : (
            <Alert variant="error" size="compact">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button
          disabled={incomplete || !props.commands.canWrite || props.commands.pending !== null}
          onClick={() => void submit()}
        >
          <T>Record observation</T>
        </Button>
      </DialogFooter>
    </>
  );
}
