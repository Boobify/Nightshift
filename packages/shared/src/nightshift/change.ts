import {
  NightshiftStaleChange,
  type NightshiftScene,
  type NightshiftSceneChange,
} from "@t3tools/contracts";
import * as Result from "effect/Result";

import { sceneRevision } from "./revision.ts";

export function applySceneChange(scene: NightshiftScene, change: NightshiftSceneChange) {
  const stale = (reason: string) =>
    Result.fail(new NightshiftStaleChange({ changeId: change.id, reason }));
  if (change.baseRevision !== sceneRevision(scene)) {
    return stale("The scene changed since this change was proposed.");
  }

  const positions = new Map(scene.objects.map((o) => [o.id, o.position]));
  for (const op of change.ops) {
    const current = positions.get(op.objectId);
    if (!current) return stale(`Object '${op.objectId}' no longer exists.`);
    if (current[0] !== op.from[0] || current[1] !== op.from[1]) {
      return stale(`Object '${op.objectId}' is no longer at (${op.from.join(", ")}).`);
    }
    positions.set(op.objectId, op.to);
  }

  const next: NightshiftScene = {
    ...scene,
    objects: scene.objects.map((o) => ({ ...o, position: positions.get(o.id)! })),
  };
  const inverse: NightshiftSceneChange = {
    ...change,
    id: `${change.id.slice(0, 123)}:undo`,
    baseRevision: sceneRevision(next),
    title: `Undo: ${change.title}`.slice(0, 256),
    ops: [...change.ops].reverse().map((op) => ({ ...op, from: op.to, to: op.from })),
  };
  return Result.succeed({ scene: next, inverse });
}
