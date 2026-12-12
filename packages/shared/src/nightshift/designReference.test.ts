import { describe, expect, it } from "vite-plus/test";

import { designRef, designSections, designSha256, resolveDesignRef } from "./designReference.ts";

describe("designSections", () => {
  it("reads headings with slugged, de-duplicated anchors and ignores fenced code", () => {
    const markdown = [
      "# AFTER HOURS — rebuild the whole game",
      "## Make “one more round” obvious",
      "```",
      "# not a heading",
      "```",
      "## Notes",
      "### Notes ###",
    ].join("\n");
    expect(designSections(markdown)).toEqual([
      {
        anchor: "after-hours--rebuild-the-whole-game",
        title: "AFTER HOURS — rebuild the whole game",
        level: 1,
        line: 1,
      },
      {
        anchor: "make-one-more-round-obvious",
        title: "Make “one more round” obvious",
        level: 2,
        line: 2,
      },
      { anchor: "notes", title: "Notes", level: 2, line: 6 },
      { anchor: "notes-1", title: "Notes", level: 3, line: 7 },
    ]);
  });

  it("hashes with sha256", () => {
    expect(designSha256("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("resolves a reference and says when a newer version exists", () => {
    const section = { anchor: "goals", title: "Goals", level: 2, line: 3 };
    const old = {
      id: "aaaaaaaaaaaa",
      name: "brief.md",
      sha256: "a".repeat(64),
      importedAt: "2026-12-12T00:00:00Z",
      sections: [section],
    };
    const newer = {
      ...old,
      id: "bbbbbbbbbbbb",
      sha256: "b".repeat(64),
      importedAt: "2026-12-12T01:00:00Z",
    };
    expect(resolveDesignRef(designRef(old.id, "goals"), [old, newer])).toEqual({
      missing: false,
      reference: old,
      section,
      isNewest: false,
    });
    expect(resolveDesignRef(designRef(newer.id, "goals"), [old, newer])).toMatchObject({
      isNewest: true,
    });
    expect(resolveDesignRef("design:cccccccccccc#goals", [old])).toMatchObject({ missing: true });
    expect(resolveDesignRef("not a ref", [old])).toBeNull();
  });
});
