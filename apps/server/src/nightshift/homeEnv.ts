import * as Config from "effect/Config";
import * as Option from "effect/Option";

// The upstream name is only a fallback: the desktop and the dev runner set it for the server
// they spawn. A set but invalid Nightshift value fails instead of falling back.
const nightshiftOrParent = <A>(nightshift: Config.Config<A>, parent: Config.Config<A>) =>
  Config.all([nightshift.pipe(Config.option), parent.pipe(Config.option)]).pipe(
    Config.map(([own, fromParent]) => Option.orElse(own, () => fromParent)),
  );

/** Every CLI entry point resolves an unflagged home through this. */
export const NightshiftHomeEnv = nightshiftOrParent(
  Config.String("NIGHTSHIFT_HOME"),
  Config.String("T3CODE_HOME"),
);

export const NightshiftPortEnv = nightshiftOrParent(
  Config.Port("NIGHTSHIFT_PORT"),
  Config.Port("T3CODE_PORT"),
);
