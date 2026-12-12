import {
  NIGHTSHIFT_ABOUT_BUILD_TITLE,
  NIGHTSHIFT_DISCLOSURE,
  NIGHTSHIFT_UPDATES_DISABLED_REASON,
  NIGHTSHIFT_UPSTREAM_ATTRIBUTION,
  NIGHTSHIFT_UPSTREAM_REPOSITORY,
} from "@t3tools/shared/nightshift/identity";

import upstreamLicense from "../../../../../LICENSE?raw";
import { SettingsSection } from "./settingsLayout";

// English only: the disclosure and the attribution must read exactly as written.
export function NightshiftAboutBuild() {
  return (
    <SettingsSection title={NIGHTSHIFT_ABOUT_BUILD_TITLE}>
      <div className="space-y-2 px-3 py-3 text-sm text-muted-foreground sm:px-4">
        <p className="text-foreground">{NIGHTSHIFT_DISCLOSURE}</p>
        <p>
          {NIGHTSHIFT_UPSTREAM_ATTRIBUTION}
          <br />
          <a
            className="font-mono text-xs underline underline-offset-2 hover:text-foreground"
            href={NIGHTSHIFT_UPSTREAM_REPOSITORY}
            target="_blank"
            rel="noreferrer noopener"
          >
            {NIGHTSHIFT_UPSTREAM_REPOSITORY}
          </a>
        </p>
        <p>{NIGHTSHIFT_UPDATES_DISABLED_REASON}</p>
        <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-md border p-3 font-mono text-xs">
          {upstreamLicense}
        </pre>
      </div>
    </SettingsSection>
  );
}
