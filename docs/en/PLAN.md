# Consilium: implementation plan

[Українська](../uk/PLAN.md) · **English**

> **Archived.** This is the original plan and is no longer updated. The current state is described in the [user guide](user/README.md) and the [reference guide](GUIDE.md).
>
> Status when written: agreed 2026-12-07 (the ACP transport awaits final confirmation). The providers' rules were checked the same day. They change fast, so check them before every stage (the "Risks" section).

## 1. Goal

A local tool in which several agents (Claude, Gemini, GPT) in different roles research a given question. Each first answers independently, then the agents critique one another's positions, and a moderator brings everything together in a final report.

## 2. Key constraints

- **Subscriptions, not API keys.** The agents run on top of the providers' official CLIs, signed in with your account:
  | Provider | ACP agent (main) | Fallback | Subscription | Usage |
  |---|---|---|---|---|
  | Claude | `claude-agent-acp` (npm `@agentclientprotocol/claude-agent-acp`, runs on top of the `claude` sign-in) | `claude -p` | Max 5x | The usual subscription limits. Anthropic paused (2026-06-16) the move to a separate credit |
  | Gemini | `agy acp` (built into the Antigravity CLI) | `agy -p` | Google AI Pro | The subscription quota. The `gemini` CLI no longer serves AI Pro sign-ins |
  | GPT | `codex-acp` (Zed) | `codex exec` | ChatGPT Plus (to be bought for the final test) | The plan's limits |
- **Local, single user.** No hosting and no shared access to subscriptions.
- **Only official unmodified binaries**, called from our own local script. We don't read, copy or proxy credentials.
- **Agents don't change the system.** Only web search and reading the given materials are allowed. Writing files and shell commands are off.

## 3. Decisions made

| # | Decision |
|---|---|
| Access | Agent Client Protocol (ACP): our client starts ACP agents as child processes and talks JSON-RPC over stdio. Headless `-p` stays for `doctor` and as a fallback |
| Interface | First a `consilium` CLI command, a local web UI later (stage 4) |
| Stack | TypeScript, Node.js 22 |
| State | The orchestrator holds the canonical transcript. Each participant has its own ACP session for the whole consilium and remembers its reasoning. The others' positions reach it as new prompts |
| Protocol | Independent answers → up to N rounds of cross-critique (N=2 by default, the moderator can stop earlier) → synthesis |
| Roles | Described in YAML separately from providers. One provider can take several seats |
| Moderator | A separate instance, not a participant in the discussion. Claude by default, changed in the config |
| Models | An optional `model` field for each agent |
| Anonymity | During critique agents see "Participant A (role)". The real providers are named only in the report |
| Language | Configurable. The question's language by default |
| Input | Question + files, folders, URLs |
| Interactivity | Autonomous. The `--interactive` flag adds a pause between rounds for notes |
| Progress | Live status in the terminal: who is thinking, the gist of each reply |
| Limit errors | A few short retries. Then the agent drops out, the session goes on, and the report notes it |
| Subscription limits | Token accounting for each participant in the report. An `economy` preset where Claude only moderates, to save Claude's limits |
| Context | Critique rounds get the question, the materials and only the participants' latest positions. Only the moderator gets the full transcript |
| Output | A session folder: `transcript.json` + `report.md` |
| Tests | Fake adapters for automated tests + a manual live smoke test |

## 3.1 Live test results (2026-12-07, your Mac)

| CLI | Version | Result |
|---|---|---|
| `claude -p` | Claude Code 2.1.337 | The subscription sign-in works. A "reply OK" call with `--max-budget-usd 0.10` stopped at that limit: a list-price estimate of $0.27, not a charge. Almost all of it is about 33k tokens of Claude Code's system prompt (default model Opus), the answer was 62 tokens |
| `agy -p` | 1.2.14 | Works: `status=SUCCESS`, 2.5 s, about 20.5k input tokens. stdout was not empty, the bug workaround wasn't needed this time |
| `gemini -p` | 0.42.0 | Doesn't work: `You do not have a valid license of this product (#3501)`. Confirms the move to `agy` |
| `codex exec` | 0.164.0 | Not run (stage 2) |

**Takeaways for the implementation:**
- Every cold start of Claude Code pulls about 33k tokens of system prompt. This argues for ACP: the agent process lives for the whole session instead of restarting on every call.
- We don't use `--max-budget-usd` in the `-p` fallback: on a subscription it is only a list-price estimate, and it cuts off even the shortest call.
- In stage 1, measure token usage with Sonnet for participants and Opus only for the moderator.
- `agy` in an untrusted folder runs in `default` mode. Check that web search is available in that mode.

