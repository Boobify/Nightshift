# Syncing with upstream T3 Code

Nightshift is branch `after-hours` on top of T3 Code commit `50631219`. The remote `upstream` points at `https://github.com/pingdotgg/t3code.git`. This page is for rebasing onto, or merging, a newer upstream commit. A trial merge of `d6f35a9a85` is recorded in [Trial merge of d6f35a9a85](#trial-merge-of-d6f35a9a85) below.

## How the patch is shaped

- New code lives in new files under `nightshift` folders: `packages/contracts/src/nightshift.ts`, `packages/shared/src/nightshift/`, `apps/server/src/nightshift/`, `apps/server/src/mcp/toolkits/nightshift/`, `apps/web/src/components/nightshift/`, `scripts/nightshift-*.ts`, `scripts/lib/nightshift-brand-transform.ts`, `assets/nightshift/`, and `Nightshift.cmd`. These rarely conflict.
- Edits to upstream files are meant to be small additive hunks. At `e5475dc3` the fork touches 325 files (`git diff --stat 50631219..HEAD`: 40,657 insertions, 648 deletions): 148 added, 177 modified upstream files.
- **No database migrations.** Nightshift stores its records as files in each project's `.nightshift/`. Upstream owns the migration numbers in `apps/server/src/persistence/Migrations/`; a colliding number stops the database from starting. Keep it that way: `git diff --name-only <new base>..HEAD -- apps/server/src/persistence` must stay empty.

## Upstream files the fork edits

Generated with `git diff --name-status 50631219..HEAD` (status `M`). Regenerate it before each rebase; the list below is a map, not a substitute.

**Identity and isolation** (home, profile, ports, scheme, app id, updates, service, PATH, analytics). Most import values from `packages/shared/src/nightshift/identity.ts`.

- Desktop: `apps/desktop/package.json`, `resources/installer.nsh`, `scripts/electron-launcher.mjs`, `src/app/` (`DesktopApp`, `DesktopAppIdentity`, `DesktopCliCommand`, `DesktopCliShim`, `DesktopConfig`, `DesktopEarlyElectronStartup`, `DesktopEnvironment`, `DesktopLegacyLocalStorage`, `DesktopPreReadyPlatform`, `DesktopStartupRecovery`, `DesktopStatePaths`, `DesktopUserData`), `src/backend/DesktopBackendConfiguration.ts`, `src/compileCache.ts`, `src/electron/ElectronProtocol.ts`, `src/updates/DesktopUpdates.ts`, `src/window/DesktopApplicationMenu.ts`, `src/window/DesktopFrontendPages.ts`, and their tests.
- Server: `src/config.ts`, `src/os-jank.ts`, `src/httpCors.ts`, `src/cliCompileCache.ts`, `src/binCli.ts`, `src/cli/` (`app`, `browser`, `config`, `pair`, `service`, `theme`, `trace`, `triage`, `update`), `src/cloud/` (`bootService`, `npmRelease`, `selfUpdate`), `src/telemetry/AnalyticsService.ts`, `src/startupAccess.ts`, `src/serverRuntimeStartup.ts`, `src/httpResponseErrorGuard.ts`, and their tests.
- Shared: `codexAuthHandoff.ts`, `managedPolicyFile.ts`, `promptLinks.ts`, `providerAuthReturnUrl.ts`, `remote.ts`; `packages/client-runtime/src/threadReference.ts`.
- Scripts and config: `scripts/dev-runner.ts`, `scripts/build-desktop-artifact.ts`, `scripts/scenarios/start-app.ts`, `.agents/skills/launch-video/scripts/stage-env.mjs`, `apps/web/vite/desktopFrontend.ts`, root `package.json`, `knip.jsonc`, `t3.json`.

**Branding** (name, icons, wordmark, theme, promotional surfaces gated off by `NIGHTSHIFT_OFFICIAL_SERVICES`).

- `README.md`, `apps/web/index.html`, `apps/web/public/*` icons and manifest, `apps/web/vite.config.ts`, `apps/desktop/vite.config.ts`, `apps/desktop/src/app/DesktopAssets.ts`, `scripts/lib/brand-assets.ts`.
- Web: `branding.ts`, `branding.logic.ts`, `index.css`, `hooks/useTheme.ts`, `hooks/useStartTriage.ts`, `lib/bootError.ts`, `components/T3Wordmark.tsx`, `T3AppIcon.tsx`, `HostedEmptyState.tsx`, `onboarding/WelcomePage.tsx`, `promptLinks/HostedPromptLinkLanding.tsx`, `promptLinks/copyPromptLink.ts`, `settings/SettingsPanels.tsx`, `settings/ThemePreviewCircles.tsx`, `sidebar/SidebarChrome.tsx`, `ui/standalone-page.tsx`, `chat/TimelineToolActivityIcon.tsx`, `chat/V2LifecycleRow.tsx`.
- `packages/shared/src/themePalettes.ts`, `packages/contracts/src/ipc.ts` (stage label `Latest`), `apps/desktop/src/preview/AnnotationStyles.generated.ts` (regenerated).

**Panel registration** (the inspector as a right-panel surface, its shortcut and commands).

- `apps/web/src/rightPanelStore.ts`, `closedViewStore.ts`, `components/RightPanelTabs.tsx`, `components/chat/RightPanelSurfaceContent.tsx`, `components/chat/useRightPanelActions.ts`, `components/ChatView.tsx`, `components/CommandPalette.tsx`, `lib/copyThreadReference.ts`, `components/settings/KeybindingsSettings.logic.ts`, `hooks/useCopyToClipboard.test.ts`.
- `packages/contracts/src/keybindings.ts`, `packages/shared/src/keybindings.ts` (`mod+alt+o`), `docs/user/keybindings.md`.

**RPC and authorization.**

- `packages/contracts/src/rpc.ts`, `packages/contracts/src/clientRpcPermissions.ts` (payload-aware scopes: `connectStudio`, `bindStudio`, `captureScene`, `refreshStudios` and `importMedia` need `terminal:operate`), `packages/contracts/src/index.ts` (one export line).
- `apps/server/src/ws.ts` (also tells `execute` whether the caller holds `terminal:operate`), `apps/server/src/server.ts`, `apps/server/src/auth/RpcAuthorization.ts`, `apps/server/src/observability/RpcInstrumentation.ts`, and tests.
- `packages/client-runtime/src/rpc/client.ts`, `packages/client-runtime/src/state/server.ts`.
- Source updates from `origin` ([updates.md](./updates.md)): the `nightshift.sourceUpdate.*` entries in the files above (`execute` needs `terminal:operate`), one line each in `sidebar/SidebarChrome.tsx` and `settings/SettingsPanels.tsx` placing the notice and the Settings row, and a `ws.test.ts` mock.

**MCP toolkit** (`nightshift_status`, `nightshift_submit`).

- `apps/server/src/mcp/McpHttpServer.ts`, `apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts` (read-only allowlist) and its test, `apps/server/src/provider/agentContextBudget.json` and `AgentContextBudget.test.ts`.
- `packages/shared/src/t3McpToolPresentation.ts`, `t3McpToolPresentationCopy.ts`, `packages/client-runtime/src/t3ToolSummary.ts`.

**i18n catalogs.** All 11 files in `apps/web/src/i18n/translations/` and all 11 in `apps/mobile/src/i18n/translations/` (keys appended for the inspector and the tool summaries).

## Where conflicts will concentrate

1. **The identity sites.** Every place upstream names its home, profile, port, scheme, app id, policy path or update feed was edited to read from `identity.ts`. When upstream adds a new such site (a new path under `~/.t3`, a new port, a new protocol handler), it will not conflict; it will silently point at the official install. That is why the isolation search below matters more than the conflict list.
2. **The brand transform.** `scripts/lib/nightshift-brand-transform.ts` rewrites `T3 Code` to `Nightshift` at build time in `apps/web`, `apps/desktop`, `packages/client-runtime` and `packages/shared` source (not tests, not `nightshift` folders), except on lines marked `nightshift-brand-keep`. Upstream text changes need no edit, but a new upstream string that must keep naming T3 Code (attribution, legal) needs the marker. It is plugged into `apps/web/vite.config.ts` and `apps/desktop/vite.config.ts`; a reshaped Vite config there is a likely conflict.
3. **Right-panel registration.** The inspector mirrors how upstream registers the `subagents` surface. If upstream changes that registration, follow the `subagents` changes for `nightshift`.
4. **RPC and scope tables.** `rpc.ts`, `ws.ts`, `RpcAuthorization.ts` and `clientRpcPermissions.ts` grow with every upstream feature; Nightshift's hunks are additive entries.
5. **Generated files.** The i18n catalogs (regenerate rather than hand-merge, then `vp run i18n:check`), `agentContextBudget.json` (the budget test reports the new byte count), and `AnnotationStyles.generated.ts`.

### Rebase hot spots

Files the final review expects to conflict or need a second look on every rebase:

- `scripts/build-desktop-artifact.ts` and its test.
- `apps/desktop/src/app/DesktopUserData.ts`.
- `apps/server/src/telemetry/AnalyticsService.ts`.
- `README.md`.
- `apps/desktop/scripts/electron-launcher.mjs`.
- The i18n catalogs (`apps/web` and `apps/mobile`). On Windows `i18n:generate` re-sorts every catalog; commit the base's text plus only the new keys.
- `apps/desktop/src/preview/AnnotationStyles.generated.ts`.
- `apps/server/src/provider/agentContextBudget.json`.
- `packages/client-runtime/src/state/peerPairingCode.ts` (one `nightshift-brand-keep` marker).
- Upstream's `copyPromptLink` test suite never runs in this build ("Copy prompt link" is hidden); a rebase that changes it is not covered by its tests here.

## Rebase steps

```sh
git fetch upstream
git switch after-hours
git rebase --onto <new upstream commit> 50631219 after-hours
# resolve conflicts, then:
../tools/pnpm/node_modules/.bin/pnpm install --frozen-lockfile
```

Update the base commit where it is written down: `NIGHTSHIFT_UPSTREAM_ATTRIBUTION` in `packages/shared/src/nightshift/identity.ts` (shown in Settings, About this build), the root `README.md`, and this page.

## Re-audit after a rebase

Run all of these.

1. **No migrations:** `git diff --name-only <new base>..HEAD -- apps/server/src/persistence` prints nothing.
2. **Isolation search.** Look for new references to the official install and compare the hit list with the same search on the old base (accepted hits are listed with reasons in `.superpowers/sdd/nightshift/task-2-report.md`):
   ```sh
   git grep -nE "t3code-v2|com\.t3tools\.t3code|\"t3code(-dev)?\"|\b(3773|13773|5733)\b|['\"/\\\\]\.t3['\"/\\\\]" -- apps packages scripts ':!*.test.*' ':!**/i18n/**'
   ```
   At `e5475dc3` this printed 168 lines, among them mobile, Linux-only, SSH/WSL, boot-service and test-fixture hits of the kinds the Task 2 report accepts (the lines were not re-reviewed one by one for this page). Any new hit on a Windows desktop or web startup path must read from `identity.ts` instead.
3. **Brand string audit.** In source: `git grep -n "T3 Code" -- apps/web/src apps/desktop/src packages/client-runtime/src packages/shared/src ':!*.test.*' ':!**/i18n/**'` (362 lines at `e5475dc3`; most are rewritten by the transform; check that attribution lines carry `nightshift-brand-keep`). In the build: run `vp run build:desktop`, then count `T3 Code` in `apps/web/dist` and `apps/desktop/dist-electron`. At `a9fcd755` English UI copy from web, desktop, client-runtime and shared contained none; the remaining hits were non-English catalogs, `packages/contracts` messages, the GitHub App name and the marked attribution.
4. **Focused tests** from [test-results.md](./test-results.md), plus `vp run check` on the touched paths, `vp run knip:check` and `vp run i18n:check`.
5. **Launch checks:** `.\Nightshift.cmd --rebuild` with `NIGHTSHIFT_HOME` set to a scratch folder (backend on 4773, nothing written to `~/.nightshift` or `~/.t3`, T3 Code still on 3773), then the sample loop from [demo-walkthrough.md](./demo-walkthrough.md).

## Trial merge of d6f35a9a85

On branch `upstream-merge-trial` (from `after-hours` at `3beaf0a6`), upstream `d6f35a9a85` (150 commits past `50631219`, 510 files) was merged with `git merge --no-ff`, not rebased: merge commit `4dbaaf6749`, plus `30084c3d08` (test fix). Node 26.14.0 and pnpm 12.26.0 are unchanged upstream, and the merged `pnpm-lock.yaml` equals upstream's.

### Textual conflicts (24, all generated)

| File                                                     | How it was resolved                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/desktop/src/preview/AnnotationStyles.generated.ts` | `node apps/desktop/scripts/build-preview-annotation-css.mjs` (output equals upstream's)                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `apps/server/src/provider/agentContextBudget.json`       | Run `vp test run src/provider/AgentContextBudget.test.ts` in `apps/server` and copy the measured values (upstream's Claude and Codex counts; MCP tool list 64165 + Nightshift's 6244 = 70409)                                                                                                                                                                                                                                                                                                                                                |
| `apps/{web,mobile}/src/i18n/translations/*.json` (22)    | A three-way JSON merge of the index stages `:1:` (base), `:2:` (ours), `:3:` (theirs): theirs' keys and order, then keys only ours added; keys upstream deleted stay deleted. Then `vp fmt` on the catalogs, `vp run i18n:generate` in `apps/web` and `apps/mobile` to see which keys source no longer uses (one: Nightshift rewrote "See your agents, import projects, and set up your phone." in `SettingsPanels.tsx`), drop those from the ordered merge rather than committing the re-sorted output, and `vp run i18n:check` at the root |

The 17 other files both sides changed merged cleanly; for each, `git diff 50631219 after-hours -- <f>` and `git diff upstream/main HEAD -- <f>` show the same Nightshift hunks.

### Silent conflicts found

- **Channel switch (`f6eb980099`).** Upstream's desktop now offers to relaunch into another channel when a second instance with a different stage label hits the profile lock. Nightshift's profile names never match T3 Code's, so it cannot hand off to the official app. Nightshift labels packaged builds `Latest`, which upstream's decoder (`Dev`, `Beta`, `Nightly`) ignores, so a `Latest` launch just focuses the window as before. Its test assumed `Beta` and `t3code://`; fixed in `30084c3d08`.
- **Upstream's tip commit fails its own lint.** `d6f35a9a85`'s new "defaults Claude in Chrome on ..." test fails `effect-tsgo` (SecureRandom inside one `Layer.mergeAll`) on plain upstream too; the pre-commit hook blocks the merge commit, so the merge commit fixes that layer.
- **Dictation cleanup tagger (`b3afee6948`).** It downloads a pinned, SHA-256-checked model (`github.com/anomalyco/hex` releases, about 27 MB) into `<state folder>/speech/cleanup` the first time an English transcript is cleaned, so only after the user has dictated. It stays inside the Nightshift home and sends nothing about the user. Left on, like upstream's existing speech-model downloads.
- No upstream change touched `packages/contracts` RPC tables, `ws.ts`, `RpcAuthorization.ts`, the MCP toolkits, the right-panel registration, the Vite configs, `README.md`, `electron-launcher.mjs`, `DesktopUserData.ts`, `AnalyticsService.ts`, `Nightshift.cmd`, `scripts/nightshift-launch.ts`, or `packages/shared/src/nightshift/`. The isolation search printed the same 168 lines before and after, and the brand search the same 364.

### Upstream commits touching updates, services, PATH, home or packaging

| Commit       | What                                                                          | Handling                                                                                              |
| ------------ | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `b048271557` | `t3 update` repoints a Windows shim through a junctioned T3 home              | Inside `runUpdate`, which still returns early on `NightshiftUpdatesLocked`                            |
| `909192d8be` | Service updates move the Windows `t3` command through a junction              | Service code; `t3 service` and the boot service stay locked                                           |
| `9cbc983008` | `t3 install` refreshes a `t3.cmd` written through a junction                  | Same callers as before (explicit `t3 install`, the npx offer); the desktop "add to PATH" stays locked |
| `dbbff87695` | Windows cleanup keeps a runtime reached through a junction                    | Runtime cleanup in the T3 home in use (the Nightshift home); no new path                              |
| `b3afee6948` | Dictation cleanup tagger; ONNX bindings pruned in `build-desktop-artifact.ts` | See above; the packaging change is additive                                                           |
| `f6eb980099` | Channel switch on the profile lock                                            | See above                                                                                             |
| `653c4c10a8` | Linux glibc check without reverse DNS                                         | Linux only                                                                                            |
| `3350c92fba` | Release v0.1.16 version bumps                                                 | Version strings only; updates stay locked                                                             |

No upstream commit adds telemetry or analytics calls, `~/.t3` paths, ports, or PATH edits.

An independent review of the merge added three behaviour changes that are not about T3's own data or services but are worth knowing:

- `d6f35a9a85`: new Claude sessions turn on Claude in Chrome automatically. To do that the server reads browser profile folders under the real home, `%LOCALAPPDATA%` and `%APPDATA%`, and Claude's own config. Nothing under `~/.t3` is read.
- `7f400a70bd`: a managed Codex install checks for updates when the provider starts, against `registry.npmjs.org` and `github.com/openai`, only while provider update checks are on.
- `ee8afcedf0`, `0eba1f173c`: T3 Connect push and sign-in, mobile only. Nothing T3 Connect related was added to web, desktop or server.

The merge commit also edits one upstream test, `ClaudeAdapterV2.test.ts`: only its layer wiring changed (`mergeAll(...).pipe(Layer.provideMerge(...))`), the assertions are untouched. Expect a conflict there at the next sync unless upstream fixes it the same way.

### Follow-up merge of after-hours a8356af50d

`after-hours` moved on while the trial ran, so it was merged in as well (`a114ba80e3`, second parent `a8356af50d`, which includes `56c8a516`; the commit title names `56c8a516`). Only the web catalogs and `agentContextBudget.json` conflicted; they were resolved the same way (this branch's catalog order, then the 129 keys `after-hours` added, minus one key `after-hours` removed from source; budget remeasured at 70524). The isolation search still prints 168 lines and the brand search 364, and `apps/server/src/persistence` is unchanged from the fork base.

### Test results on the trial branch

Commands as in [test-results.md](./test-results.md), from each package folder, one at a time (the full server suite with 12 workers exhausted Windows resources: workers died with `0xC0000142` and the machine later crashed, so the server was checked file by file).

- `vp run check` (root): formatting passes; 6 lint/type errors, all also present on `after-hours`: five in `apps/mobile` appearance settings (`nightshift-dark` is not in the generated `uniwind-types.d.ts`) and one in `.agents/skills/launch-video/scripts/stage-env.mjs`.
- `vp run i18n:check` passes; `vp run knip:check` reports only `isCiEnvironment`.
- Focused Nightshift suites at `a114ba80e3`: shared 232/232, contracts 5/5, web (nightshift, settings, sidebar, with browser tests) 479/479, server (nightshift, toolkit, RpcAuthorization, ws, wire benchmark, agent budget, ClaudeAdapterV2) 554 passed, 3 failed, 1 skipped; the 3 fail the same way on plain `upstream/main`.
- Whole package suites at `30084c3d08`: contracts 146/146 and client-runtime 1848/1848 pass. Every failure in shared (2), scripts (6) and desktop (45) also fails on plain `upstream/main` or on `after-hours`. web: 4997 passed, 2 failed, and both also fail on `after-hours`. The 17 server files that failed in the crashed full run were rerun with two workers: every failure there also fails on plain `upstream/main`, except the wire benchmark, which `after-hours` has since fixed (it passes at `a114ba80e3`).

Failures that predate the merge but were not on the pre-existing list: `DesktopLinuxUrlHandler.test.ts` (2) and `DesktopPreReadyPlatform.test.ts` (2), which expect T3 Code's Linux desktop entry; `DesktopBackendPool.test.ts` (update marker, a timeout) and `DesktopHomeOwner.test.ts` (waiting for a shutting-down owner); `apps/web` `bundledDev.test.ts` (cannot find `@t3tools/shared` in the bundled output) and `McpAppFrame.browser.test.tsx` (expects "T3 Code" in a message the brand transform renames).

### Checklist for the next merge

1. `git merge --no-commit --no-ff upstream/main` on a branch made from `after-hours`.
2. Resolve generated files with the commands in the table above; never hand-merge the catalogs.
3. For each file both sides changed, compare Nightshift's hunks before and after (see above).
4. Read every upstream commit touching `apps/desktop/src/{app,updates,backend,electron}`, `apps/server/src/{cli,cloud,telemetry}`, `scripts/build-*`, and grep the upstream diff for new `https://` URLs, `homedir`, PATH and registry writes.
5. Run the isolation and brand searches above and compare counts.
6. `pnpm install --frozen-lockfile`, `vp run check`, `vp run i18n:check`, `vp run knip:check`, each package's `vp run test`, one command at a time (on Windows run the server in batches of files with `--maxWorkers=2`: the default worker count exhausts resources, workers die with `0xC0000142`, and a 16 GB machine crashed), then compare failures with a clean `upstream/main` worktree.
7. Commit with the pre-commit hook on; it lints the whole merge.
