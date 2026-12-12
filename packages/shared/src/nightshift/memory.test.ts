import type { NightshiftMemoryEntry } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { latestMemory, memoryExcerpt, searchMemory, sensitiveReason } from "./memory.ts";

const entry = (
  id: string,
  kind: NightshiftMemoryEntry["kind"],
  text: string,
  updatedAt: string,
  status: NightshiftMemoryEntry["status"] = "active",
): NightshiftMemoryEntry => ({
  id,
  kind,
  text,
  provenance: { by: "user", evidence: [], createdAt: updatedAt, updatedAt },
  status,
});

describe("sensitiveReason", () => {
  it.each([
    ["an OpenAI-style key", "the key is sk-proj4fJ9xQ2mZ7vL1nB8kR3t"],
    ["a GitHub token", "push with ghp_0123456789abcdefABCDEF0123456789abcd"],
    ["a Slack token", "xoxb-1234567890-abcdefghij"],
    ["an AWS key", "AKIAIOSFODNN7EXAMPLE in the env"],
    ["a Google key", "AIzaSyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY"],
    ["a bearer token", "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload"],
    ["a PEM block", "-----BEGIN RSA PRIVATE KEY-----\nMIIB"],
    ["a long hex secret", "token 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"],
    ["a long base64 secret", "secret c2VjcmV0LXZhbHVlLTEyMzQ1Njc4OTAtYWJjZGVmZ2hpams="],
    ["an email address", "ask jane.doe@example.com about it"],
    ["a Roblox user id", "the player with UserId = 123456789 got stuck"],
    ["a Roblox user id", "userId: 42 was banned"],
    ["a Roblox cookie", "paste the .ROBLOSECURITY cookie here"],
    ["a hex secret after an underscore", "key_9f86d081884c7d659a2feaa0c55ad015a3bf4f1b"],
    ["a hex secret after 0x", "0x9f86d081884c7d659a2feaa0c55ad015a3bf4f1b"],
    ["a token after an underscore", "token_ghp_0123456789abcdefABCDEF0123456789abcd"],
    ["a quoted JSON user id", '{ "userId": 123456 }'],
    ["a compared user id", "if player.UserId == 123456 then"],
    ["a live secret key", "sk_live_51Habc123DEF456ghi"],
    ["a test secret key", "sk_test_4eC39HqLyjWDarjtT1zdp7dc"],
    ["a live publishable key", "pk_live_51Habc123DEF456ghi"],
    ["a live restricted key", "rk_live_51Habc123DEF456ghi"],
  ])("refuses %s", (_reason, text) => {
    expect(sensitiveReason(text)).not.toBeNull();
  });

  it("allows an exactly 40-hex git SHA only where a last good build names its commit", () => {
    const sha = "Build from 3f786850e387550fdab836ed7e6dc881de23001b played clean";
    expect(sensitiveReason(sha, { allowGitSha: true })).toBeNull();
    expect(sensitiveReason(sha)).toBe("a long hex secret");
    expect(sensitiveReason(`sha256 ${"ab".repeat(32)}`, { allowGitSha: true })).toBe(
      "a long hex secret",
    );
  });

  it.each([
    "Paint the vault door #1a2b3c and the vent grille #fff.",
    "Move the east jewel to (210, 160) studs; the van sits at (-200, -20).",
    "Measured at scene revision ece7a3190642ba8f, still failing 12.4 s against 25 s.",
    "Workspace.Zoo.EastWing.Vault.JewelCase is the instance path.",
    "media-4f1c2a9e-0b7d-4e1a-9c3f-2b6d8e0a1f47 shows the grille slam.",
    "first-session-milestone-immediate-play-with-intro needs a recording",
    "We decided the guard spawns at the lobby: the risk-free route stays open.",
    "Design ref design:0123456789ab#four-places-worth-remembering",
  ])("allows ordinary design text: %s", (text) => {
    expect(sensitiveReason(text)).toBeNull();
  });
});

describe("memoryExcerpt", () => {
  const entries = [
    entry("d1", "decision", "Old decision", "2026-12-01T00:00:00Z"),
    entry("q1", "open-question", "Does the vent need a grille?", "2026-12-02T00:00:00Z"),
    entry("n-old", "next-action", "Superseded action", "2026-12-03T00:00:00Z"),
    entry("n1", "next-action", "Record the east pickup", "2026-12-04T00:00:00Z"),
    entry("b1", "last-good-build", "Build 41 played clean", "2026-12-05T00:00:00Z"),
    entry("d2", "decision", "New decision", "2026-12-06T00:00:00Z"),
    entry("f1", "fact", "Speed is 16 studs/s", "2026-12-07T00:00:00Z"),
    entry("p1", "next-action", "Proposed by an agent", "2026-12-08T00:00:00Z", "proposed"),
    entry("x1", "decision", "", "2026-12-09T00:00:00Z", "forgotten"),
  ];

  it("orders next action, last good build, open questions, then newest decisions", () => {
    expect(memoryExcerpt(entries).entries.map((e) => e.id)).toEqual(["n1", "b1", "q1", "d2", "d1"]);
  });

  it("stays under the character budget and says how many were left out", () => {
    const many = Array.from({ length: 40 }, (_, i) =>
      entry(
        `d${i}`,
        "decision",
        "x".repeat(300),
        `2026-12-01T00:00:${String(i).padStart(2, "0")}Z`,
      ),
    );
    const excerpt = memoryExcerpt(many, 1500);
    expect(JSON.stringify(excerpt.entries).length).toBeLessThanOrEqual(1500);
    expect(excerpt.entries[0]?.id).toBe("d39");
    expect(excerpt.entries.length + excerpt.omitted).toBe(40);
  });
});

describe("searchMemory and latestMemory", () => {
  const entries = [
    entry("a", "decision", "Guard spawns in the lobby", "2026-12-01T00:00:00Z"),
    entry("b", "test-recipe", "Crawl the vent both ways", "2026-12-02T00:00:00Z"),
    entry("c", "last-good-build", "Build 40", "2026-12-03T00:00:00Z"),
    entry("d", "last-good-build", "Build 41", "2026-12-04T00:00:00Z", "proposed"),
  ];

  it("matches text and kind, case-insensitively, within a kind filter", () => {
    expect(searchMemory(entries, "VENT", null).map((e) => e.id)).toEqual(["b"]);
    expect(searchMemory(entries, "recipe", null).map((e) => e.id)).toEqual(["b"]);
    expect(searchMemory(entries, "", "decision").map((e) => e.id)).toEqual(["a"]);
  });

  it("takes the newest accepted entry of a kind", () => {
    expect(latestMemory(entries, "last-good-build")?.id).toBe("c");
    expect(latestMemory(entries, "next-action")).toBeUndefined();
  });
});
