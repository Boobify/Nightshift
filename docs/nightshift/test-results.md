# Test results

## Focused tests

Run each from the named package folder. `vp` is the repo's `node_modules/.bin/vp`.

| Area                                                                                              | From                 | Command                                                                                                            |
| ------------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Pure logic (checks, routes, recommendations, imports, memory, demo)                               | `packages/shared`    | `../../node_modules/.bin/vp test run src/nightshift`                                                               |
| Wire contracts                                                                                    | `packages/contracts` | `../../node_modules/.bin/vp test run src/nightshift.test.ts`                                                       |
| Server (store, Studio client and fake Studio, playtests, media, memory, agent tools, permissions) | `apps/server`        | `../../node_modules/.bin/vp test run src/nightshift src/mcp/toolkits/nightshift src/auth/RpcAuthorization.test.ts` |
| Inspector UI (logic and real-Chromium browser tests)                                              | `apps/web`           | `../../node_modules/.bin/vp test run src/components/nightshift`                                                    |

Latest results, 2026-12-12, after the final fix wave, at commit `62842897` with a clean working tree:

| Area                 | Result                                                       |
| -------------------- | ------------------------------------------------------------ |
| `packages/shared`    | Test Files 22 passed (22); Tests 177 passed (177)            |
| `packages/contracts` | Test Files 1 passed (1); Tests 4 passed (4)                  |
| `apps/server`        | Test Files 14 passed (14); Tests 113 passed, 1 skipped (114) |
| `apps/web`           | Test Files 12 passed (12); Tests 68 passed (68)              |

- The skipped server test is the symbolic-link-to-a-network-share refusal: creating links needs a Windows privilege this account lacks, so it is skipped here and runs where links can be made.
- The Studio tests run against a scripted fake Studio MCP server (`apps/server/src/nightshift/testing/fakeStudioMcp.mjs`) that returns the real server's reply formats, not the real Studio.

Other checks the task reports used: `vp run check <paths>` (format, lint, types) from the repo root, `vp run knip:check` (one pre-existing upstream finding, `isCiEnvironment`), and `vp run i18n:check`.

## Pre-existing Windows failures

These upstream tests fail on Windows before and after the fork's changes, for reasons unrelated to Nightshift (recorded in the Task 2 report):

- Path separators: `DesktopUpdates.test.ts` (two cases), `dev-runner.test.ts` (home-relative case), `DesktopClerk.test.ts` (bridge storage path), `DesktopWindow.test.ts` (preview guests), `os-jank.test.ts` (POSIX PATH fixtures).
- Symlink privilege (`EPERM symlink`): `cli/update.test.ts`, `DesktopCliCommand.test.ts`, `uninstall` tests, parts of `bootService.test.ts`.
- Shell or tools: `DesktopCliShim.test.ts` (runs `/bin/sh`), `cli/pair.test.ts` and `up` tests (Windows quoting of `--base-dir`), `build-desktop-artifact.test.ts` (`spawn vp ENOENT`), the WSL probe test in `DesktopBackendConfiguration.test.ts` (real WSL on the machine).
- Found while classifying the upstream merge of 2026-12-12 (they fail the same way on `after-hours` before the merge): four Linux desktop-entry branding cases, a backend-pool timeout and a home-owner wait in the desktop suite, and `bundledDev` and `McpAppFrame` in the web suite.
- The full server suite has not completed on the build machine since that merge: it exhausted memory (16 GB) and crashed Windows. The failing files were rerun two workers at a time and match plain upstream.
- Temporary folders: an occasional `EBUSY` when removing a test's temp folder, most likely on-access antivirus scanning; the Nightshift test kit retries removal a few times.

## Verified by hand in the real app

All by the controller, recorded in the ledger, with screenshots in the `evidence\screenshots\` folder kept beside the checkout, outside the repository.

| What                                 | How                                                                                    | Result                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unchanged upstream launch (baseline) | `vp run dev` on the base commit with an isolated home and a port offset                | Server and web started, 135 migrations applied                                                                                                                                                                                                                                                                                                                                                    |
| First acceptance loop                | Headless Chromium against `vp run dev`, isolated home, sample project                  | Passed: 12.4 s vs 25 s with `SAMPLE`; map centred with route and gaps; fix request added to the composer unsent; proposed change with scene and source diff; apply made evidence stale with an untested-change decision; rerun passed at 28.3 s with before/after; vent and guard still missing; restore said "Restored and verified"; reopening kept the thread and draft. Screenshots 00 to 19. |
| Windows launcher                     | `.\Nightshift.cmd` from PowerShell with `NIGHTSHIFT_HOME` set to a verification folder | Built, started Electron, backend on `127.0.0.1:4773`, main window created, data only in the verification folder, `~/.nightshift` not created, official T3 Code still listening on 3773. Log: `evidence\launcher-run.log`.                                                                                                                                                                         |
| Live Studio, read-only               | Studio tab against the real Studio MCP server                                          | Connected with "Live integration: verified" and a 10-row table from the live tool list; session listed; bind verified the same place; capture read the Server data model (0 gameplay objects matched); disconnect ended `cmd.exe`, its console host and `StudioMCP.exe`. No writes, no play control. Screenshots 20 to 25.                                                                        |
| All tabs and the After Hours suite   | Second visual pass with every feature in                                               | All 8 tabs render with no page errors; five-jewel sample, brief import and suite install work (5 pickup results, 20 escape orders, route alternatives, rules linked to brief sections). Screenshots 30 to 37 and 40 to 42.                                                                                                                                                                        |

Not verified by hand: installer packaging (not attempted), a narrow-window pass, a profile of the inspector open and closed, macOS and Linux.
