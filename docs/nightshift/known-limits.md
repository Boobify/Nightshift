# Known limits

What does not work, is not verified, or is out of scope in this build (branch `after-hours`, after the final fix wave, commit `44965f58` and later). Sources: the controller's ledger, the task reports and `final-fix-report.md` in `.superpowers/sdd/nightshift/`.

## Studio

- **Real-place writes are not implemented, by design.** Nightshift only reads your game place; it generates only in a place you mark as the sandbox. "Apply" in the Changes tab works only on sample (fixture) scenes.
- **Live verification is partial.** Verified live, read-only, against the real Studio MCP server: connect, list sessions, bind, capture from the Server data model of a place in Play mode, and disconnect ending the whole process tree. That capture matched 0 gameplay objects. A first read-only pass on a large local place in Edit mode (more than 5,000 instances) failed: the session list, the tree reply and Capture views did not read Studio's real replies. Those replies are now reproduced by the test stand-in and handled; the live re-run is pending. Not exercised live: a successful capture of a populated place in Edit mode, console capture during a playtest (`get_console_output`'s reply format is assumed), and an agent capturing and submitting a scene with `nightshift_submit`.
- **Capture views is not verified live.** It ran only against the test stand-in. The marks over the pictures are computed from the camera Nightshift asked for (pinhole model, vertical field of view, Roblox camera axes), not read from Studio, and have not been compared with real pictures; they assume Studio's capture camera uses `Workspace.Camera`'s field of view (70° when that cannot be read) and the full picture is the viewport. Pictures are taken only in Edit mode, and only while the Studio window is visible on screen. Verified live: a minimized Studio answers `screen_capture` at once with a blank frame, and one hidden behind other windows answers after 15 seconds with an error. Nightshift's handling of both (one message, the connection kept, stopping at the first failed view, a 25-second wait for each picture) is tested against the stand-in only. A frame under 0.02 bytes per pixel counts as blank, so a real picture of a nearly empty, flat-coloured view could be refused too. An object with no captured elevation is marked at height 0. The labels use the scene's positions, so a place changed in Studio since the scene was captured shows marks in the old places. A picture over 1.5 MiB is refused.
- Captures have no walkable graph: route times are straight-line lower bounds, which can fail a target but never pass it, unless you allow the path script.
- **The fixed scripts are not verified against real Studio.** They ran only against the test stand-in, which recognises the two scripts but does not run Luau. Not checked live: whether `PathfindingService:ComputeAsync` works from `execute_luau` in the Edit data model; what `execute_luau` actually returns for a script's `return` value (Nightshift looks for its markers anywhere in the reply); whether a `ProceduralModel` is a `Model` the arrange script can `PivotTo` and `GetBoundingBox`; how long the parts digest takes on a place of about 23,500 instances, and whether 64 paths fit Nightshift's 10 s request limit (the script stops computing after about 6 s and reports the rest as skipped).
- Pathfinding times ignore doors and grilles (their parts are walls or not, as they stand in Edit mode), vents that are not walkable parts, moving hazards, interactions, other players and Play-mode scripts. Points are the captured object positions with their elevation; a point inside a part or high above the floor may give no path. The agent is fixed at 2 by 5 studs and may jump.
- The parts digest is coarse: rounded to 0.1 stud, only parts that can collide, summed and xored, so terrain voxel edits, transparency, collision groups and changes that cancel out are not seen. Nightshift cannot see wall changes by itself; only a script run or Check for map changes notices them.
- Running the checks again with nothing changed does not run the path script; use Check for map changes to look for wall changes.
- Roles are guessed from whole words of names; an instance that matches no rule is not inspected even if it has a `NightshiftRole` attribute (add a `className` or `pathContains` rule to `.nightshift/mapping.json`). Plurals are other words: `door` does not match `Doors`. A door Model whose parts are named `DoorFrame` or `DoorPanel` gives one object per part unless a `className` rule narrows it. Containers are told apart only by descendant count (`maxDescendants`, 100 in the default rules): a real object with more parts, such as a detailed vehicle, is skipped as a container (the gaps list it), and an area with fewer is taken for an object.
- Large places: the tree is read again by subtree when Studio cuts a read, up to 30,000 rows and 60 s of tree reading; beyond that, subtrees are listed in the gaps as not read. Splitting relies on Studio reporting `unexploredChildCount` at the depth limit of a one-level read, which has been seen on deep reads only. Studio's reply is read whole (at most 2 MiB per reply). A crowded level (more children than one read lists) shows only its first children. Siblings that share a full path are read by path, so a second such subtree is not read separately; inspected instances at a shared path are all kept. A whole capture may take up to 3 minutes; the command shows no progress while it runs.
- A scene whose stored place has no file or place id (stored before captures recorded the file) matches the bound place only by session id and name, so it stops matching once that Studio session ends: capture again.
- Sessions Studio lists without a name (starting, or local test clients) cannot be bound or read until a place is open in them.
- The Studio write lease is advisory; Nightshift cannot enforce it on an agent.
- Connecting, binding, capturing and refreshing sessions need the connection's terminal permission; a client without it can still disconnect and unbind. A playtest started by such a client does not read Studio's console and says so in its log.
- The session list is refreshed on connect, refresh, bind and capture only.

