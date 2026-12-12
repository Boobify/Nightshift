import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

import { NightshiftHomeEnv, NightshiftPortEnv } from "./homeEnv.ts";

const withEnv =
  (env: Record<string, string>) =>
  <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))));

it.effect("prefers NIGHTSHIFT_* and falls back to the parent-set upstream names", () =>
  Effect.gen(function* () {
    const both = withEnv({
      NIGHTSHIFT_HOME: "/ns",
      T3CODE_HOME: "/official",
      NIGHTSHIFT_PORT: "4800",
      T3CODE_PORT: "3773",
    });
    assert.deepEqual(yield* both(NightshiftHomeEnv), Option.some("/ns"));
    assert.deepEqual(yield* both(NightshiftPortEnv), Option.some(4800));

    const parent = withEnv({ T3CODE_HOME: "/child", T3CODE_PORT: "14773" });
    assert.deepEqual(yield* parent(NightshiftHomeEnv), Option.some("/child"));
    assert.deepEqual(yield* parent(NightshiftPortEnv), Option.some(14773));

    assert.deepEqual(yield* withEnv({})(NightshiftHomeEnv), Option.none());
  }),
);

it.effect("fails on an invalid NIGHTSHIFT_PORT instead of using T3CODE_PORT", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(
      withEnv({ NIGHTSHIFT_PORT: "not-a-port", T3CODE_PORT: "3773" })(NightshiftPortEnv),
    );
    assert.isTrue(Exit.isFailure(exit));
  }),
);
