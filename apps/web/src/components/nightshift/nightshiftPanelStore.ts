import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../../lib/storage";
import { keepNewest, setBounded } from "./panel.logic";

import type { NightshiftSeenMarker } from "./today.logic";

const MAX_ENTRIES = 200;
const NIGHTSHIFT_TABS = [
  "today",
  "checks",
  "map",
  "changes",
  "studio",
  "playtest",
  "demo",
  "memory",
  "models",
] as const;
export type NightshiftTab = (typeof NIGHTSHIFT_TABS)[number];

export interface NightshiftThreadView {
  readonly tab: NightshiftTab;
  readonly selectedObjectId: string | null;
  readonly selectedRunId: string | null;
  /** The rule the Checks tab opens at, such as one that needs a target. */
  readonly selectedRuleId: string | null;
  /** The playtest session the Playtest tab shows. */
  readonly selectedPlaytestId: string | null;
}

const DEFAULT_VIEW: NightshiftThreadView = {
  tab: "today",
  selectedObjectId: null,
  selectedRunId: null,
  selectedRuleId: null,
  selectedPlaytestId: null,
};

interface NightshiftPanelState {
  readonly byThreadKey: Record<string, NightshiftThreadView>;
  /** Keyed by `nightshiftProjectKey`; what "Since you last worked" compares against. */
  readonly lastSeenByProjectKey: Record<string, NightshiftSeenMarker>;
  readonly setView: (ref: ScopedThreadRef, patch: Partial<NightshiftThreadView>) => void;
  readonly markSeen: (projectKey: string, marker: NightshiftSeenMarker) => void;
}

const isString = (value: unknown): value is string => typeof value === "string";

// Stored state comes back from the browser untouched, so each field is checked before use.
function readView(value: unknown): NightshiftThreadView {
  if (!value || typeof value !== "object") return DEFAULT_VIEW;
  const view = value as Record<string, unknown>;
  return {
    tab: NIGHTSHIFT_TABS.find((tab) => tab === view.tab) ?? "today",
    selectedObjectId: isString(view.selectedObjectId) ? view.selectedObjectId : null,
    selectedRunId: isString(view.selectedRunId) ? view.selectedRunId : null,
    selectedRuleId: isString(view.selectedRuleId) ? view.selectedRuleId : null,
    selectedPlaytestId: isString(view.selectedPlaytestId) ? view.selectedPlaytestId : null,
  };
}

function readMarker(value: unknown): NightshiftSeenMarker | null {
  if (!value || typeof value !== "object") return null;
  const marker = value as Record<string, unknown>;
  if (!isString(marker.at) || (marker.runId !== null && !isString(marker.runId))) return null;
  return { at: marker.at, runId: isString(marker.runId) ? marker.runId : null };
}

// A store written by an older or edited build can hold more than the cap; keep only the newest.
const entriesOf = <T>(value: unknown, read: (entry: unknown) => T | null) =>
  Object.fromEntries(
    keepNewest(
      Object.entries(value && typeof value === "object" ? value : {}).flatMap(([key, entry]) => {
        const decoded = read(entry);
        return decoded === null ? [] : [[key, decoded] as const];
      }),
      MAX_ENTRIES,
    ),
  ) as Record<string, T>;

export const useNightshiftPanelStore = create<NightshiftPanelState>()(
  persist(
    (set) => ({
      byThreadKey: {},
      lastSeenByProjectKey: {},
      setView: (ref, patch) =>
        set((state) => {
          const key = scopedThreadKey(ref);
          const view = { ...(state.byThreadKey[key] ?? DEFAULT_VIEW), ...patch };
          return { byThreadKey: setBounded(state.byThreadKey, key, view, MAX_ENTRIES) };
        }),
      markSeen: (projectKey, marker) =>
        set((state) => ({
          lastSeenByProjectKey: setBounded(
            state.lastSeenByProjectKey,
            projectKey,
            marker,
            MAX_ENTRIES,
          ),
        })),
    }),
    {
      name: "t3code:nightshift-panel-state:v1",
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({
        byThreadKey: state.byThreadKey,
        lastSeenByProjectKey: state.lastSeenByProjectKey,
      }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Record<string, unknown>;
        return {
          ...current,
          byThreadKey: entriesOf(saved.byThreadKey, readView),
          lastSeenByProjectKey: entriesOf(saved.lastSeenByProjectKey, readMarker),
        };
      },
    },
  ),
);

export const nightshiftProjectKey = (environmentId: string, projectId: string) =>
  `${environmentId}:${projectId}`;

export function useNightshiftView(ref: ScopedThreadRef): NightshiftThreadView {
  return useNightshiftPanelStore(
    (state) => state.byThreadKey[scopedThreadKey(ref)] ?? DEFAULT_VIEW,
  );
}
