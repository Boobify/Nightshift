import type { NightshiftSourceUpdateState, NightshiftSourceUpdateStatus } from "@t3tools/contracts";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import type { DesktopUpdateStatusIconState } from "../sidebar/DesktopUpdateStatusIcon";

type Blocked = Extract<NightshiftSourceUpdateState, { state: "blocked" }>;

/** What the sidebar shows; null shows nothing (up to date, unavailable, or a failed check). */
export type SourceUpdateNotice =
  | { readonly kind: "available" | "applying"; readonly count: number; readonly subject: string }
  | { readonly kind: "blocked"; readonly reason: Blocked["reason"]; readonly subject: string }
  | { readonly kind: "applied" };

export function sourceUpdateNotice(
  status: NightshiftSourceUpdateStatus | null,
): SourceUpdateNotice | null {
  const update = status?.update;
  switch (update?.state) {
    case "available":
      return {
        kind: status?.busy === "applying" ? "applying" : "available",
        count: update.count,
        subject: update.newestSubject,
      };
    case "blocked":
      return { kind: "blocked", reason: update.reason, subject: update.newestSubject };
    case "applied":
      return { kind: "applied" };
    default:
      return null;
  }
}

export const SOURCE_UPDATE_ICON: Record<SourceUpdateNotice["kind"], DesktopUpdateStatusIconState> =
  {
    available: "available",
    applying: "checking",
    blocked: "available",
    applied: "downloaded",
  };

const BLOCKED_TITLES = {
  "uncommitted-changes": msg("Update waiting, but this copy has uncommitted changes"),
  "local-commits": msg("Update waiting, but this copy has local commits that are not on GitHub"),
  diverged: msg("Update waiting, but this copy's history does not match GitHub's"),
};

export function sourceUpdateTitle(notice: SourceUpdateNotice, resolve: MessageResolver): string {
  switch (notice.kind) {
    case "available":
      return notice.count === 1
        ? resolve(msg("Update available: 1 new commit"))
        : resolve(msg`Update available: ${{ count: notice.count }} new commits`);
    case "applying":
      return resolve(msg("Updating…"));
    case "blocked":
      return resolve(BLOCKED_TITLES[notice.reason]);
    case "applied":
      return resolve(msg("Updated. Close Nightshift and start it again to finish."));
  }
}

/** The line Settings shows under Nightshift updates; `lastChecked` is already formatted. */
export function sourceUpdateSettingsLine(
  status: NightshiftSourceUpdateStatus,
  lastChecked: string | null,
  resolve: MessageResolver,
): string {
  if (status.busy === "checking") return resolve(msg("Checking for updates…"));
  const notice = sourceUpdateNotice(status);
  if (notice !== null) return sourceUpdateTitle(notice, resolve);
  switch (status.update.state) {
    case "check-failed":
      return lastChecked === null
        ? resolve(msg("Could not check for updates."))
        : resolve(msg`Could not check for updates. Last successful check: ${{ lastChecked }}.`);
    case "up-to-date":
      return lastChecked === null
        ? resolve(msg("Up to date."))
        : resolve(msg`Up to date. Last checked ${{ lastChecked }}.`);
    default:
      return resolve(msg("This copy has no GitHub remote to update from."));
  }
}
