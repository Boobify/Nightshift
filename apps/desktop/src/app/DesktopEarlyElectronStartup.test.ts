// oxlint-disable effecttsgo/node-builtin-import -- tests use POSIX path joining to match the Linux startup boundary.
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";

import {
  restoreEarlyLinuxDeviceScaleFactor,
  resolveEarlyLinuxPasswordStorePreference,
  resolveLinuxDisableFeaturesSwitch,
} from "./DesktopEarlyElectronStartup.ts";

describe("DesktopEarlyElectronStartup", () => {
  const paths = {
    isPackaged: true,
    joinPath: NodePath.posix.join,
    resolvePath: NodePath.posix.resolve,
  };

  it("reads the persisted linux password-store preference before Electron is ready", () => {
    const preference = resolveEarlyLinuxPasswordStorePreference({
      env: { NIGHTSHIFT_HOME: "/home/user/.t3-test", T3CODE_HOME: "/home/user/.t3" },
      homeDirectory: "/home/user",
      ...paths,
      readFileString: (path) => {
        assert.equal(path, "/home/user/.t3-test/userdata/desktop-settings.json");
        return JSON.stringify({ linuxPasswordStore: "kwallet6" });
      },
    });

    assert.equal(preference, "kwallet6");
  });

  it("reads the dev runner's T3CODE_HOME only in an unpackaged dev app", () => {
    const settingsPathFor = (isPackaged: boolean) => {
      let read = "";
      resolveEarlyLinuxPasswordStorePreference({
        env: {
          VITE_DEV_SERVER_URL: "http://127.0.0.1:6733",
          NIGHTSHIFT_HOME: "/home/user/ns",
          T3CODE_HOME: "/home/user/dev-runner",
        },
        homeDirectory: "/home/user",
        ...paths,
        isPackaged,
        readFileString: (path) => {
          read = path;
          return "{}";
        },
      });
      return read;
    };
    assert.equal(settingsPathFor(false), "/home/user/dev-runner/userdata/desktop-settings.json");
    assert.equal(settingsPathFor(true), "/home/user/ns/userdata/desktop-settings.json");
  });

  it.each(["/home/user/.t3", ".t3", "~/.t3", "/home/user/ns/../.t3/"])(
    "refuses the official home %s before reading any settings",
    (home) => {
      assert.throws(
        () =>
          resolveEarlyLinuxPasswordStorePreference({
            env: { NIGHTSHIFT_HOME: home },
            homeDirectory: "/home/user",
            ...paths,
            readFileString: () => assert.fail("must not read the official profile"),
          }),
        /refuses to use the T3 Code data directory/,
      );
    },
  );

  it("falls back to auto when the early settings document is missing or invalid", () => {
    const preference = resolveEarlyLinuxPasswordStorePreference({
      env: {},
      homeDirectory: "/home/user",
      ...paths,
      readFileString: () => {
        throw new Error("missing");
      },
    });

    assert.equal(preference, "auto");
  });

  describe("resolveLinuxDisableFeaturesSwitch", () => {
    const hyprland = { XDG_CURRENT_DESKTOP: "Hyprland", XDG_SESSION_TYPE: "wayland" };
    const releaseCommits: Record<string, string> = {
      "0.48.0": "5ee35f914f921e5696030698e74fb5566a804768",
      "0.48.1": "29e2e59fdbab8ed2cc23a20e3c6043d5decb5cdc",
      "0.50.1": "4e242d086e20b32951fdc0ebcbfb4d41b5be8dcc",
    };
    const hyprctlVersion =
      (version: string, overrides: Record<string, unknown> = {}) =>
      () =>
        JSON.stringify({
          commit: releaseCommits[version] ?? "0123456789abcdef0123456789abcdef01234567",
          version,
          dirty: false,
          tag: `v${version}`,
          flags: [],
          ...overrides,
        });
    const brokenHyprland = {
      env: hyprland,
      ozonePlatform: "wayland",
      enableFeatures: null,
      disableFeatures: null,
      readHyprctlVersionJson: hyprctlVersion("0.48.1"),
    };

    it.each(["0.48.0"])("disables the color manager on Hyprland %s", (version) => {
      assert.equal(
        resolveLinuxDisableFeaturesSwitch({
          ...brokenHyprland,
          readHyprctlVersionJson: hyprctlVersion(version),
        }),
        "FontDataServiceLinux,WaylandWpColorManagerV1",
      );
    });

    it("disables the font data service on every Linux session, keeping the user's list", () => {
      const session = { ...brokenHyprland, env: {}, ozonePlatform: "x11" };
      assert.equal(resolveLinuxDisableFeaturesSwitch(session), "FontDataServiceLinux");
      assert.equal(
        resolveLinuxDisableFeaturesSwitch({ ...session, disableFeatures: "Foo" }),
        "Foo,FontDataServiceLinux",
      );
      assert.equal(
        resolveLinuxDisableFeaturesSwitch({ ...session, enableFeatures: "FontDataServiceLinux" }),
        null,
      );
    });
  });
});

describe("Linux device scale persistence failures", () => {
  const input = {
    env: { NIGHTSHIFT_HOME: "/isolated" },
    homeDirectory: "/home/user",
    isPackaged: true,
    joinPath: NodePath.posix.join,
    resolvePath: NodePath.posix.resolve,
  };

  it("keeps startup available with default scaling when saved state cannot be read", () => {
    const applied: Array<[string, string]> = [];
    restoreEarlyLinuxDeviceScaleFactor({
      ...input,
      commandLine: {
        hasSwitch: () => false,
        getSwitchValue: () => "",
        appendSwitch: (name, value) => applied.push([name, value]),
      },
      readFileString: () => {
        throw new Error("ENOENT");
      },
      writeFileString: () => {},
    });
    assert.deepEqual(applied, []);
  });
});