## Models and the sandbox

- **Procedural generation was checked against real Studio, read-only on the game and in a scratch sandbox:** the replies of `generate_procedural_model` and `wait_job_finished` (`{"status":"Running"}Job … is still running…` and a `Completed` JSON with `generationName` and `generationId`), and `inspect_instance` on the result, are reproduced by the test stand-in. Finding the instance by its generation and the pictures from its pivot and size have run only against that stand-in since. **Mesh generation and re-texture replies are still assumed.**
- **Reply formats are partly assumed.** Roblox does not document what `generate_procedural_model`, `generate_mesh`, `generate_texture` and `wait_job_finished` answer. Nightshift reads a job id (`jobId` in JSON or `job id: …` in text), a status (`Completed`, `Failed`, `Cancelled`, `Running`, or a `status` field) and exactly one `Workspace.…` instance path, or, with no path, a `generationName` and `generationId` (procedural, as seen live) that it confirms in the sandbox through the instance's `RBX_AI_GENERATION_ID` attribute. Anything else makes the version `unknown`; two paths in one reply give no path. A generation named like an existing instance from an older generation is confirmed by id, so the older one is never taken for it.
- Pictures need `inspect_instance` to report a position and a `Size` (or `ExtentsSize`); a `Model` that reports only its pivot gets "No pictures" (a generated `ProceduralModel` reports a `Size`). A Studio window that is minimized or hidden gives no pictures: the version is ready with no pictures and says to bring the window to the front; **Retake pictures** takes them again (tested against the stand-in only). The capture camera's field of view is assumed as for Capture views.
- A model's attributes are shown as Studio reported them when the version finished, read-only; changes made in Studio later are not read back.
- A re-texture version has an instance path only if Studio's reply names one; Nightshift does not assume it kept the source's path, so it may have no pictures.
- Moving each version to its own spot uses the fixed arrange script, which has run only against the test stand-in. Only procedural versions are moved (meshes have no generation id). A failed move still uses up a spot. Versions moved by "Give every version its own spot" get new pictures; the old ones are replaced.
- No reference images yet: `hintImage` and `attachedImageUri` are never sent.
- No "send to game": copy a model from the sandbox into your game in Studio yourself. Nightshift never saves the sandbox place.
- Attribute edits on a procedural model are regenerate-only: a change makes a new version from the composed prompt; tuning a `ProceduralModel`'s attributes is done in Studio.
- The daily cap counts per project in UTC days; the two-job limit is per server process. A server restart cannot resume a job: it shows as interrupted, and the model may still appear in the sandbox.
- The library shows the newest 50 models and each model's newest 20 versions.
- The sandbox-or-game comparison is deliberately broad (same session, place id, file or name, ignoring case), so a scratch place named like your game is refused; rename or save it under another name.

## Scenes

- The scene picker in the inspector header lists at most 20 scenes (newest capture first) and reads each scene file whole on every snapshot.
- Two unsaved places with the same name share a scene id (every capture is kept in `scenes/history/`).
- Importing a `nightshift-export.json` restores focus, rules, the scene, changes and runs only: no Studio binding, media, playtests, memory, demo or overrides. Runs and changes already on record are kept as they are; a different scene under the same id is refused.

## Checks and recommendations

