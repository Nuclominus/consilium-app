# Running and building from source

**English** · [Українська](../uk/BUILD.md)

Most people only need to [download the app](../../README.en.md#download). This page is for running Consilium from source, building your own `.dmg` or using it from the terminal. Everything else (API keys, agent isolation, MCP, the server API) is in the [reference guide](GUIDE.md).

## Requirements

- Node.js 22+
- At least two agents: Claude Code, the Antigravity CLI `agy` or the Codex CLI signed in to a subscription, or API keys.

## Web UI

```bash
npm start              # installs dependencies, builds the UI and opens the browser
npm start -- --demo    # try the UI without spending any limits
```

On macOS you can double-click `Consilium.command` in the project folder (the first time: right-click → Open). Stop it with Ctrl+C in the terminal window.

## Your own macOS build

```bash
npm run desktop:dist      # builds release/Consilium-<version>-arm64.dmg and .zip
npm run desktop:dist:dev  # "Consilium Dev" build in release-dev/, installs next to the release
npm run desktop           # run without packaging, for development
```

The two `dist` commands also build the speech helpers for dictation (`npm run build:voice`, sources in `native/`): a Swift one for Parakeet and a Rust one for TinyASR. They need Xcode 26 or later, while the script downloads the right version of Rust itself; the first build takes a few minutes. The TinyASR helper is under GPL-3.0-or-later (`native/tinyasr/NOTICE.md`), and a release publishes its complete source next to the app. With `npm run desktop` dictation appears once `npm run build:voice` has been run.

"Consilium Dev" has its own name, bundle id and icon, shares settings, spaces and sessions with the release, keeps API keys separately, and adds a "Regenerate report" button for deep-research chats. See the [reference guide](GUIDE.md#the-macos-app) for details.

Without the signing variables a local build is not signed by Apple, so open it the first time with right-click → Open. How to sign and notarize it is described in [signing.md](signing.md).

## Command line

```bash
npm run dev -- doctor                                         # is everything ready
npm run dev -- doctor --live                                  # minimal real calls
npm run dev -- ask "Should we move to GraphQL?"               # a consilium in the terminal
npm run dev -- ask "..." --panel debate --project ~/code/app  # a debate with project context
npm run dev -- panels                                         # panels, roles and scenarios
```

All `ask` options are listed in the [reference guide](GUIDE.md#command-line).

## Development

```bash
npm run check   # typecheck + lint + tests
npm run build   # core + web UI into dist/
```

Web UI (Preact + Vite, `web/`) with hot reload: `npm run dev -- serve --no-token` in one terminal and `npm run dev:web` in another.
