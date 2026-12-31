# Consilium: full reference

[Українська](../uk/GUIDE.md) · **English**

This page collects every detail that did not fit into the [README](../../README.en.md): agent isolation, API keys, the macOS app, the command line, MCP, panels, the output format, the server API and publishing the site. The project's original plan (archived): [PLAN.md](PLAN.md).

## Requirements and checking the environment

- Node.js 22+
- At least two agents. Each can be connected with an [API key](#connecting-with-an-api-key) or with a subscription and a CLI you are already signed in to:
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

- **New question**: the question text, context (drag files or folders, pick them with a button, paste a link or path, or mention a space with `@`), the choice of panel, scenario, depth and number of rounds.
- **Chat**: the agents' answers live, what they are doing now (searching, reading files), the moderator's checks. Between rounds you can add a note for the participants, and an interrupted consilium can be continued.
- **Report**: the moderator's summary, sources, open questions, export to Markdown, PDF and `.zip`. After the report you can ask a participant or the moderator, or start a "What if" branch from any round.
- **Position map**: how each participant's confidence changed, who agreed with whom, theses by round.
- **Recurring consilium**: the same question daily, weekly or monthly, with a list of changes since the previous report.
- The sidebar: session history, spaces, decisions, subscription usage for the month and the current limits of Claude, Gemini and GPT.

Each part is described in the [user guide](user/README.md).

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

`ask` options: `-p/--panel` (a preset or a path to YAML), `-s/--scenario`, `-f/--files` and `-u/--url` (can repeat), `-r/--rounds` (critique rounds), `-l/--language` (the question's language by default), `-t/--transport acp|headless`, `-i/--interactive`, `-d/--depth fast|standard|deep`, `--research <id,…>|all` (Deep Research before round 1), `--named` (the critique shows which model wrote what; anonymous by default), `-o/--out` (sessions folder), `--project <dir>` with `--selection librarian|keyword`, `--budget <KB>`, `--agent-notes`, `-y/--yes`.

### An existing project

If the question is about your project, add its folder as a space and mention it with `@` in the web UI, or pass it to `--project`. Participants don't see the whole project. The moderator as librarian (or keyword search, with no model) picks the README, the relevant documentation sections and, if needed, code within 160 KB. You check the list, and Consilium copies these fragments into the session's `materials/project/`. All participants read the same copy, and the pack's hash goes into the report. Agent files (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`) are added only if you choose so, as a separate section. The design is described in [design/context-pack.md](design/context-pack.md).

## Starting a consilium from other AI agents (MCP)

Claude Code, Codex, Antigravity CLI or any MCP client can start a consilium in the app itself, wait for it and get the report.

1. In the app: Settings › Calls by agents › "Allow agents to start a consilium".
2. Connect the MCP server (you can copy the command from that step):

```sh
claude mcp add --scope user consilium -- "/Applications/Consilium.app/Contents/Resources/app.asar.unpacked/bin/consilium-mcp"
# from the repository: consilium mcp  (or bin/consilium-mcp)
```

Tools:

| Tool | What it does |
| --- | --- |
| `consilium_options` | scenarios, panels with their participants, roles, depths and spaces; with `include_models: true` also the models of each provider |
| `consilium_limits` | how much of the 5-hour and weekly limits is used and when they reset |
| `consilium_create_space` | adds a project folder as a space |
| `consilium_start` | starts a consilium and returns its id at once |
| `consilium_wait` | waits for the end; call it until the status is done, stopped, failed or interrupted |
| `consilium_status` | the status without waiting: the round, who has answered, who dropped out, and the report when it is ready; `include_report: false` leaves the report's text out |
| `consilium_list` | sessions started by agents, newest first; filters `space`, `status`, `limit` |
| `consilium_search` | words in the questions and reports of those sessions |
| `consilium_note` | a note during the consilium: `to: "all"` for all participants before the next critique round, `to: "moderator"` only for the moderator, to weigh the answers in the report |
| `consilium_ask` | after the report: a question to one participant or the moderator; `to` takes an id, a letter or a role |
| `consilium_branch` | a "what if" branch: a new session that continues a finished one after round `after_round` (0 is the opening round) with a new condition in `note` |
| `consilium_stop` | stops, with a report from what is there or without one |

`consilium_start` needs only `question`. The rest is optional:

- `panel`: a panel id or the absolute path of a panel YAML file; `scenario`, `depth`, `rounds`, `language`.
- `participants`: the agent's own line-up for this run, 2 to 6 seats with `provider`, `role` and, if needed, `id`, `stance`, `model`. Seats without an `id` become `p1`, `p2` and so on.
- `moderator`: `provider`, `model`, `fallback`. `moderatorBrief`: instructions for the moderator only.
- `models`: a model by participant id, `@moderator` for the moderator.
- `research`: ids of the participants that run Deep Research first, or `["all"]`. It takes long and spends limits fast.
- `earlyStop` and `anonymous`: the same switches as in the app.
- `previous`: ids of finished sessions started by agents, whose reports the participants get.
- `files`, `urls`, `context`, `space`, `cwd`: the materials and the project, see below.

The answer holds the report text, the path to `report.md` and a `consilium://session/<id>/report` link that opens the report in the app. If a model cannot answer in a run or a branch that an agent started, Consilium does not wait for you to choose another one.

The app (or `consilium serve`) writes the port and a separate token into `~/.config/consilium/agent-api.json` (mode 0600). That token only opens `/api/agent/*`. With it an agent sees the panels, roles, limits and spaces (names and folders), adds spaces, and starts consilia. It can read, search, branch and stop every session that agents started, including other agents' ones. Your own sessions stay closed to it, and the server itself checks that. An agent cannot turn access on for itself. If the app is open, the session shows up in the sidebar right away. If it is closed, the bridge starts `consilium serve --headless` in the background without a window: it writes into the app's sessions folder and exits by itself after 10 minutes idle (log: `~/.config/consilium/headless.log`). In the background, API keys saved in the app's Keychain are not available; subscriptions and keys from environment variables work.

A session belongs to the space of the project it was started from: by `context.project`, otherwise by the agent's working folder (the client's MCP roots or the folder where the client started the bridge; Claude Code starts it in the project folder) or by the files passed. The deepest space wins, symlinks are resolved. The librarian does not run in this case.

Project context: an agent that already works in a project passes `context` (`project`, `items` with paths, line ranges and reasons, `summary`), and the server builds the shared pack from it with no librarian and no review. Files that look like secrets (`.env`, keys, certificates) never get into the index. The same holds for `files`: a secret named there is refused with an explanation, and inside a folder secrets and symbolic links are left out and listed in the answer to `consilium_start`. The check goes by names and places, not by content: hidden folders in the home folder (`~/.config`, `~/.codex`) and `~/Library`, where programs keep sign-ins, are refused too, also as the project of `context` or of a new space. Plans in `~/.claude/plans`, `worktrees` folders and iCloud documents stay open. The folder where Consilium keeps its sessions is closed as well, and so is any session left in another folder, so an agent cannot reach your chats through a file path; it passes the report of a session that an agent started by its id in `previous`. All this applies only to agents: files you attach in the app yourself are copied as they are. If the agent names a space (`space`) instead, the app's librarian picks the context and waits for your approval.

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

The working methods for the first round are in `presets/skills/*.yaml`: `phases` says when a method applies, `roles` for which built-in roles (without it, for everyone), `providers` for which of Claude, Gemini and GPT (without it, for all three), `text` is the full version and `short` the one for `fast` depth. A participant gets at most two. These files come only with the app; there is no user folder for them.

Your own panels can also be created, changed and imported in the app, on the "Participant panels" page. These are the same files: the panel id (the file name) stays the same after a rename, so `--panel` keeps working, and comments in the file are kept. The `spaces` field lists the spaces where the panel is offered first. An import always creates a new panel, writes only the settings, without comments, and does not carry `spaces` or `transport` over: someone else's file does not decide how agents are started.

## Output

Each session is stored in its own folder, `<date>-<question>/`. The app keeps them in `~/Documents/Consilium` or in the folder chosen in the agent settings. `ask` writes there too, or to `./sessions` if there is no such folder yet. `serve` without `-o` writes to `./sessions`.

- `report.md`: the moderator's report, the participants' positions, metadata;
- `transcript.json`: all turns, the report's key numbers and their corrections, and for a "what if" branch also the session, round and condition it started from;
- `checkpoint.json`: the state after the last finished round, from which an interrupted consilium continues (gone once the report is written);
- `followups.json`: clarifications after the report, if there were any;
- `research/`: Deep Research dossiers;
- `links.json`: the result of checking the report's links;
- `limits.json`: how much of the subscription limits the consilium used;
- `materials/`: copies of the materials given.

The same sessions are visible in the web UI. Next to the session folders the app keeps `.sessions-index.json`, short summaries that make the session list open quickly. The sessions do not depend on it: delete it, and the app builds it again.

## Security

- Agents can search the internet and read only their session's materials. Writing files and running commands is forbidden to them (GPT reads files only through an isolated read-only shell).
- The web server listens only on `127.0.0.1` and lets in only with a one-time token, which `npm start` hands to the browser itself.

## Development

```bash
npm run check      # typecheck + lint + tests
npm run build      # core + web UI (dist/)
npm run dev -- doctor --only claude,gemini --live --probe  # + reading a file, write ban, web access over ACP
```

Web UI (Preact + Vite, `web/`): `npm run dev -- serve --no-token` in one terminal and `npm run dev:web` (Vite with a proxy to 4317) in another. Server options: `serve [--port <n>|0] [--host <address>] [--open] [--demo] [--no-token] [--headless] [--idle-exit <minutes>] [-o <folder>]` (`--host` takes local addresses only), the token can also be set with `CONSILIUM_TOKEN`, the port with `CONSILIUM_PORT`.

Server API (`:id` is the name of the session folder, or the id of a series or a space):

| Address | What it does |
|---|---|
| `GET /api/meta` | panels, scenarios, roles, version |
| `GET /api/usage`, `GET /api/models?provider=` | subscription usage and limits, an agent's models |
| `GET\|POST /api/setup`, `PUT /api/connections/:provider` | agent status and settings, subscription or API key |
| `GET\|POST /api/sessions`, `GET\|PUT\|DELETE /api/sessions/:id` | the list, a new consilium, one session, its title and pin, deleting it |
| `GET /api/search?q=` | search in the questions and reports of all sessions |
| `GET /api/sessions/:id/events` | live events (SSE) |
| `POST /api/sessions/:id/context` | approve the context the librarian picked |
| `POST /api/sessions/:id/model` | another model for a participant or moderator whose own is unavailable, or going on without one |
| `POST /api/sessions/:id/notes`, `…/stop`, `…/resume` | a note between rounds, stop, continue an interrupted one |
| `POST /api/sessions/:id/ask`, `…/branch`, `…/check-links` | a question after the report, a "What if" branch, a link check |
| `POST /api/sessions/:id/numbers`, `…/numbers/fix`, `…/numbers/restore` | list the numbers of an older report, replace a number, restore the moderator's report |
| `GET /api/sessions/:id/report.md`, `…/archive.zip`, `…/research/:name` | the report, the whole session, a dossier |
| `GET\|POST /api/series`, `GET\|PUT /api/series/:id`, `POST /api/series/:id/run` | recurring consiliums |
| `GET\|POST /api/decisions`, `PUT\|DELETE /api/decisions/:id`, `POST /api/decisions/:id/postpone` | decisions after reports and postponing a check |
| `GET\|POST /api/spaces`, `PUT\|DELETE /api/spaces/:id` | spaces |
| `PUT\|DELETE /api/roles/:id` | your own roles |
| `POST /api/panels`, `POST /api/panels/import`, `PUT\|DELETE /api/panels/:id` | your own panels, import from YAML |
| `GET /api/context/peek`, `POST /api/context/prepare` | a look at a project and picking its context |
| `POST /api/uploads`, `PUT\|DELETE /api/uploads/:id?path=` | context files from the browser |
| `/api/agent/*` | the separate access for MCP |

Requests that change something need the `X-Consilium: 1` header.

## Site and releases

The landing site lives in `site/` (static HTML with no build; locally: `npx serve site`). The code here is private, so the site and the build files are published to a separate public repository, [Nuclominus/consilium-app](https://github.com/Nuclominus/consilium-app), and the site opens at https://nuclominus.github.io/consilium-app/.

One-time setup:
1. A fine-grained GitHub token with access only to `consilium-app`, permission Contents: Read and write. Add it to this repository as the `RELEASES_TOKEN` secret.
2. Run the `Site` workflow (or change something in `site/` on `develop`): it puts the site into the `gh-pages` branch of `consilium-app`, separate from the default branch.
3. In `consilium-app`: Settings → Pages → Deploy from a branch → `gh-pages`, `/ (root)`.

To release a new version, run `npm run release -- minor` (or `patch`, `major`, an exact version). The command prepares the release notes, shows them, and after you confirm merges the pull request and pushes the tag; details are in [signing.md](signing.md#releasing). The `Release macOS app` workflow builds the `.dmg` and `.zip` on a macOS runner and publishes the release in `consilium-app` (the DMG is always named `Consilium-arm64.dmg`, so the README's `releases/latest/download/Consilium-arm64.dmg` link leads to the latest version), and the site's "Download" buttons pick up the latest one by themselves.
