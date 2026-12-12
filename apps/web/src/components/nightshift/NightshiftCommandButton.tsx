import type { NightshiftCommand } from "@t3tools/contracts";
import { useMessages } from "gt-react";
import type { ComponentProps } from "react";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { WRITE_SCOPE_REASON } from "./nightshiftLabels";

export interface NightshiftCommands {
  /** False when this client lacks the scope to change project files. */
  readonly canWrite: boolean;
  /** The command in flight; every command control waits for it. */
  readonly pending: NightshiftCommand | null;
  readonly run: (command: NightshiftCommand) => Promise<void>;
}

// A snooze's `until` is filled in on click, so it does not tell two commands apart.
const identity = (command: NightshiftCommand) => JSON.stringify({ ...command, until: undefined });

const isPendingCommand = (commands: NightshiftCommands, command: NightshiftCommand) =>
  commands.pending !== null && identity(commands.pending) === identity(command);

/** A button that runs one Nightshift command, showing it in flight and why it is unavailable. */
export function NightshiftCommandButton({
  commands,
  command,
  prepare,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, "onClick" | "disabled"> & {
  readonly commands: NightshiftCommands;
  readonly command: NightshiftCommand;
  /** Completes the command at click time, such as a snooze's end. */
  readonly prepare?: ((command: NightshiftCommand) => NightshiftCommand) | undefined;
}) {
  const messages = useMessages();
  const running = isPendingCommand(commands, command);
  const button = (
    <Button
      {...props}
      // Stays focusable without the scope, so the reason can be read from the keyboard.
      aria-disabled={!commands.canWrite || undefined}
      aria-busy={running || undefined}
      disabled={commands.pending !== null}
      onClick={() => {
        if (commands.canWrite) void commands.run(prepare ? prepare(command) : command);
      }}
    >
      {running ? <Spinner /> : null}
      {children}
    </Button>
  );
  if (commands.canWrite) return button;
  return (
    <SharedTooltipTrigger render={button} disabled={false} label={messages(WRITE_SCOPE_REASON)} />
  );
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
