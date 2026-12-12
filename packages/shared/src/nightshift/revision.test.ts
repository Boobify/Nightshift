import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { ZOO_SAMPLE_FIXTURE, sceneFromFixture } from "./fixture.ts";
import { sceneRevision } from "./revision.ts";

const { scene } = Result.getOrThrow(
  sceneFromFixture(ZOO_SAMPLE_FIXTURE, { sceneId: "zoo", capturedAt: "2026-12-12T00:00:00Z" }),
);

describe("sceneRevision", () => {
  it("depends on geometry, not on ordering or capture metadata", () => {
    const reordered = {
      ...scene,
      capturedAt: "2027-01-01T00:00:00Z",
      objects: scene.objects.toReversed(),
      edges: scene.edges.toReversed(),
    };
    expect(sceneRevision(reordered)).toBe(sceneRevision(scene));

    const moved = {
      ...scene,
      objects: scene.objects.map((o) =>
        o.id === "east" ? { ...o, position: [61, 60] as const } : o,
      ),
    };
    expect(sceneRevision(moved)).not.toBe(sceneRevision(scene));
  });
});
