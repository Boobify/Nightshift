import {
  NIGHTSHIFT_HOME_DIR_NAME,
  assertNotOfficialHome,
} from "@t3tools/shared/nightshift/identity";
import * as Option from "effect/Option";

export type JoinPath = (first: string, ...segments: string[]) => string;

function normalizeConfiguredBaseDir(t3Home: Option.Option<string>): Option.Option<string> {
  if (Option.isNone(t3Home)) {
    return Option.none();
  }
  const trimmed = t3Home.value.trim();
  return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
}

/** Resolves `~` and relative homes against the user's home, then refuses the official `~/.t3`. */
export function resolveDesktopBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly resolvePath: JoinPath;
  readonly t3Home: Option.Option<string>;
}): string {
  const baseDir = Option.match(normalizeConfiguredBaseDir(input.t3Home), {
    onNone: () => input.joinPath(input.homeDirectory, NIGHTSHIFT_HOME_DIR_NAME),
    onSome: (configured) =>
      input.resolvePath(
        input.homeDirectory,
        configured === "~" || configured.startsWith("~/") || configured.startsWith("~\\")
          ? input.joinPath(input.homeDirectory, configured.slice(1))
          : configured,
      ),
  });
  assertNotOfficialHome(baseDir, input.homeDirectory);
  return baseDir;
}

export function resolveDesktopStateDir(input: {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly t3Home: Option.Option<string>;
}): string {
  const useDevSubdir =
    input.isDevelopment && Option.isNone(normalizeConfiguredBaseDir(input.t3Home));
  return input.joinPath(input.baseDir, useDevSubdir ? "dev" : "userdata");
}
