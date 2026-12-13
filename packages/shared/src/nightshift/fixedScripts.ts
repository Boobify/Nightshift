import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

/**
 * The only Luau Nightshift ever sends to Studio's `execute_luau`: two constant scripts, each with
 * one JSON payload built from schema-checked data and embedded as a Luau long-bracket string.
 * Nothing else is ever substituted. The server, the transport and the tests all use this module.
 */

export const EXECUTE_LUAU = "execute_luau";
/** The input field `execute_luau` reads the source from, as its tool schema names it. */
export const LUAU_CODE_FIELD = "code";

export type FixedScriptKind = "paths" | "arrange";

const PAYLOAD_MARK = "local PAYLOAD = ";

const PATHS_HEAD = `-- Nightshift: measure paths (fixed script; only the JSON payload below changes).
-- Reads the map and computes paths. It creates, changes and saves nothing in the place.
local HttpService = game:GetService("HttpService")
local PathfindingService = game:GetService("PathfindingService")
${PAYLOAD_MARK}`;

const PATHS_TAIL = `
local input = HttpService:JSONDecode(PAYLOAD)
local MAX_WAYPOINTS = 200
local TIME_BUDGET = 6
local started = os.clock()

local function round(n)
	return math.floor(n * 10 + 0.5)
end

-- A coarse digest of every part that can collide, so a later run can tell walls changed.
local count, sum, mix = 0, 0, 0
for _, item in workspace:GetDescendants() do
	if item:IsA("BasePart") and item.CanCollide then
		local p, s = item.Position, item.Size
		local h = (round(p.X) * 73856093 + round(p.Y) * 19349663 + round(p.Z) * 83492791
			+ round(s.X) * 2654435761 + round(s.Y) * 97 + round(s.Z) * 31) % 4294967296
		count += 1
		sum = (sum + h) % 4294967296
		mix = bit32.bxor(mix, h)
	end
end

local paths = {}
for index, pair in input.pairs do
	if os.clock() - started > TIME_BUDGET then
		paths[index] = { status = "Skipped" }
		continue
	end
	local path = PathfindingService:CreatePath({
		AgentRadius = input.agentRadius,
		AgentHeight = input.agentHeight,
		AgentCanJump = true,
	})
	local from = Vector3.new(pair[1], pair[2], pair[3])
	local to = Vector3.new(pair[4], pair[5], pair[6])
	local ok, err = pcall(function()
		path:ComputeAsync(from, to)
	end)
	if not ok then
		paths[index] = { status = "Error", error = string.sub(tostring(err), 1, 200) }
	elseif path.Status ~= Enum.PathStatus.Success then
		paths[index] = { status = path.Status.Name }
	else
		local points, length, last = {}, 0, nil
		for i, waypoint in path:GetWaypoints() do
			local at = waypoint.Position
			if last then
				length += (at - last).Magnitude
			end
			last = at
			if i <= MAX_WAYPOINTS then
				table.insert(points, { at.X, at.Y, at.Z, waypoint.Action.Name })
			end
		end
		paths[index] = { status = "Success", length = length, waypoints = points }
	end
end

local digest = string.format("%d-%08x-%08x", count, sum, mix)
local reply = HttpService:JSONEncode({ parts = count, digest = digest, paths = paths })
return "NS_PATHS_" .. "BEGIN" .. reply .. "NS_PATHS_" .. "END"
`;

const ARRANGE_HEAD = `-- Nightshift: give a generated model its own spot (fixed script; only the JSON payload changes).
-- Moves one model in the sandbox place, keeping its height and rotation. It touches nothing else.
local HttpService = game:GetService("HttpService")
${PAYLOAD_MARK}`;

const ARRANGE_TAIL = `
local input = HttpService:JSONDecode(PAYLOAD)
local target = nil
for _, child in workspace:GetChildren() do
	if child.Name == input.name and child:GetAttribute("RBX_AI_GENERATION_ID") == input.generationId then
		target = child
		break
	end
end

local result = { found = false }
if target and target:IsA("Model") then
	local pivot = target:GetPivot()
	target:PivotTo(CFrame.new(input.x, pivot.Position.Y, input.z) * pivot.Rotation)
	local box, size = target:GetBoundingBox()
	local moved = target:GetPivot().Position
	result = {
		found = true,
		pivot = { moved.X, moved.Y, moved.Z },
		center = { box.Position.X, box.Position.Y, box.Position.Z },
		size = { size.X, size.Y, size.Z },
	}
end

return "NS_ARRANGE_" .. "BEGIN" .. HttpService:JSONEncode(result) .. "NS_ARRANGE_" .. "END"
`;

