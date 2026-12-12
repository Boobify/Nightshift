import * as Context from "effect/Context";

/**
 * Nightshift never updates itself or looks up upstream releases. Nothing in a running app can
 * clear this; only tests of the upstream update flow provide `false`.
 */
export const NightshiftUpdatesLocked = Context.Reference<boolean>("nightshift/UpdatesLocked", {
  defaultValue: () => true,
});
