import type { NightshiftMediaItem } from "@t3tools/contracts";
import { formatRef } from "@t3tools/shared/nightshift/askAbout";
import { msg, T, useGT } from "gt-react";
import { CropIcon } from "lucide-react";
import { use, useState, type PointerEvent } from "react";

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
import { regionRect } from "./panel.logic";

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
  const [drag, setDrag] = useState<{
    readonly from: { x: number; y: number };
    readonly to: { x: number; y: number };
    readonly box: { width: number; height: number };
  } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!tools) return null;
  const rect = drag ? regionRect(drag.from, drag.to, drag.box.width, drag.box.height) : null;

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
        setDrag(null);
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
            <T>Drag a rectangle over the part of the image to ask about.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div
            className="relative cursor-crosshair touch-none select-none"
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              const { at, box } = point(event);
              setDrag({ from: at, to: at, box });
            }}
            onPointerMove={(event) => {
              if (!drag || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
              setDrag({ ...drag, to: point(event).at });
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
