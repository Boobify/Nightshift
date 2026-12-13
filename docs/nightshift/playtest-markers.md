# Playtest markers

A playtest log is the game's output. Nightshift reads numbers from it only where the game prints marker lines in a fixed form, `[NS] <event> key=value key=value ...`. From them it works out, per session, how long a new player waits for the first round, each round's length, winner and margin, close finishes, players standing still and players off the map. Without markers a session's Signals section says "No [NS] markers in this log" and nothing is measured.

Nightshift never puts this code into a place. You or an agent paste it into the game and call it where the events happen.

## Why the first round time matters

Roblox's Home recommendations weigh first-play bounce in two windows: players who leave in under 60 s, and players who leave between 61 and 180 s. In a round-based 1v1 game the time from joining to the first round starting is the number to drive down. Close finishes are the moments worth clipping and sharing.

## The convention

One event per line, printed by a server script. The line may have a prefix (Studio's `[Server]`, a time stamp), but `[NS] ` must start the line or follow a space.

| Event           | Keys (all optional)                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------ |
| `player_joined` | `player=<name>`, `entry=<immediate-play\|play-screen\|garage>`, `intro=<with-intro\|without-intro>`, `t=<s>` |
| `round_start`   | `round=<n>`, `t=<s>`                                                                                         |
| `round_end`     | `round=<n>`, `winner=<side>`, `margin=<s>`, `reason=<word>`, `t=<s>`                                         |
| `pos`           | `player=<name>`, `x=<n>`, `y=<n>`, `z=<n>`, `t=<s>`                                                          |
| `event`         | `name=<word>`, `player=<name>`, `t=<s>` (free form: `pickup`, `caught`, `grille`, ...)                       |

- `t` is seconds on the game's own clock (`workspace:GetServerTimeNow()` or `os.clock()`), and it is the time base. Use the same clock for every marker.
- Event names and keys are lower case. A value is a number (`-12`, `0.85`, at most 15 digits before the point and 9 after) or a word of 1 to 40 characters from `A-Z a-z 0-9 _ . -`. `t`, `round`, `margin`, `x`, `y` and `z` must be numbers.
- A line longer than 500 characters, a repeated key, or anything else outside this form is not a marker: it is counted ("N lines were not markers") and otherwise ignored. A well-formed line with an event name Nightshift does not know is kept as a free-form `event` under that name.
- At most 5,000 markers are read per session; past that the Signals section says so.
- `entry` and `intro` on `player_joined` give the first-session variant. Without them the first round time is not stored against a first-session rule (the session says why); the launch item still gets it.

## What Nightshift works out

- **First round time**: the first `round_start`'s `t` minus the first `player_joined`'s `t`, shown against the 60 s and 180 s windows. When either marker has no `t`, lines Nightshift read live from Studio's console use the time they were read, labelled "from log times" (to within one 2 s read; the session's first read carries no time, since it can hold lines printed before the session started). Pasted and agent-submitted lines carry the time they were submitted, so without `t` the time is unknown.
- **Rounds**: each `round_start` paired with the `round_end` of the same `round` number (or the open round when `round_end` has none): duration, winner, margin, reason.
- **Close calls**: rounds whose `margin` is under 2 s. Set `closeCallSeconds` in `.nightshift/project.json` to change it; the threshold is shown beside the count.
- **Stuck**: a player whose consecutive `pos` markers stay within 1 stud of where they stopped for more than 10 s, between a `round_start` and its `round_end`.
- **Out of bounds**: a `pos` whose `x` or `z` lies more than 20 studs outside the extent of the active scene's objects. Only when the session played on the active scene and it has at least two objects; otherwise "not evaluated".
- **Across sessions** (the Rounds summary): wins per side with n, close calls, and the median first round with n. Side balance needs 10 rounds; below that it says "Too few rounds to judge (n)".

When a session ends with a first round time from `t` markers or live console times, Nightshift stores it as a measured run of the launch item `first-round-under-60s` (pass at 60 s or under; "inside the 61–180 s bounce window" or "past both bounce windows" otherwise) and of a first-session rule that names a round, or the open `first-session-milestone`. See [checks.md](./checks.md#launch-readiness).

## A module to paste

A `ModuleScript` named `Markers` in `ServerScriptService`. Every function prints one marker line with `t` from `workspace:GetServerTimeNow()`; words are cut to 40 characters with anything outside the allowed set turned into `_`.

```lua
--!strict
-- ServerScriptService/Markers: prints [NS] marker lines for Nightshift playtests.
local Workspace = game:GetService("Workspace")

local Markers = {}

local function word(value: any): string
	local text = string.gsub(tostring(value), "[^%w_%.%-]", "_")
	return string.sub(text, 1, 40)
end

local function emit(event: string, fields: { { any } })
	local parts = { "[NS]", event }
	for _, field in ipairs(fields) do
		local key, value = field[1], field[2]
		if typeof(value) == "number" then
			table.insert(parts, string.format("%s=%.3f", key, value))
		elseif value ~= nil then
			table.insert(parts, key .. "=" .. word(value))
		end
	end
	table.insert(parts, string.format("t=%.3f", Workspace:GetServerTimeNow()))
	print(table.concat(parts, " "))
end

-- entry: "immediate-play", "play-screen" or "garage"; intro: "with-intro" or "without-intro".
function Markers.playerJoined(player: Player, entry: string?, intro: string?)
	emit("player_joined", { { "player", player.Name }, { "entry", entry }, { "intro", intro } })
end

function Markers.roundStart(round: number)
	emit("round_start", { { "round", round } })
end

-- margin: how close the finish was, in seconds.
function Markers.roundEnd(round: number, winner: string, margin: number?, reason: string?)
	emit("round_end", {
		{ "round", round },
		{ "winner", winner },
		{ "margin", margin },
		{ "reason", reason },
	})
end

function Markers.pos(player: Player)
	local character = player.Character
	local root = character and character:FindFirstChild("HumanoidRootPart")
	if root and root:IsA("BasePart") then
		local p = root.Position
		emit("pos", { { "player", player.Name }, { "x", p.X }, { "y", p.Y }, { "z", p.Z } })
	end
end

function Markers.event(name: string, player: Player?)
	emit("event", { { "name", name }, { "player", player and player.Name } })
end

return Markers
```

Calling it, for example:

```lua
local Players = game:GetService("Players")
local Markers = require(game:GetService("ServerScriptService").Markers)

Players.PlayerAdded:Connect(function(player)
	Markers.playerJoined(player, "immediate-play", "without-intro")
end)

-- In the round loop:
Markers.roundStart(roundNumber)
-- ...
Markers.roundEnd(roundNumber, "thief", 0.8, "escaped")

-- While a round runs, as often as you choose (once a second is plenty for "stuck"):
for _, player in Players:GetPlayers() do
	Markers.pos(player)
end
```

How often to print `pos` is your choice: each line is one log event, and a session keeps at most 20,000 events. Printing nothing but markers you need keeps the log readable.
