import type { NightshiftScene } from "@t3tools/contracts";

export function fastestRoute(scene: NightshiftScene, fromId: string, toId: string) {
  const positions = new Map(scene.objects.map((o) => [o.id, o.position]));
  if (!positions.has(fromId) || !positions.has(toId)) return null;

  const neighbours = new Map<string, string[]>();
  for (const { from, to } of scene.edges) {
    if (!positions.has(from) || !positions.has(to)) continue;
    neighbours.set(from, [...(neighbours.get(from) ?? []), to]);
    neighbours.set(to, [...(neighbours.get(to) ?? []), from]);
  }

  const distances = new Map([[fromId, 0]]);
  const previous = new Map<string, string>();
  const done = new Set<string>();
  // shortcut: linear scan for the closest node is O(n^2), fine for <= 5000 objects; use a heap if scenes grow.
  while (true) {
    let current: string | undefined;
    for (const [id, distance] of distances) {
      if (!done.has(id) && (current === undefined || distance < distances.get(current)!)) {
        current = id;
      }
    }
    if (current === undefined) return null;
    if (current === toId) break;
    done.add(current);
    const [x, z] = positions.get(current)!;
    for (const next of neighbours.get(current) ?? []) {
      const [nx, nz] = positions.get(next)!;
      const distance = distances.get(current)! + Math.hypot(nx - x, nz - z);
      if (distance < (distances.get(next) ?? Infinity)) {
        distances.set(next, distance);
        previous.set(next, current);
      }
    }
  }

  const path = [toId];
  while (path[0] !== fromId) path.unshift(previous.get(path[0]!)!);
  const distance = distances.get(toId)!;
  return { path, distance, seconds: distance / scene.speed };
}
