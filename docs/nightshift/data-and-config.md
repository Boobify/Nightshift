# Data and configuration

Every place Nightshift keeps something, what is in it, and how to back it up or remove it. Values come from `packages/shared/src/nightshift/identity.ts` unless noted.

## Nightshift's home

The home is `~/.nightshift` (on Windows `C:\Users\<you>\.nightshift`). Set `NIGHTSHIFT_HOME` to use another folder. Nightshift refuses to start when the home is the official T3 Code folder `~/.t3` itself (case, trailing dots and spaces are ignored in that comparison; junctions, symbolic links and 8.3 short names are not resolved). Subfolders of `~/.t3` are allowed.

Inside the home, the T3 Code server keeps its usual state. Which subfolder depends on how you started it:

| Started with                                              | State folder                                              |
| --------------------------------------------------------- | --------------------------------------------------------- |
| `Nightshift.cmd`, `vp run nightshift` (built desktop app) | `<home>/userdata`                                         |
| `vp run dev` with no home flag, from the main checkout    | `~/.nightshift/dev`                                       |
| `vp run dev --home-dir <dir>` (or `NIGHTSHIFT_HOME` set)  | `<dir>/userdata`                                          |
| `vp run dev` inside a linked Git worktree                 | `<worktree>/.t3/userdata` (worktree-local, never `~/.t3`) |

A state folder holds the threads database `statev2.sqlite`, `attachments/`, `logs/`, and `nightshift/studio.json` (below). `<home>/caches` holds provider status caches. The launcher prints the home it uses (`Nightshift data directory: ...`).

`<state folder>/nightshift/studio.json` stores the Studio MCP command you typed in the Studio tab, so the next connection reuses it. It is per Nightshift install, not per project. Nothing else about Studio is stored outside the project.

## Desktop app folders (Windows)

| What                                             | Where                                                                                                                                                                        |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Electron profile (window state, browser storage) | `%APPDATA%\nightshift`; the development desktop app uses `%APPDATA%\nightshift-dev`                                                                                          |
| Compile cache                                    | `%TEMP%\nightshift\compile-cache`                                                                                                                                            |
| Built app (in the checkout, Git-ignored)         | `apps/desktop/dist-electron/` and `apps/web/dist/`; the build stamp `apps/desktop/dist-electron/.nightshift-built-tree` records the commit and a hash of uncommitted changes |
| Managed policy file (read if present)            | `C:\Program Files\Nightshift\policy.json`, registry `HKLM\SOFTWARE\Policies\Nightshift`                                                                                      |

The inspector's per-thread view (selected tab, object, rule, playtest) and the "since you last worked" marker live in the profile's browser storage under the key `t3code:nightshift-panel-state:v1`. Losing them loses nothing recorded.

T3 Code's own profile names (`t3code-v2`, `t3code-dev`), its app id and its policy locations are never read or written.

## Ports and protocol

|                                  | Port                                                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Built desktop app's server       | 4773 (override with `NIGHTSHIFT_PORT`)                                                                                    |
| Development build                | server 14773, web 6733 (`T3CODE_PORT_OFFSET` or `T3CODE_DEV_INSTANCE` shift both; the dev runner prints the actual ports) |
| Official T3 Code, for comparison | 3773                                                                                                                      |

