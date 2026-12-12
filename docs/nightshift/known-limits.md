# Known limits

What does not work, is not verified, or is out of scope in this build (branch `after-hours`, commit `e5475dc3` and later). Sources: the controller's ledger and the task reports in `.superpowers/sdd/nightshift/`.

At the time of writing a fix round for project memory and recommendation polish was in progress (grouping the many two-jewel-escape failures into one recommendation per rule, route-alternative wording, collapsing long result lists in Checks, memory detector and context-log fixes, older runs reading as Missing instead of Stale). Items it addresses are not listed here; check the ledger for its outcome.

## Studio

- **Real-place writes are not implemented, by design.** Nightshift only reads from Studio. "Apply" in the Changes tab works only on sample (fixture) scenes.
- **Live verification is partial.** Verified live, read-only, against the real Studio MCP server: connect, list sessions, bind, capture from the Server data model of a place in Play mode, and disconnect ending the whole process tree. That capture matched 0 gameplay objects. Not exercised live: a capture of a populated place in Edit mode, console capture during a playtest (`get_console_output`'s reply format is assumed), and an agent capturing and submitting a scene with `nightshift_submit`.
- Captures have no walkable graph: route times are straight-line lower bounds, which can fail a target but never pass it.
- Roles are guessed from names; an instance whose name matches no rule is not inspected even if it has a `NightshiftRole` attribute (add a `className` rule to `.nightshift/mapping.json`).
- The Studio write lease is advisory; Nightshift cannot enforce it on an agent.
- The session list is refreshed on connect, refresh, bind and capture only.

## Scenes

- There is no scene switcher. A capture, import or agent scene becomes the active scene. After that, the five-jewel sample can be made active again from the Checks tab, but the Zoo crossing sample (the one with the proposed change) cannot: loading it is offered only while a project has no scene. Run the sample loop in its own project, as [onboarding.md](./onboarding.md) does.
- Two unsaved places with the same name share a scene id (every capture is kept in `scenes/history/`).

## Checks and recommendations

- Observed kinds (vents, guard play, modes, performance, first session) stay `unknown` until someone records a result; nothing measures them automatically.
- A playtest assertion linked to a timed rule never becomes a result (an assertion carries no value); the reason is shown.
- A design reference is shown with its stored path and line, not opened from the app.
- The kind is `guard-sightline` (singular); renaming it would break existing `rules.json` files.
- Recommendation reasons and check summaries are English text built on the server.

## Playtest, demo, media, memory

- Pasted or agent-submitted log lines carry the time they were submitted, not their original times.
- Scenarios are listed by name (they carry no timestamp).
- Importing media from a host path needs the connection's terminal permission; on a network (UNC) workspace, thumbnails fall back to a file card.
- Agents cannot upload media; an agent that records footage tells you the path and you import it.
- A crash between copying a media file and recording it can leave an unrecorded file in `media/`.
- The asset route that serves media thumbnails is upstream's: a client with read access can request host images and videos by absolute path (pre-existing upstream behaviour).
- Region picking on an image ("Mark a region") is pointer-only; the selection is not kept across a reload.
- Nightshift holds no audience metrics: retention and reach are always "unknown", and it never posts anywhere.

## Isolation from T3 Code

- A bare server CLI (`node apps/server/src/bin.ts ...`) run from a shell that inherited a custom `T3CODE_HOME` (anything other than exactly `~/.t3`) and no `NIGHTSHIFT_HOME` uses that folder. The desktop app, the launcher and the dev runner override it.
- WSL and SSH remotes use `$HOME/.t3` and port 3773 on the remote side, shared with an official install there.
- A Nightshift client can ask a connected remote server, possibly an official install, to update itself.
- The `~/.t3` guard does not resolve junctions, symbolic links or 8.3 short names.
- The background service, adding `t3` to PATH, self-update and product analytics are disabled in this build.
- Organisation policies for T3 Code do not apply to Nightshift (it reads its own policy file and registry key).
- Linux-only names (desktop entry, agent scopes, screenshot helpers) are not isolated; Linux is not a supported surface.

## Branding and language

- English only. Other languages show T3 Code in their catalogs, and renamed English strings fall back to English.
- About 280 server CLI, service and error strings, and messages from `packages/contracts`, still say T3 Code.
- "Copy prompt link" is hidden. A copied thread link for an id with unusual characters can still point at `app.t3.codes`.
- The GitHub App keeps its real name, "T3 Code for GitHub". T3 Connect features need T3's service and are unavailable.

## Surfaces

- Supported: Windows desktop and the web workspace. Unsupported in this build: the mobile apps (`apps/mobile`, `apps/mobile-nitro`, which have no Nightshift inspector), the marketing site (`apps/marketing`), and macOS and Linux packaging art.
- A narrow-window (360 px) pass and a performance profile of the inspector open and closed are not recorded in the ledger. Keyboard paths exist for the tabs and dialogs (several browser tests use the keyboard) but no full keyboard audit is recorded.

## Build and packaging

- No installer was built. `vp run dist:desktop:win` needs Rust, Python and the Visual Studio C++ build tools, and Rust is not installed on the build machine. `Nightshift.cmd` builds and runs the unpackaged desktop app, which was verified.
- Without Rust, development runs without the resource monitor.
- `vp run report:wire` cannot start `vp` on Windows. A mobile-only postinstall download fails on Windows. Both are pre-existing.
- Some upstream tests fail on Windows for path-separator, symlink-privilege and `/bin/sh` reasons; see [test-results.md](./test-results.md#pre-existing-windows-failures).
- Nightshift's agent tools add about 6 KB to the tool list sent to agents (64,168 to 70,412 bytes); the paid MCP tool-use eval was not run.
