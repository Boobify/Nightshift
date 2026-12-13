import type { NightshiftCapabilityRow, NightshiftStudioCapability } from "@t3tools/contracts";

export const CONSOLE_TOOL = "get_console_output";
/** Input `{ query, studio_id }`; answers matching script lines, at most 50. */
export const GREP_TOOL = "script_grep";

/** The only Studio tools Nightshift itself ever calls. */
export const STUDIO_READ_TOOLS = [
  "list_roblox_studios",
  "list_roblox_skills",
  "get_studio_state",
  "search_game_tree",
  "inspect_instance",
  "script_search",
  // Searched for launch readiness API names when the project has no Luau files on disk.
  GREP_TOOL,
  // Only read for the bound session while a playtest records.
  CONSOLE_TOOL,
  // Moves only Studio's temporary capture camera; Edit mode only.
  "screen_capture",
];

/**
 * The only Studio tools that write, and only ever to the project's sandbox place, never through
 * the read path. Kept apart from `STUDIO_READ_TOOLS`; nothing else is ever written.
 */
export const STUDIO_SANDBOX_WRITE_TOOLS = [
  "generate_procedural_model",
  "generate_mesh",
  "generate_texture",
  "wait_job_finished",
];

const MAX_TOOLS_PER_ROW = 20;

const AGENT_NOTE =
  "The Studio MCP server has it; ask an agent session to use it and import the result.";

// native: Nightshift calls these itself. agent: present on the server, used only by an agent.
const TABLE: ReadonlyArray<{
  readonly capability: NightshiftStudioCapability;
  readonly native?: ReadonlyArray<string>;
  /** The native calls whose success verifies the row; defaults to any native tool. */
  readonly verifiedBy?: ReadonlyArray<string>;
  readonly agent?: ReadonlyArray<string> | RegExp;
  readonly otherwise: "manual" | "unsupported";
  readonly note: string;
}> = [
  {
    capability: "reading",
    native: ["search_game_tree", "inspect_instance", "get_studio_state"],
    // Reading the mode alone proves nothing about reading the place.
    verifiedBy: ["search_game_tree", "inspect_instance"],
    otherwise: "unsupported",
    note: "Reads the instance tree and positions of the bound place, without changing it.",
  },
  {
    capability: "selection",
    agent: /select/i,
    otherwise: "unsupported",
    note: "No tool on this Studio MCP server selects an instance.",
  },
  {
    capability: "script inspection",
    native: ["script_search", GREP_TOOL],
    agent: ["script_read"],
    otherwise: "manual",
    note: "Finds scripts by name and searches their source for launch readiness API names; reading whole scripts is left to an agent.",
  },
  {
    capability: "screenshots",
    native: ["screen_capture"],
    agent: ["video_capture", "capture_plugin_gui"],
    otherwise: "manual",
    note: "Takes top-down and angled pictures of the bound place in Edit mode; only Studio's temporary capture camera moves.",
  },
  {
    capability: "play control",
    agent: ["start_stop_play"],
    otherwise: "manual",
    note: "Start and stop Play in Studio yourself.",
  },
  {
    capability: "multiplayer",
    agent: /multiplayer|server_test/i,
    otherwise: "manual",
    note: "Run a local server test in Studio and attach what you saw.",
  },
  {
    capability: "device and network simulation",
    agent: ["execute_luau"],
    otherwise: "manual",
    note: "Use Studio's device and network simulators and attach what you saw.",
  },
  {
    capability: "profiling",
    agent: ["execute_luau"],
    otherwise: "manual",
    note: "Use the MicroProfiler in Studio and attach the capture.",
  },
  {
    capability: "saving",
    agent: ["save_place"],
    otherwise: "manual",
    note: "Save the place in Studio yourself.",
  },
  {
    capability: "undo",
    agent: /undo/i,
    otherwise: "unsupported",
    note: "No tool on this Studio MCP server undoes a change.",
  },
];

/** Derives the matrix from the tools a live server listed; null means not connected. */
export function capabilityRows(
  discovered: ReadonlyArray<string> | null,
  succeeded: ReadonlySet<string>,
): NightshiftCapabilityRow[] {
  return TABLE.map((row): NightshiftCapabilityRow => {
    if (discovered === null) {
      return {
        capability: row.capability,
        support: "unknown",
        tools: [],
        verified: false,
        note: "Unknown until connected.",
      };
    }
    const native = (row.native ?? []).filter((tool) => discovered.includes(tool));
    if (native.length > 0) {
      return {
        capability: row.capability,
        support: "native",
        tools: native,
        verified: (row.verifiedBy ?? native).some((tool) => succeeded.has(tool)),
        note: row.note,
      };
    }
    const { agent } = row;
    // A long or hostile tool list cannot push a row past the schema's bounds.
    const agentTools = discovered
      .filter((tool) => (agent instanceof RegExp ? agent.test(tool) : (agent ?? []).includes(tool)))
      .slice(0, MAX_TOOLS_PER_ROW)
      .map((tool) => tool.slice(0, 256));
    return agentTools.length > 0
      ? {
          capability: row.capability,
          support: "agent",
          tools: agentTools,
          verified: false,
          note: AGENT_NOTE,
        }
      : {
          capability: row.capability,
          support: row.otherwise,
          tools: [],
          verified: false,
          note: row.note,
        };
  });
}
