# Models and the sandbox place

The Models tab keeps the models Nightshift generated with Roblox Studio's generation tools, each with every version it has had. You describe a model, look at it from four sides, type what should change, and get a new version; old versions stay. Nightshift builds only in a scratch place you mark as the sandbox, never in your game.

## Mark a sandbox place

1. In Roblox Studio, open a scratch place (a new Baseplate is fine) beside your game, in Edit mode. Save it once so it has a file name of its own.
2. In the inspector's **Studio** tab, connect and look at **Sandbox place**. Every open session except the bound game place has **Mark as sandbox**.
3. Confirm. The dialog names the place, says "Nightshift may build and generate in this place, and moves each generated model to its own spot there with a fixed script. Use a scratch place, not your game." and shows that script.

The sandbox is stored in `.nightshift/sandbox.json` with the same identity the game binding keeps (session, place name, file, place id). Marking needs the same permission as binding (`terminal:operate`). **Clear sandbox** is always allowed.

What the server refuses, every time it is about to write:

- a sandbox that could be the game place: the same session, place id, file or name as the bound game, ignoring case (place id 0, an unpublished place, never counts as a match). This is checked when you mark it and again before every write, so binding the game to the sandbox's place later stops all writes;
- a sandbox session that is no longer open, or that now has another place open;
- a sandbox in Play mode (only Edit is allowed);
- anything when the session list cannot be read, or Studio is not connected.

Nothing falls back to another session. The game place stays read-only exactly as before. Nightshift never saves the sandbox place: **save it in Studio to keep generated models**.

## Make a model

In the **Models** tab, under **New model**, give a name (plain text, at most 80 characters), pick **Procedural** (a `ProceduralModel` of primitive parts whose attributes you can tune in Studio) or **Mesh** (a textured mesh, with optional size in studs and a triangle limit from 12 to 20000), and say what it should be. The exact prompt that will be sent is shown under the form: your text, then the project's art direction as `Art direction: …`. **Generate in the sandbox** sends it.

Generation runs in Studio in the background. The version shows **Generating**; Nightshift asks Studio about the job every few seconds (each check waits at most 5 seconds) and the tab updates by itself, also after you close and reopen the panel. When Studio reports the job done:

- **Ready**, with the model's instance path, and four pictures from the north-east, south-east, south-west and north-west, taken in the sandbox around the model's position and size. If Studio does not report where the model is, the version says "No pictures: Studio did not report where the model is". Pictures need the Studio window visible on screen: if it is minimized or hidden behind other windows, Studio's 3D view is not drawing, and the version is still ready, has no pictures and says "Studio's 3D view is not drawing, so no picture could be taken. Bring the Studio window to the front (it is hidden behind other windows or minimized) and try again." (what Studio answers in each case: [studio.md](./studio.md#pictures-of-the-map-capture-views)). Bring Studio to the front and press **Retake pictures** on that version.
- For a procedural model, Studio's reply names no instance path, only the generation's name and id. Nightshift looks at `Workspace.<generation name>` in the sandbox and keeps that path only if the instance there (or one of several at that path) carries the same id in its `RBX_AI_GENERATION_ID` attribute; otherwise the version has no path and no pictures. The model's own attributes (every attribute not starting with `RBX_`, at most 30, as plain text) are kept with the version and shown in the model's detail under **Attributes you can change in Studio without regenerating**. Nightshift only shows them: change them in Studio.
- **Failed**, with Studio's reason.
- **Unknown**, when Studio's reply could not be read, when the sandbox stopped passing the checks above mid-job, or when Nightshift was restarted while the job ran ("Generation was interrupted. Check the sandbox place in Studio."). Unknown is never treated as done.

### Each version in its own spot

Studio puts every generated model at the same place, so versions would overlap and their pictures would show each other. Before a procedural version's pictures are taken, once Studio has finished it and Nightshift knows its name and generation id, Nightshift moves it to its own spot with the fixed arrange script ([studio.md](./studio.md#the-arrange-script-sandbox-only)), through the same sandbox checks as every write. The pictures are then taken around the model where it now stands.

- Spots are a grid: spot n is at x = 60 + 40 × (n mod 8), z = 40 × floor(n / 8), so the first is 60 studs east of a baseplate's spawn. The model keeps its height and rotation.
- A version's spot is stored on it (`pad`, shown as "Spot n+1") and never changes; spots are handed out from `.nightshift/pads.json` and never reused, even after a failed move.
- If the move fails (a Studio without `execute_luau`, the model not found by name and id, the sandbox not passing the checks), the version is still ready, stays where Studio put it, says "Could not move this version to its own spot: <reason>", and its pictures are still taken.
- **Give every version its own spot** (Models tab, shown while some found procedural version has no spot) moves each of those versions in turn and takes its pictures again. A version made before this build is found by the generation id in Studio's stored reply. A refusal by the sandbox checks stops it and is logged.
- Meshes and re-textures are not moved: Studio reports no generation id for them.

Every move is a line in `.nightshift/sandbox-log.jsonl` (tool `execute_luau`, with the name, id and spot). Nothing else in the sandbox is touched, and the sandbox is never saved.

Limits, so nothing runs away: at most two generations at once (across projects) and 30 per project per day (UTC). The tab shows `N of 30 generations today`. Change the daily number in `.nightshift/generation.json` (`dailyCap`). Roblox does not publish what generation costs.

## Change a model

Open a model from the grid. Under **What should change?** type the change and press **Make a new version**. The new version's prompt is built from the version in use, in a fixed way: `<base prompt>. Changes: <first change>; <second change>…`, then the art direction. It is shown before you send it. When the new version is ready it becomes the one in use; **Use this version** on any ready version switches back. Versions are listed side by side with their pictures, prompt and state.

**Retake pictures**, on every ready version whose instance path Studio confirmed, takes its four pictures again where the model stands now (it does not move it), with the same permission and sandbox checks as the first time. New pictures replace the old ones and clear the version's note. If no picture could be taken, the version keeps what it had and the reason is shown.

For a mesh, **Re-texture** sends your text to Studio's `generate_texture` for that version's instance path and records the result as a new version marked **Texture only**. Studio replaces the mesh in place, so the older version's instance now carries the new texture.

**Ask an agent to change it** puts a request in the thread's composer without sending it: the model's name and id, its instance path, the prompt history, the picture files, your change text, and the rule to work only in the sandbox place and never save or touch the game. Edit it and send it yourself. Agents read the models with `nightshift_status`; they get no Nightshift tool that writes to Studio.

To use a model in your game, copy it from the sandbox place into your game in Studio. Nightshift does not write to your game, and there is no "send to game".

Every text box works with your system's dictation (on Windows, press Win+H). Nightshift has no voice feature of its own.

## Art direction

One short text for the whole project (at most 600 characters), such as a palette, shapes or an era, edited at the top of the Models tab and stored in `.nightshift/style.json`. It is added to every generation and re-texture prompt. It starts empty. If it changes between showing a prompt and sending it, the server refuses and asks you to look again.

## Where it is kept

`.nightshift/models/<model id>/model.json` and `versions/<n>/version.json` with `views/*.jpg|png`; see [data-and-config.md](./data-and-config.md). Ids come from Nightshift, never from Studio. A version is not rewritten once it is ready, except that **Give every version its own spot** adds its spot and new pictures, and **Retake pictures** replaces its pictures. Studio's raw reply is kept as plain text, cut at 2 KB. Every write Nightshift attempts is a line in `.nightshift/sandbox-log.jsonl`.

What has not been checked against real Studio generation is listed in [known-limits.md](./known-limits.md#models-and-the-sandbox).
