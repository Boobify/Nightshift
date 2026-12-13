import type { NightshiftModelsState, NightshiftStudioSession } from "@t3tools/contracts";
import { isSamePlace } from "@t3tools/shared/nightshift/models";
import { msg, T, useMessages, Var } from "gt-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { NightshiftCommandButton } from "./NightshiftCommandButton";
import { ShowScript } from "./PathScriptSection";
import type { NightshiftTabProps } from "./NightshiftPanel";

const SANDBOX_STATUS_LABELS = {
  none: msg({ context: "sandbox status" })`No sandbox place`,
  ok: msg({ context: "sandbox status" })`Open: the same place`,
  stale: msg({ context: "sandbox status" })`The sandbox session is not open`,
  mismatch: msg({ context: "sandbox status" })`The sandbox session now has a different place open`,
  unknown: msg({ context: "sandbox status" })`Not checked: Studio is not connected`,
} satisfies Record<NightshiftModelsState["sandboxStatus"], unknown>;

/** The Studio tab's sandbox: the one place Nightshift may build in, marked by the owner. */
export function SandboxSection(props: NightshiftTabProps) {
  const messages = useMessages();
  const { state, commands, projectId } = props;
  const models = state.models;
  const binding = state.studio.binding;
  const [confirming, setConfirming] = useState<NightshiftStudioSession | null>(null);
  const sandbox = models?.sandbox ?? null;
  const candidates = state.studio.studios.filter(
    (session) =>
      !session.unnamed &&
      session.id !== sandbox?.studioId &&
      !(binding && isSamePlace({ ...session, studioId: session.id }, binding)),
  );
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        <T>Sandbox place</T>
      </h3>
      <p className="text-xs text-muted-foreground">
        <T>
          Nightshift builds and generates models only in a scratch place you mark here. Your game
          place stays read-only.
        </T>
      </p>
      {sandbox ? (
        <div className="flex min-w-0 flex-col gap-1 text-xs">
          <p className="text-sm text-foreground">{sandbox.name}</p>
          <p className="text-muted-foreground">
            {messages(SANDBOX_STATUS_LABELS[models!.sandboxStatus])}
            {models!.sandboxMode ? ` · ${models!.sandboxMode}` : ""}
          </p>
          {binding && isSamePlace(sandbox, binding) ? (
            <p className="text-warning-foreground">
              <T>
                The sandbox looks like the bound game place, so Nightshift refuses to write to it.
                Clear it and mark a scratch place.
              </T>
            </p>
          ) : null}
          <div>
            <NightshiftCommandButton
              size="xs"
              variant="outline"
              commands={commands}
              command={{ type: "clearSandbox", projectId }}
            >
              <T>Clear sandbox</T>
            </NightshiftCommandButton>
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          <T>No sandbox place is marked.</T>
        </p>
      )}
      {candidates.length > 0 ? (
        <ul className="flex min-w-0 flex-col gap-1">
          {candidates.map((session) => (
            <li key={session.id} className="flex min-w-0 items-center gap-2 text-xs">
              <span className="truncate text-foreground">{session.name}</span>
              <Button size="xs" variant="outline" onClick={() => setConfirming(session)}>
                <T>Mark as sandbox</T>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <AlertDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Mark <Var>{confirming?.name ?? ""}</Var> as the sandbox?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                Nightshift may build and generate in this place, and moves each generated model to
                its own spot there with a fixed script. Use a scratch place, not your game.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="px-6">
            <ShowScript kind="arrange" />
          </div>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            {confirming ? (
              <NightshiftCommandButton
                commands={commands}
                command={{ type: "designateSandbox", projectId, studioId: confirming.id }}
                onSuccess={() => setConfirming(null)}
              >
                <T>Mark as sandbox</T>
              </NightshiftCommandButton>
            ) : null}
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </section>
  );
}