The protocol schemes are `nightshift` and `nightshift-dev` (T3 Code uses `t3code`). The desktop source contains no runtime call that registers the scheme with Windows; installer builds declare it in their build configuration, and no installer has been built (see [known-limits.md](./known-limits.md#build-and-packaging)). The app id is `local.nightshift.desktop` (`local.nightshift.desktop.dev` in development).

## Environment variables

| Variable                                    | Effect                                                                                                                                                                                                                                                                 |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NIGHTSHIFT_HOME`                           | The home folder. Read by the launcher, the desktop app, the dev runner and the server CLI. An invalid value fails startup.                                                                                                                                             |
| `NIGHTSHIFT_PORT`                           | The built desktop app's and server CLI's port.                                                                                                                                                                                                                         |
| `T3CODE_HOME`, `T3CODE_PORT`                | Set by the dev runner for its own child processes. A packaged desktop app ignores them. A bare server CLI (`node apps/server/src/bin.ts serve`) falls back to them only when `NIGHTSHIFT_*` is unset; see [known-limits.md](./known-limits.md#isolation-from-t3-code). |
| `T3CODE_PORT_OFFSET`, `T3CODE_DEV_INSTANCE` | Shift the development ports.                                                                                                                                                                                                                                           |
| `T3CODE_DEV_SEED=1` or `vp run dev --seed`  | Seeds a new development database from the official `~/.t3/userdata/statev2.sqlite`, read-only. Off by default; a warning is printed when it runs.                                                                                                                      |
| `T3CODE_TELEMETRY_ENABLED`                  | Ignored: product analytics are off in this build regardless.                                                                                                                                                                                                           |
| `T3CODE_OTLP_TRACES_URL` and friends        | Export traces to your own OpenTelemetry endpoint, as upstream. Nothing is exported unless you set one.                                                                                                                                                                 |

T3 Code's updates, the background service and adding `t3` to PATH are disabled in code; no variable turns them on. Nightshift's own update check ([updates.md](./updates.md)) stores nothing: its status lives in the server's memory. A check updates the checkout's remote-tracking branch `origin/<branch>`, and the launcher records the lockfile it last installed from in `node_modules/.nightshift-installed-lockfile` (Git-ignored), so it reinstalls only when `pnpm-lock.yaml` changes.

## A project's `.nightshift/` folder

Enabling Nightshift in a project creates `<project>/.nightshift/`. A project without `.nightshift/project.json` is untouched. Everything is JSON (or Markdown and JSON Lines where noted); nothing is stored in the threads database. Records are validated when read: a damaged file shows as a problem in the inspector and is not overwritten.

| Path                                                                                 | What it holds                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `project.json`                                                                       | Enabled flag, name, focus (`demo-tonight`, `full-rebuild`, `fix-a-bug`, `explore`; new projects start in `full-rebuild`), the active scene id, and the Studio binding                                                                                                                                              |
| `.gitignore`                                                                         | Written on enable; keeps `media/`, `cache/`, `trash/`, `exports/` and the scenes' `views/` out of Git. Missing lines are appended later; your own lines are kept.                                                                                                                                                  |
| `scenes/<id>.json`                                                                   | Scenes: the sample (`zoo-sample`), the five-jewel sample (`five-jewel-sample`), Studio captures (`studio-<place>`), agent submissions, manual imports (`imported` for a fixture)                                                                                                                                   |
| `scenes/history/<id>-<capturedAt>-<revision>.json`                                   | The previous version of a scene, kept whenever a capture, import or agent submission replaces it                                                                                                                                                                                                                   |
| `scenes/<id>/views/<revision>/`                                                      | Capture views: five pictures (`top`, `north-east`, `south-east`, `south-west`, `north-west`, `.jpg` or `.png`) and `views.json` (each camera, field of view, picture size, the labels, scene revision, time, Studio session; `projection: "computed"`). The newest 5 revisions per scene are kept. Ignored by Git. |
| `rules.json`                                                                         | The check rules, with targets and links to design-reference sections                                                                                                                                                                                                                                               |
| `runs/<id>.json`                                                                     | Every check result. Never rewritten; staleness is worked out when read.                                                                                                                                                                                                                                            |
| `changes/<id>.json`                                                                  | Proposed scene changes, their status, and the stored inverse used to restore                                                                                                                                                                                                                                       |
| `overrides.json`                                                                     | Pinned, snoozed and dismissed recommendations                                                                                                                                                                                                                                                                      |
| `invalidations/<id>.json`                                                            | "Scripts changed" / "tunables changed" marks, and the geometry record each apply or restore leaves                                                                                                                                                                                                                 |
| `baselines/<id>.json`                                                                | Saved sets of results, copied from `runs/`, for one scene                                                                                                                                                                                                                                                          |
| `design/<sha256>.md`, `design/index.json`                                            | Imported design references (each version kept) and their index                                                                                                                                                                                                                                                     |
| `mapping.json`                                                                       | How Studio instance names and classes become roles, and the attribute name (`NightshiftRole`); written with defaults after the first capture                                                                                                                                                                       |
| `lease.json`                                                                         | Who holds the Studio write lease and until when (30 minutes)                                                                                                                                                                                                                                                       |
| `scenarios/<id>.json`                                                                | Playtest scenarios                                                                                                                                                                                                                                                                                                 |
| `playtests/<id>.json`, `playtests/<id>.log.jsonl`                                    | Playtest sessions (with a copy of the scenario as played) and their logs, one event per line, at most 20,000 events                                                                                                                                                                                                |
| `memory/<id>.json`                                                                   | Project memory entries (a forgotten entry keeps its id with the text blanked)                                                                                                                                                                                                                                      |
| `context-log.json`                                                                   | The last 200 items you added to a thread with Ask about this or Pin to thread                                                                                                                                                                                                                                      |
| `demo/checklist.json`, `demo/runsheet.json`, `demo/drafts.json`, `demo/include.json` | The demo checklist, run sheet, drafts and the media you chose to include in a handoff                                                                                                                                                                                                                              |
| `media-index.json`, `media/<id>.<ext>`                                               | The media library (at most 500 items) and the files, copied in with a sha256. Ignored by Git.                                                                                                                                                                                                                      |
| `exports/<time>/nightshift-export.json`                                              | A project export: config, rules, active scene, every run and change. No media. Ignored by Git.                                                                                                                                                                                                                     |
| `exports/<time>-<id>-handoff/`                                                       | A demo handoff: used media, `runsheet.md`, `checklist.md`, `contact-sheet.html`, `manifest.json`. Ignored by Git.                                                                                                                                                                                                  |
| `trash/`                                                                             | Deleted scenarios and media (file plus record). Ignored by Git.                                                                                                                                                                                                                                                    |
| `cache/`                                                                             | Reserved and ignored by Git; nothing writes to it in this build.                                                                                                                                                                                                                                                   |

The records outside the ignored folders are plain text and can be committed with the game. A Roblox place file is not restored by Git: `changes/` only restores scene files Nightshift owns.

## Back up

- **Project records:** commit `<project>/.nightshift/` (the ignored folders stay out), or copy the whole folder. Copy `media/` separately if you want the footage.
- **Threads and settings:** with Nightshift closed, copy the state folder from the table above (for the desktop app, `~/.nightshift/userdata`).
- **Profile:** `%APPDATA%\nightshift` holds window state and browser storage only; backing it up is optional.

## Remove everything

1. Close Nightshift.
2. Delete the home: `~/.nightshift` (or your `NIGHTSHIFT_HOME`, or the folder you passed to `--home-dir`).
3. Delete `%APPDATA%\nightshift`, `%APPDATA%\nightshift-dev` and `%TEMP%\nightshift`.
4. In each project you enabled, delete `.nightshift/`. (Turning Nightshift off in the inspector only sets `enabled: false`; it keeps the records.)
5. Delete the checkout.

None of this touches `~/.t3`, T3 Code's profile, or its port.