const SCRIPTS = {
  paths: { head: PATHS_HEAD, tail: PATHS_TAIL, sentinel: "NS_PATHS_" },
  arrange: { head: ARRANGE_HEAD, tail: ARRANGE_TAIL, sentinel: "NS_ARRANGE_" },
} as const satisfies Record<FixedScriptKind, unknown>;

/** Both constant halves of a script, for a test stand-in that recognises exactly these. */
export const fixedScriptParts = (kind: FixedScriptKind) => ({
  head: SCRIPTS[kind].head,
  tail: SCRIPTS[kind].tail,
});

/** The script as shown to the owner, with the payload's place marked. */
export const fixedScriptText = (kind: FixedScriptKind) =>
  `${SCRIPTS[kind].head}[[ <JSON written by Nightshift> ]]${SCRIPTS[kind].tail}`;

export const PATH_LIMITS = {
  maxPairs: 64,
  maxWaypoints: 200,
  agentRadius: { min: 0.5, max: 10, default: 2 },
  agentHeight: { min: 1, max: 20, default: 5 },
  // Coordinates further out than this are refused rather than sent.
  maxCoordinate: 1_000_000,
  maxReplyChars: 1_000_000,
} as const;

const Coordinate = Schema.Finite.check(
  Schema.isBetween({ minimum: -PATH_LIMITS.maxCoordinate, maximum: PATH_LIMITS.maxCoordinate }),
);
const between = (range: { readonly min: number; readonly max: number }) =>
  Schema.Finite.check(Schema.isBetween({ minimum: range.min, maximum: range.max }));

const PathsPayload = Schema.Struct({
  pairs: Schema.Array(
    Schema.Tuple([Coordinate, Coordinate, Coordinate, Coordinate, Coordinate, Coordinate]),
  ).check(Schema.isMaxLength(PATH_LIMITS.maxPairs)),
  agentRadius: between(PATH_LIMITS.agentRadius),
  agentHeight: between(PATH_LIMITS.agentHeight),
});
export type PathsPayload = typeof PathsPayload.Type;

export const GENERATION_NAME = /^[A-Za-z0-9_-]{1,100}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ArrangePayload = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(GENERATION_NAME)),
  generationId: Schema.String.check(Schema.isPattern(UUID)),
  x: Coordinate,
  z: Coordinate,
});
export type ArrangePayload = typeof ArrangePayload.Type;

type Payloads = { readonly paths: PathsPayload; readonly arrange: ArrangePayload };
type Payload<K extends FixedScriptKind> = Payloads[K];

const strict = { onExcessProperty: "error" } as const;
// Payloads are checked as untrusted input too: the transport re-reads them from the code.
const decodePayload: {
  readonly [K in FixedScriptKind]: (input: unknown) => Exit.Exit<Payloads[K], unknown>;
} = {
  paths: Schema.decodeUnknownExit(PathsPayload, strict),
  arrange: Schema.decodeUnknownExit(ArrangePayload, strict),
};

/**
 * `text` as a Luau long-bracket string `[==[...]==]`, at the lowest level whose closing bracket
 * first appears right after the text, so Luau reads back exactly `text`. Null if none fits.
 */
export function longBracket(text: string): string | null {
  // Luau drops a newline right after the opening bracket.
  if (text.startsWith("\n") || text.startsWith("\r")) return null;
  for (let level = 0; level <= 32; level++) {
    const close = `]${"=".repeat(level)}]`;
    if (`${text}${close}`.indexOf(close) === text.length) {
      return `[${"=".repeat(level)}[${text}${close}`;
    }
  }
  return null;
}

/** The source for one fixed script with its payload, or why the payload is refused. */
export function buildFixedScript<K extends FixedScriptKind>(
  kind: K,
  payload: Payload<K>,
): { readonly code: string } | { readonly error: string } {
  const decoded = (decodePayload[kind] as (input: unknown) => Exit.Exit<Payload<K>, unknown>)(
    payload,
  );
  if (Exit.isFailure(decoded)) return { error: `The ${kind} script's input is not valid.` };
  const literal = longBracket(JSON.stringify(decoded.value));
  if (literal === null) return { error: `The ${kind} script's input cannot be embedded.` };
  return { code: `${SCRIPTS[kind].head}${literal}${SCRIPTS[kind].tail}` };
}

