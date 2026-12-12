import { assert, describe, it } from "vite-plus/test";

import { buildReason } from "./nightshift-launch.ts";

const HEAD = "a".repeat(40);
const current = { rebuild: false, missing: [], builtCommit: HEAD, head: HEAD };

describe("nightshift-launch buildReason", () => {
  it("starts the existing build when it was made from HEAD", () => {
    assert.strictEqual(buildReason(current), null);
  });

  it("builds when asked, when an output is missing, or when the build is from another commit", () => {
    assert.strictEqual(buildReason({ ...current, rebuild: true }), "--rebuild was passed");
    assert.strictEqual(
      buildReason({ ...current, missing: ["apps/web/dist/index.html"] }),
      "apps/web/dist/index.html is missing",
    );
    assert.strictEqual(
      buildReason({ ...current, builtCommit: "b".repeat(40) }),
      "the build is from bbbbbbbb, HEAD is aaaaaaaa",
    );
    assert.strictEqual(
      buildReason({ ...current, builtCommit: null }),
      "the build has no commit stamp",
    );
  });

  it("starts an existing build when git cannot name HEAD", () => {
    assert.strictEqual(buildReason({ ...current, builtCommit: null, head: null }), null);
  });
});
