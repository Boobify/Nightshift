import { assert, describe, it } from "vite-plus/test";

import { nightshiftBrandTransform, rewriteProductName } from "./nightshift-brand-transform.ts";

const WEB_FILE = "/repo/apps/web/src/components/Example.tsx";

const transform = (code: string, id = WEB_FILE) => {
  const plugin = nightshiftBrandTransform();
  const result = plugin.transform(code, id);
  return result === null ? code : result.code;
};

describe("rewriteProductName", () => {
  it("renames the product in JSX text", () => {
    assert.strictEqual(
      rewriteProductName("<p>\n  T3 Code collects usage data.\n</p>"),
      "<p>\n  Nightshift collects usage data.\n</p>",
    );
  });

  it("renames the product inside a gt template and a msg() call", () => {
    assert.strictEqual(
      rewriteProductName("const label = gt`Restart T3 Code on ${{ name }}`;"),
      "const label = gt`Restart Nightshift on ${{ name }}`;",
    );
    assert.strictEqual(
      rewriteProductName('m(msg("A new version of T3 Code is available."))'),
      'm(msg("A new version of Nightshift is available."))',
    );
  });

  it("keeps T3 Connect, t3.codes URLs, identifiers and import paths", () => {
    const code = [
      'import { T3Wordmark } from "../T3Wordmark";',
      'const url = "https://t3.codes/download";',
      'const docs = "https://example.com/T3%20Code";',
      "const T3CodeDesktop = gt`Sign in to T3 Connect`;",
      'const os = "T3 Codes";',
    ].join("\n");
    assert.strictEqual(rewriteProductName(code), code);
  });

  it("renames ordinary copy that mentions a license or a fork", () => {
    assert.strictEqual(
      rewriteProductName("gt`Fork this thread in T3 Code. View licenses.`"),
      "gt`Fork this thread in Nightshift. View licenses.`",
    );
  });

  it("keeps only lines marked to keep", () => {
    const code = [
      'const about = "An unofficial fork based on the T3 Code source code."; // nightshift-brand-keep',
      'const upstream = "T3 Code (MIT) at commit 50631219"; // nightshift-brand-keep',
      "// nightshift-brand-keep",
      "<p>Upstream: T3 Code</p>",
    ].join("\n");
    assert.strictEqual(rewriteProductName(code), code);
  });
});

describe("nightshiftBrandTransform", () => {
  it("rewrites web, desktop, client-runtime and shared sources", () => {
    for (const id of [
      WEB_FILE,
      "C:\\repo\\apps\\desktop\\src\\window\\Menu.ts",
      "/repo/packages/client-runtime/src/state/vcs.ts?v=123",
      "/repo/packages/shared/src/promptLinks.ts",
    ]) {
      assert.strictEqual(transform('"T3 Code"', id), '"Nightshift"');
    }
  });

  it("leaves other packages, tests and Nightshift's own modules alone", () => {
    for (const id of [
      "/repo/apps/server/src/cli/app.ts",
      "/repo/apps/web/src/components/Example.test.tsx",
      "/repo/packages/shared/src/nightshift/identity.ts",
      "/repo/node_modules/some-lib/index.js",
    ]) {
      assert.strictEqual(transform('"T3 Code"', id), '"T3 Code"');
    }
  });
});
