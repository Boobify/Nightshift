// oxlint-disable effecttsgo/node-builtin-import -- reads the committed icon files and a temp copy.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, describe, it } from "vite-plus/test";

import { encodeIco, ICO_SIZES, staleOutputs } from "./nightshift-export-icons.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "..");

describe("nightshift-export-icons", () => {
  it("writes one ICO directory entry per PNG, pointing at its bytes", () => {
    const pngs = ICO_SIZES.map((size) => ({ size, png: Buffer.alloc(size, size % 251) }));
    const ico = encodeIco(pngs);

    assert.deepStrictEqual([ico.readUInt16LE(0), ico.readUInt16LE(2)], [0, 1]);
    assert.strictEqual(ico.readUInt16LE(4), ICO_SIZES.length);
    for (const [index, { size, png }] of pngs.entries()) {
      const entry = 6 + index * 16;
      assert.strictEqual(ico.readUInt8(entry), size === 256 ? 0 : size);
      assert.strictEqual(ico.readUInt16LE(entry + 6), 32);
      const length = ico.readUInt32LE(entry + 8);
      const offset = ico.readUInt32LE(entry + 12);
      assert.isTrue(ico.subarray(offset, offset + length).equals(png));
    }
  });

  it("--check passes on the committed outputs", async () => {
    assert.deepStrictEqual(await staleOutputs(repoRoot), []);
  });

  it("--check names every output a checkout is missing or has changed", async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "nightshift-icons-"));
    try {
      NodeFS.mkdirSync(NodePath.join(root, "assets/nightshift"), { recursive: true });
      NodeFS.copyFileSync(
        NodePath.join(repoRoot, "assets/nightshift/icon.svg"),
        NodePath.join(root, "assets/nightshift/icon.svg"),
      );
      NodeFS.writeFileSync(NodePath.join(root, "assets/nightshift/icon.ico"), "stale");

      const stale = await staleOutputs(root);
      assert.include(stale, "assets/nightshift/icon.ico");
      assert.include(stale, "assets/nightshift/icon-16.png");
      assert.include(stale, "apps/web/public/favicon.ico");
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });
});