- **Launch checks are static.** A launch pass means the API name appears in a script line outside a `--` comment, nothing more: the call may never run or may be wrong. Missed: calls through a wrapper or a variable (`local s = SocialService; s[name](...)`), dynamic `require`s, obfuscated code, and modules packaged as models or loaded from the toolbox. A `--` inside a string hides the rest of that line. Block comments (`--[[ ]]`) are skipped on disk only; Studio search returns single lines. Files over 1 MB, more than 5,000 files, and `node_modules`, `.git`, `.nightshift`, `Packages` and `_Index` are not read; links and junctions are never followed. Results belong to the active scene like every run, so switching scenes hides them until the checks run there. The five manual launch items (empty queue fallback, first round within 60 s, two thumbnails, private servers, genre and description) stay `unknown` until recorded; the first round item can also be measured from playtest markers. Docs links for the manual items other than thumbnails were chosen by Nightshift, not given by Roblox for that purpose.
- Observed kinds (vents, guard play, modes, performance, first session) stay `unknown` until someone records a result; nothing measures them automatically, except a first round time from a playtest's `[NS]` markers.
- Running the checks again with the same scene revision, the same enabled rules and no invalidation since the last batch writes nothing ("Already measured at this revision"). There is no forced re-measure.
- Runs are read through `.nightshift/runs/index.json`, rebuilt when it is missing or names other files than the folder holds. A run file edited in place (same name) is not re-read until the index is rebuilt; delete the index to force it.
- The snapshot sends the newest 100 runs, the latest per check (at most 400), the runs recommendations cite, and the before/after runs of the newest 10 applied or reverted changes (at most 400 a side). An older change's comparison says "Evidence for this comparison is older than what is loaded".
- Caps: recommendations and hidden ones 100 each (the rest counted); invalidations in the snapshot are the newest of each dependency plus the newest 50; an agent keeps at most 50 invalidations (only ones a newer entry of the same dependency covers are removed); rules 200; overrides the newest 500 (a hand-edited file with more is noted in problems, but trimming on write is not announced); design references, the newest 20 listed.
- Two-jewel escapes are not enumerated above 12 jewels.
- A playtest assertion linked to a timed rule never becomes a result (an assertion carries no value); the reason is shown.
- A design reference is shown with its stored path and line, not opened from the app.
- The kind is `guard-sightline` (singular); renaming it would break existing `rules.json` files.
- Recommendation reasons and check summaries are English text built on the server.

## Playtest, demo, media, memory

- Pasted or agent-submitted log lines carry the time they were submitted, not their original times. Both are refused once a session has ended; evidence can still be attached and is marked "added after the run".
- A playtest passes only with every step marked done and every assertion checked and passing; a scenario without assertions can only finish incomplete.
- Scenarios are listed by name (they carry no timestamp).
- Importing media from a host path needs the connection's terminal permission; on a network (UNC) workspace, thumbnails fall back to a file card.
- Agents cannot upload media; an agent that records footage tells you the path and you import it.
- A crash between copying a media file and recording it can leave an unrecorded file in `media/`.
- The asset route that serves media thumbnails is upstream's: a client with read access can request host images and videos by absolute path (pre-existing upstream behaviour).
- Region picking on an image ("Mark a region") is pointer-only; the selection is not kept across a reload.
- **Playtest signals need markers.** First round time, rounds, close calls, stuck players and out-of-bounds positions come only from `[NS]` lines the game prints ([playtest-markers.md](./playtest-markers.md)); a log without them gives none. How often the game prints `pos` is the owner's choice, and "stuck" can only be as fine as that rate. Times without `t` fall back to live console read times only (to within one 2 s read, and never from the session's first read, which can hold older lines; a console that scrolls past what the last read saw is read whole again). Side balance needs 10 or more rounds and counts only the listed (newest 50) sessions. Out of bounds uses the extent of the scene's objects plus 20 studs, not the place's real walls. Nightshift records no clips by itself: "Attach a clip" attaches one you imported. Signals are kept when a session is finished or cancelled; a session cut off by a restart keeps none, though its view still works them out from the log. The stuck time (10 s) and out-of-bounds margin are fixed; only the close-call threshold is set in `project.json`.
- Nightshift holds no audience metrics: retention and reach are always "unknown", and it never posts anywhere.

## Isolation from T3 Code