## 3.2 ACP spike results (stage 0, 2026-12-07, your Mac)

`consilium doctor --live --probe`: all checks passed for Claude and Gemini.

| | Claude (`claude-agent-acp` 0.115.0) | Gemini (`agy acp`, Antigravity 1.5.25) |
|---|---|---|
| ACP start + answer | 1.4 s + 3.2 s | 1.3 s + 2.2 s |
| Reading a given file | yes (its own Read tool) | yes |
| Writing a file | no tool, the model answers DENIED | the agent asks permission, our client denies |
| Shell commands | no tool | the agent asks permission, our client denies |
| Web | WebFetch works without asking permission | web search works without asking permission |

Takeaways:
- Without isolation `claude-agent-acp` picks up your `~/.claude` settings and hooks, and ran `curl` without asking permission. So for Claude we pass `_meta.claudeCode.options` in `session/new`: `settingSources: []` and `disallowedTools` (Bash, Edit, Write, Task and so on). The subscription sign-in still works.
- Both agents read files with their own tools, not through the client's `fs/read_text_file`. So the read boundary is set by the session's working folder, not only by our client.
- For Gemini the boundary is held by our permission policy, for Claude by the list of disabled tools.

## 4. Architecture

```
consilium ask "question" --files ./docs --url https://… --panel expert
        │
        ▼
┌───────────────┐   ┌────────────────┐   ┌──────────────────────┐
│ CLI (commander)│──▶│ Config loader  │──▶│ Session orchestrator │
└───────────────┘   │ (YAML + zod)   │   │  (round protocol)    │
                    └────────────────┘   └─────────┬────────────┘
                                                   │
        ┌──────────────────┬───────────────────────┼──────────────┐
        ▼                  ▼                       ▼              ▼
 PromptBuilder        AcpAgent                HeadlessAgent   FakeAgent
 (roles, anonym.,  (@agentclientprotocol/sdk,  (claude -p,     (tests)
  compression)      ClientSideConnection)       agy -p,
                          │                    codex exec)
          ┌───────────────┼────────────────┐
          ▼               ▼                ▼
  claude-agent-acp     agy acp         codex-acp
        │
        ▼
 SessionStore (sessions/<date>-<slug>/) + Reporter (report.md) + UsageLedger
```

### 4.1 The agent contract

```ts
interface Agent {
  readonly provider: 'claude' | 'gemini' | 'gpt' | 'fake';
  readonly transport: 'acp' | 'headless' | 'fake';
  healthcheck(): Promise<HealthStatus>;              // installed? signed in? version?
  start(opts: { systemPrompt: string; model?: string; workdir: string }): Promise<void>;
  send(prompt: string, onEvent: (e: AgentEvent) => void, timeoutMs: number): Promise<AgentResult>;
  close(): Promise<void>;
}

interface AgentResult {
  ok: boolean;
  text: string;                  // the full answer for the turn
  stopReason?: string;           // from ACP: end_turn, max_tokens, refusal, cancelled…
  usage?: { inputTokens?: number; outputTokens?: number };
  error?: { kind: 'rate_limit' | 'auth' | 'timeout' | 'empty_output' | 'protocol' | 'unknown'; message: string };
  raw: unknown;                  // raw events or output for the transcript
}
```

`AgentEvent` is the normalized `session/update` (text chunks, tool calls, the plan), from which live progress is built. A headless agent imitates `start` by keeping its own history and passing it into every call.

We ask for a structured answer (thesis, arguments, sources, confidence) in the prompt as a JSON block at the end and validate it with zod. If validation fails, one retry asking to fix the format.

### 4.2 The ACP client

- The `@agentclientprotocol/sdk` package: `ClientSideConnection` over `ndJsonStream` on the child process's stdin/stdout.
- Sequence: `initialize` → `newSession({ cwd: workdir, mcpServers: [] })` → `prompt(...)` for each turn → `cancel` on timeout → ending the process.
- `initialize` declares `fs.readTextFile: true` (only from the session folder) and `fs.writeTextFile: false`; we don't declare a terminal.
- `requestPermission`: we allow only reading and web search or page fetches, the rest is denied (`reject_once`). Each decision goes into the transcript.
- The role is passed as the session's first message. The model is set through the session settings if the agent supports them, otherwise through the start parameters.
- Stage 0 ends with a spike: bring up all available ACP agents, get an answer, check permissions and web search. If an agent fails, that provider works through the headless fallback.

