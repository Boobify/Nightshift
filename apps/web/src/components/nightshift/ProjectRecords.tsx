import type { ProjectId } from "@t3tools/contracts";
import { msg, T, Var } from "gt-react";
import { useId, useState } from "react";

import { m } from "../../i18n/messages";
import { Alert, AlertDescription } from "../ui/alert";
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
import { MenuGroup, MenuGroupLabel, MenuItem, MenuSeparator } from "../ui/menu";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { NightshiftCommandButton, type NightshiftCommands } from "./NightshiftCommandButton";
import type { NightshiftEnabledState } from "./NightshiftPanel";

/** Who agents agreed may change the bound place. Advisory: nothing stops a tool call. */
export function StudioLeaseBanner(props: {
  readonly state: NightshiftEnabledState;
  readonly commands: NightshiftCommands;
  readonly projectId: ProjectId;
}) {
  const { lease } = props.state;
  if (lease === null) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-1.5 text-xs">
      <span className="min-w-0 flex-1 wrap-anywhere text-foreground">
        <T>
          Studio writes:{" "}
          <span className="font-medium">
            <Var>{lease.threadTitle}</Var>
          </span>
        </T>
        <span className="block text-muted-foreground">
          <T>Agents are asked to hold this before changing the place</T>
        </span>
      </span>
      <NightshiftCommandButton
        size="xs"
        variant="outline"
        commands={props.commands}
        command={{
          type: "studioLease",
          projectId: props.projectId,
          action: "release",
          threadId: lease.threadId,
        }}
      >
        <T>Release</T>
      </NightshiftCommandButton>
    </div>
  );
}

/** The overflow menu's Import / Export block. */
export function ImportExportMenuItems(props: {
  readonly commands: NightshiftCommands;
  readonly projectId: ProjectId;
  readonly onImport: () => void;
}) {
  const { commands } = props;
  const blocked = !commands.canWrite || commands.pending !== null;
  return (
    <>
      <MenuGroup>
        <MenuGroupLabel>
          <T>Import / Export</T>
        </MenuGroupLabel>
        <MenuItem disabled={blocked} onClick={props.onImport}>
          <T>Import a scene…</T>
        </MenuItem>
        <MenuItem
          disabled={blocked}
          onClick={() =>
            void commands.run({ type: "exportProject", projectId: props.projectId }, (result) =>
              toastManager.add({
                type: "success",
                title: m(msg("Project exported")),
                description: result.exportPath ?? "",
              }),
            )
          }
        >
          <T>Export the project</T>
        </MenuItem>
      </MenuGroup>
      <MenuSeparator />
    </>
  );
}

/** Pasted or chosen JSON: a scene or the kit's fixture. A refusal changes nothing and says why. */
export function ImportSceneDialog(props: {
  readonly open: boolean;
  readonly commands: NightshiftCommands;
  readonly projectId: ProjectId;
  readonly onClose: () => void;
}) {
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        {props.open ? <ImportSceneBody {...props} /> : null}
      </DialogPopup>
    </Dialog>
  );
}

function ImportSceneBody(props: {
  readonly commands: NightshiftCommands;
  readonly projectId: ProjectId;
  readonly onClose: () => void;
}) {
  const id = useId();
  const [json, setJson] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Import a scene</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Paste a Nightshift scene or a synthetic fixture as JSON, or choose a file. It is read as
            data and becomes the active scene; the previous one is kept in history.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-2">
          {error === null ? null : (
            <Alert variant="error" size="compact">
              <AlertDescription className="wrap-anywhere">{error}</AlertDescription>
            </Alert>
          )}
          <Label htmlFor={`${id}-file`}>
            <T>File</T>
          </Label>
          <input
            id={`${id}-file`}
            type="file"
            accept=".json,application/json"
            className="text-sm"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void file.text().then(setJson);
            }}
          />
          <Label htmlFor={`${id}-json`}>
            <T>JSON</T>
          </Label>
          <Textarea
            id={`${id}-json`}
            rows={12}
            value={json}
            onChange={(event) => setJson(event.target.value)}
          />
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        {json.trim().length === 0 ? (
          <Button disabled>
            <T>Import</T>
          </Button>
        ) : (
          <NightshiftCommandButton
            commands={props.commands}
            command={{ type: "importScene", projectId: props.projectId, json }}
            onRun={() => setError(null)}
            onFailure={(failure) => setError(failure.detail)}
            onSuccess={props.onClose}
          >
            <T>Import</T>
          </NightshiftCommandButton>
        )}
      </DialogFooter>
    </>
  );
}