const LONG_BRACKET = /^\[(=*)\[([\s\S]*)\]\1\]$/;

/**
 * The kind of fixed script `code` is, or null: it must be exactly one constant script around one
 * long-bracket payload that decodes, and rebuilding it from that payload must give `code` again.
 */
export function fixedScriptKind(code: string): FixedScriptKind | null {
  for (const kind of Object.keys(SCRIPTS) as FixedScriptKind[]) {
    const { head, tail } = SCRIPTS[kind];
    if (code.length < head.length + tail.length) continue;
    if (!code.startsWith(head) || !code.endsWith(tail)) continue;
    const literal = LONG_BRACKET.exec(code.slice(head.length, code.length - tail.length));
    if (!literal) continue;
    let value: unknown;
    try {
      value = JSON.parse(literal[2]!);
    } catch {
      continue;
    }
    const rebuilt = buildFixedScript(kind, value as never);
    if ("code" in rebuilt && rebuilt.code === code) return kind;
  }
  return null;
}

const Vector3 = Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite]);

const PathResult = Schema.Struct({
  status: Schema.String.check(Schema.isPattern(/^[A-Za-z]{1,40}$/)),
  length: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
  waypoints: Schema.optionalKey(
    Schema.Array(
      Schema.Tuple([
        Schema.Finite,
        Schema.Finite,
        Schema.Finite,
        Schema.Literals(["Walk", "Jump", "Custom"]),
      ]),
    ).check(Schema.isMaxLength(PATH_LIMITS.maxWaypoints)),
  ),
  error: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
});
export type PathResult = typeof PathResult.Type;

const PathsReply = Schema.Struct({
  parts: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  digest: Schema.String.check(Schema.isPattern(/^[0-9]{1,9}-[0-9a-f]{8}-[0-9a-f]{8}$/)),
  paths: Schema.Array(PathResult).check(Schema.isMaxLength(PATH_LIMITS.maxPairs)),
});
export type PathsReply = typeof PathsReply.Type;

const ArrangeReply = Schema.Struct({
  found: Schema.Boolean,
  pivot: Schema.optionalKey(Vector3),
  center: Schema.optionalKey(Vector3),
  size: Schema.optionalKey(
    Schema.Tuple([
      Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
      Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
      Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
    ]),
  ),
});
export type ArrangeReply = typeof ArrangeReply.Type;

type Replies = { readonly paths: PathsReply; readonly arrange: ArrangeReply };
type Reply<K extends FixedScriptKind> = Replies[K];
const decodeReply: {
  readonly [K in FixedScriptKind]: (input: unknown) => Exit.Exit<Replies[K], unknown>;
} = {
  paths: Schema.decodeUnknownExit(PathsReply, strict),
  arrange: Schema.decodeUnknownExit(ArrangeReply, strict),
};

const count = (text: string, part: string) => text.split(part).length - 1;

/**
 * Reads a fixed script's reply: exactly one `NS_<KIND>_BEGIN<json>NS_<KIND>_END`, anywhere in
 * Studio's text, with JSON that decodes strictly. Anything else is a reason, never a value.
 */
export function parseFixedReply<K extends FixedScriptKind>(
  kind: K,
  text: string,
): { readonly value: Reply<K> } | { readonly error: string } {
  if (text.length > PATH_LIMITS.maxReplyChars) return { error: "the reply was too large" };
  const begin = `${SCRIPTS[kind].sentinel}BEGIN`;
  const end = `${SCRIPTS[kind].sentinel}END`;
  if (count(text, begin) !== 1 || count(text, end) !== 1) {
    return { error: "it did not hold exactly one result from Nightshift's script" };
  }
  const start = text.indexOf(begin) + begin.length;
  const stop = text.indexOf(end);
  if (stop < start) return { error: "its result markers were out of order" };
  let value: unknown;
  try {
    value = JSON.parse(text.slice(start, stop));
  } catch {
    return { error: "the result was not JSON" };
  }
  const decoded = (decodeReply[kind] as (input: unknown) => Exit.Exit<Reply<K>, unknown>)(value);
  return Exit.isSuccess(decoded)
    ? { value: decoded.value }
    : { error: "the result did not have the fields Nightshift reads" };
}

/** Where pad `slot` is in the sandbox: rows of 8, 40 studs apart, clear of the spawn at the origin. */
export const padPosition = (slot: number) => ({
  x: 60 + 40 * (slot % 8),
  z: 40 * Math.floor(slot / 8),
});
