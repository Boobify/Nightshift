/**
 * Nightshift runs beside an installed official T3 Code, so every name it registers or stores
 * data under differs from upstream's. Upstream sites import these values instead of their own.
 * Dependency-free: the desktop's compile-cache bootstrap loads it before anything else.
 */

export const NIGHTSHIFT_PRODUCT_NAME = "Nightshift";
export const NIGHTSHIFT_DISCLOSURE =
  "Nightshift is an unofficial fork based on the T3 Code source code. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. or Roblox Corporation.";

export const NIGHTSHIFT_ABOUT_BUILD_TITLE = "About this build";
export const NIGHTSHIFT_UPSTREAM_ATTRIBUTION = "Based on T3 Code (MIT) at commit 50631219";
export const NIGHTSHIFT_UPSTREAM_REPOSITORY = "https://github.com/pingdotgg/t3code";

export const NIGHTSHIFT_THEME_ID = "nightshift";

export const NIGHTSHIFT_HOME_DIR_NAME = ".nightshift";
export const NIGHTSHIFT_CACHE_DIR_NAME = "nightshift";
export const NIGHTSHIFT_ELECTRON_PROFILE = "nightshift";
export const NIGHTSHIFT_ELECTRON_DEV_PROFILE = "nightshift-dev";
export const NIGHTSHIFT_APP_USER_MODEL_ID = "local.nightshift.desktop";
export const NIGHTSHIFT_DEV_APP_USER_MODEL_ID = "local.nightshift.desktop.dev";
export const NIGHTSHIFT_SCHEME = "nightshift";
export const NIGHTSHIFT_DEV_SCHEME = "nightshift-dev";

export const NIGHTSHIFT_PORT = 4773;
export const NIGHTSHIFT_DEV_SERVER_PORT = 14773;
export const NIGHTSHIFT_DEV_WEB_PORT = 6733;

export const NIGHTSHIFT_MANAGED_POLICY_PATHS = {
  darwin: "/Library/Application Support/Nightshift/policy.json",
  win32: "C:\\Program Files\\Nightshift\\policy.json",
  other: "/etc/nightshift/policy.json",
} as const;
export const NIGHTSHIFT_MACOS_MANAGED_PREFERENCES_PATH = `/Library/Managed Preferences/${NIGHTSHIFT_APP_USER_MODEL_ID}.plist`;
export const NIGHTSHIFT_WINDOWS_POLICY_SUBKEY = "SOFTWARE\\Policies\\Nightshift";

export const NIGHTSHIFT_UPDATES_DISABLED_REASON =
  "Nightshift is a local unofficial build and never updates from upstream.";
export const NIGHTSHIFT_SERVICE_UNSUPPORTED_REASON =
  "Nightshift does not support the background service: it would share the official T3 Code service name and runtime feed.";
export const NIGHTSHIFT_PATH_UNSUPPORTED_REASON =
  "Adding the t3 command to PATH is not supported in this build.";

// Windows and default macOS volumes ignore case, and Windows drops trailing dots and spaces from
// each name, so `.T3` or `.t3.` is still the official folder. Refusing those names on other
// systems costs nothing. Junctions, symlinks and 8.3 short names are not resolved.
const comparablePath = (value: string): string => {
  const segments: Array<string> = [];
  for (const segment of value.trim().split(/[\\/]+/u)) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment.replace(/[. ]+$/u, "").toLowerCase());
  }
  return segments.join("/");
};

/** Fails startup when `resolvedHome` is the official install's `<user home>/.t3` itself. */
export function assertNotOfficialHome(resolvedHome: string, userHomeDir: string): void {
  if (comparablePath(resolvedHome) === comparablePath(`${userHomeDir}/.t3`)) {
    throw new Error(
      `Nightshift refuses to use the T3 Code data directory (${resolvedHome}). Set NIGHTSHIFT_HOME to a different folder.`,
    );
  }
}
