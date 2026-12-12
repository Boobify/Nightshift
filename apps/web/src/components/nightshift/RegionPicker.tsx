import type { NightshiftMediaItem } from "@t3tools/contracts";
import { formatRef } from "@t3tools/shared/nightshift/askAbout";
import { msg, T, useGT } from "gt-react";
import { CropIcon } from "lucide-react";
import { use, useId, useState, type PointerEvent } from "react";

import { m } from "../../i18n/messages";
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
  DialogTrigger,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { NightshiftAskContext } from "./AskAboutThis";
import { CENTRED_REGION, nudgeRegion, regionRect } from "./panel.logic";

type Rect = readonly [number, number, number, number];

/** Cuts `rect` (fractions of the image) out of the image at `url` as a PNG, in `doc`'s window. */
async function cropImage(url: string, rect: Rect, name: string, doc: Document) {
  const bitmap = await createImageBitmap(await (await fetch(url)).blob());
  const [x, y, w, h] = rect;
  const canvas = doc.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * bitmap.width));
  canvas.height = Math.max(1, Math.round(h * bitmap.height));
  canvas
    .getContext("2d")
    ?.drawImage(
      bitmap,
      x * bitmap.width,
      y * bitmap.height,
      canvas.width,
      canvas.height,
      0,
      0,
      canvas.width,
      canvas.height,
    );
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error(m(msg("The region could not be cut out of the image.")));
  return new File([blob], `region-${name.replace(/\.[^.]+$/, "")}.png`, { type: "image/png" });
}

/** Drag a rectangle on a library image; the crop becomes the selection the Ask bar asks about. */
export function RegionPicker(props: { readonly item: NightshiftMediaItem; readonly url: string }) {
  const gt = useGT();
  const tools = use(NightshiftAskContext);
  const [open, setOpen] = useState(false);
  const descriptionId = useId();
  // The pointer's start while dragging; the region itself is `rect`.
  const [from, setFrom] = useState<{ x: number; y: number } | null>(null);
  const [rect, setRect] = useState<Rect | null>(null);
  const [busy, setBusy] = useState(false);
  if (!tools) return null;
  const percent = (value: number) => Math.round(value * 100);

  const point = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      at: { x: event.clientX - bounds.left, y: event.clientY - bounds.top },
      box: { width: bounds.width, height: bounds.height },
    };
  };

  const ask = async (doc: Document) => {
    if (!rect || busy) return;
    setBusy(true);
    const crop = await cropImage(props.url, rect, props.item.name, doc).catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: m(msg("The region could not be cut out of the image.")),
        description: error instanceof Error ? error.message : m(msg("Try again.")),
      });
      return null;
    });
    setBusy(false);
    if (!crop) return;
    tools.select({
      reference: formatRef({
        kind: "region",
        id: [props.item.id, rect.join(",")],
        at: props.item.importedAt,
      }),
      crop,
    });
    setOpen(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setRect(null);
        setFrom(null);
      }}
    >
      <DialogTrigger render={<Button size="xs" variant="outline" />}>
        <CropIcon aria-hidden />
        <T>Mark a region</T>
      </DialogTrigger>
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            <T>Mark a region</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Drag a rectangle over the part of the image to ask about. With the image focused,
              arrow keys move the rectangle, Shift with arrows resizes it, and Enter asks.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div
            role="group"
            tabIndex={0}
            aria-label={gt`Region of ${{ name: props.item.name }}`}
            aria-describedby={descriptionId}
            className="relative cursor-crosshair touch-none rounded-md outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              setFrom(point(event).at);
              setRect(null);
            }}
            onPointerMove={(event) => {
              if (!from || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
              const { at, box } = point(event);
              setRect(regionRect(from, at, box.width, box.height));
            }}
            onPointerUp={() => setFrom(null)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void ask(event.currentTarget.ownerDocument);
                return;
              }
              if (
                event.key !== "ArrowLeft" &&
                event.key !== "ArrowRight" &&
                event.key !== "ArrowUp" &&
                event.key !== "ArrowDown"
              ) {
                return;
              }
              event.preventDefault();
              setRect(rect ? nudgeRegion(rect, event.key, event.shiftKey) : CENTRED_REGION);
            }}
          >
            <img
              src={props.url}
              alt={props.item.name}
              draggable={false}
              className="block h-auto w-full rounded-md border border-border"
            />
            {rect ? (
              <div
                aria-hidden
                className="pointer-events-none absolute border-2 border-nightshift-select bg-nightshift-select/10"
                style={{
                  left: `${rect[0] * 100}%`,
                  top: `${rect[1] * 100}%`,
                  width: `${rect[2] * 100}%`,
                  height: `${rect[3] * 100}%`,
                }}
              />
            ) : null}
          </div>
          <p id={descriptionId} aria-live="polite" className="text-xs text-muted-foreground">
            {rect
              ? gt`${{ w: percent(rect[2]) }} % by ${{ h: percent(rect[3]) }} % of the image, starting ${{ x: percent(rect[0]) }} % across and ${{ y: percent(rect[1]) }} % down.`
              : gt`No region yet.`}
          </p>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </DialogClose>
          <Button
            disabled={!rect || busy}
            aria-label={gt`Ask about this region`}
            onClick={(event) => void ask(event.currentTarget.ownerDocument)}
          >
            <T>Ask about this region</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
