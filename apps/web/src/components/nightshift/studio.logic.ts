import type { NightshiftStudioSession, NightshiftStudioState } from "@t3tools/contracts";

/** Splits a typed command line into a program and its arguments; double quotes group words. */
export function parseCommandLine(line: string): { command: string; args: string[] } | null {
  const words = [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((match) => match[1] ?? match[2] ?? "");
  const [command, ...args] = words;
  return command ? { command, args } : null;
}

export type StudioIdentity =
  | { readonly kind: "file"; readonly file: string; readonly placeId?: string }
  | { readonly kind: "place"; readonly placeId: string }
  | { readonly kind: "unsaved" };

export function studioIdentity(
  session: Pick<NightshiftStudioSession, "file" | "placeId">,
): StudioIdentity {
  if (session.file !== undefined) {
    return session.placeId === undefined
      ? { kind: "file", file: session.file }
      : { kind: "file", file: session.file, placeId: session.placeId };
  }
  return session.placeId !== undefined
    ? { kind: "place", placeId: session.placeId }
    : { kind: "unsaved" };
}

/** The data model a capture of the bound session reads: a playing place is read on the server. */
export function captureView(state: NightshiftStudioState): "Edit" | "Server" | null {
  // A stale or changed binding cannot be read at all.
  if (state.bindingStatus !== "ok") return null;
  const bound = state.binding
    ? state.studios.find((studio) => studio.id === state.binding?.studioId)
    : undefined;
  if (!bound) return null;
  return bound.mode === "Edit" ? "Edit" : "Server";
}
