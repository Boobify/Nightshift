<p align="center">
  <img src="./assets/nightshift/icon-192.png" width="80" height="80" alt="Nightshift icon" />
</p>

<h1 align="center">Nightshift</h1>

<p align="center">After-hours workspace for building games with coding agents.</p>

> **Unofficial fork.** Nightshift is an unofficial fork based on the T3 Code source code. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. or Roblox Corporation.

Nightshift is a personal development harness for a Roblox game: a desktop app that runs coding agents next to the project and keeps its plan, checks and decisions in view. It runs beside an installed T3 Code without sharing its data (`~/.nightshift`, or `NIGHTSHIFT_HOME`), ports or protocol, and it never updates itself from upstream.

## Launch

On Windows, double-click `Nightshift.cmd` in the repository root, or run it from a terminal:

| Command                    | What it does                                                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `Nightshift.cmd`           | Builds the desktop app if it is missing or the tree changed since the build (new commit or local edits), then starts it |
| `Nightshift.cmd --rebuild` | Builds first, then starts it                                                                                            |
| `Nightshift.cmd --dev`     | Runs the development desktop app (`vp run dev:desktop`)                                                                 |
| `vp run nightshift`        | The same launcher on any platform; for flags run `node scripts/nightshift-launch.ts --rebuild` or `--dev`               |

The launcher needs Node 26.14 or newer. It installs dependencies on first launch and when the lockfile changes, using the copy of pnpm in `..\tools\pnpm` if present. Otherwise, make sure pnpm 12 is on your PATH.

Project documentation lives in [docs/nightshift](./docs/nightshift/).

## Upstream

Nightshift is based on [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools, Inc., at commit `50631219`. The source code is licensed under the [MIT License](./LICENSE) (Copyright (c) 2026 T3 Tools Inc.); the license covers the source only, not the T3 Code name, wordmark, logos or icons (see [TRADEMARK.md](./TRADEMARK.md)). Third-party notices are listed in the app under Settings → About → Legal.

The rest of this file is the upstream T3 Code readme.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Contributing

We have limited review capacity. Small, focused fixes are the most likely to be merged. Features need an approved discussion first.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Put feature requests in [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas).
- Build from source with the [development runbook](./docs/operations/00_development.md#first-checkout). The [architecture overview](./docs/internals/01_architecture.md) explains how it works.
- Get help in [Discord](https://discord.gg/jn4EGJjrvv).

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks and forks

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress, including the **T3 Code** name, wordmark, logos, and application icons.

If you fork, redistribute, or build on T3 Code's source code:

- **Use your own branding.** Replace the T3 Code name, wordmark, logos, and application icons in any public fork, redistributed build, website, package, or app store listing.
- **Be explicitly clear that your project is unofficial.** Do not use the T3 Code name, wordmark, logo, or branding in your own projects without making it unmistakably clear that your project is unofficial and not affiliated with or endorsed by T3 Tools, Inc.

Using our name, wordmark, logo, or branding in a way that suggests official status or affiliation is trademark infringement and unlawful. **Any project indicating or implying that it is an official version of T3 Code when it is not will be pursued to the full extent of the law.**

See [TRADEMARK.md](./TRADEMARK.md) for the full trademark and branding policy.
