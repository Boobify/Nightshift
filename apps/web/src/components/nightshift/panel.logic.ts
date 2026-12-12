import type { NightshiftSubscribeInput, ProjectId } from "@t3tools/contracts";

/** The live subscription runs only for a project, and only while the panel is shown. */
export function subscriptionInput(
  visible: boolean,
  projectId: ProjectId | null,
): NightshiftSubscribeInput | null {
  return visible && projectId !== null ? { projectId } : null;
}

/** Sets `key` as the most recently updated entry, dropping the oldest beyond `limit`. */
export function setBounded<T>(
  record: Record<string, T>,
  key: string,
  value: T,
  limit: number,
): Record<string, T> {
  const { [key]: _previous, ...rest } = record;
  const entries = Object.entries(rest);
  return Object.fromEntries([
    ...entries.slice(Math.max(0, entries.length - limit + 1)),
    [key, value],
  ]);
}

/** The newest `limit` entries, in their stored order; older entries come first. */
export const keepNewest = <T>(entries: ReadonlyArray<T>, limit: number) =>
  entries.slice(Math.max(0, entries.length - limit));

/** The draft with
 `text` after it, a blank line apart; what the user typed stays as it was. */
export function appendDraftText(existing: string, text: string) {
  return existing.trim().length === 0 ? text : `${existing.trimEnd()}\n\n${text}`;
}
