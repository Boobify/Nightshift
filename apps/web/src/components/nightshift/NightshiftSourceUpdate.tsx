import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, NightshiftSourceUpdateInput } from "@t3tools/contracts";
import { msg, T, useMessages } from "gt-react";

import { m } from "../../i18n/messages";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { SettingsRow } from "../settings/settingsLayout";
import { DesktopUpdateStatusIcon } from "../sidebar/DesktopUpdateStatusIcon";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SidebarMenuItem } from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  SOURCE_UPDATE_ICON,
  sourceUpdateNotice,
  sourceUpdateSettingsLine,
  sourceUpdateTitle,
} from "./sourceUpdate.logic";

// The state comes from the server this client runs against, so web and desktop both show it.
function useSourceUpdate(environmentId: EnvironmentId) {
  const messages = useMessages();
  const status = useEnvironmentQuery(
    serverEnvironment.nightshiftSourceUpdateLive({ environmentId, input: {} }),
    messages,
  ).data;
  const canOperate = useAtomValue(
    serverEnvironment.nightshiftSourceUpdate.permissionAtom(environmentId),
  );
  const execute = useAtomCommand(serverEnvironment.nightshiftSourceUpdate, {
    label: "nightshift source update",
    reportFailure: false,
  });
  const run = async (action: NightshiftSourceUpdateInput["action"]) => {
    const result = await execute({ environmentId, input: { action } });
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title:
          action === "apply"
            ? m(msg("Could not update Nightshift"))
            : m(msg("Could not check for updates")),
        description:
          errorDisplayMessage(squashAtomCommandFailure(result), m) ?? m(msg("An error occurred.")),
      }),
    );
  };
  return { status, canOperate, run };
}

/** The sidebar's bottom-left update notice, drawn like the desktop app's own. */
export function NightshiftSourceUpdatePill() {
  const environmentId = usePrimaryEnvironmentId();
  return environmentId === null ? null : <SourceUpdatePill environmentId={environmentId} />;
}

function SourceUpdatePill({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const messages = useMessages();
  const { status, canOperate, run } = useSourceUpdate(environmentId);
  const notice = sourceUpdateNotice(status);
  if (notice === null) return null;
  const title = sourceUpdateTitle(notice, messages);
  const subject = notice.kind === "applied" || notice.subject === "" ? null : notice.subject;

  return (
    <SidebarMenuItem className="ml-auto shrink-0">
      <Popover>
        <PopoverTrigger
          openOnHover
          closeDelay={150}
          render={
            <button
              type="button"
              aria-label={title}
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full bg-sidebar-control-surface text-sidebar-foreground outline-hidden ring-ring transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset"
            >
              <DesktopUpdateStatusIcon status={SOURCE_UPDATE_ICON[notice.kind]} />
            </button>
          }
        />
        <PopoverPopup align="center" side="top" tooltipStyle aria-label={title}>
          <div className="flex w-fit max-w-[min(24rem,calc(100vw-2rem))] flex-col px-1 text-left text-pretty">
            <div className="text-sm leading-5 font-medium">{title}</div>
            {/* Remote commit text: rendered as plain text, never as markup. */}
            {subject !== null ? (
              <div className="mt-0.5 break-words text-xs leading-4 text-muted-foreground">
                {subject}
              </div>
            ) : null}
            {notice.kind === "available" || notice.kind === "applying" ? (
              canOperate ? (
                <Button
                  size="xs"
                  className="mt-2 self-start"
                  disabled={notice.kind === "applying"}
                  onClick={() => void run("apply")}
                >
                  <T>Update</T>
                </Button>
              ) : (
                <div className="mt-2 text-xs leading-4 text-muted-foreground">
                  <T>This connection cannot update Nightshift on its host.</T>
                </div>
              )
            ) : null}
          </div>
        </PopoverPopup>
      </Popover>
    </SidebarMenuItem>
  );
}

/** Settings' line for Nightshift's own updates, beside the app version. */
export function NightshiftSourceUpdateSettingsRow() {
  const environmentId = usePrimaryEnvironmentId();
  return environmentId === null ? null : <SourceUpdateSettingsRow environmentId={environmentId} />;
}

function SourceUpdateSettingsRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const messages = useMessages();
  const { status, canOperate, run } = useSourceUpdate(environmentId);
  if (status === null) return null;
  const lastChecked =
    status.lastCheckedAt === null
      ? null
      : formatRelativeTimeLabel(status.lastCheckedAt, undefined, messages);
  return (
    <SettingsRow
      title={<T>Nightshift updates</T>}
      description={sourceUpdateSettingsLine(status, lastChecked, messages)}
      control={
        canOperate && status.update.state !== "unavailable" && status.update.state !== "applied" ? (
          <Button
            size="sm"
            variant="outline"
            disabled={status.busy !== "idle"}
            onClick={() => void run("check")}
          >
            <T>Check for updates</T>
          </Button>
        ) : null
      }
    />
  );
}
