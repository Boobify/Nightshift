import { runChecks } from "@t3tools/shared/nightshift/checks";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_MAPPING,
  dataModelFromState,
  matchRole,
  sceneFromStudio,
  type StudioInstance,
} from "./studioScene.ts";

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
      "Some instances have no usable unique id; they are tracked by path and will not survive a rename",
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

// The exact text the live Studio MCP server returns.
const EDIT_STATE = [
  "- Current Studio Mode: Edit",
  "- Available DataModels: Edit",
  "- Focused DataModel in the viewport: Edit",
].join("\n");
const PLAY_STATE = [
  "- Current Studio Mode: Play",
  "- Available DataModels: Client, Server",
  "- Focused DataModel in the viewport: Client",
].join("\n");

describe("dataModelFromState", () => {
  it("reads Edit when it is available, else Server, else refuses", () => {
    expect(dataModelFromState(EDIT_STATE)).toEqual({ dataModel: "Edit", mode: "Edit" });
    expect(dataModelFromState(PLAY_STATE)).toEqual({ dataModel: "Server", mode: "Play" });
    expect(
      dataModelFromState(
        ["- Current Studio Mode: Play", "- Available DataModels: Client"].join("\n"),
      ),
    ).toEqual({
      error:
        "Studio reported no Edit or Server data model to read (mode: Play, available: Client).",
    });
    expect(dataModelFromState("garbage")).toMatchObject({ error: expect.stringContaining("none") });
  });
});

describe("unique ids", () => {
  it("tracks by path when Studio's id is a placeholder or repeats, and says so", () => {
    const zero = "00000000-0000-0000-0000-000000000000";
    const scene = sceneFromStudio({
      ...base,
      mapping: DEFAULT_MAPPING,
      results: [
        {
          row: row("Workspace.A"),
          role: "jewel",
          instances: [inspected("Workspace.A", "0, 0, 0", { uniqueId: zero })],
        },
        {
          row: row("Workspace.B"),
          role: "jewel",
          instances: [inspected("Workspace.B", "0, 0, 0", { uniqueId: zero })],
        },
        {
          row: row("Workspace.C"),
          role: "door",
          instances: [inspected("Workspace.C", "0, 0, 0", { uniqueId: "" })],
        },
        {
          row: row("Workspace.D"),
          role: "door",
          instances: [inspected("Workspace.D", "0, 0, 0", { uniqueId: "RBX-D" })],
        },
        {
          row: row("Workspace.E"),
          role: "van",
          instances: [inspected("Workspace.E", "0, 0, 0", { uniqueId: "RBX-DUP" })],
        },
        {
          row: row("Workspace.F"),
          role: "van",
          instances: [inspected("Workspace.F", "0, 0, 0", { uniqueId: "RBX-DUP" })],
        },
      ],
      skippedByCap: 0,
      unexplored: 0,
    });
    expect(scene.objects.map((o) => o.id)).toEqual([
      "Workspace.A",
      "Workspace.B",
      "Workspace.C",
      "RBX-D",
      "Workspace.E",
      "Workspace.F",
    ]);
    expect(scene.gaps).toContain(
      "Some instances have no usable unique id; they are tracked by path and will not survive a rename",
    );
  });

  it("reads a Part's Position and a Model's pivot, and needs no gap when every id is usable", () => {
    const scene = sceneFromStudio({
      ...base,
      mapping: DEFAULT_MAPPING,
      results: [
        {
          row: row("Workspace.Van", "Model"),
          role: "van",
          instances: [
            {
              ...inspected("Workspace.Van", undefined, { uniqueId: "RBX-V" }),
              properties: { "WorldPivot.Position": "4, 1, 2", Anchored: true },
            },
          ],
        },
        {
          row: row("Workspace.Spawn"),
          role: "spawn",
          instances: [
            {
              ...inspected("Workspace.Spawn", undefined, { uniqueId: "RBX-S" }),
              properties: { Position: "1, 2, 3" },
            },
          ],
        },
      ],
      skippedByCap: 0,
      unexplored: 0,
    });
    expect(scene.objects.map((o) => [o.id, o.position, o.elevation])).toEqual([
      ["RBX-V", [4, 2], 1],
      ["RBX-S", [1, 3], 2],
    ]);
    expect(scene.gaps.some((gap) => gap.startsWith("Some instances"))).toBe(false);
  });
});
