import type {
  NightshiftObjectRole,
  NightshiftSceneObject,
  NightshiftSceneView,
  NightshiftSceneViews,
  NightshiftViewLabel,
  NightshiftViewName,
} from "@t3tools/contracts";

/** Roblox world coordinates: x east, y up, z south. */
export type Vec3 = readonly [number, number, number];

/** Camera.FieldOfView's default, used when Studio's own value cannot be read. */
export const ASSUMED_FIELD_OF_VIEW = 70;

// Waypoints are route scaffolding, not things to point at; the rest is what the plan draws.
const LABELLED_ROLES: ReadonlyArray<NightshiftObjectRole> = [
  "spawn",
  "jewel",
  "van",
  "door",
  "vent",
  "guard-point",
  "hazard",
  "obstruction",
];
const MIN_RADIUS = 8;
const MARGIN = 1.15;
// Straight down leaves the camera's up direction undefined; this nudge makes screen-up world -Z.
const TOP_OFFSET = 0.01;
const NEAR = 0.1;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const normalize = (a: Vec3): Vec3 | null => {
  const length = Math.hypot(...a);
  return length < 1e-9 ? null : [a[0] / length, a[1] / length, a[2] / length];
};
const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** An object's position in the world: the plan's x and z, with its elevation as y (0 if none). */
const worldPosition = (object: NightshiftSceneObject): Vec3 => [
  object.position[0],
  object.elevation ?? 0,
  object.position[1],
];

/** The sphere around every object, footprints included, that each camera has to fit. */
export function sceneBounds(objects: ReadonlyArray<NightshiftSceneObject>) {
  if (objects.length === 0) return { center: [0, 0, 0] as Vec3, radius: MIN_RADIUS };
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const object of objects) {
    const [x, y, z] = worldPosition(object);
    const [w, d] = object.size ?? [0, 0];
    const corners: ReadonlyArray<Vec3> = [
      [x - w / 2, y, z - d / 2],
      [x + w / 2, y, z + d / 2],
    ];
    for (const corner of corners) {
      for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis]!, corner[axis]!);
        max[axis] = Math.max(max[axis]!, corner[axis]!);
      }
    }
  }
  const center: Vec3 = [(min[0]! + max[0]!) / 2, (min[1]! + max[1]!) / 2, (min[2]! + max[2]!) / 2];
  const radius = Math.max(
    MIN_RADIUS,
    Math.hypot(max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!) / 2,
  );
  return { center, radius };
}

/**
 * The five cameras for a scene: one above the centre and four from the corners, about 45° down,
 * each far enough back that the bounds fit the vertical field of view (the narrower one on a
 * landscape viewport).
 */
export function planViews(
  objects: ReadonlyArray<NightshiftSceneObject>,
  fieldOfView: number,
): ReadonlyArray<{
  readonly name: NightshiftViewName;
  readonly position: Vec3;
  readonly lookAt: Vec3;
}> {
  const { center, radius } = sceneBounds(objects);
  const [cx, cy, cz] = center;
  const distance = (radius / Math.sin(radians(fieldOfView) / 2)) * MARGIN;
  // 45° down: the horizontal reach d·cos45° splits evenly between x and z, d/2 each.
  const across = distance / 2;
  const up = distance * Math.SQRT1_2;
  const corner = (name: NightshiftViewName, east: number, south: number) => ({
    name,
    position: [cx + east * across, cy + up, cz + south * across] as Vec3,
    lookAt: center,
  });
  return [
    { name: "top", position: [cx, cy + distance, cz + distance * TOP_OFFSET], lookAt: center },
    corner("north-east", 1, -1),
    corner("south-east", 1, 1),
    corner("south-west", -1, 1),
    corner("north-west", -1, -1),
  ];
}

/**
 * Where a world point lands in a picture, in pixels from the top-left corner, by a pinhole camera
 * with Roblox's conventions (vertical field of view, right = forward × world up). Null when the
 * point is behind the camera or outside the frame.
 */
export function projectPoint(
  view: Pick<NightshiftSceneView, "cameraPosition" | "lookAt" | "fieldOfView" | "width" | "height">,
  point: Vec3,
) {
  const forward = normalize(sub(view.lookAt, view.cameraPosition));
  if (!forward) return null;
  const right = normalize(cross(forward, [0, 1, 0]));
  if (!right) return null;
  const up = cross(right, forward);
  const offset = sub(point, view.cameraPosition);
  const depth = dot(offset, forward);
  if (depth <= NEAR) return null;
  const tanHalf = Math.tan(radians(view.fieldOfView) / 2);
  const ndcY = dot(offset, up) / (depth * tanHalf);
  const ndcX = dot(offset, right) / (depth * tanHalf * (view.width / view.height));
  if (Math.abs(ndcX) > 1 || Math.abs(ndcY) > 1) return null;
  return { x: ((ndcX + 1) / 2) * view.width, y: ((1 - ndcY) / 2) * view.height };
}

/**
 * Numbers the scene's gameplay objects by role, then id. An object numbered in `previous` keeps
 * its number; a new one gets the next number never used before, so a number never changes meaning.
 */
export function assignLabels(
  objects: ReadonlyArray<NightshiftSceneObject>,
  previous: ReadonlyArray<Pick<NightshiftViewLabel, "number" | "objectId">>,
): NightshiftViewLabel[] {
  const kept = new Map(previous.map((label) => [label.objectId, label.number]));
  let next = Math.max(0, ...previous.map((label) => label.number)) + 1;
  return objects
    .filter((object) => LABELLED_ROLES.includes(object.role))
    .sort(
      (a, b) =>
        LABELLED_ROLES.indexOf(a.role) - LABELLED_ROLES.indexOf(b.role) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    .map((object) => {
      const [x, y, z] = worldPosition(object);
      return {
        number: kept.get(object.id) ?? next++,
        objectId: object.id,
        name: object.name,
        role: object.role,
        position: [x, y, z] as [number, number, number],
      };
    })
    .sort((a, b) => a.number - b.number);
}

/** Each picture's absolute path; the folder is the server's own, so its separator names the platform. */
export const viewFilePaths = (views: {
  readonly folder: string;
  readonly manifest: { readonly views: ReadonlyArray<Pick<NightshiftSceneView, "file">> };
}) => {
  const separator = views.folder.includes("\\") ? "\\" : "/";
  return views.manifest.views.map((view) => `${views.folder}${separator}${view.file}`);
};

/** What a context block says about the pictures. */
export const contextViews = (
  views: { readonly folder: string; readonly manifest: NightshiftSceneViews } | null,
) =>
  views
    ? {
        files: viewFilePaths(views),
        sceneRevision: views.manifest.sceneRevision,
        labels: views.manifest.labels,
      }
    : null;

/** The marks one picture shows: each label that projects inside its frame. */
export const viewMarks = (
  view: Parameters<typeof projectPoint>[0],
  labels: ReadonlyArray<NightshiftViewLabel>,
) =>
  labels.flatMap((label) => {
    const at = projectPoint(view, label.position);
    return at ? [{ ...label, ...at }] : [];
  });
