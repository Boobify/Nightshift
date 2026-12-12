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

/** The draft with `text` after it, a blank line apart; what the user typed stays as it was. */
export function appendDraftText(existing: string, text: string) {
  return existing.trim().length === 0 ? text : `${existing.trimEnd()}\n\n${text}`;
}

/**
 * The rectangle dragged from `a` to `b` inside a `width` x `height` box, as fractions of the box
 * (x, y, width, height), clamped to it; null when it is too small to mean anything.
 */
export function regionRect(
  a: { readonly x: number; readonly y: number },
  b: { readonly x: number; readonly y: number },
  width: number,
  height: number,
): readonly [number, number, number, number] | null {
  if (width <= 0 || height <= 0) return null;
  const clamp = (value: number, size: number) => Math.min(1, Math.max(0, value / size));
  const [x0, x1] = [clamp(a.x, width), clamp(b.x, width)].toSorted((p, q) => p - q);
  const [y0, y1] = [clamp(a.y, height), clamp(b.y, height)].toSorted((p, q) => p - q);
  // Three decimals: the reference quotes it, and float noise would make two drags differ.
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const rect = [round(x0!), round(y0!), round(x1! - x0!), round(y1! - y0!)] as const;
  return rect[2] < 0.02 || rect[3] < 0.02 ? null : rect;
}

const REGION_STEP = 0.05;
/** Where the keyboard starts a region: the middle half of the image. */
export const CENTRED_REGION = [0.25, 0.25, 0.5, 0.5] as const;

/**
 * The region after an arrow key: it moves the rectangle, or with `resize` grows and shrinks it
 * from its far edges, by 5 % of the image, kept inside the image and at least 5 % across.
 */
export function nudgeRegion(
  rect: readonly [number, number, number, number],
  key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown",
  resize: boolean,
): readonly [number, number, number, number] {
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
  const [x, y, w, h] = rect;
  const dx = key === "ArrowLeft" ? -REGION_STEP : key === "ArrowRight" ? REGION_STEP : 0;
  const dy = key === "ArrowUp" ? -REGION_STEP : key === "ArrowDown" ? REGION_STEP : 0;
  const next = resize
    ? [x, y, clamp(w + dx, REGION_STEP, 1 - x), clamp(h + dy, REGION_STEP, 1 - y)]
    : [clamp(x + dx, 0, 1 - w), clamp(y + dy, 0, 1 - h), w, h];
  return next.map(round) as unknown as readonly [number, number, number, number];
}
