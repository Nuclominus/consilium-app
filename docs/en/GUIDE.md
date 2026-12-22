# Consilium: full reference

[Українська](../uk/GUIDE.md) · **English**

This page collects every detail that did not fit into the [README](../../README.en.md): agent isolation, API keys, the macOS app, the command line, MCP, panels, the output format, the server API and publishing the site. The project's plan and decisions: [PLAN.md](PLAN.md).

## Requirements and checking the environment

- Node.js 22+
- At least one subscription with a CLI you are already signed in to:
  - **Claude**: [Claude Code](https://code.claude.com) signed in to your plan (`claude`, then `/login`)
  - **Gemini**: the Antigravity CLI `agy` signed in to Google AI Pro
  - **GPT**: the Codex CLI `codex` signed in to ChatGPT (`codex login`)

The ACP adapters for Claude and GPT (`@agentclientprotocol/claude-agent-acp`, `@agentclientprotocol/codex-acp`) are fetched through `npx` automatically. The Claude adapter runs your installed `claude`, so new models appear once you update it; if it is older than 2.1.352, the Claude Code bundled with the adapter is used. Consilium deliberately removes API keys (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY` and so on) from the agents' environment, so usage comes from the subscription.

Check that everything is ready:

```bash
npm install
npm run dev -- doctor          # are the CLIs installed
npm run dev -- doctor --live   # minimal real calls (spends a little of the limits)
```

Doctor also warns if any participant would get knowledge the others don't have: `agy`'s global rules and skills in `~/.gemini`, a global `~/.codex/AGENTS.md`, or a sessions folder inside a git repository with `AGENTS.md`/`GEMINI.md`/`.agents/`. Claude starts without `CLAUDE.md`, auto memory and claude.ai connectors, and Codex without project `AGENTS.md` files. Codex starts with its own folder `~/.config/consilium/codex-home`, which only holds a link to your `~/.codex/auth.json`, so your personal `~/.codex/AGENTS.md` and `config.toml` don't reach the consilium. If Codex keeps its sign-in in the keychain rather than in `auth.json`, your usual folder stays, and doctor warns about it.

## Connecting with an API key

For each provider you can choose "Subscription" or "API key" (the Connection step in agent settings, or `consilium connect`). With a key Consilium calls the Anthropic, Google and OpenAI APIs itself, so that agent's CLI is not needed; billing is per token on your provider account.

- The tools are the same: web search (Claude web search and web fetch, Google Search and URL context, OpenAI web search) and reading the session's materials through `list_files`, `read_file`, `search_files`, only inside the session folder.
- Default models: `claude-opus-5-5`, `gemini-3.1-pro-preview`, `gpt-6.2-astra`; the model list in the panel comes from the API with your key.
- Keys live in `~/.config/consilium/connections.json` (mode 0600). In the macOS app they are encrypted with the Keychain (Electron safeStorage).
- Instead of saving the key you can set an environment variable: `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`/`GOOGLE_API_KEY` or `OPENAI_API_KEY`. The macOS app started from the Dock reads them from your login shell (`~/.zshrc`, `~/.zprofile`). A saved key wins over the variable.
- On macOS you can keep the key in your own Keychain item named after the variable: Consilium looks for it before the environment variable.

```bash
security add-generic-password -U -s ANTHROPIC_API_KEY -a "$USER" -w   # asks for the key, it won't land in the history
```
- The key is checked by asking for the model list, which spends no tokens.

```bash
consilium connect claude --api                       # switch Claude to the API
printf %s "$ANTHROPIC_KEY" | consilium connect claude --key-stdin
consilium connect claude --subscription              # back to the subscription
```

## Web UI

```bash
npm start
```

The first run installs dependencies and builds the UI by itself, then the server starts and the browser opens. On macOS you can simply double-click `Consilium.command` in the project folder (the first time: right click → "Open"). To stop: Ctrl+C in the terminal window.

To look at the UI without spending subscriptions: `npm start -- --demo`.

What the UI has:

- **New question**: the question text, context (drag files or folders, pick them with a button, or paste a link or path), the choice of panel, scenario and number of rounds.
- **Progress**: the agents' answers live, what they are doing now (searching, reading files), the moderator's checks. Between rounds you can add a note for the participants.
- **Report**: the moderator's summary, sources, open questions, export to `.md`.
- **Position map**: how each participant's confidence changed, who agreed with whom, theses by round.
- The sidebar: session history, subscription usage for the month and Claude's current limits (5 hours and week).

## The macOS app

```bash
npm run desktop:dist      # builds release/Consilium-<version>-arm64.dmg and .zip
npm run desktop:dist:dev  # builds release-dev/Consilium Dev-<version>-arm64.dmg and .zip
npm run desktop           # run without building, for development
```

"Consilium Dev" installs next to the release: its own name, bundle id and DEV icon. Settings, spaces and the sessions folder are shared with the release; the dev build keeps API keys separately (`connections-dev.json`), because its Keychain item is its own. Both builds can run at the same time: each has its own Electron data folder, and the dev build writes the address for agents into `agent-api-dev.json`, so the release's MCP server always talks to the release. To have agents start consilia in the dev build, connect its own `bin/consilium-mcp` (`/Applications/Consilium Dev.app/Contents/Resources/app.asar.unpacked/bin/consilium-mcp`). `consilium://` links always open the release. Only in the dev build does the report of a Deep Research chat have a "Regenerate report" button: the moderator writes the report again with the current prompt, and the old one stays as `report.previous-<time>.md`.

Open the `.dmg` and drag Consilium into Applications. Without the signing variables the app is signed locally (without an Apple Developer ID; how to sign and notarize is described in [signing.md](signing.md)), so if macOS says on first launch that it cannot verify the developer, open it with right click → "Open".

Inside are the same server and web UI, but:
- a window without the browser frame, menu "File → New question" (⌘N) and "Show sessions folder in Finder";
- files and folders from Finder are read in place, without uploading, and the "Choose files / folder" buttons open the system picker;
- sessions are stored in `~/Documents/Consilium` (another folder: the `CONSILIUM_SESSIONS` variable);
- PATH comes from your login shell, so `node`, `npx`, `claude`, `agy`, `codex` from nvm, Homebrew or `~/.local/bin` are found the same way as in the terminal;
- quitting during a consilium asks for confirmation, because the agents will stop;
- the first launch opens onboarding (menu "File → Agent settings…" opens it again): checking the CLIs and subscription sign-ins, install and sign-in commands with an "Open in Terminal" button, choosing the sessions folder, explaining permissions and a trial consilium (a demo that spends no limits, or a short real question).

## Command line

```bash
npm run dev -- ask "Should our team move to GraphQL?"                        # expert panel
npm run dev -- ask "..." --panel economy -f ./docs -u https://example.com/spec  # with materials
npm run dev -- ask @question.md --panel smoke --rounds 1                      # question from a file
npm run dev -- ask "..." --interactive                                        # notes between rounds
npm run dev -- ask "..." --panel expert --scenario devils-advocate            # a scenario on top of another panel
npm run dev -- ask "..." --project ~/code/app                               # shared context pack from a project
npm run dev -- panels   # panels, roles and scenarios
npm run dev -- usage    # subscription usage for the month
```

`ask` options: `-p/--panel` (a preset or a path to YAML), `-s/--scenario`, `-f/--files` and `-u/--url` (can repeat), `-r/--rounds` (critique rounds), `-l/--language` (the question's language by default), `-t/--transport acp|headless`, `-i/--interactive`, `-o/--out` (sessions folder), `--project <dir>` with `--selection librarian|keyword`, `--budget <KB>`, `--agent-notes`, `-y/--yes`.

### An existing project

If the question is about your project, give its folder (the "Project" card in the web UI or `--project`). Participants don't see the whole project. The moderator as librarian (or keyword search, with no model) picks the README, the relevant documentation sections and, if needed, code within 160 KB. You check the list, and Consilium copies these fragments into the session's `materials/project/`. All participants read the same copy, and the pack's hash goes into the report. Agent files (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`) are added only if you choose so, as a separate section. The design is described in [design/context-pack.md](design/context-pack.md).

## Starting a consilium from other AI agents (MCP)

Claude Code, Codex, Antigravity CLI or any MCP client can start a consilium in the app itself, wait for it and get the report.

1. In the app: Agent settings › "Calls from other agents" › "Allow agents to start a consilium".
2. Connect the MCP server (you can copy the command from that step):

```sh
claude mcp add --scope user consilium -- "/Applications/Consilium.app/Contents/Resources/app.asar.unpacked/bin/consilium-mcp"
# from the repository: consilium mcp  (or bin/consilium-mcp)
```

Tools: `consilium_options` (scenarios, panels, spaces), `consilium_create_space` (add a project folder as a space), `consilium_start`, `consilium_wait` (call until the status is done), `consilium_status`, `consilium_note` (a note during the consilium: `to: "all"` for all participants before the next critique round, `to: "moderator"` only for the moderator, to weigh the answers in the report), `consilium_ask` (after the report: a question to one participant or the moderator; `to` takes an id, a letter or a role), `consilium_stop`. `consilium_start` can take `moderatorBrief` right away, instructions for the moderator only. The answer holds the report text, the path to `report.md` and a `consilium://session/<id>/report` link that opens the report in the app.

The app (or `consilium serve`) writes the port and a separate token into `~/.config/consilium/agent-api.json` (mode 0600). That token only opens `/api/agent/*`: an agent sees only sessions that agents started, and cannot turn access on for itself. If the app is open, the session shows up in the sidebar right away. If it is closed, the bridge starts `consilium serve --headless` in the background without a window: it writes into the app's sessions folder and exits by itself after 10 minutes idle (log: `~/.config/consilium/headless.log`). In the background, API keys saved in the app's Keychain are not available; subscriptions and keys from environment variables work.

A session belongs to the space of the project it was started from: by `context.project`, otherwise by the agent's working folder (the client's MCP roots or the folder where the client started the bridge; Claude Code starts it in the project folder) or by the files passed. The deepest space wins, symlinks are resolved. The librarian does not run in this case.

Project context: an agent that already works in a project passes `context` (`project`, `items` with paths, line ranges and reasons, `summary`), and the server builds the shared pack from it with no librarian and no review. Files that look like secrets (`.env`, keys, certificates) never get into the index. If the agent names a space (`space`) instead, the app's librarian picks the context and waits for your approval.

## Panels

| Panel | Participants | What for |
|---|---|---|
| `expert` (default) | analyst (Claude), skeptic (Gemini), pragmatist (GPT) | general research of a question |
| `economy` | analyst and pragmatist (Gemini), skeptic (GPT) | saves Claude's limits: it only moderates |
| `debate` | "for" (Claude) against "against" (Gemini), moderator as judge | yes-or-no decisions |
| `devils-advocate` | analyst, pragmatist and devil's advocate (Gemini) | stress-testing the majority's position |
| `expert-panel` | engineer (Claude), economist (Gemini), risk analyst (GPT) | views from different professional angles |
| `smoke`, `smoke-trio` | 2 or 3 participants, one round | a quick check that everything works |

The default moderator is Claude, the fallback is Gemini. One provider can take several seats.

Put your own roles, panels and scenarios into `~/.config/consilium/{roles,panels,scenarios}/*.yaml`: they override the built-in ones from `presets/`. A scenario is YAML with extra instructions on top of the shared engine (independent positions → critique → moderator's check → synthesis): sides (`stances`), instructions for the opening, the critique and the moderator's decision, its own report sections. A participant gets a side through the `stance` field in the panel.

## Output

Each session is stored in `sessions/<date>-<question>/`:

- `report.md`: the moderator's report, the participants' positions, metadata;
- `transcript.json`: all turns, and for a "what if" branch also the session, round and condition it started from;
- `followups.json`: clarifications after the report, if there were any;
- `materials/`: copies of the materials given.

The same sessions are visible in the web UI.

## Security

- Agents can search the internet and read only their session's materials. Writing files and running commands is forbidden to them (GPT reads files only through an isolated read-only shell).
- The web server listens only on `127.0.0.1` and lets in only with a one-time token, which `npm start` hands to the browser itself.

## Development

```bash
npm run check      # typecheck + lint + tests
npm run build      # core + web UI (dist/)
npm run dev -- doctor --only claude,gemini --live --probe  # + reading a file, write ban, web access over ACP
```

Web UI (Preact + Vite, `web/`): `npm run dev -- serve --no-token` in one terminal and `npm run dev:web` (Vite with a proxy to 4317) in another. Server options: `serve [--port <n>|0] [--open] [--demo] [--no-token] [-o <folder>]`, the token can also be set with `CONSILIUM_TOKEN`, the port with `CONSILIUM_PORT`.

Server API: `GET /api/meta`, `GET|POST /api/sessions`, `GET /api/sessions/:id`, `GET /api/sessions/:id/events` (SSE), `POST /api/sessions/:id/notes`, `GET /api/sessions/:id/report.md`, `GET /api/usage`, `PUT /api/connections/:provider` (subscription or API key), `POST /api/uploads` + `PUT|DELETE /api/uploads/:id?path=...` (context files from the browser).

## Site and releases

The landing site lives in `site/` (static HTML with no build; locally: `npx serve site`). The code here is private, so the site and the build files are published to a separate public repository, [Nuclominus/consilium-app](https://github.com/Nuclominus/consilium-app), and the site opens at https://nuclominus.github.io/consilium-app/.

One-time setup:
1. A fine-grained GitHub token with access only to `consilium-app`, permission Contents: Read and write. Add it to this repository as the `RELEASES_TOKEN` secret.
2. Run the `Site` workflow (or change something in `site/` on `develop`): it puts the site into the `gh-pages` branch of `consilium-app`, separate from the default branch.
3. In `consilium-app`: Settings → Pages → Deploy from a branch → `gh-pages`, `/ (root)`.

To release a new build, push a tag: `git tag v0.5.1 && git push origin v0.5.1`. The `Release macOS app` workflow builds the `.dmg` and `.zip` on a macOS runner and publishes the release in `consilium-app` (the DMG is always named `Consilium-arm64.dmg`, so the README's `releases/latest/download/Consilium-arm64.dmg` link leads to the latest version), and the site's "Download" buttons pick up the latest one by themselves.
