import type {
  NightshiftModelSize,
  NightshiftModelsState,
  NightshiftModelVersion,
} from "@t3tools/contracts";
import { composeModelPrompt } from "@t3tools/shared/nightshift/models";

export type ModelEntry = NightshiftModelsState["models"][number];

/** Which state the Models tab shows. */
export const modelsTabView = (models: NightshiftModelsState | undefined) =>
  !models?.sandbox ? "no-sandbox" : models.models.length === 0 ? "empty" : "library";

/** The version in use, or the newest one shown when the one in use is not loaded. */
export const currentVersion = (entry: ModelEntry): NightshiftModelVersion | undefined =>
  entry.versions.find((version) => version.version === entry.model.currentVersion) ??
  entry.versions[0];

/** The prompt a change sends: the version's base and changes plus the new one, as the server composes it. */
export const changedPrompt = (version: NightshiftModelVersion, change: string, art: string) =>
  composeModelPrompt(version.basePrompt, [...version.changes, change.trim()], art);

/** A mesh's size from three text fields: absent when all are empty, null when any is not a size. */
export function parseSize(x: string, y: string, z: string): NightshiftModelSize | undefined | null {
  if ([x, y, z].every((value) => value.trim() === "")) return undefined;
  const [sx, sy, sz] = [x, y, z].map((value) => Number(value.trim()));
  const valid = (side: number | undefined) =>
    side !== undefined && Number.isFinite(side) && side >= 0.05 && side <= 2048;
  return valid(sx) && valid(sy) && valid(sz) ? { x: sx!, y: sy!, z: sz! } : null;
}

/** Max triangles from a text field: absent when empty, null outside 12 to 20000. */
export function parseTriangles(value: string): number | undefined | null {
  if (value.trim() === "") return undefined;
  const count = Number(value.trim());
  return Number.isInteger(count) && count >= 12 && count <= 20000 ? count : null;
}

/** How many procedural versions are ready, found in the sandbox, and still without their own spot. */
export const versionsWithoutSpot = (models: NightshiftModelsState) =>
  models.models
    .filter((entry) => entry.model.kind === "procedural")
    .flatMap((entry) => entry.versions)
    .filter(
      (version) =>
        version.state === "ready" &&
        version.instancePath !== undefined &&
        version.pad === undefined,
    ).length;
