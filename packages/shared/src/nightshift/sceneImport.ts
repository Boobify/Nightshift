import {
  NIGHTSHIFT_SCHEMA_VERSION,
  NightshiftChangeRecord,
  NightshiftCheckRule,
  NightshiftCheckRun,
  NightshiftProjectConfig,
  NightshiftScene,
  type NightshiftSceneChange,
} from "@t3tools/contracts";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { firstIssue, sceneFromFixture } from "./fixture.ts";

const decodeScene = Schema.decodeUnknownExit(NightshiftScene);

/** What `exportProject` writes to `nightshift-export.json`. */
const ProjectExport = Schema.Struct({
  schemaVersion: Schema.Literal(NIGHTSHIFT_SCHEMA_VERSION),
  exportedAt: Schema.String,
  config: NightshiftProjectConfig,
  rules: Schema.Array(NightshiftCheckRule),
  scene: Schema.NullOr(NightshiftScene),
  runs: Schema.Array(NightshiftCheckRun),
  changes: Schema.Array(NightshiftChangeRecord),
});
export type NightshiftProjectExport = typeof ProjectExport.Type;
const decodeExport = Schema.decodeUnknownExit(ProjectExport);

/** What the schema cannot say about a scene: ids are unique and every edge joins two objects. */
export function sceneProblem(scene: Pick<NightshiftScene, "objects" | "edges">): string | null {
  const ids = new Set<string>();
  for (const object of scene.objects) {
    if (ids.has(object.id)) return `Object id "${object.id.slice(0, 128)}" is used twice`;
    ids.add(object.id);
  }
  const edge = scene.edges.find((e) => !ids.has(e.from) || !ids.has(e.to));
  return edge ? `Edge ${edge.from} - ${edge.to} names an object that is not in the scene` : null;
}

export type SceneImport =
  | {
      readonly scene: NightshiftScene;
      /** Only a fixture carries rules. */
      readonly rules: NightshiftCheckRule[] | null;
      readonly proposedChange: NightshiftSceneChange | null;
    }
  /** A whole project, as `exportProject` wrote it. */
  | { readonly export: NightshiftProjectExport };

/**
 * Reads pasted or uploaded text as a `NightshiftScene`, the kit's fixture format or a Nightshift
 * export. The text is data: it is decoded, never evaluated. The failure is the first problem, as
 * one line.
 */
export function decodeSceneImport(
  text: string,
  options: { readonly fixtureSceneId: string; readonly capturedAt: string },
): Result.Result<SceneImport, string> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return Result.fail("The text is not valid JSON.");
  }
  if (typeof json === "object" && json !== null && "exportedAt" in json && "config" in json) {
    const decoded = decodeExport(json);
    if (Exit.isFailure(decoded)) return Result.fail(firstIssue(decoded.cause));
    const problem = decoded.value.scene ? sceneProblem(decoded.value.scene) : null;
    if (problem) return Result.fail(problem);
    return Result.succeed({ export: decoded.value });
  }
  if (typeof json === "object" && json !== null && "kind" in json) {
    const fixture = sceneFromFixture(json, {
      sceneId: options.fixtureSceneId,
      capturedAt: options.capturedAt,
    });
    if (Result.isFailure(fixture)) return Result.fail(fixture.failure.reason);
    // The kit's synthetic fixture stays a fixture: sample data whose proposed change can be applied.
    const { scene, rules, proposedChange } = fixture.success;
    return Result.succeed({ scene, rules, proposedChange });
  }
  const decoded = decodeScene(json);
  if (Exit.isFailure(decoded)) return Result.fail(firstIssue(decoded.cause));
  const problem = sceneProblem(decoded.value);
  if (problem) return Result.fail(problem);
  return Result.succeed({
    scene: { ...decoded.value, source: "manual-import" },
    rules: null,
    proposedChange: null,
  });
}
