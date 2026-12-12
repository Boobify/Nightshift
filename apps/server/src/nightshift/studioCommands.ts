import type { NightshiftCommand, NightshiftProjectConfig } from "@t3tools/contracts";
import { sceneRevision } from "@t3tools/shared/nightshift/revision";
import * as Effect from "effect/Effect";

import type * as NightshiftStore from "./NightshiftStore.ts";
import { fail } from "./NightshiftStore.ts";
import type { NightshiftStudio } from "./NightshiftStudio.ts";
import { DEFAULT_MAPPING, NightshiftRoleMapping } from "./studioScene.ts";

type StudioCommand = Extract<
  NightshiftCommand,
  {
    type: "connectStudio" | "refreshStudios" | "bindStudio" | "unbindStudio" | "captureScene";
  }
>;

export const MAPPING_FILE = "mapping.json";

/** Studio commands for one enabled project: the connection is shared, the binding is the project's. */
export const runStudioCommand = Effect.fn("NightshiftService.runStudioCommand")(function* (
  store: Effect.Success<typeof NightshiftStore.make>,
  studio: NightshiftStudio["Service"],
  root: string,
  project: NightshiftProjectConfig,
  command: StudioCommand,
  now: string,
) {
  switch (command.type) {
    case "connectStudio":
      return yield* studio.connect(command.command);
    case "refreshStudios":
      return yield* studio.refresh;
    case "bindStudio": {
      const session = yield* studio.session(command.studioId);
      return yield* store.writeJson(root, "project.json", {
        ...project,
        studioBinding: {
          studioId: session.id,
          name: session.name,
          ...(session.file === undefined ? {} : { file: session.file }),
          ...(session.placeId === undefined ? {} : { placeId: session.placeId }),
          boundAt: now,
        },
        updatedAt: now,
      } satisfies NightshiftProjectConfig);
    }
    case "unbindStudio": {
      const { studioBinding: _previous, ...rest } = project;
      return yield* store.writeJson(root, "project.json", { ...rest, updatedAt: now });
    }
    case "captureScene": {
      if (!project.studioBinding) {
        return yield* fail(
          "binding-stale",
          "No Studio session is bound to this project. Bind one first.",
        );
      }
      // A malformed mapping is listed in problems and the defaults are used instead.
      const mapping = yield* store.readJson(root, MAPPING_FILE, NightshiftRoleMapping);
      const scene = yield* studio.capture(project.studioBinding, {
        rootPath: command.rootPath ?? "Workspace",
        maxObjects: command.maxObjects ?? 300,
        mapping: mapping.value ?? DEFAULT_MAPPING,
      });
      // The previous capture is kept, never overwritten.
      const previous = yield* store.readScene(root, scene.id);
      if (previous.problem) {
        return yield* fail(
          "storage",
          `The previous capture ${previous.problem.path} could not be read, so it was not replaced.`,
        );
      }
      if (previous.value) {
        // The capture time keeps two captures of the same geometry apart.
        const capturedAt = previous.value.capturedAt.replace(/[^0-9A-Za-z]/g, "");
        yield* store.writeJson(
          root,
          `scenes/history/${scene.id}-${capturedAt}-${sceneRevision(previous.value)}.json`,
          previous.value,
        );
      }
      // Written only after a capture succeeds, so a failed one leaves the folder as it was.
      if (!mapping.value && !mapping.problem) {
        yield* store.writeJson(root, MAPPING_FILE, DEFAULT_MAPPING);
      }
      yield* store.writeJson(root, `scenes/${scene.id}.json`, scene);
      return yield* store.writeJson(root, "project.json", {
        ...project,
        activeSceneId: scene.id,
        updatedAt: now,
      } satisfies NightshiftProjectConfig);
    }
  }
});