### 4.3 Start details by provider

**Claude (ACP: `claude-agent-acp`; fallback: `claude -p`)**
- The adapter uses the sign-in created by the `claude` command. We don't set an API key, otherwise API billing applies.
- The `claude -p` fallback:
- `--output-format json`: take `result`, `structured_output`, `total_cost_usd`, `is_error`.
- `--json-schema` for structured answers (position, arguments, sources, confidence).
- `--append-system-prompt` for the role.
- Permissions: `--allowedTools "WebSearch,WebFetch,Read"`, `--permission-mode dontAsk`, `--permission-prompts none`.
- **Don't use** `--bare`, because in that mode the CLI doesn't read the subscription sign-in. Instead, run in a separate empty session folder so no foreign CLAUDE.md, hooks or MCP get picked up.
- Errors: `rate_limit` from the output → classification for the retry policy.

**Gemini (ACP: `agy acp`; fallback: `agy -p`)**
- `agy acp` is officially supported by the Antigravity CLI and uses the same sign-in.
- The `agy -p` fallback:
- `--output-format json`: take `response`, `status`, `error`, `usage`, `conversation_id`.
- `--model`, `--json-schema`, `--print-timeout`, `--sandbox`.
- **Known bug:** with stdout redirected it is sometimes empty. Workaround: stdin = `/dev/null`. If the output is empty, read the answer from `~/.gemini/antigravity-cli/brain/<conversation_id>/.system_generated/logs/transcript.jsonl`, taking only this run's records. If that fails, `empty_output`.
- Permissions: `auto` mode allows edits in the working folder, so run in a throwaway session folder with `--sandbox`. How exactly to limit the tools to search and reading has to be checked in stage 1.

**GPT (ACP: `codex-acp`; fallback: `codex exec`)** (stage 2)
- The adapter moved to `@agentclientprotocol/codex-acp` (2.13, bundles its own `@openai/codex` 0.172). It supports ChatGPT sign-in: it reads the existing `codex login` sign-in, so Consilium sets `NO_BROWSER=1` and doesn't open a sign-in page from a background start. Without a sign-in `session/new` answers `Authentication required`, and `doctor` suggests `codex login`.
- Settings through the adapter process's environment variables (one process per participant): `INITIAL_AGENT_MODE=read-only` (a sandbox with no writes and no network for the shell), `CODEX_CONFIG={"web_search":"live","model":...}`. Without `"live"` Codex searches only OpenAI's cached index.
- Codex reads files with shell commands inside a read-only sandbox, so for GPT `doctor` treats an executed command as normal (`sandboxedShell`). Writes and network from the shell are blocked by the sandbox, other escalations go through our permission policy.
- Fallback: `codex exec --skip-git-repo-check --ephemeral --sandbox read-only -c web_search="live" -o <file> [-m model]`, stdin = `/dev/null`.

### 4.4 The session protocol

1. **Preparation.** Validating the config, `healthcheck()` of all agents, starting the ACP sessions, creating the session folder, copying materials into `workdir/materials/`, downloading URLs as text.
2. **Round 0: independent answers.** All participants in parallel, each sees the question, the materials and its role. The answer is structured: thesis, arguments, sources, confidence, open questions.
3. **Critique rounds 1..N.** A participant already remembers its position (ACP session) and gets the others' anonymized latest positions. It has to: state agreement and disagreement, point out weak spots, update its position.
4. **The moderator's check** after each round: is there consensus, or are new arguments exhausted? If so, an early move to synthesis.
5. **Synthesis.** The moderator gets the full transcript and writes the report: a short conclusion, the participants' positions, points of agreement, disagreements with each side's arguments, sources, the confidence level, what stayed unresolved, who dropped out and how many tokens were used.
6. Between rounds with `--interactive`: a pause, and you can add a note that goes into the next round.

