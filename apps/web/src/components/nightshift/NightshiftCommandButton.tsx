import type {
  NightshiftCommand,
  NightshiftCommandResult,
  NightshiftError,
} from "@t3tools/contracts";
import { useMessages } from "gt-react";
import type { ComponentProps } from "react";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { HOST_FILE_REASON, HOST_SCOPE_REASON, WRITE_SCOPE_REASON } from "./nightshiftLabels";

export interface NightshiftCommands {
  /** False when this client lacks the scope to change project files. */
  readonly canWrite: boolean;
  /** False when this client may not start programs on the host, which connecting Studio does. */
  readonly canStartStudio: boolean;
  /** The command in flight; every command control waits for it. */
  readonly pending: NightshiftCommand | null;
  /**
   * Resolves to the server's error when the command failed, after it has been shown as a toast.
   * `onSuccess` gets the server's result, such as an export's path.
   */
  readonly run: (
    command: NightshiftCommand,
    onSuccess?: (result: NightshiftCommandResult) => void,
  ) => Promise<NightshiftError | null>;
  /** Reads the project state again. */
  readonly refresh: () => void;
  /**
   * Sends an independent append, such as a recent-context record, at once: outside the
   * one-command-at-a-time guard and without a toast. Resolves to whether it was stored.
   */
  readonly append: (command: NightshiftCommand) => Promise<boolean>;
}

// Commands that drive a program on the host, as the server's scope rule lists them.
const HOST_COMMANDS = new Set<NightshiftCommand["type"]>([
  "connectStudio",
  "bindStudio",
  "captureScene",
  "captureViews",
  "refreshStudios",
  "designateSandbox",
  "generateModel",
  "changeModel",
  "retextureModel",
  "retakeModelPictures",
  "checkMapChanges",
  "arrangeModels",
]);

/** Whether a command drives a program on the host; letting the path script run counts too. */
const drivesHost = (command: NightshiftCommand) =>
  HOST_COMMANDS.has(command.type) || (command.type === "setPathScript" && command.allow);

// A snooze's `until` is filled in on click, so it does not tell two commands apart.
const identity = (command: NightshiftCommand) => JSON.stringify({ ...command, until: undefined });

const isPendingCommand = (commands: NightshiftCommands, command: NightshiftCommand) =>
  commands.pending !== null && identity(commands.pending) === identity(command);

/** A button that runs one Nightshift command, showing it in flight and why it is unavailable. */
export function NightshiftCommandButton({
  commands,
  command,
  prepare,
  onRun,
  onFailure,
  onSuccess,
  disabled,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, "onClick" | "disabled"> & {
  readonly commands: NightshiftCommands;
  readonly command: NightshiftCommand;
  /** Completes the command at click time, such as a snooze's end. */
  readonly prepare?: ((command: NightshiftCommand) => NightshiftCommand) | undefined;
  /** Called as the command is sent. */
  readonly onRun?: (() => void) | undefined;
  readonly onFailure?: ((error: NightshiftError) => void) | undefined;
  readonly onSuccess?: ((result: NightshiftCommandResult) => void) | undefined;
  /** Not ready to send yet, such as a form missing a required field. */
  readonly disabled?: boolean | undefined;
}) {
  const messages = useMessages();
  const running = isPendingCommand(commands, command);
  const denied = !commands.canWrite
    ? WRITE_SCOPE_REASON
    : drivesHost(command) && !commands.canStartStudio
      ? HOST_SCOPE_REASON
      : command.type === "importMedia" && !commands.canStartStudio
        ? HOST_FILE_REASON
        : null;
  const button = (
    <Button
      {...props}
      // Stays focusable without the scope, so the reason can be read from the keyboard.
      aria-disabled={denied !== null || undefined}
      aria-busy={running || undefined}
      disabled={commands.pending !== null || disabled === true}
      onClick={() => {
        if (denied !== null) return;
        onRun?.();
        const sent = prepare ? prepare(command) : command;
        void (onSuccess ? commands.run(sent, onSuccess) : commands.run(sent)).then((error) => {
          if (error) onFailure?.(error);
        });
      }}
    >
      {running ? <Spinner /> : null}
      {children}
    </Button>
  );
  if (denied === null) return button;
  return <SharedTooltipTrigger render={button} disabled={false} label={messages(denied)} />;
}

/** A menu's first line when its commands are unavailable: menu items cannot show a tooltip. */
export function WriteScopeMenuNote(props: { readonly commands: NightshiftCommands }) {
  const messages = useMessages();
  if (props.commands.canWrite) return null;
  return (
    <p className="max-w-64 px-2 py-1 text-xs text-muted-foreground">
      {messages(WRITE_SCOPE_REASON)}
    </p>
  );
}
