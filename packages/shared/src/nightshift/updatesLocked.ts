import * as Context from "effect/Context";

/**
 * Locks off everything that would reach or share the official T3 Code: upstream updates and
 * release lookups, the background service, PATH changes and T3 telemetry. Nothing in a running
 * app can clear it; only tests of the upstream code provide `false`.
 */
export const NightshiftUpdatesLocked = Context.Reference<boolean>("nightshift/UpdatesLocked", {
  defaultValue: () => true,
});
