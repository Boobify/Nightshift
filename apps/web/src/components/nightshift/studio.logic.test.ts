import { describe, expect, it } from "vite-plus/test";

import { captureView, parseCommandLine, studioIdentity, wallsConfirmedAt } from "./studio.logic";

const base = {
  status: "connected" as const,
  studios: [
    { id: "s-1", name: "Heist", mode: "Edit" },
    { id: "s-2", name: "Heist", mode: "Play" },
  ],
  bindingStatus: "ok" as const,
  capabilities: [],
  liveVerified: true,
};
const binding = (studioId: string) => ({
  studioId,
  name: "Heist",
  boundAt: "2026-12-12T00:00:00Z",
});

describe("studio logic", () => {
  it("parses a command line with quoted words", () => {
    expect(parseCommandLine('cmd.exe /c "C:\\Program Files\\mcp.bat"')).toEqual({
      command: "cmd.exe",
      args: ["/c", "C:\\Program Files\\mcp.bat"],
    });
    expect(parseCommandLine("   ")).toBeNull();
  });

  it("tells sessions apart by file, place id or as unsaved", () => {
    expect(studioIdentity({ file: "a.rbxl" })).toEqual({ kind: "file", file: "a.rbxl" });
    expect(studioIdentity({ placeId: "1" })).toEqual({ kind: "place", placeId: "1" });
    expect(studioIdentity({})).toEqual({ kind: "unsaved" });
  });

  it("reads the server data model when the bound place is playing", () => {
    expect(captureView({ ...base, binding: binding("s-1") })).toBe("Edit");
    expect(captureView({ ...base, binding: binding("s-2") })).toBe("Server");
    expect(captureView({ ...base, binding: binding("gone") })).toBeNull();
    expect(captureView(base)).toBeNull();
    for (const bindingStatus of ["stale", "mismatch", "unknown"] as const) {
      expect(captureView({ ...base, bindingStatus, binding: binding("s-1") })).toBeNull();
    }
  });

  it("dates a pathfinding time by its own measurement or a later map read of the same parts", () => {
    const run = {
      estimateKind: "pathfinding" as const,
      finishedAt: "2026-12-12T01:00:00.000Z",
      geometryDigest: "4-00000001-00000002",
    };
    const check = (digest: string, checkedAt: string) => ({ digest, parts: 4, checkedAt });
    expect(wallsConfirmedAt(run, undefined)).toBe(run.finishedAt);
    expect(wallsConfirmedAt(run, check(run.geometryDigest, "2026-12-12T02:00:00.000Z"))).toBe(
      "2026-12-12T02:00:00.000Z",
    );
    expect(wallsConfirmedAt(run, check("5-00000001-00000003", "2026-12-12T02:00:00.000Z"))).toBe(
      run.finishedAt,
    );
    expect(
      wallsConfirmedAt({ ...run, estimateKind: "straight-line-lower-bound" }, undefined),
    ).toBeNull();
  });
});
