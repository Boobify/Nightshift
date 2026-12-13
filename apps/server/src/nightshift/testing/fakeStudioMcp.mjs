// Test-only stand-in for the Studio MCP server: `node fakeStudioMcp.mjs <scenario.json>`, re-read per request.
// Keys: tools, studios, states/console/trees/instances[studioId], grep[query], image ("jpeg" | "png" | "blank"), log, exitOn { tool, after },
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
// The tool each job id came from: a procedural job answers as the live server does.
const jobTools = new Map();

// A real 8x4 baseline JPEG and a 1x1 PNG.
const JPEG_8X4 =
  "/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAEAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAB//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ALoAfAr/2Q==";
const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

// A minimized Studio's frame: a JPEG header claiming 1506x764 around a few hundred bytes.
const blankJpeg = () => {
  const bytes = Buffer.from(JPEG_8X4, "base64");
  const frame = bytes.indexOf(Buffer.from([0xff, 0xc0]));
  bytes.writeUInt16BE(764, frame + 5);
  bytes.writeUInt16BE(1506, frame + 7);
  return bytes.toString("base64");
};

// The live replies for a procedural model, and inspect_instance on the instance it made.
const LANTERN = {
  generationName: "JapaneseLantern",
  generationId: "775f5d9c-d0f7-410c-aaf4-06cf0415cc8c",
  tag: "PrimitiveGen_775f5d9c-d0f7-410c-aaf4-06cf0415cc8c",
};
const LANTERN_DONE = JSON.stringify({
  status: "Completed",
  jobResult: {
    structuredContent: LANTERN,
    content: [{ text: JSON.stringify(LANTERN), type: "text" }],
    isError: false,
  },
});
const LANTERN_INSTANCE = {
  path: "Workspace.JapaneseLantern",
  name: "JapaneseLantern",
  className: "ProceduralModel",
  uniqueId: "4b1e0c55-0000-4000-8000-000000000001",
  attributes: {
    GlowColor: "1, 0.66, 0.31",
    StoneMaterial: "Concrete",
    StoneColor: "0.70, 0.72, 0.70",
    RBX_AI_GENERATED: true,
    RBX_AI_GENERATION_ID: LANTERN.generationId,
    RBX_AI_MODEL_FLOW: "procedural",
  },
  properties: { "WorldPivot.Position": "0.55, 5, 0.89", Size: "4, 10, 4" },
};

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
            : {
                type: "image",
                data: current.image === "blank" ? blankJpeg() : JPEG_8X4,
                mimeType: "image/jpeg",
              },
        ],
      };
    case "generate_procedural_model":
    case "generate_mesh":
    case "generate_texture": {
      if (current.generateReply !== undefined) return text(current.generateReply);
      const jobId = `job-${++jobs}`;
      jobTools.set(jobId, name);
      return text(JSON.stringify({ jobId }));
    }
    case "wait_job_finished": {
      const replies =
        current.waitReplies ??
        (jobTools.get(args?.jobId) === "generate_procedural_model"
          ? [
              `{"status":"Running"}Job ${args?.jobId} is still running. Call wait_job_finished again to keep waiting.`,
              LANTERN_DONE,
            ]
          : [
              "Status: Running",
              JSON.stringify({ status: "Completed", instancePath: "Workspace.Generated" }),
            ]);
      const seen = waits.get(args?.jobId) ?? 0;
      waits.set(args?.jobId, seen + 1);
      return text(replies[Math.min(seen, replies.length - 1)]);
    }
    case "inspect_instance": {
      const found =
        current.instances?.[studio]?.[args?.path] ??
        (args?.path === LANTERN_INSTANCE.path ? LANTERN_INSTANCE : undefined);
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
