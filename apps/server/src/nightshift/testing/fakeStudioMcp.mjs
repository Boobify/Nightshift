// Test-only stand-in for the Studio MCP server: `node fakeStudioMcp.mjs <scenario.json>`, re-read per request.
// Keys: tools, studios, states/console/trees/instances[studioId], grep[query], image ("jpeg" | "png"), log, exitOn { tool, after },
// swapStudiosAfter { tool, studios }, hangOn, oversizeOn, errorOn + errorText (isError text), raw[tool] (reply text as is),
// treeLimit (see treeReply), generateReply (a job id by default), waitReplies (one per wait, last repeats).
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

const scenarioPath = process.argv[2];
const scenario = () => JSON.parse(NodeFS.readFileSync(scenarioPath, "utf8"));
const counts = new Map();
// Set by swapStudiosAfter: what list_roblox_studios answers from then on, in this process.
let swappedStudios = null;
let jobs = 0;
const waits = new Map();

// A real 8x4 baseline JPEG and a 1x1 PNG.
const JPEG_8X4 =
  "/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAEAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAB//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ALoAfAr/2Q==";
const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const text = (value) => ({ content: [{ type: "text", text: value }] });
const json = (value) => text(JSON.stringify(value));

// As the live server: the root row first, rows at the depth limit count their children, and a
// reply over the limit starts with a note paragraph. Depth is counted in dots, so test names have none.
function treeReply(current, rows, args) {
  if (!current.treeLimit) return json(rows);
  const path = args?.path ?? "Workspace";
  const maxDepth = args?.max_depth ?? 10;
  const depthOf = (fullPath) => fullPath.split(".").length;
  const childrenOf = (fullPath) =>
    rows.filter(
      (row) =>
        row.fullPath.startsWith(`${fullPath}.`) && depthOf(row.fullPath) === depthOf(fullPath) + 1,
    ).length;
  const out = rows
    .filter((row) => row.fullPath === path || row.fullPath.startsWith(`${path}.`))
    .filter((row) => depthOf(row.fullPath) - depthOf(path) <= maxDepth)
    .map((row) => {
      const children = childrenOf(row.fullPath);
      return depthOf(row.fullPath) - depthOf(path) === maxDepth && children > 0
        ? { ...row, unexploredChildCount: children, childSummary: `${children} children` }
        : row;
    });
  const limit = Math.min(args?.head_limit ?? 5000, current.treeLimit);
  return out.length > limit
    ? text(
        [
          `Note: Output limited to ${limit} nodes (results truncated)`,
          "",
          JSON.stringify(out.slice(0, limit)),
        ].join("\n"),
      )
    : json(out);
}

function toolResult(current, name, args) {
  const studio = args?.studio_id;
  switch (name) {
    case "list_roblox_studios":
      return json({ studios: swappedStudios ?? current.studios ?? [] });
    case "get_studio_state":
      // The real server answers in plain text, not JSON.
      return text(current.states?.[studio] ?? "");
    case "get_console_output":
      return text(current.console?.[studio] ?? "");
    case "script_grep":
      return text(current.grep?.[args?.query] ?? "");
    case "search_game_tree":
      return treeReply(current, current.trees?.[studio] ?? [], args);
    case "screen_capture":
      // Image content as Studio sends it; `image: "png"` answers with a PNG instead of a JPEG.
      return {
        content: [
          current.image === "png"
            ? { type: "image", data: PNG_1X1, mimeType: "image/png" }
            : { type: "image", data: JPEG_8X4, mimeType: "image/jpeg" },
        ],
      };
    case "generate_procedural_model":
    case "generate_mesh":
    case "generate_texture":
      return text(current.generateReply ?? JSON.stringify({ jobId: `job-${++jobs}` }));
    case "wait_job_finished": {
      const replies = current.waitReplies ?? [
        "Status: Running",
        JSON.stringify({ status: "Completed", instancePath: "Workspace.Generated" }),
      ];
      const seen = waits.get(args?.jobId) ?? 0;
      waits.set(args?.jobId, seen + 1);
      return text(replies[Math.min(seen, replies.length - 1)]);
    }
    case "inspect_instance": {
      const found = current.instances?.[studio]?.[args?.path];
      return found
        ? json(found)
        : { content: [{ type: "text", text: "Instance not found" }], isError: true };
    }
    default:
      return { content: [{ type: "text", text: `Unknown tool ${name}` }], isError: true };
  }
}

NodeReadline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  const current = scenario();
  if (current.log) NodeFS.appendFileSync(current.log, `${line}\n`);
  if (message.id === undefined) return;
  const reply = (result) => send({ jsonrpc: "2.0", id: message.id, result });
  if (message.method === "initialize") {
    return reply({
      protocolVersion: message.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "fake-studio", version: "0" },
    });
  }
  if (message.method === "tools/list") {
    return reply({ tools: (current.tools ?? []).map((name) => ({ name, inputSchema: {} })) });
  }
  if (message.method !== "tools/call") {
    return send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "No method" } });
  }
  const { name, arguments: args } = message.params;
  const count = counts.get(name) ?? 0;
  counts.set(name, count + 1);
  if (current.exitOn?.tool === name && count >= (current.exitOn.after ?? 0)) process.exit(3);
  if (current.hangOn === name) return;
  if (current.oversizeOn === name) {
    return reply({ content: [{ type: "text", text: "x".repeat(3 * 1024 * 1024) }] });
  }
  if (current.errorOn === name) {
    return reply({
      content: [{ type: "text", text: current.errorText ?? "Studio said no" }],
      isError: true,
    });
  }
  if (current.raw?.[name] !== undefined) return reply(text(current.raw[name]));
  const result = toolResult(current, name, args);
  if (current.swapStudiosAfter?.tool === name) swappedStudios = current.swapStudiosAfter.studios;
  reply(result);
});
