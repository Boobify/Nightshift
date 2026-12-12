import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { NightshiftPlaytestEvent, ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";

import { setBounded } from "./panel.logic";

/** The one thing the inspector is asked about, per thread. Its reference is what gets quoted. */
export interface NightshiftSelection {
  /** `ns:<kind>/<id>@<scene revision or timestamp>`. */
  readonly reference: string;
  /** A log line's own text and timing, which the snapshot does not carry. */
  readonly event?: NightshiftPlaytestEvent;
  /** A region's crop, attached to the composer as an image along with the question. */
  readonly crop?: File;
}

interface SelectionState {
  readonly byThreadKey: Record<string, NightshiftSelection | null>;
  readonly select: (ref: ScopedThreadRef, selection: NightshiftSelection | null) => void;
}

// Not persisted: a crop is a File, and the reference itself is kept in the recent-context log.
export const useNightshiftSelectionStore = create<SelectionState>()((set) => ({
  byThreadKey: {},
  select: (ref, selection) =>
    set((state) => ({
      byThreadKey: setBounded(state.byThreadKey, scopedThreadKey(ref), selection, 50),
    })),
}));

export function useNightshiftSelection(ref: ScopedThreadRef) {
  return useNightshiftSelectionStore((state) => state.byThreadKey[scopedThreadKey(ref)] ?? null);
}
