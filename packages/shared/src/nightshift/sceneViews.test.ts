import type { NightshiftSceneObject } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { assignLabels, planViews, projectPoint, sceneBounds, viewMarks } from "./sceneViews.ts";

const object = (
  id: string,
  role: NightshiftSceneObject["role"],
  x: number,
  z: number,
  elevation: number | null = 0,
): NightshiftSceneObject => ({
  id,
  name: `Name ${id}`,
  role,
  position: [x, z],
  elevation,
  basis: "observed",
});

// Looks down -Z from 10 studs away: Roblox's default camera orientation.
const FRONT = {
  cameraPosition: [0, 0, 10] as const,
  lookAt: [0, 0, 0] as const,
  fieldOfView: 90,
  width: 100,
  height: 100,
};

describe("projectPoint", () => {
  it("puts the look-at point at the centre and follows right = +X, up = +Y", () => {
    expect(projectPoint(FRONT, [0, 0, 0])).toEqual({ x: 50, y: 50 });
    // tan(45°) = 1: one stud at ten studs' depth is a tenth of the half-width.
    const right = projectPoint(FRONT, [1, 0, 0])!;
    expect(right.x).toBeCloseTo(55);
    expect(right.y).toBeCloseTo(50);
    const up = projectPoint(FRONT, [0, 1, 0])!;
    expect(up.x).toBeCloseTo(50);
    expect(up.y).toBeCloseTo(45);
    // Closer points spread further from the centre.
    expect(projectPoint(FRONT, [1, 0, 5])!.x).toBeCloseTo(60);
  });

  it("scales the horizontal axis by the aspect ratio", () => {
    const wide = { ...FRONT, width: 200 };
    const point = projectPoint(wide, [1, 1, 0])!;
    expect(point.x).toBeCloseTo(100 + 100 * (0.1 / 2));
    expect(point.y).toBeCloseTo(45);
  });

  it("drops points behind the camera or outside the frame", () => {
    expect(projectPoint(FRONT, [0, 0, 20])).toBeNull();
    expect(projectPoint(FRONT, [0, 0, 10])).toBeNull();
    expect(projectPoint(FRONT, [11, 0, 0])).toBeNull();
    expect(projectPoint(FRONT, [0, -11, 0])).toBeNull();
    expect(projectPoint(FRONT, [9.9, 0, 0])).not.toBeNull();
  });

  it("refuses a camera with no direction or looking straight down", () => {
    expect(projectPoint({ ...FRONT, lookAt: FRONT.cameraPosition }, [0, 0, 0])).toBeNull();
    expect(
      projectPoint({ ...FRONT, cameraPosition: [0, 10, 0], lookAt: [0, 0, 0] }, [0, 0, 0]),
    ).toBeNull();
  });
});

describe("planViews", () => {
  const objects = [
    object("a", "jewel", -40, -20, 0),
    object("b", "spawn", 60, 30, 10),
    object("c", "door", 0, 0, 5),
  ];

  it("puts the top camera above the centre, nudged to +Z so screen-up is world -Z", () => {
    const top = planViews(objects, 70)[0]!;
    const { center } = sceneBounds(objects);
    expect(top.name).toBe("top");
    expect(top.lookAt).toEqual(center);
    expect(top.position[0]).toBe(center[0]);
    expect(top.position[2]).toBeGreaterThan(center[2]);
    expect(top.position[2] - center[2]).toBeLessThan((top.position[1] - center[1]) * 0.02);
    const view = { ...top, cameraPosition: top.position, fieldOfView: 70, width: 160, height: 100 };
    const middle = projectPoint(view, center)!;
    expect(middle.x).toBeCloseTo(80, 1);
    expect(middle.y).toBeCloseTo(50, 1);
    // North (-Z) is up the picture, east (+X) to the right.
    const north = projectPoint(view, [center[0], center[1], center[2] - 10])!;
    expect(north.y).toBeLessThan(middle.y);
    expect(north.x).toBeCloseTo(middle.x, 1);
    const east = projectPoint(view, [center[0] + 10, center[1], center[2]])!;
    expect(east.x).toBeGreaterThan(middle.x);
    expect(east.y).toBeCloseTo(middle.y, 1);
  });

  it("looks about 45° down from each corner, and every object fits every picture", () => {
    const views = planViews(objects, 70);
    expect(views.map((v) => v.name)).toEqual([
      "top",
      "north-east",
      "south-east",
      "south-west",
      "north-west",
    ]);
    const { center } = sceneBounds(objects);
    const northEast = views[1]!;
    expect(northEast.position[0]).toBeGreaterThan(center[0]);
    expect(northEast.position[2]).toBeLessThan(center[2]);
    for (const v of views.slice(1)) {
      const offset = v.position.map((value, axis) => value - center[axis]!);
      const horizontal = Math.hypot(offset[0]!, offset[2]!);
      expect(Math.atan2(offset[1]!, horizontal)).toBeCloseTo(Math.PI / 4);
    }
    // A landscape and a square viewport both show every object.
    for (const [width, height] of [
      [1222, 764],
      [500, 500],
    ] as const) {
      for (const v of views) {
        const view = {
          cameraPosition: v.position,
          lookAt: v.lookAt,
          fieldOfView: 70,
          width,
          height,
        };
        for (const o of objects) {
          expect(
            projectPoint(view, [o.position[0], o.elevation ?? 0, o.position[1]]),
          ).not.toBeNull();
        }
      }
    }
  });

  it("moves the cameras back for a narrower field of view", () => {
    const wide = planViews(objects, 90)[0]!;
    const narrow = planViews(objects, 30)[0]!;
    expect(narrow.position[1]).toBeGreaterThan(wide.position[1]);
  });

  it("frames an empty or single-object scene at a minimum size", () => {
    expect(sceneBounds([])).toEqual({ center: [0, 0, 0], radius: 8 });
    expect(sceneBounds([object("a", "jewel", 5, 5, null)])).toEqual({
      center: [5, 0, 5],
      radius: 8,
    });
  });
});

describe("assignLabels", () => {
  it("numbers gameplay objects by role, then id, leaving waypoints out", () => {
    const labels = assignLabels(
      [
        object("z-jewel", "jewel", 0, 0),
        object("a-jewel", "jewel", 0, 0),
        object("door", "door", 0, 0),
        object("path", "waypoint", 0, 0),
        object("start", "spawn", 1, 2, 3),
      ],
      [],
    );
    expect(labels.map((l) => [l.number, l.objectId])).toEqual([
      [1, "start"],
      [2, "a-jewel"],
      [3, "z-jewel"],
      [4, "door"],
    ]);
    expect(labels[0]).toMatchObject({ name: "Name start", role: "spawn", position: [1, 3, 2] });
  });

  it("keeps an object's number across captures and never reuses a number", () => {
    const first = assignLabels([object("b", "jewel", 0, 0), object("c", "jewel", 0, 0)], []);
    const second = assignLabels(
      [object("a", "jewel", 0, 0), object("c", "jewel", 0, 0), object("d", "door", 0, 0)],
      first,
    );
    expect(second.map((l) => [l.number, l.objectId])).toEqual([
      [2, "c"],
      [3, "a"],
      [4, "d"],
    ]);
  });
});

describe("viewMarks", () => {
  it("marks only the labels inside the frame", () => {
    const labels = assignLabels(
      [object("in", "jewel", 0, 0), object("behind", "jewel", 0, 20)],
      [],
    );
    expect(viewMarks(FRONT, labels).map((mark) => [mark.objectId, mark.x, mark.y])).toEqual([
      ["in", 50, 50],
    ]);
  });
});
