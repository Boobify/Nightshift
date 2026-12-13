# Roblox Studio

Nightshift talks to Roblox Studio through Studio's own MCP server. It only reads your game place: it never edits, saves or plays it. The one exception is generating models in a scratch place you mark as the sandbox (see [Writes, only in the sandbox](#writes-only-in-the-sandbox)). Beyond the tool lists below, Nightshift may send Studio one of two fixed Luau scripts it wrote itself, and nothing else (see [Fixed scripts](#fixed-scripts)). Anything else is left to a coding agent you ask, or to you, and its result comes back into Nightshift as data.

## Connecting

- Turn on the Studio MCP server option in Roblox Studio (search Studio's settings for MCP) and keep the place open.
- In the inspector's Studio tab, connect. The command Nightshift starts is, in order: the command you type in the tab (saved for next time in `<state folder>/nightshift/studio.json`), the saved command, or the detected launcher `%LOCALAPPDATA%\Roblox\mcp.bat` run as `cmd.exe /c <path>`. Detection only checks that the file exists; nothing starts until you connect.
- Connecting starts a program on the host, so it needs the connection's terminal permission (`terminal:operate`) as well as write access (`filesystem:write`). A remote client without it sees Connect disabled with the reason.
- Disconnecting ends the process Nightshift started. Verified live: the launcher's `cmd.exe`, its console host and `StudioMCP.exe` all exited.
- A process exit or a timed-out request drops the connection with the reason shown. There is no automatic retry.
- "Live integration: verified at <time>" appears only after a real tool call succeeded in this server process.

## What Nightshift calls, and nothing else

These are the only Studio tools Nightshift itself will call (`STUDIO_READ_TOOLS` in `apps/server/src/nightshift/studioCapabilities.ts`). Any other name is refused before anything is sent to Studio.

| Tool                  | Used for                                                                |
| --------------------- | ----------------------------------------------------------------------- |
| `list_roblox_studios` | Listing open sessions, and re-checking the binding before every read    |
| `list_roblox_skills`  | Allowed, read-only                                                      |
| `get_studio_state`    | Learning which data model can be read (Edit, or Server in Play mode)    |
| `search_game_tree`    | Listing instances under `Workspace`                                     |
| `inspect_instance`    | Reading the position and attributes of matched instances                |
| `script_search`       | Finding scripts by name                                                 |
| `script_grep`         | Searching script source for launch readiness API names (see below)      |
| `get_console_output`  | Reading the bound session's console, only while a playtest is recording |
| `screen_capture`      | Capture views: pictures of the bound place, in Edit mode only           |

`screen_capture` sets Studio's temporary capture camera for each picture and returns the image; Nightshift sends no edit, and nothing in the place is changed. It is the one listed tool that moves something in Studio: that temporary camera.

Nightshift will never call a tool that edits, saves, plays, uploads or inserts assets, even when the Studio MCP server offers one, and generates content only through the separate sandbox list below. Those appear in the capability table as "agent" rows. It runs Luau only as one of its [fixed scripts](#fixed-scripts); `execute_luau` is on neither list.

## Writes, only in the sandbox

A second, separate list (`STUDIO_SANDBOX_WRITE_TOOLS`) holds the only tools that write. They are sent through their own call path, so none of them can be called as a read, and no read tool can be called as a write:

| Tool                        | Used for                                                     |
| --------------------------- | ------------------------------------------------------------ |
| `generate_procedural_model` | A new or changed procedural model, always with `async: true` |
| `generate_mesh`             | A new or changed textured mesh, always with `async: true`    |
| `generate_texture`          | Re-texturing a mesh version in place                         |
| `wait_job_finished`         | Asking about a generation job, waiting at most 5 seconds     |

Before each of these calls the server lists the sessions again and refuses unless the target session is the project's designated sandbox, still has the same place open (by the [same-place rule](#the-same-place-rule)), is in Edit mode, and is not the bound game place (compared by session, place id, file or name, ignoring case). It refuses too when the list cannot be read. Never `multi_edit`, `insert_asset`, `generate_scene`, `open_place`, `save_place`, `open_cloud_invoke` or `start_stop_play`. `execute_luau` is sent here only as the fixed arrange script, after the same checks. Every attempt, sent or refused, is a line in `.nightshift/sandbox-log.jsonl`. Pictures of generated models use the read tools `inspect_instance` and `screen_capture`, on the sandbox session only. How to mark a sandbox and use it: [models.md](./models.md).

## Fixed scripts

Studio's `execute_luau` runs any Luau it is given. Nightshift never gives it anything but one of two constant scripts, written into Nightshift's code (`packages/shared/src/nightshift/fixedScripts.ts`):

- Only the line `local PAYLOAD = ...` changes: Nightshift writes there one JSON value built from data its schemas checked (finite numbers in set ranges, a generation name of letters, digits, `_` and `-`, a UUID), as a Luau long-bracket string whose level cannot be closed by the text inside it. Nothing else is ever substituted.
- The connection's one call that sends `execute_luau` (`runFixedScript`) refuses any code that is not exactly one of the two scripts around a payload Nightshift would itself have built; the test stand-in refuses anything else too. It always sends the Edit data model. `execute_luau` is not on the read list or the sandbox write list, so no other call can send it.
- Each script returns one line, `NS_PATHS_BEGIN<json>NS_PATHS_END` or `NS_ARRANGE_BEGIN<json>NS_ARRANGE_END`. Nightshift reads only what is between the markers, at most 1,000,000 characters, decoded strictly (unknown fields refused). Anything else fails, and the error quotes the first 200 characters Studio sent as plain text.
- Every run is a line in a log: `.nightshift/path-script-log.jsonl` for the path script, `.nightshift/sandbox-log.jsonl` for the arrange script (with its payload, not the code).
- The scripts are shown in the app under **Show the script**: the path script in the Studio tab's Route times section and its confirm dialog, the arrange script when marking a sandbox and in the Models tab.

### The path script (game place, opt-in, read-only)

It is off until you turn on **Let Nightshift run its own path-measuring script in the game place** in the Studio tab (`allowPathScript` in `.nightshift/project.json`). Turning it on asks first ("This runs a fixed script in Studio that reads the map and computes paths. It creates, changes and saves nothing.") and needs the same permission as binding (`terminal:operate`); turning it off is open to anyone who can change the project. While it is off, nothing below happens.

When it is on, **Run checks** (and the measuring after a capture or a suite install) on a Studio capture with no walkable graph sends the script once, with every leg the timed route checks need (spawn to each jewel; with a two-jewel rule also each ordered pair of jewels and each jewel to the van; at most 64), to the bound place only: the binding is checked again, Studio must be in Edit mode (in Play mode it is refused with that reason), and the client must have the permission above. A sample or an imported scene is never measured this way. Each point is the object's captured position, with its elevation as height. The agent is 2 studs wide and 5 tall and may jump. The time is the path length at the scene's walk speed (16 studs/s for a capture); see [checks.md](./checks.md#roblox-pathfinding). Running the checks again with nothing changed sends nothing.

What it reads: every part under `Workspace` that can collide (for a digest of their rounded positions and sizes, without yielding) and the paths Roblox computes. It creates no instance in the place, sets no property, parents nothing, and calls no save, publish, teleport, HTTP or data store API; the unparented `Path` objects it makes are dropped. It stops computing after about 6 seconds and reports the rest as skipped.

The scene revision covers only the captured gameplay objects, not the walls. So the script also reports a digest of the parts, stored in `.nightshift/path-digest.json`; when a later run (or **Check for map changes**, which runs the script with no paths) sees a different digest, earlier pathfinding results go stale: "walls or other parts changed since this was measured". Until then each pathfinding result says "Measured <time ago>. Nightshift cannot see wall changes by itself: check for map changes before trusting this."

```lua
-- Nightshift: measure paths (fixed script; only the JSON payload below changes).
-- Reads the map and computes paths. It creates, changes and saves nothing in the place.
local HttpService = game:GetService("HttpService")
local PathfindingService = game:GetService("PathfindingService")
local PAYLOAD = [[ <JSON written by Nightshift> ]]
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
```

### The arrange script (sandbox only)

After a procedural version finishes and before its pictures are taken, Nightshift sends this script to the sandbox session through the sandbox checks above (marked sandbox, still open with the same place, Edit mode, not the game place; it fails closed). The payload is the instance's name, its generation id and the spot's x and z. The script moves only the child of `Workspace` with that name whose `RBX_AI_GENERATION_ID` is that id (with `PivotTo`, keeping its height and rotation) and returns its new pivot and bounding box. It touches nothing else. Spots: [models.md](./models.md#each-version-in-its-own-spot).

```lua
-- Nightshift: give a generated model its own spot (fixed script; only the JSON payload changes).
-- Moves one model in the sandbox place, keeping its height and rotation. It touches nothing else.
local HttpService = game:GetService("HttpService")
local PAYLOAD = [[ <JSON written by Nightshift> ]]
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
```

## Script search for launch checks

When the Launch checks run and the project has no Luau files on disk, Nightshift searches the bound place with `script_grep` (`{ query, studio_id }`, one plain API name per call; Studio returns at most 50 matching lines). It does so only for a bound session whose place still matches, and only for a client with the connection's terminal permission (the same one capturing needs); otherwise the launch items are `unknown` with "No scripts to read". Only the path, line and up to 120 characters of the matched line are kept, as plain text. The reply format of the real `script_grep` has not been checked against a live server: Nightshift reads `path:line: text` lines or JSON rows with a path and line, and drops anything else.

## The capability table

The Studio tab builds its table from the tools the connected server lists. Before you connect, every row is "Unknown until connected".

| Support     | Meaning                                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------- |
| native      | Nightshift calls the tool itself. "Verified" turns on only after one of the row's tools succeeded in this server process.       |
| agent       | The Studio MCP server has a tool for it, but Nightshift will not call it. Ask an agent session to use it and import the result. |
| manual      | No tool is available; do it in Studio and attach what you saw as evidence.                                                      |
| unsupported | Nothing on this Studio MCP server does it.                                                                                      |

| Capability                    | Native                                                                                                          | Agent (if listed by the server)                                 | Otherwise   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ----------- |
| reading                       | `search_game_tree`, `inspect_instance`, `get_studio_state` (verified only by a successful tree read or inspect) |                                                                 | unsupported |
| selection                     |                                                                                                                 | a tool whose name contains "select"                             | unsupported |
| script inspection             | `script_search`, `script_grep`                                                                                  | `script_read`                                                   | manual      |
| screenshots                   | `screen_capture`                                                                                                | `video_capture`, `capture_plugin_gui`                           | manual      |
| play control                  |                                                                                                                 | `start_stop_play`                                               | manual      |
| multiplayer                   |                                                                                                                 | a tool whose name contains "multiplayer" or "server_test"       | manual      |
| device and network simulation |                                                                                                                 | `execute_luau` (Nightshift itself sends only its fixed scripts) | manual      |
| profiling                     |                                                                                                                 | `execute_luau`                                                  | manual      |
| saving                        |                                                                                                                 | `save_place`                                                    | manual      |
| undo                          |                                                                                                                 | a tool whose name contains "undo"                               | unsupported |

The map's "Select in Studio" stays disabled with the selection row's reason.

## Binding

- A project binds to one Studio session. The binding (session id, place name, file, place id) is stored in `.nightshift/project.json`.
- Every read first re-lists the sessions, finds the bound session by its id, and checks it still has the bound place open by the [same-place rule](#the-same-place-rule). If the session ended, reads stop with "The bound Studio session ended. Rebind to continue." If the session now has another place open, reads stop with "The Studio session now has a different place open." Nightshift never falls back to another session.
- A capture re-checks the binding again after reading and before writing anything, so a place swapped mid-capture writes nothing.
- An unsaved place has no file or place id; its identity is the session and its name.
- Studio sometimes lists sessions with no name, mode or state: a Studio that is still starting, or the server and clients of a local test. They are shown as "Unnamed Studio session (starting, or a test client)" with no Bind button, are never chosen for a read or as the sandbox, and do not stop the list from being read. A binding whose session id now shows up unnamed counts as ended. Wait until the place is open and refresh.

### The same-place rule

One rule decides whether a session, a stored scene or the sandbox is the bound place. It is used by every read's binding check, by Capture views (is the active scene from the bound place), by an agent's `scene` submission, and by the sandbox's own "same place still open" check:

1. If both have a place id (0, an unpublished place, does not count), the place ids must match.
2. Otherwise, if both have a file, the files must match (ignoring case).
3. Otherwise, the session id and the place name must both match.

A capture stores the session id, place name, and the file and place id when Studio reports them. A scene stored before the file was recorded still matches its place by session and name, until that Studio session ends. Separately, the sandbox must never be the game: that check is deliberately broader (the same session, place id, file or name, ignoring case).

## Capturing a scene

A capture reads the instance tree under `Workspace` (depth 10, up to 5,000 rows per read), matches roles from `.nightshift/mapping.json`, inspects up to 300 matched instances one at a time, and stores a scene with `source: studio-native`. The previous scene file moves to `scenes/history/`. A capture may take up to 3 minutes; the tree reads are fast (a 5,000-row read took about 0.2 s live) and the time goes to one `inspect_instance` per matched instance. A capture that stops (disconnect, timeout, binding change) says how far it got and writes nothing.

### A large place

Studio cuts a tree read at the row limit and puts a note before the JSON (`Note: Output limited to 5000 nodes (results truncated)`). Nightshift reads the note and, when the first read was cut, reads the tree again by subtree, breadth first: it lists `Workspace` one level deep, keeps the children with no children of their own, and reads each other child's subtree with its own limit; a subtree that is cut again is split the same way. It stops at 30,000 rows in all or after 60 s of tree reading. The scene's gaps say how many reads it took, under which instances Studio listed only the first children of a crowded level, and which subtrees were not read when it stopped (those count as instances below the search depth). If Studio's one-level read gives nothing to go further with, the first read is kept with the gap "Studio listed only the first 5,000 instances under Workspace; objects beyond that were not seen". A child counts as having children when Studio reports `unexploredChildCount` for it at the depth limit, as the live server did on a deep read; a one-level read has not been checked live.

Names may hold spaces, repeated spaces and symbols (`01  •  Routes.Staff door`), and siblings may share one full path. Instances sharing a path are inspected once (Studio answers with all of them) and kept apart by Studio's unique id, or by `#2`, `#3` in the order Studio lists them; the gaps name the shared paths. `instancesSeen` is the number of rows read.

### Roles and the mapping

- Roles are guessed from names (jewel, vent or grille, spawn, van, door, guard, tiger or hazard) and marked "guessed from the name" on the map. An instance attribute `NightshiftRole` holding a valid role overrides the guess. An instance that matches no rule is not inspected, so an attribute alone does not pull it in; add a `className` or `pathContains` rule for that.
- A rule in `mapping.json` has a `role` and at least one of these; all the ones it has must hold, and the first rule that holds wins:
  - `nameContains`: whole words of the name, in order, ignoring case. A name is split on anything that is not a letter or digit, at camelCase boundaries and between letters and digits: `VanBay_Tickets` is van, bay, tickets, so `van` matches it and `Van`, but not `Savanna`; `Vent03` matches `vent`. The key keeps its old name so existing files still load; before this build it matched any part of the name.
  - `className`: the exact class, such as `Model` or `SpawnLocation`.
  - `pathContains`: part of the full path, ignoring case (plain text, not words).
  - `maxDescendants`: an instance with more descendants than this is taken for a container (an area or a folder) and skipped. The count is the rows the tree showed below it plus what Studio left unexplored, and again Studio's `totalDescendants` when the instance is inspected. The default rules use 100. Skipped containers are listed in the gaps.
- Example for a place whose doors and vents are Models with parts inside, kept under route folders:

  ```json
  {
    "schemaVersion": 1,
    "attribute": "NightshiftRole",
    "rules": [
      { "role": "door", "nameContains": "door", "className": "Model", "maxDescendants": 40 },
      { "role": "vent", "nameContains": "vent", "className": "Model", "maxDescendants": 40 },
      { "role": "spawn", "className": "SpawnLocation" },
      { "role": "guard-point", "pathContains": "Routes", "nameContains": "guard post" },
      { "role": "hazard", "nameContains": "tiger", "maxDescendants": 60 }
    ]
  }
  ```

  With these rules a door's own parts (`Jamb`, `Panel`) are not taken for doors, and `05  •  Tiger gorge & two escape banks` (hundreds of rocks) is a container, not a hazard.

### Positions

- Positions come from `CFrame.Position`, else `Position`, else `WorldPivot.Position` (a Model has only its pivot), with x and z on the plan and y as elevation. A size comes from `Size`, else `ExtentsSize`, when Studio reports one (x and z on the plan); otherwise there is none. An instance with no position is a gap line, not a failure.
- A capture has no walkable graph. Route checks use the straight-line distance at walk speed 16 studs/s: a value below the target is a `fail`, a value at or above it is `unknown`, because a lower bound cannot prove the goal is met. With the [path script](#the-path-script-game-place-opt-in-read-only) on, they use Roblox pathfinding instead, which can pass.
- A real place gets rules with no target until you set one or import the design brief; a sample's target is never written as your goal.
- The capture's gaps (no walkable graph, objects without a position or unique id, the capture limit, instances below the search depth) are listed with the scene.

## Pictures of the map (Capture views)

The Game map's `Plan / Picture` switch shows Studio's pictures of the active scene. "Capture views" needs the same permission as a capture, a bound and verified session, a scene captured from that place (a sample has none), and Studio in Edit mode; otherwise it says which is missing and takes nothing.

- It reads `Workspace.Camera`'s `FieldOfView` with `inspect_instance` (70° is assumed when it cannot, and the manifest says which), then asks `screen_capture` for five pictures of the scene's bounds: one from above, and four from the corners about 45° down, each far enough back to fit the bounds.
- The top camera is not straight down (that leaves its up direction undefined): it sits above the centre, nudged a little toward +Z, so up in the picture is world -Z (north) and right is +X (east).
- **Pictures need the Studio window visible on screen.** Studio draws its 3D view only while its window shows. Minimized, `screen_capture` answers at once with a blank frame (live: a 1506x764 JPEG of about 7.8 KB, where real frames of that size are 165 to 276 KB); a picture under 0.02 bytes per pixel is taken as blank. Hidden behind other windows, it answers after 15 seconds with an error ("the screenshot did not complete within 15000 ms. The Studio viewport may not be rendering…"). Nightshift waits up to 25 seconds for each picture (10 for every other tool). A blank picture, that error, or no reply in 25 seconds all give the same message, "Studio's 3D view is not drawing, so no picture could be taken. Bring the Studio window to the front (it is hidden behind other windows or minimized) and try again.": Capture views stops at that view, stores nothing, and the Studio connection and binding stay as they were. Bring Studio to the front and press Capture views again.
- Each reply must be a PNG or JPEG by its first bytes and at most 1.5 MiB; its size is read from the image header. File names are Nightshift's (`top.jpg`, `north-east.jpg`, ...), never the tool's.
- Gameplay objects (all roles but waypoints) get numbers by role, then id; an object keeps its number in later pictures of the same scene, and a number is never reused. The marks are drawn over the picture, not into it, and their positions are computed from the camera, not read from Studio's pixels. Pictures of an older scene revision are marked `STALE`.
- Clicking a mark or a legend row selects the object as the plan does, so "Ask about this" works from the picture.
- Agents get the newest pictures' file paths, whether they are stale, and the legend in `nightshift_status` and in context blocks.

## Getting more than Nightshift reads: agent results

Agents in this project's threads get two Nightshift tools from the app's built-in MCP server (hidden from outside clients):

- `nightshift_status` (read-only): the scene and its revision, the Studio binding and lease, whether the path script is allowed (`studio.pathScript`), each check's estimate kind, the top recommendations, the newest check results, recent playtests (with the newest marker signals, see [playtest-markers.md](./playtest-markers.md)) and project memory.
- `nightshift_submit` (one result per call, stored as data, never executed): a `scene` the agent captured, an `observation` for the current scene revision, a `proposal` (a scene change for you to review; never applied), a `lease` acquire or release, an `invalidate` (scripts or tunables changed), a `playtest-log`, or a `memory` note.

Refusals name what to fix: a stale revision, an unknown rule, a contradiction between state and value, a duplicate object id, the wrong place. An agent cannot record `manual` or `human-recording` results (those are a person's), cannot pass a check on a straight-line bound, and cannot pass a timed check without the value in seconds. Agent results are labelled "Reported by an agent with Studio access" wherever they appear.

The agent path is covered by the server's tests; no live agent run against the real Studio has been recorded (see [known-limits.md](./known-limits.md#studio)).

### A request you can paste into a thread

Use a thread of the Nightshift-enabled project whose agent also has the Roblox Studio MCP tools.

```text
Read nightshift_status first and note the bound Studio place and the scene revision.

Using the Roblox Studio MCP tools, read the bound place only. Do not edit, save, play
or run code in it. Collect every jewel, vent, spawn, van, door, guard point and hazard
with its instance path and position, plus the walkable connections between them if
you can establish them (walk, vent or door).

Submit the result with nightshift_submit, kind "scene", following the tool's schema:
the place must be the bound place, object ids must be unique, every edge must join two
objects you listed, and anything you could not establish goes in the scene's gaps.

Then read nightshift_status again and report which checks changed state.
If you measured a check in Play mode, submit it as kind "observation" with the
current sceneRevision, method "measured", the value in seconds, and the environment.
```

You can also paste a scene into "Import a scene…" in the inspector's overflow menu: a `NightshiftScene` JSON, or a synthetic fixture in the sample's format. Malformed input is refused with its first problem and writes nothing.

## The Studio write lease

`.nightshift/lease.json` records which thread may change the Studio place, for 30 minutes. Agents are asked (in the tool description and the scoped-task constraints) to acquire it with `nightshift_submit` before changing the place and to release it after. A second thread is refused with the holder's name and expiry; the same thread renews it. You can hold it for the current thread in the Studio tab and release anyone's lease from the inspector's header banner.

The lease is advisory: Nightshift makes no Studio writes to the game, so it cannot enforce it against an agent that ignores it. Agents cannot make Nightshift run either fixed script.

## Known gaps

- Writes to the game place are not implemented, by design; generation happens only in a marked sandbox place ([models.md](./models.md)). "Apply" in the Changes tab works only on sample (fixture) scenes; other scenes say why it is unavailable.
- The live check was read-only against one session in Play mode: connect, list sessions, bind ("Verified: the same place is open"), capture from the Server data model, disconnect. That capture matched 0 gameplay objects because the Play-mode `Workspace` held only `Camera` and `Terrain` at that moment; a capture of a populated Edit place has not been exercised live. A read-only pass on a large local place (more than 5,000 instances) failed on the session list, the tree reply and Capture views; those replies are now reproduced by the test stand-in and handled, and the live re-run is pending.
- The console reply format of `get_console_output` and the server/client side of each line are assumptions; sides are inferred and labelled as such. Not verified live.
- Capture views has run only against a test stand-in; the live reply shape (a JPEG image, a blank one when Studio is minimized, and the 15-second error when it is hidden) comes from read-only checks by hand, and label positions have not been compared with real pictures.
- When a Studio reply cannot be read, the error says what happened and quotes the first 200 characters Studio sent, as plain text; Studio's own error text (for example "Edit datamodel is not available in Play mode") is passed on as the reason.
- The session list refreshes on connect, refresh, bind and capture, not continuously.
- Two unsaved places with the same name share a scene id (history keeps every capture).
- The capability table's notes are English text from the server.
