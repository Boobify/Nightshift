import type { NightshiftRecommendation, ScopedProjectRef } from "@t3tools/contracts";
import {
  composeScopedTask,
  scopedTaskDefaults,
  type ScopedTaskMode,
} from "@t3tools/shared/nightshift/scopedTask";
import { msg, T, useGT, useMessages } from "gt-react";
import { useId, useRef, useState } from "react";

import type { ComposerThreadTarget } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { m } from "../../i18n/messages";
import { dispatchSnapShotComposerFocus } from "../../lib/desktopSnapShot";
import { Button } from "../ui/button";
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
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { appendToComposer } from "./nightshiftComposer";
import type { NightshiftEnabledState } from "./NightshiftPanel";

const MODES = [
  {
    mode: "plan-only",
    label: msg("Plan only"),
    hint: msg("The agent replies with a plan and changes nothing."),
  },
  {
    mode: "review-before-apply",
    label: msg("Review before applying"),
    hint: msg("The agent prepares the change and stops for your review."),
  },
  {
    mode: "bounded",
    label: msg("Bounded"),
    hint: msg("The agent may apply changes within the allowed scope, then stops."),
  },
] as const satisfies ReadonlyArray<{ readonly mode: ScopedTaskMode } & Record<string, unknown>>;

const isMode = (value: unknown): value is ScopedTaskMode =>
  MODES.some((option) => option.mode === value);

const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/**
 * A recommendation as an editable request for an agent. Nothing is sent: the draft goes to a
 * composer, and the mode only changes the request's wording, never the app's permission settings.
 */
export function ScopedTaskDialog(props: {
  readonly state: NightshiftEnabledState;
  readonly recommendation: NightshiftRecommendation | null;
  readonly projectRef: ScopedProjectRef;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly onClose: () => void;
}) {
  const added = useRef(false);
  return (
    <Dialog
      open={props.recommendation !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      onOpenChangeComplete={(open) => {
        if (open || !added.current) return;
        added.current = false;
        dispatchSnapShotComposerFocus();
      }}
    >
      <DialogPopup className="max-w-2xl">
        {props.recommendation ? (
          <ScopedTaskBody
            key={props.recommendation.key}
            {...props}
            recommendation={props.recommendation}
            onAdded={() => {
              added.current = true;
              props.onClose();
            }}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function ScopedTaskBody(props: {
  readonly state: NightshiftEnabledState;
  readonly recommendation: NightshiftRecommendation;
  readonly projectRef: ScopedProjectRef;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly onAdded: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const id = useId();
  const newThread = useNewThreadHandler();
  const [inputs, setInputs] = useState(() => {
    const allowed = scopedTaskDefaults(props.recommendation, props.state);
    return {
      mode: "plan-only" as ScopedTaskMode,
      files: allowed.files.join("\n"),
      objects: allowed.objects.join("\n"),
      constraints: "",
    };
  });
  const compose = (next: typeof inputs) =>
    composeScopedTask({
      recommendation: props.recommendation,
      state: props.state,
      mode: next.mode,
      allowed: { files: lines(next.files), objects: lines(next.objects) },
      constraints: lines(next.constraints),
    });
  const [text, setText] = useState(() => compose(inputs));
  // Changing a field rewrites the draft from the fields; edits to the draft itself come last.
  const update = (patch: Partial<typeof inputs>) => {
    const next = { ...inputs, ...patch };
    setInputs(next);
    setText(compose(next));
  };
  const empty = text.trim().length === 0;

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Turn into a task</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Edit the scope and the request, then put it in a composer. Nothing is sent until you
            press send. The mode only changes what the request asks; your permission settings still
            apply.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-3">
          <RadioGroup
            aria-label={gt`Mode`}
            value={inputs.mode}
            onValueChange={(value) => {
              if (isMode(value)) update({ mode: value });
            }}
          >
            {MODES.map((option) => (
              <label key={option.mode} className="flex items-start gap-2.5 text-sm">
                <Radio className="mt-0.5" value={option.mode} />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-medium">{messages(option.label)}</span>
                  <span className="text-xs text-muted-foreground">{messages(option.hint)}</span>
                </span>
              </label>
            ))}
          </RadioGroup>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1">
              <Label htmlFor={`${id}-files`}>
                <T>Allowed files, one per line</T>
              </Label>
              <Textarea
                id={`${id}-files`}
                rows={3}
                value={inputs.files}
                onChange={(event) => update({ files: event.target.value })}
              />
            </div>
            <div className="flex min-w-0 flex-col gap-1">
              <Label htmlFor={`${id}-objects`}>
                <T>Allowed scene objects (ids), one per line</T>
              </Label>
              <Textarea
                id={`${id}-objects`}
                rows={3}
                value={inputs.objects}
                onChange={(event) => update({ objects: event.target.value })}
              />
            </div>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <Label htmlFor={`${id}-constraints`}>
              <T>More constraints, one per line</T>
            </Label>
            <Textarea
              id={`${id}-constraints`}
              rows={2}
              value={inputs.constraints}
              onChange={(event) => update({ constraints: event.target.value })}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <Label htmlFor={`${id}-request`}>
              <T>Request</T>
            </Label>
            <Textarea
              id={`${id}-request`}
              rows={14}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </div>
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button
          variant="outline"
          disabled={empty}
          onClick={() => {
            props.onClose();
            void newThread(props.projectRef, { prompt: text }).then(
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
            );
          }}
        >
          <T>Start a new thread with this draft</T>
        </Button>
        <Button
          disabled={empty}
          onClick={() => {
            appendToComposer(props.composerDraftTarget, text);
            props.onAdded();
          }}
        >
          <T>Add to this thread's composer</T>
        </Button>
      </DialogFooter>
    </>
  );
}