A scenario is described as data (steps and prompt templates), not as code. So new scenarios in stage 3 (debate, devil's advocate) are added without changing the engine.

### 4.5 The error policy

- `rate_limit` / `overloaded`: up to 3 retries with exponential backoff (for example 10 s, 30 s, 90 s).
- `auth`: no retries, right away a hint on how to sign in to the CLI.
- Moderator unavailable: synthesis moves to the fallback moderator from the config.
- `timeout` / `empty_output`: `cancel`, 1 retry.
- `protocol` (the ACP agent crashed or won't start): restart the session; if it happens again, switch this participant to the headless fallback.
- A participant who dropped out skips the following rounds. If fewer than 2 participants remain, the session goes straight to synthesis with a note.

## 5. Config

```yaml
# panels/expert.yaml
name: Expert panel
scenario: standard          # standard | debate | devils-advocate (stage 3)
language: auto              # auto = the question's language
rounds: { critique: 2, early_stop: true }
transport: acp              # acp | headless, can also be set per participant
moderator: { provider: claude, model: opus, fallback: gemini }
participants:
  - { id: analyst,  provider: claude, model: sonnet, role: analyst }
  - { id: skeptic,  provider: gemini, role: skeptic }
  - { id: pragmatic, provider: gemini, role: pragmatist }
  # - { id: researcher, provider: gpt, role: researcher }   # stage 2
```

```yaml
# roles/skeptic.yaml
id: skeptic
title: Skeptic
prompt: |
  You look for weak spots, unchecked assumptions and counterexamples.
  Don't agree without evidence. Tell facts from assumptions.
```

Built-in presets: `expert` (default), `economy` (Claude only moderates), `debate` (stage 3). The user's config lives in `~/.config/consilium/` and overrides the built-in presets.

## 6. Project structure

```
src/
  cli/            # commander: ask, panels, doctor, usage
  config/         # zod schemas, YAML loading, presets
  orchestrator/   # protocol, rounds, early stop
  prompts/        # templates, anonymization, context compression
  agents/         # acp-agent.ts, headless/{claude,agy,codex}.ts, fake.ts, providers.ts (start commands)
  materials/      # files, folders, URLs → text
  session/        # SessionStore, transcript.json
  report/         # generating report.md
  usage/          # token accounting per session and month
presets/          # panels/*.yaml, roles/*.yaml
test/             # vitest: unit + scenario tests on FakeAgent
sessions/         # output (in .gitignore)
```

Dependencies: `@agentclientprotocol/sdk`, `commander`, `zod`, `yaml`, `execa`, `ora` / `listr2` for progress, `vitest`.

## 7. Session output

```
sessions/2026-12-07-1015-chy-varto-perekhodyty-na-x/
  transcript.json   # all requests and answers, ACP events, permission decisions, usage, errors, timings
  report.md         # the moderator's report + metadata (panel, models, tokens, who dropped out)
  materials/        # copies of the input materials
```

`consilium usage` shows token usage by provider for the month from the `~/.config/consilium/ledger.jsonl` log. The exact remaining limits are visible only in the account settings.

## 8. Testing

- **Unit:** the ACP client on recorded event streams, the permission policy, headless output parsers (on saved samples), error classification, PromptBuilder (anonymization, compression), config validation.
- **Scenario:** a full session on `FakeAgent` with recorded answers: early stop, an agent dropping out, the moderator failing, `--interactive`.
- **Live smoke test** (manual, not in CI): `consilium doctor` (healthcheck of all CLIs) and `consilium ask --panel smoke` with one short question and a hard budget.

## 9. Stages

### Stage 0: scaffold (≈0.5 day)
- [x] Initializing the TS project, lint, vitest, CI for unit tests
- [x] `ProcessRunner` with a timeout, `stdin=/dev/null`, capturing stdout/stderr
- [x] `consilium doctor`: versions, sign-in, a minimal call of each agent over ACP and headless
- [x] ACP spike: `claude-agent-acp` and `agy acp` answer, permissions are denied, web search works

### Stage 1: MVP, Claude + Gemini (≈3–4 days)

Live smoke test 2026-12-07 (the `smoke` panel, Claude Sonnet + Gemini, Claude as moderator): 2 min 26 s, all turns succeeded on the first try, JSON positions parsed, a report with disagreements and sources. Gemini made 13 web searches, Claude none (sources from memory), so the prompt now requires checking facts with search and marking unchecked sources.

- [x] `AcpAgent`: sessions, event streaming, permission policy, timeout and cancel, error classification
- [x] Headless fallback for Claude and `agy` with the `agy` output bug workaround
- [x] Config (YAML + zod), the `expert`, `economy`, `smoke` presets
- [x] PromptBuilder: roles, anonymization, context compression, structured answers
- [x] Orchestrator: round 0, critique, early stop, synthesis, error policy
- [x] Materials: files, folders, URLs
- [x] SessionStore, Reporter, UsageLedger
- [x] Live progress in the terminal, `--interactive`
- [x] Scenario tests on FakeAgent, live smoke test

### Stage 2: GPT (≈1 day, after buying Plus)
- [x] `codex-acp` with ChatGPT sign-in (or `codex exec`), checking web search and model choice
- [x] GPT in the presets (`expert`, `economy`, `devils-advocate`, `expert-panel`, the new `smoke-trio`)
- [x] Live test on three providers (2026-12-07, Mac: codex-cli 0.174, codex-acp 2.13.0). `doctor --only gpt --live --probe`: all checks passed, writing blocked, the `uname` command not run, web search works. `smoke-trio` in 4 min 16 s with no errors, all three searched the web (GPT 4 searches).
- [x] Isolation from files outside the session (2026-12-07). Codex: the app-server starts through the `bin/codex-with-overrides.mjs` wrapper (`CODEX_PATH`) with the `consilium` permission profile (reading only the session folder, no writes and no network), skills, plugins, apps, hooks and memories off; Consilium refuses to work if the session isn't in `permission-profile:consilium` mode. Claude: the built-in Read read any file without asking, so a `permissions.ask` rule for `Read`, `Grep`, `Glob` routes every read through the ACP permission, and the policy checks the paths (including from `rawInput`). `doctor --probe` has a "files outside the session are blocked" check.

### Stage 3: scenarios (≈2 days)
- [x] A format for describing a scenario as data
- [x] `debate` (for/against + judge), `devils-advocate`, `expert-panel` with different expertise

### Stage 4: local web UI (≈4–5 days)
- [x] A local server on top of the same core, streaming the same ACP events to the browser (SSE)
- [x] Starting a session, watching rounds live, session history, viewing reports, the position map
- Ready for an Electron wrapper (stage 4b): a thin server (typed events + REST, the UI has no logic the API doesn't have); materials are passed as paths, file picking goes through the `window.consiliumHost.pickPaths` abstraction; the server only on 127.0.0.1, a random port (`--port 0`), a one-time token through an argument or `CONSILIUM_TOKEN`. Later: CLI paths from the config or env, not only from PATH.

### Stage 4b: macOS app (Electron)
- [x] `desktop/main.mjs`: the server in the Electron process on 127.0.0.1, a random port and token; PATH from the login shell; menu; quit confirmation during a session
- [x] `desktop/preload.cjs`: `consiliumHost.pickPaths` (system picker), `pathForFile` (dropped files are read in place)
- [x] `electron-builder` build: dmg and zip for arm64, local ad-hoc signature, `bin/` unpacked next to app.asar

## 10. Risks

| Risk | What we do |
|---|---|
| Providers change the rules for programmatic use of subscriptions again | Adapters are isolated. `doctor` checks the working state. The plan is reviewed before every stage |
| Anthropic resumes the move to a separate credit for the Agent SDK / `-p` / ACP | They promised advance notice. Then we add cost accounting and a per-session limit. The `economy` preset and context compression already exist |
| The ACP adapters (`claude-agent-acp`, `codex-acp`) are not made by the providers themselves and may lag | A headless fallback for each provider, versions in `doctor` |
| The `agy -p` empty output bug | stdin=/dev/null, reading the transcript from disk, a retry |
| The CLI output format changes with updates | Parsers are covered by tests on saved samples. `doctor` shows versions |
| An agent does unwanted things | A separate session folder, minimal permissions, a sandbox |
| Service restrictions for automation | Only our own local script, no mass runs, sensible pauses between calls |

## 11. Sources (checked 2026-12-07)

- Claude Code headless: https://code.claude.com/docs/en/headless
- Claude Code: legal and compliance: https://code.claude.com/docs/en/legal-and-compliance
- Agent SDK and `claude -p` with a Claude plan (the change is paused): https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-plan
- Agent Client Protocol, TypeScript SDK: https://www.mintlify.com/agentclientprotocol/typescript-sdk/clients/overview
- `agy acp`: https://antigravity.google/docs/cli/acp
- `codex-acp`: https://github.com/agentclientprotocol/codex-acp
- Codex config (`web_search`): https://developers.openai.com/codex/config-basic
- Antigravity CLI headless: https://antigravity.google/docs/cli/headless
- Google's policy on local scripts with `agy -p`: https://discuss.ai.google.dev/t/clarification-on-consumer-plan-policy-for-invoking-official-agy-via-local-subprocess/189905
- The `agy -p` output bug: https://github.com/google-antigravity/antigravity-cli/issues/76
- Codex non-interactive: https://learn.chatgpt.com/docs/non-interactive-mode
