# Checks

A check rule turns one design goal into something Nightshift can measure or ask you to observe. Rules live in `.nightshift/rules.json`; every result is a file in `.nightshift/runs/` that records its method, estimate kind, units, target, environment, source, scene revision, time and evidence. Rule kinds are defined in `packages/shared/src/nightshift/checks/kinds.ts`.

## Getting rules

- **Install the After Hours checks** (Checks tab) writes the suite below. With the After Hours brief imported as a design reference, each rule links to the brief's section and takes the brief's target. Without it, the same rules have no targets.
- **Loading a sample** merges the sample's route rules with the sample's targets, marked "Sample target, not your design goal" when they apply to a real scene.
- A Studio capture, agent scene or plain import in a project with no `rules.json` gets earliest pickup, vent continuity and guard sightline with no target.
- Installing again never overwrites a rule you edited (targets, enabled switch, design reference, or a hand edit to the file); a second install with nothing new leaves the file byte-identical.
- In the Checks tab you can turn a rule off, set its target, and link it to a section of an imported design reference. Changing a target rewrites the goal text and marks its source as yours.

## Rule kinds

"Computed" kinds are worked out from the scene's geometry every time the checks run; no passing value is stored by hand. "Observed" kinds stay `unknown` until a person (or an agent with Studio access) records a result; each shows the instruction in the "how" column as what is missing.

| Kind (suite rule ids)                                                                                                                                                   | What it is for (paraphrased; the rule's goal text and brief link say it exactly) | How                                                                                                   | Target, units                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `earliest-pickup`                                                                                                                                                       | A thief cannot reach and lift a jewel too soon                                   | Computed: fastest route from spawn to each jewel at the scene's walk speed, plus pickup time          | at least N s (brief: 25)                    |
| `pair-escape`                                                                                                                                                           | A clean two-jewel escape takes a set time                                        | Computed: spawn to first jewel to second jewel to van, plus both pickups, for every ordered pair      | between N and M s (brief: 60 to 90)         |
| `route-alternatives`                                                                                                                                                    | No single approach dominates                                                     | Computed: for each jewel, the best route against the best route left after removing each edge of it   | largest gap at most N % (brief: 15)         |
| `escape-options`                                                                                                                                                        | Every jewel has more than one way out                                            | Observed: walk every exit from each jewel to the van in Play mode, vents and alternate exits included | none                                        |
| `vent-continuity`                                                                                                                                                       | Vents connect what they claim to                                                 | Observed: a real crawl through each vent in both directions in Play mode                              | none                                        |
| `vent-crawl-both-ways`                                                                                                                                                  | Ducts are walkable with enclosed ends                                            | Observed: crawl every duct both ways in Play mode                                                     | none                                        |
| `grille-closure-during-use`                                                                                                                                             | Closing a grille on a thief behaves fairly                                       | Observed: a guard closes each grille while a thief is inside                                          | none                                        |
| `no-trapped-thief`                                                                                                                                                      | No place leaves a thief with no way out                                          | Observed: try to trap a thief behind every grille and door                                            | none                                        |
| `guard-sightline`                                                                                                                                                       | Guard positions see what they should                                             | Observed: a capture of what each guard position can see                                               | none                                        |
| `objective-coverage`                                                                                                                                                    | Guards can watch the right jewels                                                | Observed: which jewels each guard position can watch at once                                          | none                                        |
| `hazard-tells`                                                                                                                                                          | The hazard is readable and recoverable                                           | Observed: tells, reach, line of sight, recovery and reset in Play mode                                | none                                        |
| `first-session-milestone` (`first-session-10s`, `-30s`, `-90s`, `-180s`)                                                                                                | The first three minutes reach each milestone in time                             | Observed: time a fresh join to the milestone, noting entry and intro variant and network              | reached within N s (brief: 10, 30, 90, 180) |
| `mode-regression` (`mode-practice`, `mode-ranked`, `mode-role-swap`, `mode-elo`, `mode-loadouts`, `mode-reconnect`, `mode-timeout`, `mode-rematch`, `mode-round-reset`) | Each mode still works                                                            | Observed: play a full round in that mode                                                              | none                                        |
| `performance` (`performance-frame-time`, `-instance-count`, `-initial-transfer`, `-loading-phase`, `-touch-reach`, `-input-coverage`)                                   | The game runs well on real devices                                               | Observed: measure on a named device and network                                                       | none; units ms, instances, MB, s, %, %      |

| `launch-readiness` (`launch-<item>`, the Launch group) | The code wires up what Roblox Home recommendations rank on | Static code check: the item's API names in the project's scripts; five items are observed by a person | none |

Without the brief, the four milestone rules are one placeholder `first-session-milestone`. A targeted kind with no target is `unknown` with "a target for this check" missing, and Today offers to set one.

Notes on the computed kinds:

- Route times on a scene with a walkable graph are **simulated, navigable estimates**. On a Studio capture (no graph) they are **straight-line lower bounds**: below the target is `fail`, at or above it is `unknown`, because a lower bound cannot prove the goal is met. With the path script allowed, a capture's earliest pickup and two-jewel escapes use [Roblox pathfinding](#roblox-pathfinding) instead.
- `pair-escape` gives one `unknown` result naming exactly what is absent (no van, one jewel, no spawn, no edges) instead of guessing.
- `route-alternatives` fails with "Only one approach reaches <jewel>" when no alternative exists.
- First-session timings in Studio show friction, not retention; the tab says so.

### Roblox pathfinding

When you allow Nightshift's path script in the Studio tab ([studio.md](./studio.md#the-path-script-game-place-opt-in-read-only)), running the checks on a Studio capture asks Roblox's `PathfindingService`, in the bound place in Edit mode, for each leg the timed route rules need, in one script run. Those results have the estimate kind `pathfinding` (method `simulated`):

- The time is the path's length divided by the walk speed (the scene's, 16 studs/s for a capture), plus pickup time. It is labelled "Roblox pathfinding at 16 studs/s: ignores doors, hazards, interactions and other players" wherever it is shown, and the run keeps the speed, the waypoints and the parts digest.
- Unlike a straight-line bound it **can pass** a target, and fail it.
- No path ("NoPath", or only a path to the closest point) fails the check with "No walkable path found". A path Roblox could not compute, or one skipped when the script ran out of time, keeps the straight-line bound for that subject and says why; two-jewel escapes with such a leg are `unknown`.
- When the script cannot run (Studio in Play mode, no bound place, a scene from another place, a client without the permission to drive Studio), the straight-line bounds are kept, each saying "Roblox pathfinding was not run: <reason>". A sample or an imported scene is never measured this way. While the setting is off, everything is as before.
- Staleness: like any route result it follows the scene revision and tunables. It also follows the walls, which the revision does not cover: when a later script run or **Check for map changes** sees the place's parts change, it is stale with "walls or other parts changed since this was measured". Until then it says "Measured <time ago>. Nightshift cannot see wall changes by itself: check for map changes before trusting this."
- What it ignores: doors and grilles (Roblox sees their parts, open or closed as they are in Edit mode), vents unless they are walkable parts, moving hazards, interactions, other players, and Play-mode scripts. The game map draws the measured path (dashed) apart from the straight line (dotted), with its length and time.
- Only Nightshift records it: an agent or a person cannot submit a `pathfinding` result.

