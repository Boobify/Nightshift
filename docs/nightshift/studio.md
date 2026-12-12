# Roblox Studio

Nightshift talks to Roblox Studio through Studio's own MCP server, and only to read. It never edits, saves or plays a place. Anything beyond reading is left to a coding agent you ask, or to you, and its result comes back into Nightshift as data.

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

Nightshift will never call a tool that edits, saves, plays, runs Luau, uploads, inserts assets, or generates content, even when the Studio MCP server offers one. Those appear in the capability table as "agent" rows.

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

| Capability                    | Native                                                                                                          | Agent (if listed by the server)                           | Otherwise   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ----------- |
| reading                       | `search_game_tree`, `inspect_instance`, `get_studio_state` (verified only by a successful tree read or inspect) |                                                           | unsupported |
| selection                     |                                                                                                                 | a tool whose name contains "select"                       | unsupported |
| script inspection             | `script_search`, `script_grep`                                                                                  | `script_read`                                             | manual      |
| screenshots                   |                                                                                                                 | `screen_capture`, `video_capture`, `capture_plugin_gui`   | manual      |
| play control                  |                                                                                                                 | `start_stop_play`                                         | manual      |
| multiplayer                   |                                                                                                                 | a tool whose name contains "multiplayer" or "server_test" | manual      |
| device and network simulation |                                                                                                                 | `execute_luau`                                            | manual      |
| profiling                     |                                                                                                                 | `execute_luau`                                            | manual      |
| saving                        |                                                                                                                 | `save_place`                                              | manual      |
| undo                          |                                                                                                                 | a tool whose name contains "undo"                         | unsupported |

The map's "Select in Studio" stays disabled with the selection row's reason.

## Binding

- A project binds to one Studio session. The binding (session id, place name, file, place id) is stored in `.nightshift/project.json`.
- Every read first re-lists the sessions and checks the binding by session id, then by name, file or place id. If the session ended, reads stop with "The bound Studio session ended. Rebind to continue." If the session now has another place open, reads stop with "The Studio session now has a different place open." Nightshift never falls back to another session.
- A capture re-checks the binding again after reading and before writing anything, so a place swapped mid-capture writes nothing.
- An unsaved place has no file or place id; its identity is the session only.
- An agent's scene for a bound project must match the bound place (place id if there is one, otherwise both name and file, otherwise the session id), or it is refused as the wrong place.

## Capturing a scene

A capture reads the instance tree (depth 10, up to 5000 rows), matches roles from `.nightshift/mapping.json`, inspects up to 300 matched instances one at a time, and stores a scene with `source: studio-native`. The previous scene file moves to `scenes/history/`. A capture that stops (disconnect, timeout, binding change) says how far it got and writes nothing.

- Roles are guessed from names (jewel, vent or grille, spawn, van, door, guard, tiger or hazard) and marked "guessed from the name" on the map. An instance attribute `NightshiftRole` holding a valid role overrides the guess. An instance whose name matches no rule is not inspected, so an attribute alone does not pull it in; add a `className` rule to `mapping.json` for that.
- Positions come from `CFrame.Position`, `Position` or `WorldPivot.Position` (x and z on the plan, y as elevation).
- A capture has no walkable graph. Route checks use the straight-line distance at walk speed 16 studs/s: a value below the target is a `fail`, a value at or above it is `unknown`, because a lower bound cannot prove the goal is met.
- A real place gets rules with no target until you set one or import the design brief; a sample's target is never written as your goal.
- The capture's gaps (no walkable graph, objects without a position or unique id, the capture limit, instances below the search depth) are listed with the scene.

## Getting more than Nightshift reads: agent results

Agents in this project's threads get two Nightshift tools from the app's built-in MCP server (hidden from outside clients):

- `nightshift_status` (read-only): the scene and its revision, the Studio binding and lease, the top recommendations, the newest check results, recent playtests and project memory.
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

The lease is advisory: Nightshift makes no Studio writes, so it cannot enforce it against an agent that ignores it.

## Known gaps

- Real-place writes are not implemented, by design. "Apply" in the Changes tab works only on sample (fixture) scenes; other scenes say why it is unavailable.
- The live check was read-only against one session in Play mode: connect, list sessions, bind ("Verified: the same place is open"), capture from the Server data model, disconnect. That capture matched 0 gameplay objects because the Play-mode `Workspace` held only `Camera` and `Terrain` at that moment; a capture of a populated Edit place has not been exercised live.
- The console reply format of `get_console_output` and the server/client side of each line are assumptions; sides are inferred and labelled as such. Not verified live.
- The session list refreshes on connect, refresh, bind and capture, not continuously.
- Two unsaved places with the same name share a scene id (history keeps every capture).
- The capability table's notes are English text from the server.