- A bare server CLI (`node apps/server/src/bin.ts ...`) run from a shell that inherited a custom `T3CODE_HOME` (anything other than exactly `~/.t3`) and no `NIGHTSHIFT_HOME` uses that folder. The desktop app, the launcher and the dev runner override it.
- WSL and SSH remotes use `$HOME/.t3` and port 3773 on the remote side, shared with an official install there.
- A Nightshift client can ask a connected remote server, possibly an official install, to update itself.
- The `~/.t3` guard does not resolve junctions, symbolic links or 8.3 short names.
- The background service, adding `t3` to PATH, T3 Code's self-update and product analytics are disabled in this build.
- Organisation policies for T3 Code do not apply to Nightshift (it reads its own policy file and registry key).
- Linux-only names (desktop entry, agent scopes, screenshot helpers) are not isolated; Linux is not a supported surface.
- Since the upstream merge of 2026-12-12, new Claude sessions turn on Claude in Chrome automatically (upstream behaviour): the server reads your browser profile folders and Claude's config to do it. Nothing of T3 Code's is read.
- Images attached through Nightshift (media, Plan a fix) are still scaled down when the app's "Resize image attachments" setting is off; ordinary composer attachments follow the setting.

## Branding and language

- English only. Other languages show T3 Code in their catalogs, and renamed English strings fall back to English.
- About 280 server CLI, service and error strings, and messages from `packages/contracts`, still say T3 Code.
- "Copy prompt link" is hidden. A copied thread link for an id with unusual characters can still point at `app.t3.codes`.
- The GitHub App keeps its real name, "T3 Code for GitHub". T3 Connect features need T3's service and are unavailable.

## Surfaces

- Supported: Windows desktop and the web workspace. Unsupported in this build: the mobile apps (`apps/mobile`, `apps/mobile-nitro`, which have no Nightshift inspector), the marketing site (`apps/marketing`), and macOS and Linux packaging art.
- A narrow-window (360 px) pass and a performance profile of the inspector open and closed are not recorded in the ledger. Keyboard paths exist for the tabs and dialogs (several browser tests use the keyboard) but no full keyboard audit is recorded.

## Updates from GitHub

- After an update is applied you close Nightshift and start it again by hand; there is no restart button, because restarting the app alone would not rebuild it.
- The first launch after this feature lands runs `pnpm install --frozen-lockfile` once, since no install has been recorded yet. The launcher uses `..\tools\pnpm` when present, otherwise `pnpm` on PATH; without either, it stops and prints the install command.
- Only tracked changes block an update; untracked files do not (Git itself refuses a fast-forward that would overwrite one).
- A failed check is silent in the sidebar; only Settings says "Could not check for updates".
- The check and the apply were exercised against temporary local repositories in tests; no live check against the GitHub repository has been recorded (it was empty at the time).
- The check reads the server's checkout. A client connected to another machine's server sees and applies that machine's updates.

## Build and packaging

- No installer was built. `vp run dist:desktop:win` needs Rust, Python and the Visual Studio C++ build tools, and Rust is not installed on the build machine. `Nightshift.cmd` builds and runs the unpackaged desktop app, which was verified.
- Without Rust, development runs without the resource monitor.
- `vp run report:wire` cannot start `vp` on Windows. A mobile-only postinstall download fails on Windows. Both are pre-existing.
- Some upstream tests fail on Windows for path-separator, symlink-privilege and `/bin/sh` reasons; see [test-results.md](./test-results.md#pre-existing-windows-failures).
- Nightshift's agent tools add about 6 KB to the tool list sent to agents (64,168 to 70,511 bytes); the paid MCP tool-use eval was not run.

## Not done on purpose (from the final review)

- Agent tools are advertised to every project's threads (about 6 KB of tool list) even when Nightshift is off; calls are refused there.
- The game map has no hierarchy, script or dependency browser, no search by role or meaning, and no comparison slider for aligned screenshots.
- Ask about this has no Luau-symbol selection kind; use the app's existing quote-lines feature.
- Change review supports only `move` operations: no created, renamed, reparented or removed grouping, no property old/new values, and no pairing with Git script diffs beyond the fixture.
- Rojo is not detected; there is no source of truth per subtree.
- Large files were not split: `packages/contracts/src/nightshift.ts`, `apps/server/src/nightshift/NightshiftService.ts`, `ChecksView.tsx`, `PlaytestSession.tsx` and `DemoView.tsx`.
