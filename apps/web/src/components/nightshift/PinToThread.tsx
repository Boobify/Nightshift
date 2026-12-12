import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  composeContextBlock,
  type NightshiftContextItem,
} from "@t3tools/shared/nightshift/contextBlock";
import { contextLabel, formatRef, parseRef } from "@t3tools/shared/nightshift/askAbout";
import { contextViews } from "@t3tools/shared/nightshift/sceneViews";
import { msg, T, useGT, useMessages } from "gt-react";
import { ImageIcon, PinIcon } from "lucide-react";
import { use, useState, type RefObject } from "react";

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
import { KIND_LABELS, NightshiftAskContext } from "./AskAboutThis";
import { appendToComposer, attachImageToComposer } from "./nightshiftComposer";
import type { NightshiftEnabledState } from "./NightshiftPanel";
import { rasterisePlan } from "./planRaster";

/** The item's `ns:` reference and its label, for the recent-context log. */
function quoted(item: NightshiftContextItem, sceneRevision: string | null) {
  const at = item.kind === "run" ? item.run.sceneRevision : (sceneRevision ?? "");
  switch (item.kind) {
    case "object":
      return {
        ref: { kind: "object", id: [item.object.id], at },
        label: item.object.name,
      } as const;
    case "run":
      return { ref: { kind: "run", id: [item.run.id], at }, label: item.run.summary } as const;
    case "change":
      return {
        ref: { kind: "change", id: [item.record.change.id], at },
        label: item.record.change.title,
      } as const;
    case "memory":
      return {
        ref: { kind: "memory", id: [item.entry.id], at: item.entry.provenance.updatedAt },
        label: "",
      } as const;
    default:
      return null;
  }
}

const referenceOf = (item: NightshiftContextItem, sceneRevision: string | null) => {
  if (item.reference !== undefined) return item.reference;
  const entry = quoted(item, sceneRevision);
  return entry && entry.ref.at !== "" ? formatRef(entry.ref) : null;
};

/** Pins evidence into the thread's composer as a context block the user previews first. */
export function PinToThread(props: {
  readonly state: NightshiftEnabledState;
  readonly items: ReadonlyArray<NightshiftContextItem>;
  readonly composerDraftTarget: ComposerThreadTarget;
}) {
  const [open, setOpen] = useState(false);
  const [session, setSession] = useState(0);
  const tools = use(NightshiftAskContext);
  const { scene, sceneRevision } = props.state;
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
          onAdd={(block, chosen) => {
            appendToComposer(props.composerDraftTarget, block);
            const entries = chosen.flatMap((item) => {
              const reference = referenceOf(item, sceneRevision);
              const ref = reference ? parseRef(reference) : null;
              const label = quoted(item, sceneRevision)?.label ?? reference ?? "";
              return reference && ref ? [{ reference, label: contextLabel(ref, label) }] : [];
            });
            if (entries.length > 0) tools?.record(entries);
            setOpen(false);
          }}
        />
      </DialogPopup>
    </Dialog>
  );
}

function PinBody(props: {
  readonly state: NightshiftEnabledState;
  readonly scene: NightshiftEnabledState["scene"];
  readonly sceneRevision: string | null;
  readonly items: ReadonlyArray<NightshiftContextItem>;
  readonly onAdd: (block: string, chosen: ReadonlyArray<NightshiftContextItem>) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { scene } = props;
  const [included, setIncluded] = useState(() => props.items.map(() => true));
  const [timestamp] = useState(() => new Date().toISOString());
  const chosen = props.items.filter((_, index) => included[index]);
  const block = composeContextBlock(chosen, {
    projectName: props.state.project.name,
    place: scene?.place?.placeName ?? scene?.place?.placeId ?? null,
    sceneId: scene?.id ?? null,
    sceneRevision: props.sceneRevision,
    timestamp,
    sample: scene?.sample ?? false,
    views: contextViews(props.state.views),
  });
  const labelOf = (item: NightshiftContextItem) => {
    switch (item.kind) {
      case "object":
        return gt`Object: ${{ name: item.object.name }}`;
      case "run":
        return gt`Check: ${{ summary: item.run.summary }}`;
      case "change":
        return gt`Change: ${{ title: item.record.change.title }}`;
      case "memory":
        return gt`Memory: ${{ text: item.entry.text }}`;
      default:
        return messages(KIND_LABELS[item.kind]);
    }
  };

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
            <label
              key={referenceOf(item, props.sceneRevision) ?? item.kind}
              className="flex min-w-0 items-start gap-2 text-sm"
            >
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
        <Button disabled={chosen.length === 0} onClick={() => props.onAdd(block, chosen)}>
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
