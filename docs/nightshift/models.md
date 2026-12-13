# Models and the sandbox place

The Models tab keeps the models Nightshift generated with Roblox Studio's generation tools, each with every version it has had. You describe a model, look at it from four sides, type what should change, and get a new version; old versions stay. Nightshift builds only in a scratch place you mark as the sandbox, never in your game.

## Mark a sandbox place

1. In Roblox Studio, open a scratch place (a new Baseplate is fine) beside your game, in Edit mode. Save it once so it has a file name of its own.
2. In the inspector's **Studio** tab, connect and look at **Sandbox place**. Every open session except the bound game place has **Mark as sandbox**.
3. Confirm. The dialog names the place and says "Nightshift may build and generate in this place. Use a scratch place, not your game."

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

- **Ready**, with the model's instance path, and four pictures from the north-east, south-east, south-west and north-west, taken in the sandbox around the model's position and size. If Studio does not report where the model is, the version says "No pictures: Studio did not report where the model is". If Studio's 3D view is not drawing (the window is minimized), the pictures come out blank: the version is still ready, has no pictures and says "Studio's 3D view is not drawing, so the pictures came out blank. Restore the Studio window (it is probably minimized) and capture again."
- For a procedural model, Studio's reply names no instance path, only the generation's name and id. Nightshift looks at `Workspace.<generation name>` in the sandbox and keeps that path only if the instance there (or one of several at that path) carries the same id in its `RBX_AI_GENERATION_ID` attribute; otherwise the version has no path and no pictures. The model's own attributes (every attribute not starting with `RBX_`, at most 30, as plain text) are kept with the version and shown in the model's detail under **Attributes you can change in Studio without regenerating**. Nightshift only shows them: change them in Studio.
- **Failed**, with Studio's reason.
- **Unknown**, when Studio's reply could not be read, when the sandbox stopped passing the checks above mid-job, or when Nightshift was restarted while the job ran ("Generation was interrupted. Check the sandbox place in Studio."). Unknown is never treated as done.

Limits, so nothing runs away: at most two generations at once (across projects) and 30 per project per day (UTC). The tab shows `N of 30 generations today`. Change the daily number in `.nightshift/generation.json` (`dailyCap`). Roblox does not publish what generation costs.

## Change a model

Open a model from the grid. Under **What should change?** type the change and press **Make a new version**. The new version's prompt is built from the version in use, in a fixed way: `<base prompt>. Changes: <first change>; <second change>…`, then the art direction. It is shown before you send it. When the new version is ready it becomes the one in use; **Use this version** on any ready version switches back. Versions are listed side by side with their pictures, prompt and state.

For a mesh, **Re-texture** sends your text to Studio's `generate_texture` for that version's instance path and records the result as a new version marked **Texture only**. Studio replaces the mesh in place, so the older version's instance now carries the new texture.

**Ask an agent to change it** puts a request in the thread's composer without sending it: the model's name and id, its instance path, the prompt history, the picture files, your change text, and the rule to work only in the sandbox place and never save or touch the game. Edit it and send it yourself. Agents read the models with `nightshift_status`; they get no Nightshift tool that writes to Studio.

To use a model in your game, copy it from the sandbox place into your game in Studio. Nightshift does not write to your game, and there is no "send to game".

Every text box works with your system's dictation (on Windows, press Win+H). Nightshift has no voice feature of its own.

## Art direction

One short text for the whole project (at most 600 characters), such as a palette, shapes or an era, edited at the top of the Models tab and stored in `.nightshift/style.json`. It is added to every generation and re-texture prompt. It starts empty. If it changes between showing a prompt and sending it, the server refuses and asks you to look again.

## Where it is kept

`.nightshift/models/<model id>/model.json` and `versions/<n>/version.json` with `views/*.jpg|png`; see [data-and-config.md](./data-and-config.md). Ids come from Nightshift, never from Studio. A version is not rewritten once it is ready. Studio's raw reply is kept as plain text, cut at 2 KB. Every write Nightshift attempts is a line in `.nightshift/sandbox-log.jsonl`.

What has not been checked against real Studio generation is listed in [known-limits.md](./known-limits.md#models-and-the-sandbox).
