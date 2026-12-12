import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { applySceneChange } from "./change.ts";
import { describeSceneChange, sceneSourceDiff } from "./changeDiff.ts";
import { ZOO_SAMPLE_FIXTURE, sceneFromFixture } from "./fixture.ts";

const { scene, proposedChange } = Result.getOrThrow(
  sceneFromFixture(ZOO_SAMPLE_FIXTURE, { sceneId: "zoo", capturedAt: "2026-12-12T00:00:00Z" }),
);
const change = proposedChange!;

describe("describeSceneChange", () => {
  it("names each moved object with its distance", () => {
    expect(describeSceneChange(scene, change)).toEqual([
      {
        objectId: "east",
        name: "the east jewel",
        from: [60, 60],
        to: [210, 160],
        distance: Math.hypot(150, 100),
      },
    ]);
  });
});

describe("sceneSourceDiff", () => {
  it("shows only the moved object's hunk with two lines of context", () => {
    const { scene: after } = Result.getOrThrow(applySceneChange(scene, change));
    expect(sceneSourceDiff(scene, after)).toEqual([
      expect.stringMatching(/^@@ -\d+,6 \+\d+,6 @@$/),
      '       "role": "jewel",',
      '       "position": [',
      "-        60,",
      "-        60",
      "+        210,",
      "+        160",
      "       ],",
      '       "elevation": null,',
    ]);
  });

  it("is empty when nothing changed", () => {
    expect(sceneSourceDiff(scene, scene)).toEqual([]);
  });
});
