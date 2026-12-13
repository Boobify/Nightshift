import type { NightshiftModelsState, NightshiftModelVersion } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  changedPrompt,
  currentVersion,
  modelsTabView,
  parseSize,
  parseTriangles,
  versionsWithoutSpot,
} from "./models.logic";

const VERSION: NightshiftModelVersion = {
  schemaVersion: 1,
  modelId: "m-1",
  version: 1,
  basePrompt: "A guard booth",
  changes: ["taller roof"],
  prompt: "",
  parameters: {},
  tool: "generate_procedural_model",
  state: "ready",
  generatedBy: "user",
  studioId: "s-2",
  startedAt: "2026-12-12T00:00:00.000Z",
  views: [],
};
const MODELS: NightshiftModelsState = {
  sandbox: null,
  sandboxStatus: "none",
  folder: "C:/game/.nightshift/models",
  artDirection: "",
  generationsToday: 0,
  dailyCap: 30,
  running: 0,
  models: [],
};
const SANDBOX = { studioId: "s-2", name: "Scratch", designatedAt: "2026-12-12T00:00:00.000Z" };

describe("models tab", () => {
  it("asks for a sandbox first, then shows an empty library or the models", () => {
    expect(modelsTabView(undefined)).toBe("no-sandbox");
    expect(modelsTabView(MODELS)).toBe("no-sandbox");
    expect(modelsTabView({ ...MODELS, sandbox: SANDBOX })).toBe("empty");
    const entry = {
      model: {
        schemaVersion: 1 as const,
        id: "m-1",
        name: "Booth",
        kind: "procedural" as const,
        createdAt: VERSION.startedAt,
        currentVersion: 1,
      },
      versions: [{ ...VERSION, version: 2 }, VERSION],
      versionCount: 2,
    };
    expect(modelsTabView({ ...MODELS, sandbox: SANDBOX, models: [entry] })).toBe("library");
    expect(currentVersion(entry)?.version).toBe(1);
    expect(
      currentVersion({ ...entry, model: { ...entry.model, currentVersion: 9 } })?.version,
    ).toBe(2);
  });

  it("composes a change on top of the version's history, as the server does", () => {
    expect(changedPrompt(VERSION, " add a door ", "boxy")).toBe(
      "A guard booth. Changes: taller roof; add a door. Art direction: boxy",
    );
  });

  it("reads a mesh's size and triangle limit, refusing what Studio would", () => {
    expect(parseSize("", " ", "")).toBeUndefined();
    expect(parseSize("2", "3.5", "4")).toEqual({ x: 2, y: 3.5, z: 4 });
    expect(parseSize("2", "", "4")).toBeNull();
    expect(parseSize("2", "-1", "4")).toBeNull();
    expect(parseTriangles("")).toBeUndefined();
    expect(parseTriangles("500")).toBe(500);
    expect(parseTriangles("11")).toBeNull();
    expect(parseTriangles("1.5")).toBeNull();
  });

  it("counts the found procedural versions still without their own spot", () => {
    const model = {
      schemaVersion: 1 as const,
      id: "m-1",
      name: "Booth",
      kind: "procedural" as const,
      createdAt: VERSION.startedAt,
      currentVersion: 1,
    };
    const found = { ...VERSION, instancePath: "Workspace.Booth" };
    const models = (kind: "procedural" | "mesh", versions: NightshiftModelVersion[]) => ({
      ...MODELS,
      models: [{ model: { ...model, kind }, versions, versionCount: versions.length }],
    });
    expect(
      versionsWithoutSpot(models("procedural", [found, { ...found, version: 2, pad: 0 }])),
    ).toBe(1);
    expect(
      versionsWithoutSpot(models("procedural", [VERSION, { ...found, state: "failed" }])),
    ).toBe(0);
    // A mesh has no generation id to be found by, so it is never moved.
    expect(versionsWithoutSpot(models("mesh", [found]))).toBe(0);
  });
});
