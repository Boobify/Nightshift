import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { ZOO_SAMPLE_FIXTURE, sceneFromFixture } from "./fixture.ts";
import { fastestRoute } from "./route.ts";

const { scene } = Result.getOrThrow(
  sceneFromFixture(ZOO_SAMPLE_FIXTURE, { sceneId: "zoo", capturedAt: "2026-12-12T00:00:00Z" }),
);

describe("fastestRoute", () => {
  it("takes the shortest walkable path over undirected edges", () => {
    expect(fastestRoute(scene, "spawn", "east")).toEqual({
      path: ["spawn", "bridge", "east"],
      distance: 120,
      seconds: 12,
    });
    expect(fastestRoute(scene, "east", "spawn")?.path).toEqual(["east", "bridge", "spawn"]);
  });

  it("returns null for unknown ids or when no path exists", () => {
    expect(fastestRoute(scene, "spawn", "roof")).toBeNull();
    expect(fastestRoute(scene, "spawn", "obstruction")).toBeNull();
  });
});
