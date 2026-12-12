import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@t3tools/contracts";
import { msg } from "gt-react";

import {
  type ComposerImageAttachment,
  type ComposerThreadTarget,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { m } from "../../i18n/messages";
import { randomUUID } from "../../lib/utils";
import { readComposerImageBytes } from "../chat/composerAttachmentFiles";
import { toastManager } from "../ui/toast";
import { appendDraftText } from "./panel.logic";

/** Puts text after the thread's draft. Never sends. */
export function appendToComposer(target: ComposerThreadTarget, text: string) {
  const store = useComposerDraftStore.getState();
  store.setPrompt(target, appendDraftText(store.getComposerDraft(target)?.prompt ?? "", text));
  toastManager.add({ type: "info", title: m(msg("Added to the composer. Nothing was sent.")) });
}

/** Attaches an image to the draft within the send limits; throws a readable error otherwise. */
export async function attachImageToComposer(target: ComposerThreadTarget, original: File) {
  const store = useComposerDraftStore.getState();
  const { compressImageToByteLimit, readFileAsDataUrl } =
    await import("../../lib/imageCompression");
  const compressed = await compressImageToByteLimit(original, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES);
  if (!compressed.ok) {
    throw new Error(
      compressed.reason === "unreadable"
        ? m(msg("The plan could not be read as an image."))
        : m(msg("The plan image is too large to attach.")),
    );
  }
  const file = compressed.file;
  await readComposerImageBytes(file);
  const dataUrl = await readFileAsDataUrl(file);
  const image: ComposerImageAttachment = {
    type: "image",
    id: randomUUID(),
    name: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    previewUrl: dataUrl,
    file,
  };
  if (!store.addImage(target, image)) {
    throw new Error(m(msg("Remove an attachment, then pin the plan again.")));
  }
  await store.appendPersistedAttachments(
    target,
    [image],
    [{ id: image.id, name: file.name, mimeType: file.type, sizeBytes: file.size, dataUrl }],
  );
  if (!store.getComposerDraft(target)?.persistedAttachments.some(({ id }) => id === image.id)) {
    throw new Error(m(msg("The plan image could not be saved to the draft.")));
  }
}