## Launch readiness

Roblox ranks Home recommendations on play-through rate, first-play bounce (under 60 s and 61–180 s), play days, playtime and days played with friends. No check makes a game spread; the Launch group checks, before launch, that the code calls the APIs that feed those signals. The items are data in `packages/shared/src/nightshift/checks/launchItems.ts` (one line each): an onboarding funnel, a round funnel, an invite prompt, invites with launch data, a referral reward, a shareable capture, custom events, economy events, and five items code cannot show (what a lone player does with no opponent, time to the first round against the 60 s and 180 s windows, two or more thumbnails, private servers, genre and description). Each row shows why it matters and a link to the Roblox docs.

- **Where the code comes from**, in order: Luau files on disk in the project (`.luau`, `.lua`, the Rojo or Script Sync case); if there are none, the bound Studio place through `script_grep` (see [studio.md](./studio.md)); otherwise every code item is `unknown` with "No scripts to read". The result says which was read and how many files.
- **What a pass means**: the API name appears in a script line outside a `--` comment, at the file and line shown (first match, with a count). The method is `static`: it shows the call exists, not that it runs or works. Not found is `fail`, naming the API. Economy events apply only when the scripts use `MarketplaceService`; otherwise the item is `unknown` with "Not applicable", never a pass. A manual item is never passed without a recorded observation.
- **Staleness** follows scripts only: "Mark scripts changed" makes launch results stale; a scene revision change does not. Each disk result records a digest of the file list, sizes and times (a Studio result, of the matches); running the checks again with the same scene, rules and scripts writes nothing.
- **Measured from playtests**: when a playtest ends with a first round time from its [`[NS]` markers](./playtest-markers.md) (`t` on the game's clock, or live console read times, labelled "from log times"), it is stored as a measured run of `launch-first-round-under-60s`: pass at 60 s or under, fail "inside the 61–180 s bounce window" up to 180 s, fail "past both bounce windows" above. The same time goes to a first-session rule whose title or goal names a round, or the open `first-session-milestone`, when the `player_joined` marker gives the entry and intro variant. Pasted or agent lines without `t` record nothing; a cancelled session records only failures; a session records once, when it ends.
- **Recommendations**: open launch items become at most three polish recommendations, one per theme (first session, friends and sharing, analytics), below every geometry failure and regression.
- The Launch group comes with "Install the After Hours checks", not with the plain zoo sample. Agents see the list and each item's state in `nightshift_status`.

## Result states

| State     | Meaning                                                                                                                                                                                                                          |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pass`    | The recorded value meets the target (or, for an observed kind, a person passed it with evidence or explicitly acknowledged none).                                                                                                |
| `fail`    | The recorded value misses the target, or the observer failed it.                                                                                                                                                                 |
| `unknown` | Nobody has measured or observed it at this revision, or the measurement cannot decide it (no target, a lower bound above the target). A missing observation is always `unknown`, never `pass`. The result lists what is missing. |
| `blocked` | Recorded by a person or agent when the check could not be carried out. Nightshift never computes it.                                                                                                                             |
| `stale`   | The result was valid when recorded, but something it depends on changed since. Never stored; worked out when read.                                                                                                               |

How staleness is decided (each kind declares what it depends on: geometry, scripts, tunables):

- **Geometry** follows the scene revision alone (a digest of walk speed, objects and edges). A geometry-dependent result recorded at another revision is stale. Restoring a change brings the revision back, so the original results are current again.
- **Walls** (pathfinding results only) follow the path script's parts digest: a run that saw other parts than the result was measured with makes it stale.
- **Scripts and tunables** follow time. "Mark scripts changed" or "Mark tunables changed" (or an agent's `invalidate`) makes every earlier result that depends on them stale. A fresh result after the mark is current.
- Results are never rewritten. History shows every result as it was recorded.

## How each result says it was obtained

| Method      | Estimate kind               | Typical source                                   |
| ----------- | --------------------------- | ------------------------------------------------ |
| `simulated` | `navigable-estimate`        | A computed route over the walkable graph         |
| `simulated` | `straight-line-lower-bound` | A computed route on a scene with no graph        |
| `simulated` | `pathfinding`               | Roblox's path solver, through the path script    |
| `measured`  | (any)                       | A measurement in Studio, by a person or an agent |
| `manual`    | `human-recording`           | A person's recording, with evidence              |
| `static`    | (none)                      | A launch item found in the project's scripts     |

Agent results are labelled "Reported by an agent with Studio access". Sample results carry `SAMPLE` everywhere they appear.

## Recording an observation

In the Checks tab, "Record observation" on a rule opens a form. The result is stored for the active scene's current revision with you as the recorder.

You must give:

- the state (`pass`, `fail`, `unknown`, `blocked`), the method, and a summary of what you observed;
- the environment (a short name, for example "Studio Play, desktop"); device, network, build and emulator are optional details;
- for a rule with a target, a `pass` or `fail` needs the value in the rule's units, and the state must agree with the value against the target;
- for first-session rules, the variant: entry `immediate-play`, `play-screen` or `garage`, and intro `with-intro` or `without-intro`;
- for a human recording, at least one evidence item;
- for a `pass` on an observed kind, evidence, or the explicit "No evidence attached" acknowledgement (which then shows on the result).

Evidence is one item per line as `<kind> <ref>`, with kind `media`, `note`, `run`, `thread` or `playtest`; "Add media from the library" fills in a media line. A straight-line lower bound can never be recorded as a pass. Refusals appear in the open form; nothing is written.

A playtest assertion linked to a rule becomes a manual result when the session finishes (see the Playtest tab). A first round time from a session's markers becomes a measured result (see [Launch readiness](#launch-readiness)). A timed rule cannot be passed this way, because an assertion carries no value; the reason is shown on the session.

## Environments and comparisons

- The newest result is kept per rule, subject, variant and environment, so a phone result does not replace a desktop one.
- Two results from different device, network or emulator settings are "Not comparable: different environments": no delta is shown.
- An emulator result is labelled "Emulator: cannot prove phone performance".

## Baselines

"Save the current results as a baseline" copies the newest results of the active scene into `.nightshift/baselines/`. A baseline holds one scene; a result from another scene is refused. The Baselines table compares a saved baseline with now, showing the current (effective) state, "Missing in the baseline", "Missing now", the delta with units, or "Not comparable". A baseline from an older revision says which revision it was measured at. Only the active scene's baselines are listed (the newest five).
