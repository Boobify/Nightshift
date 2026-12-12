import type { NightshiftCheckRule, NightshiftScene } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { runChecks } from "../checks.ts";
import { fiveJewelSampleScene } from "../fixtures/fiveJewel.ts";
import { fastestRoute } from "../route.ts";
import { meetsTarget } from "./common.ts";

const scene = fiveJewelSampleScene({ sceneId: "five", capturedAt: "2026-12-12T00:00:00Z" });
const rule = (params: NightshiftCheckRule["params"]): NightshiftCheckRule => ({
  id: "pair-escape",
  kind: "pair-escape",
  title: "Two-jewel escape",
  designGoal: { text: "60–90 seconds" },
  params,
  enabled: true,
});
let count = 0;
const context = { now: "2026-12-12T00:00:01Z", newId: () => `run-${++count}` };
const run = (target: NightshiftCheckRule["params"], on: NightshiftScene = scene) =>
  runChecks(on, [rule(target)], context);

const leg = (from: string, to: string) => fastestRoute(scene, from, to)!.seconds;

describe("pair-escape", () => {
  it("runs every unordered pair in both orders, each summing its legs and both pickups", () => {
    const runs = run({ minimumSeconds: 60, maximumSeconds: 90 });
    expect(runs).toHaveLength(20);
    expect(new Set(runs.map((r) => r.variant)).size).toBe(20);
    for (const r of runs) {
      const [first, second] = r.variant!.split("->") as [string, string];
      expect(r.subjectId).toBe(first);
      expect(r.value).toBeCloseTo(
        leg("spawn", first) + leg(first, second) + leg(second, "van") + 2 + 2,
        9,
      );
      expect(r).toMatchObject({
        method: "simulated",
        estimateKind: "navigable-estimate",
        units: "s",
        target: { op: "between", value: 60, max: 90 },
        recordedBy: "rule",
      });
      expect(r.route?.[0]).toBe("spawn");
      expect(r.route?.at(-1)).toBe("van");
      expect(r.summary).toContain(`spawn → the ${first} jewel → the ${second} jewel → van`);
      expect(r.state).toBe(r.value! >= 60 && r.value! <= 90 ? "pass" : "fail");
    }
    // The sample is built so that some orders miss the window and some meet it.
    expect(runs.some((r) => r.state === "fail")).toBe(true);
    expect(runs.some((r) => r.state === "pass")).toBe(true);
    // The two orders of a pair differ.
    const byVariant = new Map(runs.map((r) => [r.variant, r.value]));
    expect(byVariant.get("west->north")).not.toBeCloseTo(byVariant.get("north->west")!, 3);
  });

  it("includes both ends of a between target", () => {
    const target = { op: "between", value: 60, max: 90 } as const;
    expect([59.999, 60, 75, 90, 90.001].map((v) => meetsTarget(v, target))).toEqual([
      false,
      true,
      true,
      true,
      false,
    ]);
    // A window that ends exactly at an order's time still passes it.
    const value = run({})[0]!.value!;
    const exact = run({ minimumSeconds: 0, maximumSeconds: value })[0]!;
    expect(exact.state).toBe("pass");
    expect(run({ minimumSeconds: value + 1e-9, maximumSeconds: 1000 })[0]!.state).toBe("fail");
  });

  it("measures but does not judge without a target", () => {
    const [first] = run({});
    expect(first).toMatchObject({ state: "unknown", missing: [expect.stringContaining("target")] });
    expect(first?.value).toBeGreaterThan(0);
    expect(first).not.toHaveProperty("target");
  });

  it("is one unknown run saying exactly what is missing", () => {
    const noVan = { ...scene, objects: scene.objects.filter((o) => o.role !== "van") };
    expect(run({ minimumSeconds: 60, maximumSeconds: 90 }, noVan)).toEqual([
      expect.objectContaining({
        state: "unknown",
        missing: ["No van in this scene: mark the escape point with the role van"],
      }),
    ]);
    const oneJewel = {
      ...scene,
      objects: scene.objects.filter((o) => o.role !== "jewel" || o.id === "east"),
    };
    expect(run({}, oneJewel)[0]?.missing).toEqual(["Fewer than two jewels in this scene"]);
    expect(run({}, { ...scene, edges: [] })[0]?.missing).toEqual([
      "No walkable graph: the scene has no edges to route on",
    ]);
  });

  it("refuses to enumerate pairs above 12 jewels", () => {
    const jewel = scene.objects.find((o) => o.role === "jewel")!;
    const many = {
      ...scene,
      objects: [
        ...scene.objects,
        ...Array.from({ length: 8 }, (_, i) => ({
          ...jewel,
          id: `extra-${i}`,
          name: `extra ${i}`,
        })),
      ],
    };
    expect(run({}, many)).toEqual([
      expect.objectContaining({
        state: "unknown",
        missing: ["Too many jewels to enumerate pairs (limit 12)"],
      }),
    ]);
  });
});
