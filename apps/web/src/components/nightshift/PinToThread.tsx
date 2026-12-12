import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  composeContextBlock,
  type NightshiftContextItem,
} from "@t3tools/shared/nightshift/contextBlock";
import { msg, T, useGT } from "gt-react";
import { ImageIcon, PinIcon } from "lucide-react";
import { useState, type RefObject } from "react";

import type { ComposerThreadTarget } from "../../composerDraftStore";
import { m } from "../../i18n/messages";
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
  DialogTrigger,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { appendToComposer, attachImageToComposer } from "./nightshiftComposer";
import type { NightshiftEnabledState } from "./NightshiftPanel";
import { rasterisePlan } from "./planRaster";

const keyOf = (item: NightshiftContextItem) =>
  item.kind === "object"
    ? `object:${item.object.id}`
    : item.kind === "run"
      ? `run:${item.run.id}`
      : `change:${item.record.change.id}`;

/** Pins evidence into the thread's composer as a context block the user previews first. */
export function PinToThread(props: {
  readonly state: NightshiftEnabledState;
  readonly items: ReadonlyArray<NightshiftContextItem>;
  readonly composerDraftTarget: ComposerThreadTarget;
}) {
  const [open, setOpen] = useState(false);
  const [session, setSession] = useState(0);
  const { scene, sceneRevision } = props.state;
  if (scene === null || sceneRevision === null) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setSession(session + 1);
      }}
    >
      <DialogTrigger render={<Button size="xs" variant="outline" />}>
        <PinIcon aria-hidden />
        <T>Pin to thread</T>
      </DialogTrigger>
      <DialogPopup className="max-w-2xl">
        <PinBody
          key={session}
          state={props.state}
          scene={scene}
          sceneRevision={sceneRevision}
          items={props.items}
          onAdd={(block) => {
            appendToComposer(props.composerDraftTarget, block);
            setOpen(false);
          }}
        />
      </DialogPopup>
    </Dialog>
  );
}

function PinBody(props: {
  readonly state: NightshiftEnabledState;
  readonly scene: NonNullable<NightshiftEnabledState["scene"]>;
  readonly sceneRevision: string;
  readonly items: ReadonlyArray<NightshiftContextItem>;
  readonly onAdd: (block: string) => void;
}) {
  const gt = useGT();
  const { scene } = props;
  const [included, setIncluded] = useState(() => props.items.map(() => true));
  const [timestamp] = useState(() => new Date().toISOString());
  const chosen = props.items.filter((_, index) => included[index]);
  const block = composeContextBlock(chosen, {
    projectName: props.state.project.name,
    place: scene.place?.placeName ?? scene.place?.placeId ?? null,
    sceneId: scene.id,
    sceneRevision: props.sceneRevision,
    timestamp,
    sample: scene.sample,
  });
  const labelOf = (item: NightshiftContextItem) =>
    item.kind === "object"
      ? gt`Object: ${{ name: item.object.name }}`
      : item.kind === "run"
        ? gt`Check: ${{ summary: item.run.summary }}`
        : gt`Change: ${{ title: item.record.change.title }}`;

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Pin to thread</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            The block below is exactly what will be added to the composer. Nothing is sent until you
            press send in the composer.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-xs text-muted-foreground">
            <T>Include</T>
          </legend>
          {props.items.map((item, index) => (
            <label key={keyOf(item)} className="flex min-w-0 items-start gap-2 text-sm">
              <Checkbox
                checked={included[index] ?? false}
                onCheckedChange={(checked) =>
                  setIncluded(included.map((value, at) => (at === index ? checked : value)))
                }
              />
              <span className="min-w-0 wrap-anywhere">{labelOf(item)}</span>
            </label>
          ))}
        </fieldset>
        <pre
          aria-label={gt`Preview of the block`}
          className="max-h-72 overflow-auto rounded-md border border-border bg-muted p-2 font-mono text-xs whitespace-pre-wrap wrap-anywhere text-foreground"
        >
          {block}
        </pre>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button disabled={chosen.length === 0} onClick={() => props.onAdd(block)}>
          <T>Add to composer</T>
        </Button>
      </DialogFooter>
    </>
  );
}

/** Attaches the plan as drawn, watermark included, as a PNG in the composer. */
export function PinPlanScreenshot(props: {
  readonly plan: RefObject<SVGSVGElement | null>;
  readonly composerDraftTarget: ComposerThreadTarget;
}) {
  const [busy, setBusy] = useState(false);
  const pin = async () => {
    const svg = props.plan.current;
    if (busy) return;
    if (!svg) {
      toastManager.add({
        type: "error",
        title: m(msg("The plan could not be attached")),
        description: m(msg("The plan is not on screen. Open the map and try again.")),
      });
      return;
    }
    setBusy(true);
    const failure = await rasterisePlan(svg)
      .then((file) => attachImageToComposer(props.composerDraftTarget, file))
      .then(
        () => null,
        (error: unknown) => error,
      );
    setBusy(false);
    toastManager.add(
      failure === null
        ? { type: "info", title: m(msg("Plan attached to the composer. Nothing was sent.")) }
        : {
            type: "error",
            title: m(msg("The plan could not be attached")),
            description: thrownErrorMessage(failure, m) ?? m(msg("Try again.")),
          },
    );
  };
  return (
    <Button size="xs" variant="outline" aria-busy={busy || undefined} disabled={busy} onClick={pin}>
      {busy ? <Spinner /> : <ImageIcon aria-hidden />}
      <T>Pin plan screenshot</T>
    </Button>
  );
}
