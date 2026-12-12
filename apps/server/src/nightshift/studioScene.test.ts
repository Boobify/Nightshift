import { runChecks } from "@t3tools/shared/nightshift/checks";
import { describe, expect, it } from "vite-plus/test";

import { DEFAULT_MAPPING, matchRole, sceneFromStudio, type StudioInstance } from "./studioScene.ts";

const row = (fullPath: string, className = "Part") => ({
  name: fullPath.split(".").at(-1)!,
  className,
  fullPath,
});

const inspected = (
  path: string,
  position: string | undefined,
  extra: Partial<StudioInstance> = {},
): StudioInstance => ({
  name: path.split(".").at(-1)!,
  className: "Part",
  path,
  properties: position === undefined ? {} : { "CFrame.Position": position },
  attributes: {},
  ...extra,
});

const base = {
  sceneId: "studio-heist",
  venue: "Heist",
  capturedAt: "2026-12-12T00:00:00.000Z",
  place: { studioId: "s-1", placeName: "Heist" },
  dataModel: "Edit" as const,
  speed: 16,
};

describe("matchRole", () => {
  it("matches names case-insensitively and lets the first rule win", () => {
    expect(matchRole(row("Workspace.EastJewel"), DEFAULT_MAPPING)).toBe("jewel");
    expect(matchRole(row("Workspace.AirGrille"), DEFAULT_MAPPING)).toBe("vent");
    expect(matchRole(row("Workspace.TigerPen"), DEFAULT_MAPPING)).toBe("hazard");
    expect(matchRole(row("Workspace.GuardPost"), DEFAULT_MAPPING)).toBe("guard-point");
    expect(matchRole(row("Workspace.Baseplate"), DEFAULT_MAPPING)).toBeNull();
    expect(
      matchRole(row("Workspace.Thing", "SpawnLocation"), {
        ...DEFAULT_MAPPING,
        rules: [{ role: "spawn", className: "SpawnLocation" }],
      }),
    ).toBe("spawn");
  });
});

describe("sceneFromStudio", () => {
  it("converts positions, prefers uniqueId, flags guesses and ambiguity, and says what is missing", () => {
    const scene = sceneFromStudio({
      ...base,
      mapping: DEFAULT_MAPPING,
      results: [
        {
          row: row("Workspace.Spawn"),
          role: "spawn",
          instances: [inspected("Workspace.Spawn", "0, 5, 0", { uniqueId: "RBX1" })],
        },
        {
          row: row("Workspace.Jewel"),
          role: "jewel",
          instances: [
            inspected("Workspace.Jewel", "30, 2, 40", { attributes: { NightshiftRole: "jewel" } }),
          ],
        },
        {
          row: row("Workspace.Door"),
          role: "door",
          ambiguous: true,
          instances: [
            inspected("Workspace.Door", "1, 0, 1", { uniqueId: "RBX2" }),
            inspected("Workspace.Door", "2, 0, 2", { uniqueId: "RBX3" }),
          ],
        },
        {
          row: row("Workspace.Van"),
          role: "van",
          instances: [inspected("Workspace.Van", undefined)],
        },
      ],
      skippedByCap: 4,
      unexplored: 7,
    });

    expect(scene).toMatchObject({ source: "studio-native", sample: false, edges: [], speed: 16 });
    expect(scene.place).toEqual({ studioId: "s-1", placeName: "Heist", dataModel: "Edit" });
    expect(
      scene.objects.map((o) => [o.id, o.role, o.position, o.elevation, o.roleInferred]),
    ).toEqual([
      ["RBX1", "spawn", [0, 0], 5, true],
      ["Workspace.Jewel", "jewel", [30, 40], 2, false],
      ["RBX2", "door", [1, 1], 0, true],
      ["RBX3", "door", [2, 2], 0, true],
    ]);
    expect(scene.objects.every((o) => o.basis === "observed")).toBe(true);
    expect(scene.objects[0]?.instancePath).toBe("Workspace.Spawn");
    expect(scene.gaps).toEqual([
      "No walkable graph captured: route times are straight-line lower bounds",
      "Read from the Edit data model",
      "Workspace.Door (RBX2) is one of 2 instances at this path; check it is the right one",
      "Workspace.Door (RBX3) is one of 2 instances at this path; check it is the right one",
      "Workspace.Van: no position could be read, so it is left out",
      "4 matching instances were not inspected (capture limit)",
      "7 instances below the search depth were not explored",
    ]);

    const rule = {
      id: "pickup",
      kind: "earliest-pickup" as const,
      title: "Pickup",
      designGoal: { text: "At least 25 s" },
      params: { minimumSeconds: 25 },
      enabled: true,
    };
    const [run] = runChecks(scene, [rule], { now: base.capturedAt, newId: () => "r" });
    expect(run).toMatchObject({
      state: "fail",
      estimateKind: "straight-line-lower-bound",
      source: "studio-native",
      sample: false,
    });
  });

  it("keeps ids within bounds and unique", () => {
    const long = `Workspace.${"Deep.".repeat(40)}Jewel`;
    const scene = sceneFromStudio({
      ...base,
      mapping: DEFAULT_MAPPING,
      results: [
        {
          row: row(long),
          role: "jewel",
          instances: [inspected(long, "0, 0, 0"), inspected(long, "1, 0, 1")],
        },
      ],
      skippedByCap: 0,
      unexplored: 0,
    });
    const ids = scene.objects.map((o) => o.id);
    expect(ids.every((id) => id.length <= 128)).toBe(true);
    expect(new Set(ids).size).toBe(2);
  });

  it("takes the role from the explicit attribute when it names a known role", () => {
    const scene = sceneFromStudio({
      ...base,
      mapping: DEFAULT_MAPPING,
      results: [
        {
          row: row("Workspace.VanDoor"),
          role: "van",
          instances: [
            inspected("Workspace.VanDoor", "0, 0, 0", { attributes: { NightshiftRole: "door" } }),
          ],
        },
      ],
      skippedByCap: 0,
      unexplored: 0,
    });
    expect(scene.objects[0]).toMatchObject({ role: "door", roleInferred: false });
  });
});
