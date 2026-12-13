import type {
  NightshiftChangeRecord,
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftScene,
  NightshiftSceneObject,
} from "@t3tools/contracts";

type Point = readonly [number, number];

/** The plan's SVG viewBox. World x runs right and world z runs down, at one scale for both. */
export const VIEWPORT = { width: 400, height: 300 } as const;

export interface PlanBounds {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
}

/** The plan's center in studs and its zoom in view units per stud. */
export interface PlanView {
  readonly cx: number;
  readonly cz: number;
  readonly scale: number;
}

export function planBounds(
  objects: ReadonlyArray<Pick<NightshiftSceneObject, "position" | "size">>,
  extra: ReadonlyArray<Point> = [],
): PlanBounds {
  const points = [
    ...objects.flatMap(({ position: [x, z], size }): Point[] =>
      size
        ? [
            [x, z],
            [x + size[0], z + size[1]],
          ]
        : [[x, z]],
    ),
    ...extra,
  ];
  if (points.length === 0) return { minX: -10, minZ: -10, maxX: 10, maxZ: 10 };
  const xs = points.map(([x]) => x);
  const zs = points.map(([, z]) => z);
  const [minX, maxX, minZ, maxZ] = [
    Math.min(...xs),
    Math.max(...xs),
    Math.min(...zs),
    Math.max(...zs),
  ];
  const pad = Math.max(Math.max(maxX - minX, maxZ - minZ) * 0.1, 10);
  return { minX: minX - pad, minZ: minZ - pad, maxX: maxX + pad, maxZ: maxZ + pad };
}

export function fitView(bounds: PlanBounds): PlanView {
  return {
    cx: (bounds.minX + bounds.maxX) / 2,
    cz: (bounds.minZ + bounds.maxZ) / 2,
    scale: Math.min(
      VIEWPORT.width / (bounds.maxX - bounds.minX),
      VIEWPORT.height / (bounds.maxZ - bounds.minZ),
    ),
  };
}

export const worldToView = (view: PlanView, [x, z]: Point): Point => [
  (x - view.cx) * view.scale + VIEWPORT.width / 2,
  (z - view.cz) * view.scale + VIEWPORT.height / 2,
];

export const viewToWorld = (view: PlanView, [vx, vy]: Point): Point => [
  (vx - VIEWPORT.width / 2) / view.scale + view.cx,
  (vy - VIEWPORT.height / 2) / view.scale + view.cz,
];

/** The fitted view of the objects and both ends of every ghost, so nothing drawn starts off screen. */
export const planFit = (
  objects: ReadonlyArray<Pick<NightshiftSceneObject, "position" | "size">>,
  ghosts: ReadonlyMap<string, ChangeGhost>,
) =>
  fitView(
    planBounds(
      objects,
      [...ghosts.values()].flatMap((g) => [g.from, g.to]),
    ),
  );

export const isInView = (view: PlanView, point: Point, margin = 0) => {
  const [x, y] = worldToView(view, point);
  return (
    x >= margin && x <= VIEWPORT.width - margin && y >= margin && y <= VIEWPORT.height - margin
  );
};

/** A plain wheel scrolls the panel; Ctrl or ⌘ zooms, and a trackpad pinch arrives as Ctrl+wheel. */
export const wheelIntent = (event: { readonly ctrlKey: boolean; readonly metaKey: boolean }) =>
  event.ctrlKey || event.metaKey ? "zoom" : "scroll";

const MIN_LABEL_SCREEN_PX = 11;

/** Label size in view units for a plan drawn `renderedWidth` pixels wide: at least 11 px on screen. */
export const labelFontSize = (renderedWidth: number) =>
  renderedWidth > 0
    ? Math.max(10, Math.round((MIN_LABEL_SCREEN_PX * VIEWPORT.width) / renderedWidth))
    : 10;

export interface LabelBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const overlaps = (a: LabelBox, b: LabelBox) =>
  a.left < b.left + b.width &&
  b.left < a.left + a.width &&
  a.top < b.top + b.height &&
  b.top < a.top + a.height;

/**
 * Vertical offsets that keep each label off the ones before it, tried one and two rows below
 * then above; a label with no free slot stays put. Earlier labels win.
 */
export function labelOffsets(boxes: ReadonlyArray<LabelBox>): number[] {
  const placed: LabelBox[] = [];
  return boxes.map((box) => {
    const row = box.height + 1;
    const dy =
      [0, row, -row, 2 * row, -2 * row].find((offset) =>
        placed.every((other) => !overlaps({ ...box, top: box.top + offset }, other)),
      ) ?? 0;
    placed.push({ ...box, top: box.top + dy });
    return dy;
  });
}

/** Keeps zoom between a quarter of the fitted scale and 40 times it. */
export const clampScale = (scale: number, fitScale: number) =>
  Math.min(Math.max(scale, fitScale / 4), fitScale * 40);

export const centerOn = (view: PlanView, [x, z]: Point, scale = view.scale): PlanView => ({
  cx: x,
  cz: z,
  scale,
});

