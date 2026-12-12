import type { NightshiftSourceUpdateStatus } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { m } from "../../i18n/messages";
import {
  sourceUpdateNotice,
  sourceUpdateSettingsLine,
  sourceUpdateTitle,
} from "./sourceUpdate.logic";

const status = (
  update: NightshiftSourceUpdateStatus["update"],
  busy: NightshiftSourceUpdateStatus["busy"] = "idle",
): NightshiftSourceUpdateStatus => ({ update, busy, lastCheckedAt: null });

const available = {
  state: "available",
  count: 3,
  newestSubject: "<b>fix</b> the guard",
  remoteSha: "abc",
} as const;

const title = (value: NightshiftSourceUpdateStatus) => {
  const notice = sourceUpdateNotice(value);
  return notice === null ? null : sourceUpdateTitle(notice, m);
};

describe("source update notice", () => {
  it("offers the commits with the newest subject kept as text", () => {
    expect(sourceUpdateNotice(status(available))).toEqual({
      kind: "available",
      count: 3,
      subject: "<b>fix</b> the guard",
    });
    expect(title(status(available))).toBe("Update available: 3 new commits");
    expect(title(status({ ...available, count: 1 }))).toBe("Update available: 1 new commit");
  });

  it("says it is updating, then asks for a restart", () => {
    expect(title(status(available, "applying"))).toBe("Updating…");
    expect(title(status({ state: "applied" }))).toBe(
      "Updated. Close Nightshift and start it again to finish.",
    );
  });

  it("says why a waiting update is blocked", () => {
    const blocked = { state: "blocked", count: 2, newestSubject: "x" } as const;
    expect(title(status({ ...blocked, reason: "uncommitted-changes" }))).toBe(
      "Update waiting, but this copy has uncommitted changes",
    );
    expect(title(status({ ...blocked, reason: "local-commits" }))).toBe(
      "Update waiting, but this copy has local commits that are not on GitHub",
    );
  });

  it("stays out of the sidebar when up to date, unavailable or the check failed", () => {
    for (const state of ["up-to-date", "unavailable", "check-failed"] as const) {
      expect(sourceUpdateNotice(status({ state }))).toBeNull();
    }
    expect(sourceUpdateNotice(null)).toBeNull();
  });

  it("reports a failed check in Settings with the last good check", () => {
    expect(sourceUpdateSettingsLine(status({ state: "check-failed" }), "2h ago", m)).toBe(
      "Could not check for updates. Last successful check: 2h ago.",
    );
    expect(sourceUpdateSettingsLine(status({ state: "check-failed" }), null, m)).toBe(
      "Could not check for updates.",
    );
    expect(sourceUpdateSettingsLine(status({ state: "up-to-date" }, "checking"), null, m)).toBe(
      "Checking for updates…",
    );
  });
});
