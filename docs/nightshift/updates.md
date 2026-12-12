# Updates

Nightshift runs from a source checkout started with `Nightshift.cmd`; there is no installer. It updates that checkout from the checkout's own Git remote `origin` (your GitHub repository), by fast-forward, when you say so. T3 Code's own updater stays off: Nightshift never asks T3 Code's release feed, npm or electron-updater for anything, and never touches the `upstream` remote.

## Publish an update

On the copy where you work:

```
git commit -m "..."          # commit what you want to ship
git push origin after-hours
```

Every other copy whose `origin` is that repository sees the new commits at its next check.

## How a copy checks

The server checks a little after it starts (about 20 seconds; startup never waits for it), then every 30 minutes, and when you press **Check for updates** in Settings, beside the app version. Checks never overlap. A check:

1. Finds the checkout the running server was built from (`git rev-parse --show-toplevel` from the server's own folder). No checkout, no `origin`, a detached HEAD, or an `origin` that points at the official T3 Code repository (`pingdotgg/t3code`, in any URL form): nothing is fetched and the feature stays silent.
2. Picks the branch: the current branch's upstream if it is on `origin`, otherwise `origin/<current branch>`.
3. Asks `origin` for that branch only (`git ls-remote`, then `git fetch` of that one branch). Git runs without a shell, with credential prompts off (`GIT_TERMINAL_PROMPT=0`) and a 60-second limit. A remote that has no such branch yet (for example an empty repository) counts as up to date.
4. Compares HEAD with `origin/<branch>`: commits behind, commits ahead, whether they share history, the newest commit's subject, and whether tracked files have uncommitted changes (`git status --porcelain --untracked-files=no`).

## What you see

| State                                            | Sidebar (bottom left, where T3 Code shows its update button)                | Settings line                                           |
| ------------------------------------------------ | --------------------------------------------------------------------------- | ------------------------------------------------------- |
| Behind, nothing in the way                       | `Update available: N new commits`, the newest subject, an **Update** button | the same                                                |
| Applying                                         | `Updating…`                                                                 | the same                                                |
| Applied                                          | `Updated. Close Nightshift and start it again to finish.`                   | the same                                                |
| Blocked                                          | `Update waiting, but this copy has …` and why                               | the same                                                |
| Up to date                                       | nothing                                                                     | `Up to date. Last checked …`                            |
| Check failed (offline, sign-in refused, timeout) | nothing                                                                     | `Could not check for updates. Last successful check: …` |
| No usable `origin`                               | nothing                                                                     | `This copy has no GitHub remote to update from.`        |

The commit subject is shown as plain text, one line, at most 120 characters. Reading the status needs the connection's read permission; checking and updating need its terminal permission (the same one connecting Studio needs).

## Applying

**Update** checks again, then runs `git merge --ff-only origin/<branch>`. Nothing else: no reset, stash, rebase, force or checkout of files. It refuses, and says why, when:

- tracked files have uncommitted changes (commit or remove them first);
- this copy has commits that GitHub lacks, so a fast-forward is impossible (push or remove them first);
- the two histories share no commit (update by hand with Git).

After it succeeds, close Nightshift and start it again with `Nightshift.cmd`. On start the launcher reinstalls dependencies when `pnpm-lock.yaml` changed (`pnpm install --frozen-lockfile`) and rebuilds because HEAD moved. There is no restart button: restarting the app alone would not rebuild.
