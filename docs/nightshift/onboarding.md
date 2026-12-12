# Five-minute onboarding

From a checkout with dependencies installed to your first decision backed by evidence. Paths are relative to the Nightshift checkout unless they start with a drive or `~`.

You will use two projects: your After Hours project (for Studio and the design brief) and a small empty folder for the sample. Keeping the sample in its own folder keeps fixture data out of your game's `.nightshift/` records, and the sample loop needs the sample to be the project's active scene (see [known-limits.md](./known-limits.md#scenes)).

## 1. Start Nightshift (about a minute, longer on the first build)

Pick one:

| How                            | Command (from the checkout)                                                      | Data goes to                           |
| ------------------------------ | -------------------------------------------------------------------------------- | -------------------------------------- |
| Desktop app (recommended)      | Double-click `Nightshift.cmd`, or in PowerShell run `.\Nightshift.cmd`           | `~/.nightshift` (or `NIGHTSHIFT_HOME`) |
| Desktop app, any OS            | `vp run nightshift`                                                              | same                                   |
| Development build in a browser | `vp run dev --home-dir <some empty folder>`, then open the pairing URL it prints | that folder                            |

- The first `Nightshift.cmd` builds the desktop app before starting it (several minutes). Later starts reuse the build unless the commit or uncommitted files changed. `--rebuild` forces a build; `--dev` runs the development desktop app.
- In PowerShell type `.\Nightshift.cmd`, not `Nightshift.cmd`: shells that do not search the current folder will not find the bare name.
- The launcher needs Node 26.14 or newer and installed dependencies. If `node_modules` is missing it prints the install command (`..\tools\pnpm\node_modules\.bin\pnpm install --frozen-lockfile`).
- The desktop app's server listens on port 4773, the development build on 14773 (server) and 6733 (web). Your installed T3 Code keeps running on 3773 and keeps its own data in `~/.t3`; Nightshift refuses to start if pointed at `~/.t3`.

## 2. Add your After Hours project and turn Nightshift on (30 seconds)

1. Add the After Hours folder as a project, the same way as in T3 Code (the folder button beside Search in the sidebar opens a folder picker).
2. Open the Nightshift inspector with **Ctrl+Alt+O** (Cmd+Option+O on a Mac) while a thread of that project is open. It opens in the right panel.
3. The inspector says Nightshift is off for this project. Enable it. This creates `.nightshift/` in the project folder with `project.json` and a `.gitignore` (see [data-and-config.md](./data-and-config.md)). A project you never enable behaves exactly like T3 Code.

## 3. Connect Studio, bind the place, capture its scene (one minute; skip if Studio is not open)

1. In Roblox Studio, turn on the Studio MCP server option (search Studio's settings for MCP) and keep the After Hours place open.
2. In the inspector's **Studio** tab, connect. On Windows Nightshift looks for the launcher at `%LOCALAPPDATA%\Roblox\mcp.bat`; if yours is elsewhere, type the command that starts it. Connecting starts a program on your computer, so a connection without that permission cannot do it.
3. The tab lists the open Studio sessions. Bind the After Hours place. The binding line should read that the same place is open.
4. Capture the scene (read-only). Nightshift reads the Edit data model, or the Server data model while the place is in Play mode, and never changes the place. The captured scene becomes the project's active scene.

What to expect from a capture: roles (jewel, vent, spawn, van, door, guard point, hazard) are guessed from instance names unless an instance has a `NightshiftRole` attribute. A capture has no walkable graph, so route times are straight-line lower bounds: they can show a target is missed but cannot prove it is met. If nothing matched a role, Today says so and points you back to the Studio tab. More in [studio.md](./studio.md).

## 4. Import the design brief and install the checks (30 seconds)

1. Open the **Checks** tab.
2. If the project folder contains `After-Hours-Full-Revamp.md`, import it as a design reference. Otherwise open "Paste a design reference", give it a name and paste the Markdown. Nightshift reads the document only for its headings; nothing in it is run.
3. Install the After Hours checks. With the brief imported, each rule links to the brief's section and takes its target from it (for example earliest pickup at least 25 s, two-jewel escape 60–90 s). Without it, the rules have no targets and Today asks you to set them.

## 5. Load the sample in its own project (30 seconds)

1. Create an empty folder (for example `C:\Users\<you>\afterhours-sample`) and add it as a second project.
2. Open the inspector there and enable Nightshift.
3. Today's decision says to load the sample scene. Load it. The header now shows `SAMPLE`: everything that follows is synthetic fixture data, not a live build.

## 6. Walk the sample and make your first decision (two minutes)

1. **Read the decision.** Today shows: "The east jewel is reachable in 12.4 s. Your goal is at least 25 s." It is a goal blocker, measured as a simulated navigable estimate at the current scene revision. Below it, the vent and guard checks are `Unknown`: nobody has observed them.
2. **See it on the map.** "Show on map" opens a scaled plan centred on the east jewel, with the route, each leg's time and the geometry gaps. Its `Plan / Picture` switch shows Studio's pictures of a place you captured from Studio, with numbered marks; the sample has no pictures.
3. **Plan a fix.** "Plan a fix" opens an editable request (goal, evidence, constraints, a plan-only last line). Adding it puts the text in the thread's composer. Nothing is sent until you send it.
4. **Review the proposed change.** The **Changes** tab shows the sample's proposal "Move east to (210, 160)": the move in studs, its expected effect (12.4 s to 28.3 s, estimated) and the source diff of the scene file.
5. **Apply it to the sample.** The old results turn stale (they were measured at another revision) and Today now says there is an untested change.
6. **Rerun the checks.** Earliest pickup now passes at 28.3 s, computed from the moved geometry. The before/after table shows the change, and the vent and guard checks are still listed as missing.
7. **Decide.** Keep the move, knowing the route goal is met in simulation and that vents and guard sightlines are still unobserved; or restore the original, which reapplies the stored inverse and says "Restored and verified" when the scene matches its original revision. Either way you decided from a recorded result, its method and what it still lacks.

Next: [demo-walkthrough.md](./demo-walkthrough.md) for a scripted run of the same loop, [checks.md](./checks.md) to record your own observations, and [known-limits.md](./known-limits.md) before you rely on anything for a real build.