export const panBy = (view: PlanView, dx: number, dy: number): PlanView => ({
  ...view,
  cx: view.cx - dx / view.scale,
  cz: view.cz - dy / view.scale,
});

/** Zooms by `factor`, keeping the world point under `anchor` (view units) where it is. */
export function zoomAt(view: PlanView, factor: number, anchor: Point, fitScale: number): PlanView {
  const scale = clampScale(view.scale * factor, fitScale);
  const [wx, wz] = viewToWorld(view, anchor);
  return {
    scale,
    cx: wx - (anchor[0] - VIEWPORT.width / 2) / scale,
    cz: wz - (anchor[1] - VIEWPORT.height / 2) / scale,
  };
}

/** The longest 1, 2 or 5 × 10ⁿ studs that fits in `maxLength` view units. */
export function scaleBar(scale: number, maxLength: number) {
  const maxStuds = maxLength / scale;
  const power = 10 ** Math.floor(Math.log10(maxStuds));
  const studs = [5, 2, 1].map((step) => step * power).find((value) => value <= maxStuds) ?? power;
  return { studs, length: studs * scale };
}

export function routeLegs(
  scene: Pick<NightshiftScene, "objects" | "speed">,
  path: ReadonlyArray<string>,
  pickupSeconds: number,
) {
  const positions = new Map(scene.objects.map((o) => [o.id, o.position]));
  const legs = path.slice(1).map((to, index) => {
    const from = path[index]!;
    const start = positions.get(from)!;
    const end = positions.get(to)!;
    return {
      from,
      to,
      start,
      end,
      seconds: Math.hypot(end[0] - start[0], end[1] - start[1]) / scene.speed,
    };
  });
  return {
    legs,
    pickupSeconds,
    totalSeconds: legs.reduce((sum, leg) => sum + leg.seconds, 0) + pickupSeconds,
  };
}

export interface ChangeGhost {
  readonly kind: "proposed" | "applied";
  readonly from: Point;
  readonly to: Point;
}

/** Per object, where the newest proposed or applied change on this scene moves it. */
export function changeGhosts(
  changes: ReadonlyArray<NightshiftChangeRecord>,
  scene: Pick<NightshiftScene, "id" | "objects">,
) {
  const at = (record: NightshiftChangeRecord) =>
    Date.parse(record.appliedAt ?? record.change.createdAt);
  const newestFirst = changes
    .filter(
      (record) =>
        record.change.sceneId === scene.id &&
        (record.status === "proposed" || record.status === "applied"),
    )
    .toSorted((a, b) => at(b) - at(a));
  const ids = new Set(scene.objects.map((o) => o.id));
  const ghosts = new Map<string, ChangeGhost>();
  for (const record of newestFirst) {
    for (const op of record.change.ops) {
      if (!ids.has(op.objectId) || ghosts.has(op.objectId)) continue;
      ghosts.set(op.objectId, {
        kind: record.status === "applied" ? "applied" : "proposed",
        from: op.from,
        to: op.to,
      });
    }
  }
  return ghosts;
}

/**
 * What one elevation slice draws (every object for `null`): its objects, the changes that touch
 * only those, and whether the route stays, which it does only if every stop is shown.
 */
export function sliceScene<S extends Pick<NightshiftScene, "id" | "objects">>(
  scene: S,
  level: string | null,
  changes: ReadonlyArray<NightshiftChangeRecord>,
  path: ReadonlyArray<string> | undefined,
) {
  const shown =
    level === null
      ? scene
      : { ...scene, objects: scene.objects.filter((o) => String(o.elevation) === level) };
  const ids = new Set(shown.objects.map((o) => o.id));
  return {
    shown,
    routeShown: path?.every((id) => ids.has(id)) ?? false,
    ghosts: changeGhosts(changes, shown),
  };
}

/**
 * The newest Roblox pathfinding result for spawn to `jewelId`, as the plan draws it: its
 * waypoints on the plan, the travel time without the pickup, and the length at its walk speed.
 */
export function measuredPath(
  runs: ReadonlyArray<NightshiftCheckRun>,
  rules: ReadonlyArray<Pick<NightshiftCheckRule, "id" | "kind">>,
  scene: Pick<NightshiftScene, "id" | "objects">,
  jewelId: string,
) {
  const pickupRules = new Set(rules.filter((r) => r.kind === "earliest-pickup").map((r) => r.id));
  const run = runs.find(
    (candidate) =>
      pickupRules.has(candidate.ruleId) &&
      candidate.sceneId === scene.id &&
      candidate.subjectId === jewelId &&
      candidate.estimateKind === "pathfinding" &&
      candidate.value !== undefined &&
      candidate.walkSpeed !== undefined &&
      (candidate.path?.length ?? 0) >= 2,
  );
  if (!run) return null;
  const pickup = scene.objects.find((o) => o.id === jewelId)?.pickupSeconds ?? 0;
  const seconds = run.value! - pickup;
  return {
    run,
    points: run.path!.map(([x, , z]): Point => [x, z]),
    seconds,
    length: seconds * run.walkSpeed!,
  };
}
