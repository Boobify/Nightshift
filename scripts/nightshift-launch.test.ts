import { assert, describe, it } from "vite-plus/test";

import { buildReason } from "./nightshift-launch.ts";

const TREE = `${"a".repeat(40)} 0123456789abcdef`;
const current = { rebuild: false, missing: [], builtTree: TREE, currentTree: TREE };

describe("nightshift-launch buildReason", () => {
  it("starts the existing build when it was made from the current tree", () => {
    assert.strictEqual(buildReason(current), null);
  });

  it("builds when asked, when an output is missing, or when the tree changed", () => {
    assert.strictEqual(buildReason({ ...current, rebuild: true }), "--rebuild was passed");
    assert.strictEqual(
      buildReason({ ...current, missing: ["apps/web/dist/index.html"] }),
      "apps/web/dist/index.html is missing",
    );
    assert.strictEqual(
      buildReason({ ...current, builtTree: `${"b".repeat(40)} 0123456789abcdef` }),
      "the build is from bbbbbbbb, HEAD is aaaaaaaa",
    );
    assert.strictEqual(
      buildReason({ ...current, builtTree: `${"a".repeat(40)} fedcba9876543210` }),
      "uncommitted changes since the build",
    );
    assert.strictEqual(buildReason({ ...current, builtTree: null }), "the build has no stamp");
  });

  it("starts an existing build when git cannot describe the tree", () => {
    assert.strictEqual(buildReason({ ...current, builtTree: null, currentTree: null }), null);
  });
});
