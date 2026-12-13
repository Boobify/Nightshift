# Nightshift

> **Unofficial fork.** Nightshift is an unofficial fork based on the T3 Code source code. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. or Roblox Corporation.

Nightshift is a personal development harness for the Roblox game After Hours. It is the T3 Code desktop app (coding agents in threads, terminal, diffs) plus a project inspector that keeps the game's scene, checks, decisions and evidence beside the agent threads.

What the inspector does, per project, once you turn it on:

- **Today** names the one decision that matters next, with the evidence behind it, and lists what is up next.
- **Checks** holds the rules that encode the design goals (route times, vents, guard play, first session, modes, performance, launch readiness) and every result with how it was obtained.
- **Map** draws the scene as a scaled overhead plan with routes and gaps, or, in Picture mode, shows Studio's pictures of a captured place with numbered marks you can click.
- **Changes** reviews a proposed scene change, applies it to the sample, reruns the checks and restores it.
- **Studio** connects to Roblox Studio's MCP server read-only, binds the project to one place and captures its scene.
- **Playtest**, **Demo** and **Memory** keep playtest sessions and logs, demo footage and a demo checklist, and project notes that agents can read.
- **Models** keeps the models generated in a scratch place you mark as the sandbox, with every version, four pictures each, and a box to type what should change.

Every result says whether it was simulated, measured or reported by a person, and sample data is labelled `SAMPLE` everywhere. Nightshift runs beside an installed T3 Code without sharing its data, ports or protocol, and never updates itself from upstream. It updates only from its own checkout's `origin` remote, when you apply it ([updates.md](./updates.md)).

## Documents

| Document                                     | Read it to                                                                            |
| -------------------------------------------- | ------------------------------------------------------------------------------------- |
| [onboarding.md](./onboarding.md)             | Go from a fresh checkout to a first evidence-backed decision in five minutes          |
| [demo-walkthrough.md](./demo-walkthrough.md) | Show the sample loop to someone, matching the screenshots                             |
| [data-and-config.md](./data-and-config.md)   | Find every file Nightshift writes, back it up, or remove it                           |
| [studio.md](./studio.md)                     | Understand what the Studio connection reads, never does, and how agents fill the gaps |
| [models.md](./models.md)                     | Mark a sandbox place, generate models, and change them version by version             |
| [checks.md](./checks.md)                     | Understand each rule kind, the result states, and how to record an observation        |
| [playtest-markers.md](./playtest-markers.md) | Print `[NS]` markers from the game so playtests measure the first round and rounds    |
| [updates.md](./updates.md)                   | Publish a Nightshift update to GitHub and apply it on another copy                    |
| [known-limits.md](./known-limits.md)         | See what does not work, is not verified, or is out of scope                           |
| [test-results.md](./test-results.md)         | See the focused test commands, their latest results, and what was verified by hand    |
| [upstream-sync.md](./upstream-sync.md)       | Rebase Nightshift on a newer T3 Code commit                                           |

Nightshift is based on [T3 Code](https://github.com/pingdotgg/t3code) at commit `50631219` (MIT; the license covers the source only, not the T3 Code name or marks, see [TRADEMARK.md](../../TRADEMARK.md)).
