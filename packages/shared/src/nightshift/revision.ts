import { canonicalJsonDigest, type NightshiftScene } from "@t3tools/contracts";

const byKey =
  <T>(key: (item: T) => string) =>
  (a: T, b: T) =>
    key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;

export function sceneRevision(scene: Pick<NightshiftScene, "speed" | "objects" | "edges">) {
  return canonicalJsonDigest({
    speed: scene.speed,
    objects: [...scene.objects].sort(byKey((o) => o.id)),
    edges: [...scene.edges].sort(byKey((e) => JSON.stringify([e.from, e.to, e.kind, e.inferred]))),
  });
}
