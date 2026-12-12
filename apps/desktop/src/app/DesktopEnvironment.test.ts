import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopConfig from "./DesktopConfig.ts";

const defaultInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/Users/alice",
  platform: "darwin",
  processArch: "arm64",
  appVersion: "0.0.22",
  appPath: "/Applications/T3 Code.app/Contents/Resources/app.asar",
  isPackaged: false,
  resourcesPath: "/Applications/T3 Code.app/Contents/Resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

const layerEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) =>
  DesktopEnvironment.layer({
    ...defaultInput,
    ...overrides,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, NodePath.layerPosix, DesktopConfig.layerTest(env)),
    ),
  );

const makeEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) => DesktopEnvironment.DesktopEnvironment.pipe(Effect.provide(layerEnvironment(overrides, env)));

describe("DesktopEnvironment", () => {
  it.effect("uses the packaged Windows server sidecar as the backend root", () =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment({
        platform: "win32",
        isPackaged: true,
        appPath: "/install/resources/app.asar",
        resourcesPath: "/install/resources",
      });

      assert.equal(environment.appRoot, "/install/resources/app.asar");
      assert.equal(environment.serverRoot, "/install/resources/server.asar");
      assert.equal(
        environment.backendEntryPath,
        "/install/resources/server.asar/apps/server/dist/bin.mjs",
      );
      assert.equal(
        environment.clientAssetsDir,
        "/install/resources/server.asar/apps/server/dist/client",
      );
    }),
  );

  it.effect("keeps implicit development state separate from production state", () =>
    Effect.gen(function* () {
      const development = yield* makeEnvironment(
        {},
        { VITE_DEV_SERVER_URL: "http://localhost:5173" },
      );
      const production = yield* makeEnvironment();

      assert.equal(development.stateDir, "/Users/alice/.nightshift/dev");
      assert.equal(production.stateDir, "/Users/alice/.nightshift/userdata");
    }),
  );

  it.effect.each(["/Users/alice/.t3", ".t3", "~/.t3", "/Users/alice/work/../.t3/"])(
    "refuses to start in the official T3 Code home given as %s",
    (home) =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          makeEnvironment({ isPackaged: true }, { NIGHTSHIFT_HOME: home }),
        );
        assert.isTrue(Exit.hasDies(exit));
      }),
  );

  it.effect("resolves a relative NIGHTSHIFT_HOME against the user home", () =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment({ isPackaged: true }, { NIGHTSHIFT_HOME: "ns" });
      assert.equal(environment.baseDir, "/Users/alice/ns");
    }),
  );

  it.effect("reads the dev runner's T3CODE_HOME and T3CODE_PORT only when unpackaged", () =>
    Effect.gen(function* () {
      const env = {
        VITE_DEV_SERVER_URL: "http://127.0.0.1:6733",
        NIGHTSHIFT_HOME: "/Users/alice/ns",
        NIGHTSHIFT_PORT: "4800",
        T3CODE_HOME: "/Users/alice/dev-runner",
        T3CODE_PORT: "14773",
      };
      const dev = yield* makeEnvironment({ isPackaged: false }, env);
      const packaged = yield* makeEnvironment({ isPackaged: true }, env);
      assert.equal(dev.baseDir, "/Users/alice/dev-runner");
      assert.deepEqual(dev.configuredBackendPort, Option.some(14773));
      assert.equal(packaged.baseDir, "/Users/alice/ns");
      assert.deepEqual(packaged.configuredBackendPort, Option.some(4800));
    }),
  );
});
