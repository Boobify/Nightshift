import type { NightshiftScene, NightshiftSceneChange } from "@t3tools/contracts";

const CONTEXT = 2;

/** One row per moved object: where it was, where it goes and how far. */
export function describeSceneChange(
  scene: Pick<NightshiftScene, "objects">,
  change: NightshiftSceneChange,
) {
  const names = new Map(scene.objects.map((o) => [o.id, o.name]));
  return change.ops.map((op) => ({
    objectId: op.objectId,
    name: names.get(op.objectId) ?? op.objectId,
    from: op.from,
    to: op.to,
    distance: Math.hypot(op.to[0] - op.from[0], op.to[1] - op.from[1]),
  }));
}

/** Unified-diff lines of the pretty-printed scenes: changed hunks with two lines of context. */
export function sceneSourceDiff(before: NightshiftScene, after: NightshiftScene) {
  const a = JSON.stringify(before, null, 2).split("\n");
  const b = JSON.stringify(after, null, 2).split("\n");
  // Changed regions as [start, end in a, end in b]. Moves keep the line count, so lines pair up
  // one to one; otherwise everything between the common prefix and suffix is one region.
  const regions: Array<[number, number, number]> = [];
  if (a.length === b.length) {
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] === b[i]) continue;
      const last = regions.at(-1);
      if (last && last[1] === i) {
        last[1] = i + 1;
        last[2] = i + 1;
      } else regions.push([i, i + 1, i + 1]);
    }
  } else {
    let start = 0;
    while (start < Math.min(a.length, b.length) && a[start] === b[start]) start += 1;
    let tail = 0;
    while (
      tail < Math.min(a.length, b.length) - start &&
      a[a.length - 1 - tail] === b[b.length - 1 - tail]
    ) {
      tail += 1;
    }
    regions.push([start, a.length - tail, b.length - tail]);
  }

  const lines: string[] = [];
  let index = 0;
  while (index < regions.length) {
    // Regions whose context would touch share one hunk.
    let last = index;
    while (last + 1 < regions.length && regions[last + 1]![0] - regions[last]![1] <= 2 * CONTEXT) {
      last += 1;
    }
    const first = regions[index]!;
    const end = regions[last]!;
    const from = Math.max(0, first[0] - CONTEXT);
    const toA = Math.min(a.length, end[1] + CONTEXT);
    const shift = end[2] - end[1];
    const body: string[] = [];
    let cursor = from;
    for (const [start, endA, endB] of regions.slice(index, last + 1)) {
      for (; cursor < start; cursor += 1) body.push(` ${a[cursor]}`);
      body.push(...a.slice(start, endA).map((line) => `-${line}`));
      body.push(...b.slice(start, endB).map((line) => `+${line}`));
      cursor = endA;
    }
    for (; cursor < toA; cursor += 1) body.push(` ${a[cursor]}`);
    lines.push(`@@ -${from + 1},${toA - from} +${from + 1},${toA - from + shift} @@`, ...body);
    index = last + 1;
  }
  return lines;
}
