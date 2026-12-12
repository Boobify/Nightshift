import {
  NightshiftAgentMemory,
  NightshiftDependency,
  NightshiftObservation,
  NightshiftScene,
  NightshiftSceneChange,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as NightshiftService from "../../../nightshift/NightshiftService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    NightshiftService.NightshiftService,
  ],
};

const NightshiftStatusTool = Tool.make("nightshift_status", {
  ...shared,
  description:
    "Read this project's Nightshift state for the Roblox game: scene and revision, Studio binding and lease, top recommendations, checks, project memory, Studio pictures (file paths, numbered labels; label positions are computed, not read from Studio), sandbox models. Read before nightshift_submit.",
  parameters: Schema.Struct({
    sceneObjects: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Also list scene objects (at most 200)." }),
    ),
  }),
  success: Schema.Json,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const NightshiftSubmitTool = Tool.make("nightshift_submit", {
  ...shared,
  description:
    "Store one result in this project's Nightshift records, as data. kind scene: a scene you captured with Studio tools. observation: a check result for the current sceneRevision. proposal: a scene change for the user to review; never applied here. lease: acquire before changing the Studio place, release after. invalidate: you changed scripts or tunables; results that depend on them go stale. playtest-log: console lines for playtestId, one per line, prefixed [Server] or [Client] when known. memory: a project note; with memoryId, rewrites one of your own. A next-action or last-good-build is only proposed to the user. Never secrets or player data.",
  parameters: Schema.Struct({
    kind: Schema.Literals([
      "scene",
      "observation",
      "proposal",
      "lease",
      "invalidate",
      "playtest-log",
      "memory",
    ]),
    scene: Schema.optionalKey(NightshiftScene),
    observation: Schema.optionalKey(NightshiftObservation),
    change: Schema.optionalKey(NightshiftSceneChange),
    action: Schema.optionalKey(Schema.Literals(["acquire", "release"])),
    dependency: Schema.optionalKey(NightshiftDependency),
    reason: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4000))),
    playtestId: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
    log: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1_000_000))),
    memory: Schema.optionalKey(NightshiftAgentMemory),
  }),
  success: Schema.Struct({ message: Schema.String }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const NightshiftToolkit = Toolkit.make(NightshiftStatusTool, NightshiftSubmitTool);
