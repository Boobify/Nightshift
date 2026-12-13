// Test-only stand-in for the Studio MCP server: `node fakeStudioMcp.mjs <scenario.json>`, re-read per request.
// Keys: tools, studios, states/console/trees/instances[studioId], grep[query], image ("jpeg" | "png" | "blank"), log, exitOn { tool, after },
// swapStudiosAfter { tool, studios }, hangOn, oversizeOn, errorOn + errorText (isError text), raw[tool] (reply text as is),
// treeLimit, generateReply, waitReplies (one per wait), fixedScripts { kind: { head, tail } }, pathStatuses, digest.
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
// Where the arrange script moved each generation, so inspect_instance reports the new pivot.
const moved = new Map();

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

// The kind and payload of a fixed script: one known head and tail around one long-bracket JSON
// payload. Anything else is refused, as the real tool would run it.
function fixedScript(current, code) {
  for (const [kind, parts] of Object.entries(current.fixedScripts ?? {})) {
    if (typeof code !== "string" || !code.startsWith(parts.head) || !code.endsWith(parts.tail)) {
      continue;
    }
    const literal = /^\[(=*)\[([\s\S]*)\]\1\]$/.exec(
      code.slice(parts.head.length, code.length - parts.tail.length),
    );
    if (!literal || literal[2].includes(`]${literal[1]}]`)) continue;
    try {
      const payload = JSON.parse(literal[2]);
      const valid =
        kind === "paths"
          ? Array.isArray(payload.pairs) &&
            payload.pairs.every((pair) => pair.length === 6 && pair.every(Number.isFinite))
          : typeof payload.name === "string" &&
            typeof payload.generationId === "string" &&
            Number.isFinite(payload.x) &&
            Number.isFinite(payload.z);
      if (valid) return { kind, payload };
    } catch {}
  }
  return null;
}

const vector = (text) => String(text).split(",").map(Number);

function runFixed(current, studio, { kind, payload }) {
  if (kind === "paths") {
    // Each path goes straight there, with a detour a quarter as long again.
    const paths = payload.pairs.map((pair, i) => {
      const status = current.pathStatuses?.[i] ?? "Success";
      if (status !== "Success") return { status };
      const length = Math.hypot(pair[3] - pair[0], pair[4] - pair[1], pair[5] - pair[2]) * 1.25;
      return {
        status,
        length,
        waypoints: [
          [pair[0], pair[1], pair[2], "Walk"],
          [pair[3], pair[4], pair[5], "Walk"],
        ],
      };
    });
    const digest = current.digest ?? "12-0000abcd-0000ef01";
    const reply = { parts: Number(digest.split("-")[0]), digest, paths };
    return `NS_PATHS_BEGIN${JSON.stringify(reply)}NS_PATHS_END`;
  }
  const candidates = [
    ...Object.values(current.instances?.[studio] ?? {}),
    LANTERN_INSTANCE,
  ].flatMap((found) => found.matches ?? [found]);
  const target = candidates.find(
    (found) =>
      found.path === `Workspace.${payload.name}` &&
      found.attributes?.RBX_AI_GENERATION_ID === payload.generationId,
  );
  if (!target) return `NS_ARRANGE_BEGIN${JSON.stringify({ found: false })}NS_ARRANGE_END`;
  const [, y] = vector(target.properties["WorldPivot.Position"]);
  moved.set(payload.generationId, `${payload.x}, ${y}, ${payload.z}`);
  const size = vector(target.properties.Size ?? "1, 1, 1");
  const result = {
    found: true,
    pivot: [payload.x, y, payload.z],
    center: [payload.x, y, payload.z],
    size,
  };
  return `NS_ARRANGE_BEGIN${JSON.stringify(result)}NS_ARRANGE_END`;
}

// An instance the arrange script moved reports its new pivot.
const atMovedPivot = (found) => {
  const at = moved.get(found.attributes?.RBX_AI_GENERATION_ID);
  return at ? { ...found, properties: { ...found.properties, "WorldPivot.Position": at } } : found;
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
      if (!found) return { content: [{ type: "text", text: "Instance not found" }], isError: true };
      return json(
        found.matches
          ? { ...found, matches: found.matches.map(atMovedPivot) }
          : atMovedPivot(found),
      );
    }
    case "execute_luau": {
      const script = fixedScript(current, args?.code);
      if (!script || args?.datamodel_type !== "Edit") {
        return {
          content: [{ type: "text", text: "Rejected: not a Nightshift script" }],
          isError: true,
        };
      }
      return text(runFixed(current, studio, script));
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
