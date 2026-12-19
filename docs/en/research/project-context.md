# Connecting Consilium to an existing project: documentation, CLI memory and participant parity

[Українська](../../uk/research/project-context.md) · **English**

> Research, not a plan. As of 2026-12-07. Versions checked in the sources: `claude-agent-acp` 0.115.0 (Claude Agent SDK 0.3.337), `codex-acp` 2.13.0, the Antigravity CLI `agy` (antigravity.google documentation), Codex `main` (the file `codex-rs/core/src/agents_md.rs`). Anything marked **[unverified]** or **[analysis]** is not confirmed by a primary source or is my own conclusion.

## In short: what the options are

1. **Each CLI has its own memory about the project, and all three load it automatically, but differently.** Claude Code: `CLAUDE.md`/`AGENTS.md`, `.claude/rules/`, auto memory in `~/.claude/projects/<project>/memory/`. Antigravity `agy`: `GEMINI.md`/`AGENTS.md`, `.agents/rules/`, the global `~/.gemini/GEMINI.md` and so on. Codex: `AGENTS.md` from the git root down to `cwd`, a global `~/.codex/AGENTS.md`, optional memories in `~/.codex/memories*`. What exactly autoloading depends on: the session's `cwd` and whether it lies inside a git repository.
2. **Today's Consilium doesn't turn everything off.** For Claude, `settingSources: []` removes `CLAUDE.md`, rules and settings, but according to the documentation it does **not** turn off auto memory and claude.ai MCP connectors. For Codex `features.memories` is off, but the global `~/.codex/AGENTS.md` and project `AGENTS.md` files (if `cwd` is in a git repository) are not. For `agy` none of the rules are turned off. While the session folder is empty and outside the project's repository, this barely shows. But if you "connect" a project by putting `cwd` into it, the participants get **different** sets of knowledge.
3. **Mechanisms for targeted access instead of "dump everything":**
   - (a) read-only folders and files: `cwd` or ACP `additionalDirectories`, boundaries in our permission policy;
   - (b) a shared MCP server that Consilium passes equally to everyone in `session/new.mcpServers` (documentation search, a read-only file system, memory);
   - (c) a prepared "context pack" (briefing) that a separate librarian step builds for the specific question and hands out equally to all roles;
   - (d) hybrids: a shared pack plus a shared search tool plus a log of retrieved fragments that becomes visible to everyone.
4. **ACP supports this at the protocol level.** `mcpServers` in `session/new` are mandatory for stdio: agents **SHOULD** connect to all servers passed ([ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup.md)). `claude-agent-acp` and `codex-acp` implement this (checked in the code). For `agy acp` the documentation does **not describe it [unverified]**.
5. **CLI memory can be read as ordinary files (Markdown/JSON) and turned into a neutral source.** Then all roles get it equally, not only the "native" agent. But this is generated, possibly outdated and private content, so a review by the person is needed.

---

## 1. How Consilium works now (from the code)

- Each participant is a separate ACP process with one session. `session/new` goes with `cwd = <session folder>` and `mcpServers: []` ([src/agents/acp-agent.ts](../../../src/agents/acp-agent.ts)).
- Materials are **copied** into `<session folder>/materials/` (a 50 MB limit, `.git`, `node_modules` and so on are skipped), and the prompt holds only a list of paths ([src/materials/materials.ts](../../../src/materials/materials.ts), [src/prompts/builder.ts](../../../src/prompts/builder.ts)). The agent decides itself what to read. This is already partial "reading on demand", but without search or an index.
- Claude: `_meta.claudeCode.options` = `settingSources: []`, `permissions.ask` for `Read/Grep/Glob`, `disallowedTools` (Bash, Edit, Write, Task, Agent…) ([src/agents/providers.ts](../../../src/agents/providers.ts)).
- Codex: the `consilium` permission profile (reading only the working folder), `features.memories=false`, `skills`, `plugins`, `apps` and `hooks` off, `developer_instructions` explaining the rules ([src/agents/providers.ts](../../../src/agents/providers.ts)).
- Gemini (`agy acp`): no special settings. The boundary is held by the client's permission policy ([src/agents/permission-policy.ts](../../../src/agents/permission-policy.ts)).
- The permission policy lets through only `kind` ∈ {`read`, `search`, `fetch`, `think`}, and `read`/`search` only within `readRoots`. The rest, including `other`, is denied.
- The sessions folder in CLI mode is `sessions/` in the current folder by default (it is in the Consilium repository's `.gitignore`), in the macOS app `~/Documents/Consilium` ([README.md](../../../README.md)). **[analysis]** If the session folder lies inside a git repository, all three CLIs treat that repository as the "project" (see section 2).

---

## 2. Where each CLI keeps memory and how it loads it

### 2.1 Claude Code (and `claude-agent-acp`)

**Instructions (`CLAUDE.md`)** ([memory docs](https://code.claude.com/docs/en/memory.md)):
- Levels: managed policy (macOS `/Library/Application Support/ClaudeCode/CLAUDE.md`), user `~/.claude/CLAUDE.md`, project `./CLAUDE.md` or `./.claude/CLAUDE.md`, local `CLAUDE.local.md`.
- Files **above** the working folder load at start, files in **subfolders** only when Claude reads a file in that subfolder.
- `@path` imports, recursive, "maximum depth of four hops". Imports don't shrink the context: "imported files load together with the CLAUDE.md that imports them".
- `.claude/rules/*.md` (recursive) with an optional `paths:` in the frontmatter: such rules load only when working with the matching files.
- `claudeMdExcludes` (a glob over absolute paths) skips individual `CLAUDE.md` files, except managed ones.
- `--add-dir` / SDK `additionalDirectories` give access to files, but `CLAUDE.md` files from those folders do **not** load unless `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1` is set.
- **AGENTS.md:** since v2.1.277 Claude Code reads `AGENTS.md` instead of `CLAUDE.md` if there is no `CLAUDE.md`/`CLAUDE.local.md` in `cwd` and above. The modes `claude-md-or-agents-md` (default), `claude-md-and-agents-md`, `claude-md`, `managed-only` are set through `pluginConfigs["cc-plugin-agents-md@builtin"].options.instructionFiles`. This key is read only from `~/.claude/settings.json`, `--settings` or managed, and is ignored in project/local settings.
- Sizes: up to 200 lines per file recommended. A file over 4 MiB is skipped. For files loaded on demand (subfolders, path-scoped rules) the limit is 40,000 characters with a 200K window and 150,000–200,000 characters with a 1M window; beyond the limit Claude sees only the beginning.
- `CLAUDE.md` is given as a user message after the system prompt, not as part of the system prompt.

**Auto memory** ([memory docs](https://code.claude.com/docs/en/memory.md)):
- Path `~/.claude/projects/<project>/memory/`: a `MEMORY.md` index plus one file per entry, with `type` in the frontmatter (`user`, `feedback`, `project`, `reference`) and a `modified` field.
- "The `<project>` path is derived from the git repository, so all worktrees and subdirectories within the same repo share one auto memory directory. Outside a git repo, the project root is used instead."
- At start the first 200 lines or 25KB of `MEMORY.md` load. Claude reads topic files on demand with its tools.
- Memory is local to the machine only and is not cleaned up by `cleanupPeriodDays`.
- Turning off: `autoMemoryEnabled: false` in settings or `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`. Moving: `autoMemoryDirectory` or `CLAUDE_CODE_PROJECT_DIR_NAME` together with `CLAUDE_CONFIG_DIR` (v2.1.234+).

**What `settingSources` controls in the Agent SDK** ([Claude Code features in the SDK](https://code.claude.com/docs/en/agent-sdk/claude-code-features.md)):
- `"project"`: `settings.json`, hooks, `CLAUDE.md` and rules from `cwd` upward, skills/commands/agents.
- `"user"`: `~/.claude/…`.
- `"local"`: `CLAUDE.local.md`, `settings.local.json`.
- Without the parameter it is the same as `["user","project","local"]`.
- It does **not control** (the table "What settingSources does not control"):
  - managed policy;
  - `~/.claude.json`;
  - **auto memory**: "Loaded into the system prompt at session start", turned off through `autoMemoryEnabled: false` or `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` in `env`;
  - **claude.ai MCP connectors**: "Passing `mcpServers: {}` does not suppress the connectors", turned off through `strictMcpConfig: true`, `disableClaudeAiConnectors: true` or `ENABLE_CLAUDEAI_MCP_SERVERS=false`.
- The documentation warns directly: for isolation set `settingSources: []` **plus** `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`.

**What `claude-agent-acp` 0.115.0 does** (code, `src/v1/acp-agent.ts`, `src/client-system-prompt.ts`, `src/mcp-servers.ts`, `src/new-session-meta.ts` in the [repository](https://github.com/agentclientprotocol/claude-agent-acp)):
- By default `settingSources: ["user","project","local"]`, and `_meta.claudeCode.options` is spread on top (`...userProvidedOptions`). So `settingSources: []` from Consilium really overrides the default.
- `cwd`, `permissionMode`, `canUseTool`, `includePartialMessages` are controlled by the adapter. `mcpServers` and `disallowedTools` are **merged** with ours. `env` from `_meta.claudeCode.options.env` reaches the process. **[analysis]** So `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` can be passed through `_meta.claudeCode.options.env`, and `strictMcpConfig` as an ordinary SDK option.
- The adapter declares `sessionCapabilities.additionalDirectories` and `systemPrompt` (`append`/`override` modes). `additionalDirectories` is taken from the ACP field, or from the legacy `_meta.additionalRoots`, or from `_meta.claudeCode.options.additionalDirectories`.
- `mcpServers` from `session/new` are turned into SDK config: stdio, `http`/`sse` and `acp` (MCP-over-ACP).
- **Important for our permission policy:** the adapter reports an MCP tool call (`mcp__<server>__<tool>`) as `kind: "other"` (`GenericReporter` in `src/tool-calls/reporters/interaction.ts`). Today's `decidePermission` denies `other`. **[analysis]** So any MCP approach will require allowing specific MCP tools by name, not by `kind`.

### 2.2 Antigravity CLI `agy` (Gemini)

**Rules (context files)** ([Rules](https://antigravity.google/docs/rules/), [Customization discovery](https://antigravity.google/docs/customization-discovery/), [migrating from Gemini CLI](https://antigravity.google/docs/cli/gcli-migration/)):
- Global, always active: `~/.gemini/AGENTS.md`, `~/.gemini/GEMINI.md`, `~/.gemini/config/AGENTS.md`, `~/.gemini/config/GEMINI.md`. Modular: `~/.gemini/config/rules/*.md` with frontmatter.
- Project: in the workspace folder **and in every parent up to the repository root (the folder with `.git`)**: `AGENTS.md`, `GEMINI.md`, `.agents/AGENTS.md`, `.agents/GEMINI.md`, `.agents/rules/*.md` (legacy `.agent/rules`). Without a repository only the workspace folder is checked. Workspace subfolders are not scanned.
- `trigger`: `always_on`, `model_decision` (only the path and `description` go into the prompt, the agent reads the full text itself, i.e. built-in reading on demand), `glob`, `manual` (the CLI doesn't support @-mentions of rules).
- Limits: 24 KB per file (after expanding `@[label](path)`), 20,000 tokens in total for global and `always_on` rules. If the budget is exceeded, the largest files are replaced with `- <path>: <description>` pointers.
- Rules and skills are re-read before each turn. Manifests such as `.agents/rules.json` have `inherits`/`entries`/`exclude`.
- **The documentation has no global switch "don't load personal or project rules"** ([Customization discovery](https://antigravity.google/docs/customization-discovery/): "Not covered… A global switch to disable discovery").

**Memory / Knowledge Items:**
- The official settings page only says that `~/.gemini/antigravity-ide/` holds "artifacts, knowledge items, and configuration files" ([Settings, CLI tab](https://antigravity.google/docs/settings/?tab=cli)). The page `antigravity.google/docs/knowledge` didn't open when checked. **[unverified]** Whether the `agy` CLI uses Knowledge Items, where they live for the CLI and how to turn them off.
- CLI transcripts live in `~/.gemini/antigravity-cli/brain/<conversation_id>/…` (our [PLAN.md](../PLAN.md) §4.3 and a [feature request on the forum](https://discuss.ai.google.dev/t/feature-request-configurable-path-for-gemini-antigravity-cli-brain/147404)).
- Users report that Knowledge Items from one workspace leak into another, with no official answer ([forum, February–May 2026](https://discuss.ai.google.dev/t/workspace-knowledge-items-exposed-in-a-new-workspace/122315)). **[unverified]** Whether this applies to `agy acp`.
- The `/learn` command turns corrections in a session into permanent rules or skills ([Rules](https://antigravity.google/docs/rules/)). So `agy`'s "memory" partly lives right in `rules/` and `skills/`.

**The Gemini CLI legacy** (if the user worked with `gemini` before):
- `~/.gemini/GEMINI.md` is the Gemini CLI's global context. Global "memories" are written there too ([GEMINI.md](https://geminicli.com/docs/cli/gemini-md/), [Memory tool](https://geminicli.com/docs/tools/memory)). **[analysis]** `agy` loads the same file as a global rule, so old Gemini CLI memory automatically goes into every `agy` session.
- Experimental Auto Memory in Gemini CLI: transcripts in `~/.gemini/tmp/<project>/chats/`, turned on through `experimental.autoMemory` ([Auto Memory](https://geminicli.com/docs/cli/auto-memory.md)).
- Settings `context.fileName`, `/memory show|reload`, `@file.md` imports ([GEMINI.md](https://geminicli.com/docs/cli/gemini-md/)). **[unverified]** `includeDirectories`, `.geminiignore` and `save_memory` are not described on the current pages. For `agy` they are most likely irrelevant: `agy` has `--add-dir` and respects `.gitignore` in strict mode ([Settings](https://antigravity.google/docs/settings/?tab=cli)).

**Settings and permissions:**
- `~/.gemini/antigravity-cli/settings.json`: `permissions.allow|ask|deny` with the `action(target)` syntax, for example `command(git status)`, `read_url(github.com)`, `write_file(.env)`; deny > ask > allow. Also `trustedWorkspaces` ([Settings](https://antigravity.google/docs/settings/?tab=cli)).
- `agy acp` flags: `--add-dir` (repeatable), `--agent`, `--sandbox`, `--process-per-session` ("Required for HTTP MCP servers that your editor configures"), `--log-file`, `--disable-telemetry` ([ACP guide](https://antigravity.google/docs/ide/extensions/acp)).

**MCP in `agy`:**
- Globally `~/.gemini/config/mcp_config.json`, in the workspace `.agents/mcp_config.json`. Keys `command/args/env` or `serverUrl` (Streamable HTTP only). Each server has `enabledTools`/`disabledTools`; tools load lazily ([MCP](https://antigravity.google/docs/mcp/)).
- **[unverified]** Whether `agy acp` connects MCP servers from `session/new.mcpServers`. The ACP documentation doesn't say. The mention of `--process-per-session` for "HTTP MCP servers that your editor configures" indirectly suggests some support exists.

### 2.3 Codex CLI (and `codex-acp`)

**AGENTS.md** ([AGENTS.md guide](https://learn.chatgpt.com/docs/agent-configuration/agents-md.md), code [`agents_md.rs`](https://github.com/openai/codex/blob/main/codex-rs/core/src/agents_md.rs)):
- Global: `$CODEX_HOME/AGENTS.override.md` or `AGENTS.md` (the first non-empty one).
- Project: from the root (the `project_root_markers` markers, `[".git"]` by default) **down** to `cwd`, one file per folder: `AGENTS.override.md` → `AGENTS.md` → `project_doc_fallback_filenames`. Without a marker only `cwd`. An empty marker list turns off walking the parent folders.
- Concatenated from the root, a total limit `project_doc_max_bytes` = 32,768 bytes ([config sample](https://learn.chatgpt.com/docs/config-file/config-sample.md)).
- In the code: `if config.active_project.is_untrusted() || config.project_doc_max_bytes == 0 { return Ok(loaded); }`. So `project_doc_max_bytes = 0` or an untrusted project turns off **project** `AGENTS.md` files. **[analysis]** The global `~/.codex/AGENTS.md` goes a separate way; I found no documented way to turn it off, other than `AGENTS.override.md` or moving `CODEX_HOME`. Moving `CODEX_HOME` breaks sign-in, because the login lives there.
- `developer_instructions` are "injected before AGENTS.md". `model_instructions_file` replaces the base instructions.
- **`codex-acp` 2.13.0 marks the session's `cwd` and `additionalDirectories` as `trust_level: "trusted"`** (`createSessionConfig` in `src/CodexAcpClient.ts`, [repository](https://github.com/agentclientprotocol/codex-acp)). So project `AGENTS.md` files in a session over ACP are always considered trusted and load if `cwd` is in a git repository with an `AGENTS.md`.

**Memories** ([Memories](https://learn.chatgpt.com/docs/customization/memories.md?surface=app)):
- Off by default (`[features] memories = true` turns them on). Storage `$CODEX_HOME/memories_v2/` (or the old `memories/`), this is "generated state".
- Generated in the background from "eligible prior chats". Keys `memories.use_memories` (injection into new sessions), `generate_memories`, `disable_on_external_context` (don't learn from chats with MCP/web search).
- Secrets are redacted, but the documentation advises not to store them and to review the files before sharing.
- **[unverified]** Whether Codex memories are tied to a project or global: the page doesn't say.
- Consilium already sets `features.memories=false`.

**MCP and `codex-acp`:**
- `mcpCapabilities: { http: true, sse: false, acp: … }` (`src/CodexAcpServer.ts`).
- `mcpServers` from `session/new` are normalized and appended to the session config. Servers whose name already exists in `config.toml` are skipped ("Skipping requested MCP servers that the Codex config already defines").
- `config.toml` has `enabled_tools`/`disabled_tools` for each server ([config sample](https://learn.chatgpt.com/docs/config-file/config-sample.md)).
- `codex-acp` also declares `sessionCapabilities.additionalDirectories` and `systemPrompt`. `systemPrompt` is appended to `developer_instructions` (`resolveSessionInstructions`).
- **[unverified]** Which ACP `kind` an MCP tool call has in `codex-acp` and `agy`, i.e. whether it passes our permission policy.

### 2.4 The cross-tool `AGENTS.md` convention

- An open format, "just standard Markdown", with no required fields. "The closest AGENTS.md to the edited file wins". It is now stewarded by the Agentic AI Foundation under the Linux Foundation ([agents.md](https://agents.md/)).
- Support: Codex, Gemini CLI, Cursor, Zed and others (the list is on the site). Claude Code reads it since v2.1.277 ([memory docs](https://code.claude.com/docs/en/memory.md)). `agy` reads `AGENTS.md` in the workspace ([Rules](https://antigravity.google/docs/rules/)).
- **[analysis]** This is the only file all three CLIs can read natively. But each loads it by its own rules: Claude only if there is no `CLAUDE.md`; Codex with a 32 KiB budget from the git root down to `cwd`; `agy` from `cwd` up to the root, with a 24 KB per-file limit. So even a shared `AGENTS.md` gives no guaranteed parity unless it is passed explicitly.

---

## 3. Comparison table

| | Claude (`claude-agent-acp`) | Gemini (`agy acp`) | GPT (`codex-acp`) |
|---|---|---|---|
| Project instructions | `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/`, or `AGENTS.md` when there is no `CLAUDE.md`; from `cwd` upward, subfolders on demand | `AGENTS.md`, `GEMINI.md`, `.agents/{AGENTS,GEMINI}.md`, `.agents/rules/*.md`; from the workspace up to `.git` | `AGENTS.override.md` / `AGENTS.md` / fallback names from the git root down to `cwd` |
| Global instructions | `~/.claude/CLAUDE.md`, `~/.claude/rules/` | `~/.gemini/{AGENTS,GEMINI}.md`, `~/.gemini/config/…` | `~/.codex/AGENTS(.override).md` |
| Accumulated memory | auto memory `~/.claude/projects/<project>/memory/` (`MEMORY.md` + topics), key: the git repository of `cwd` | Knowledge Items `~/.gemini/antigravity-ide/` **[unverified for the CLI]**; `/learn` writes into rules/skills; old Gemini CLI memory in `~/.gemini/GEMINI.md` | `~/.codex/memories_v2/` (off by default) |
| Limits | `MEMORY.md`: 200 lines / 25KB; `CLAUDE.md` skipped above 4 MiB; on-demand files 40k characters (200K window) | 24 KB per file; 20,000 tokens for always-on rules | `project_doc_max_bytes` 32 KiB in total |
| How to turn off autoloading | `settingSources: []` (CLAUDE.md, rules, settings); `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` or `autoMemoryEnabled:false` (memory); `strictMcpConfig` or `ENABLE_CLAUDEAI_MCP_SERVERS=false` (connectors) | No documented switch; only `cwd` outside a repository, without `AGENTS.md`/`GEMINI.md`. Global `~/.gemini/*.md` always load **[analysis]** | `project_doc_max_bytes=0` (project files); `features.memories=false`; the global `AGENTS.md` only through `CODEX_HOME` **[analysis]** |
| Targeted context | `systemPrompt` (append/override) in `session/new`; `_meta.claudeCode.options.systemPrompt`; `additionalDirectories`; the prompt | `--add-dir`; ACP `additionalDirectories` **[unverified]**; the prompt | `systemPrompt` → `developer_instructions`; `additionalDirectories`; the prompt |
| MCP from `session/new` | Yes: stdio, http, sse, acp (code) | **[unverified]**; its own `mcp_config.json` | Yes: stdio, http, acp; names that clash with `config.toml` are skipped (code) |
| Allow/deny for tools | `disallowedTools`, `allowedTools`, `permissions`; MCP tools have ACP `kind: "other"` | `permissions.allow/ask/deny` in settings.json; `enabledTools`/`disabledTools` for MCP | permission profiles; `enabled_tools`/`disabled_tools` for MCP |
| Cold start (our measurements, [PLAN.md](../PLAN.md) §3.1) | ≈33k tokens of system prompt (`claude -p`) | ≈20.5k input tokens (`agy -p`) | not measured |

---

## 4. Targeted access mechanisms

### 4.1 Read-only files (as now, but without copying)
- ACP `additionalDirectories`: absolute paths, `cwd` stays the main one; on `session/load` and `resume` the client MUST send the list again. The agent has to declare `sessionCapabilities.additionalDirectories` ([ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup.md), [RFD](https://agentclientprotocol.com/rfds/additional-directories)). Claude and Codex declare it (code). For `agy` **[unverified]**, though the documentation mentions that editors with several roots "can also send extra workspace folders" ([ACP guide](https://antigravity.google/docs/ide/extensions/acp)).
- **[analysis]** Risk: if the project folder is given as `cwd` or an extra root, the CLIs may start loading `AGENTS.md`/`GEMINI.md`/rules from it or its parent folders. Claude doesn't load `CLAUDE.md` for `additionalDirectories`; for Codex with `additionalDirectories` it is unknown **[unverified]**; `agy` loads them for the workspace.
- Agents search with their own tools: Claude with `Grep`/`Glob`, Codex with `rg` in the sandbox, `agy` with its own. Search quality and strategy differ (an asymmetry, see §5).

### 4.2 A shared MCP server passed to everyone in `session/new.mcpServers`
- Protocol: stdio is mandatory, http/sse depend on `mcpCapabilities`. "Agents SHOULD connect to all MCP servers specified by the Client" ([ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup.md)). In v2 the types are only `stdio` and `http`, custom ones must start with `_` ([ACP v2](https://agentclientprotocol.com/protocol/v2/session-setup.md)).
- Server options:
  - **Filesystem (the official reference one):** allowed folders are set by arguments. `--read-only` registers only tools with `readOnlyHint: true`, `--read-only-dir` does the same for individual folders. MCP Roots were deprecated in the 2026-07-28 protocol; `--confine-roots` keeps the client from widening the folders ([README](https://raw.githubusercontent.com/modelcontextprotocol/servers/main/src/filesystem/README.md)). Tools for reading, listing and searching (`search_files`, `directory_tree`, `list_allowed_directories` and so on).
  - **Consilium's own "docs search" server** **[analysis]**: one process per consilium with tools like `search(query)` and `read(path, range)` over ripgrep, BM25 or a local vector index. The plus is that every call and result is logged in one place.
  - **Documentation servers based on `llms.txt`:** the `/llms.txt` format is Markdown with an H1, a short description and sections of links (Jeremy Howard, 2024-09-03, v2.1) ([llmstxt.org](https://llmstxt.org/)). Good for giving an agent a map of the documentation instead of the full text.
  - **Memory servers:** keep facts between sessions. **[analysis]** Dangerous for parity if participants write to them. Safer in read-only mode.
- **Limits specific to Consilium:**
  1. MCP calls in `claude-agent-acp` have `kind: "other"` and will be denied by today's policy (the adapter's code, see §2.1).
  2. Claude without `strictMcpConfig` may pull in the user's claude.ai connectors ([SDK docs](https://code.claude.com/docs/en/agent-sdk/claude-code-features.md)). Then Claude seats will have tools the others don't.
  3. Codex skips a server if the name already exists in the user's `config.toml` (`codex-acp` code).
  4. For `agy` support is unverified.

### 4.3 Injecting context without files
- ACP `session/new.systemPrompt` (`append` or `override`): supported by `claude-agent-acp` and `codex-acp` (code). For Claude, `override` replaces the Claude Code preset, but, according to a code comment, "settings (including the CLAUDE.md files that settingSources loads) are unchanged".
- The session's first message (as now with the role and materials in `openingPrompt`). **[analysis]** This is the most symmetric channel: the text is the same for everyone, only the CLI wrapper differs.

---

## 5. Parity: approaches with pros and cons (no choice made)

**[analysis]** This whole section is my analysis based on the facts above.

| Approach | How it works | Pros | Cons / risks for parity |
|---|---|---|---|
| A. An isolated session folder + a copy of chosen files (current) | The person picks files, they are copied into `materials/` | Simplest; the same set of files; the CLIs don't see project `AGENTS.md`/`CLAUDE.md` | The person has to know what is relevant; big docs = big volume; agents read different subsets |
| B. The project folder as `cwd`/`additionalDirectories`, reading on demand | Agents search the project themselves | Nothing is copied; the agent finds what it needs | Each CLI automatically loads its own instructions and maybe memory (§2); different search tools; Codex trusts the folder automatically; hard to prove who saw what |
| C. A librarian prepares a shared "context pack" | A separate step (an agent or a deterministic search) builds excerpts with path citations for the question; all roles get identical text | The strongest input parity; controlled size; the pack is saved in the transcript; the moderator sees the same | The librarian's bias (the librarian provider "steers" the discussion); whatever is missed goes nowhere; an extra call and limits; needs a "who is the librarian" policy |
| D. A shared MCP search tool for everyone | One server, all participants search through it; native file tools are limited | The same tools and index; a central query log | Agents ask different queries and get different results; MCP support over ACP in `agy` is unverified; the permission policy must change (`kind: other`) |
| E. C + D + a log | A shared pack at the start; search access in rounds; every retrieved fragment is appended to a shared "evidence register" visible to everyone in the next round | A balance between "miss nothing" and parity; critique rests on the same evidence | The most complex; more tokens in critique rounds; needs deduplication |
| F. Neutralized CLI memory as material | Export Claude's `MEMORY.md` and topics, `agy`'s rules, Codex's memories, the project's `AGENTS.md`/`CLAUDE.md` into material files (marked with source and date); native autoloading off | Knowledge gathered by one CLI becomes available to all; transparent origin | Memory is generated and may be outdated or wrong; private data (Claude's `user`/`feedback` memory about the person); many formats; needs review by the person |

**Asymmetries to keep in mind:**
- The CLIs' built-in system prompts and tools differ (≈33k vs ≈20k start tokens by our measurements). No approach gives full parity of the "environment", only the inputs can be aligned.
- Different limits on instructions (32 KiB, 24 KB per file, 200 lines/25KB `MEMORY.md`). One and the same big `AGENTS.md` will be cut differently.
- Global personal files (`~/.claude/CLAUDE.md` is off through `settingSources`; `~/.gemini/GEMINI.md` and `~/.codex/AGENTS.md` are **not** off now) carry the user's knowledge and preferences only into some seats.
- Web search differs in quality: Codex `web_search = "live"` versus the default cache ([config sample](https://learn.chatgpt.com/docs/config-file/config-sample.md)).

**Indexes (options, no choice made):**
- ripgrep/BM25 over Markdown: no dependencies, deterministic, good for exact terms.
- Local embeddings and a vector index: better for rephrased queries, but needs an embedding model. **[analysis]** An API key contradicts the "subscriptions only" principle, so only a local model.
- `llms.txt` / a table of contents as a "map": cheap, the agent picks sections itself.
- The CLIs' own path-scoped or `model_decision` rules (built-in reading on demand in Claude and `agy`) give no parity, because each has its own mechanics.

---

## 6. How to read CLI memory as a neutral source and how to keep it from loading

**Reading / export:**
- Claude: `~/.claude/projects/<project>/memory/MEMORY.md` + `*.md` with frontmatter (`type`, `modified`). `<project>` is derived from the git repository ([memory docs](https://code.claude.com/docs/en/memory.md)). **[unverified]** The exact rule for encoding the path into the folder name; on the Mac look at `ls ~/.claude/projects/`. The project's `CLAUDE.md`, `.claude/rules/` and `CLAUDE.local.md` are ordinary files in the repository.
- `agy`: project `AGENTS.md`, `GEMINI.md`, `.agents/rules/*.md`, `.agents/skills/*/SKILL.md`; global `~/.gemini/{AGENTS,GEMINI}.md`, `~/.gemini/config/rules/`. Knowledge Items **[unverified]**. Transcripts in `~/.gemini/antigravity-cli/brain/`.
- Codex: `AGENTS.md` in the repository; `~/.codex/AGENTS.md`; `~/.codex/memories_v2/` or `memories/`, which the documentation calls "generated state" and advises not to edit by hand ([Memories](https://learn.chatgpt.com/docs/customization/memories.md?surface=app)).
- Privacy and staleness: Claude memory of type `user`/`feedback` describes the person, not the project ([memory docs](https://code.claude.com/docs/en/memory.md)). Codex directly advises not to store secrets and to review the files ([Memories](https://learn.chatgpt.com/docs/customization/memories.md?surface=app)). Claude's `modified` field gives a date to judge freshness.

**Preventing autoloading (symmetry):**
- Claude: `settingSources: []` (already there) + `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` in `env` + `strictMcpConfig: true` or `ENABLE_CLAUDEAI_MCP_SERVERS=false` ([SDK docs](https://code.claude.com/docs/en/agent-sdk/claude-code-features.md)). Managed policy and server-managed settings can't be turned off from the SDK.
- Codex: `features.memories=false` (already there), `project_doc_max_bytes=0` turns off project `AGENTS.md` files (code). Or `project_root_markers=[]` together with a `cwd` without `AGENTS.md` (code: "An empty marker list disables parent traversal"). The global `~/.codex/AGENTS.md` **[analysis]**: only through `CODEX_HOME`, which affects the login; `model_instructions_file` or an empty `AGENTS.override.md` may help **[unverified]**.
- `agy`: no documented switch. What remains is keeping `cwd` outside the project's git repository and without `AGENTS.md`/`GEMINI.md`. Global `~/.gemini/*.md` will load **[analysis]**. **[unverified]** Whether `--agent` with a custom agent gives a clean profile.
- In general **[analysis]**: keep the session folder outside any git repository. In Consilium's CLI mode `sessions/` lies inside the Consilium repository, so Claude computes auto memory by the Consilium repository, and Codex and `agy` look for `AGENTS.md`/rules up to the Consilium root. There are no such files there now, so nothing loads, but this is fragile.

---

## 6.1 Is there an "incognito" mode (addendum 2026-12-07)

None of the three CLIs has a separate incognito mode. The closest equivalents:

- **Claude Code, `--safe-mode` / `CLAUDE_CODE_SAFE_MODE`.** Turns off `CLAUDE.md`, skills, plugins, hooks, MCP servers, custom commands and agents, auto memory. "Authentication, model selection, built-in tools, and permissions work normally", i.e. the subscription sign-in works ([Debug your configuration](https://code.claude.com/docs/en/debug-your-config.md#test-against-a-clean-configuration), [CLI reference](https://code.claude.com/docs/en/cli-reference)). The organization's managed settings partly remain. **[unverified]** Whether the variable passed through `_meta.claudeCode.options.env` in `claude-agent-acp` takes effect, and whether it also turns off claude.ai connectors.
- **Claude Code, `--bare` / `CLAUDE_CODE_SIMPLE`.** Skips hooks, skills, MCP, auto memory and `CLAUDE.md`, but "never reads OAuth credentials or the system keychain" and needs `ANTHROPIC_API_KEY` ([Run Claude Code programmatically](https://code.claude.com/docs/en/headless#start-faster-with-bare-mode)). So it doesn't work with a subscription, which contradicts Consilium's key constraint.
- **Codex.** `--ephemeral` only doesn't save the session files. `--ignore-user-config` doesn't read `$CODEX_HOME/config.toml` (authorization stays). `--ignore-rules` turns off execpolicy `.rules`, not `AGENTS.md` ([codex-rs/exec/src/cli.rs](https://github.com/openai/codex/blob/main/codex-rs/exec/src/cli.rs)). None of them turns off `AGENTS.md`. Besides, these are `codex exec` flags, while `codex-acp` is configured through config overrides (see section 2).
- **Antigravity `agy`.** The README and CHANGELOG have no incognito or flag that turns off rules or memory. The word "Incognito" in the changelog is only about Chrome windows in the `/browser` subagent ([CHANGELOG](https://github.com/google-antigravity/antigravity-cli/blob/main/CHANGELOG.md)).

## 6.2 A shared "how to research a project" skill for all providers (addendum 2026-12-08)

The idea: one `SKILL.md` with the order of work (README, then documentation, only then code search), the same for all roles.

**The format is shared.** All three CLIs support the open [Agent Skills](https://agentskills.io) standard: a folder with a `SKILL.md` and YAML frontmatter (`name`, `description`). Claude Code ([skills](https://code.claude.com/docs/en/skills.md)), Codex ([build skills](https://learn.chatgpt.com/docs/build-skills.md)), Antigravity ([skills](https://antigravity.google/docs/skills.md)). One and the same file fits all three.

**Where each loads skills from:**

| CLI | Project | Global | How to connect only our skill |
| - | - | - | - |
| Claude Code / Agent SDK | `.claude/skills/` from `cwd` to the repository root (`.agents/skills` not mentioned) | `~/.claude/skills/`, plus skills from claude.ai in `~/.claude/skills/synced/` | With `settingSources: []` skills from disk don't load. The document suggests the `plugins` option with a local path, and the `skills: ["<name>"]` option allows only the named ones ([Agent SDK skills](https://code.claude.com/docs/en/agent-sdk/skills.md)) |
| Codex | `.agents/skills/` from `cwd` to the repository root | `$HOME/.agents/skills`, `/etc/codex/skills`, built-in system ones | Skills are off in Consilium now. Individual skills are turned on/off through `[[skills.config]]` (`path` or `name`, `enabled`), built-in ones through `[skills.bundled] enabled=false` |
| Antigravity `agy` | `.agents/skills/` from the workspace to the repository root | `~/.gemini/config/skills/`, `~/.gemini/antigravity-cli/skills/`, `~/.gemini/skills/`, plugins | No documented way to turn off the user's global skills was found **[unverified]** |

**How a skill runs.** Everywhere by default the model decides by `description` whether to read the skill. Explicit invocation differs: Claude `/<name>` at the start of the prompt, Codex `$<name>`, agy `/<name>` in the TUI. Whether explicit invocation works over ACP in `agy` and `codex-acp` is **[unverified]**.

**What follows for parity [analysis]:**
- A skill is an instruction, not a restriction. What an agent can read is still decided by Consilium's permission policy.
- Implicit invocation is nondeterministic: one model may use the skill, another not. For parity it has to be invoked explicitly or its text duplicated in the prompt.
- The user's global skills (especially in `agy`) may reach only one participant and break the symmetry.
- Consilium builds the prompt for all roles itself ([src/prompts/builder.ts](../../../src/prompts/builder.ts)), and ACP has `systemPrompt` append for Claude and Codex. So the same order of steps can be passed as text directly, and it is guaranteed to be the same. The skill format is useful if you want to use the same procedure outside Consilium too, in ordinary sessions of these CLIs.

## 6.3 Strictly enforcing one order of analysis (addendum 2026-12-08)

The problem: each model interprets a text instruction (a prompt or a skill) its own way. Below is what Consilium can actually **enforce**, not just ask for. The section is mostly **[analysis]**, based on our code and the ACP specification.

**What Consilium already sees and controls (from the code):**
- Each agent turn is a separate ACP `session/prompt`, and the orchestrator waits until it finishes (`stopReason`). So the boundary between phases is already a natural "stop point" ([ACP prompt turn](https://agentclientprotocol.com/protocol/prompt-turn)). Mid-turn the orchestrator can interrupt the agent with `session/cancel`.
- All tool calls arrive as `tool_call` / `tool_call_update` ([src/agents/acp-agent.ts](../../../src/agents/acp-agent.ts)), so a log of "who read what and in what order" can be kept for all three.
- Claude and agy ask permission for every read or search through `session/request_permission`, and our `decidePermission` makes the decision ([src/agents/permission-policy.ts](../../../src/agents/permission-policy.ts)).
- **Codex doesn't ask permission to read.** It reads with shell commands in a sandbox with a read-only profile (`sandboxedShell: true` in [src/agents/providers.ts](../../../src/agents/providers.ts)). So for Codex an individual call can't be blocked; the boundary is only what lies in the allowed folder.

**Mechanisms, from the strictest:**

1. **Phases that the orchestrator reveals one by one.** The analysis is split into separate turns: (1) README, (2) documentation, (3) code. Before each phase Consilium puts only that phase's files into the session folder. Deviating is physically impossible, because the next files aren't there yet. This works the same for all three, Codex included, because it rests on the file system boundary, not on an instruction. The downside: the number of turns (and limit spending) grows.
2. **A barrier between phases.** The next phase starts only when all participants have finished the current one. Then nobody "runs ahead" and everyone has the same base. A human stop point can be added here too (Consilium already has notes between rounds).
3. **A mandatory structured report at the end of a phase.** For example, JSON with the files read, conclusions and open questions. The orchestrator checks its schema and compares it with the `tool_call` log. If the report fails the check, the agent repeats the phase, and if it fails again, it drops out with a note in the report. The result is checked, not the line of thought.
4. **A phase-aware permission policy.** `decidePermission` allows only the current phase's paths and denies the rest with an explanation. This works for Claude and agy, but **not for Codex** (see above), so without mechanism 1 there is no symmetry.
5. **A shared MCP server with tools by phase** (`read_readme` → `search_docs` → `search_code`), where the server itself doesn't allow calling the next step early. For this the agents' built-in reading has to be turned off, and for Codex and agy that is unverified. Besides, Claude's MCP calls have `kind: other` (section 4).
6. **A deterministic librarian.** Consilium itself (code, not a model) does the README and documentation phases and hands everyone the same pack. Agents work only on the code phase. There is no interpretation here at all, but agents don't choose what to read in the documentation.
7. **Each CLI's hooks** (Claude `PreToolUse`, hooks in agy and Codex): three different implementations, and Consilium deliberately turns them off. For parity this is the weakest option.

**The limit of what is possible:** what can be enforced is the same **inputs and order of access** (what, when and in what sequence an agent may read), and the **shape of the result** can be checked. No mechanism will make models reason the same way, and for a debate that is exactly what we want.

## 7. Limits and cost

- Context windows: Claude Code 200K or 1M depending on the model (the on-demand file limits refer to this) ([memory docs](https://code.claude.com/docs/en/memory.md)). Codex: `model_context_window` "default: auto for model", `tool_output_token_limit` (example 12000) ([config sample](https://learn.chatgpt.com/docs/config-file/config-sample.md)). Gemini in `agy` **[unverified]**: no specific window for the subscription models was found in the CLI documentation.
- Cold start: ≈33k tokens in Claude Code and ≈20.5k in `agy -p` (our measurements, [PLAN.md](../PLAN.md) §3.1). Autoloaded instructions and memory are added to this.
- Re-reading the documentation in each session: each seat reads the same files separately, so the cost multiplies by the number of participants and rounds. **[analysis]** A shared pack (C) is read once in the librarian step, and participants get already compressed text.
- Limits on instructions: 32 KiB (Codex, in total), 24 KB per file and 20k tokens (agy), 200 lines/25KB `MEMORY.md`, 40k characters for on-demand files (Claude, 200K).
- Consilium materials: 50 MB in total for copying ([src/materials/materials.ts](../../../src/materials/materials.ts)).

---

## 8. Open questions to check with a live test on the Mac

1. Does `claude-agent-acp` with `settingSources: []` really load auto memory when `cwd` is in a git repository with an existing `~/.claude/projects/<…>/memory/`? Does `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` through `_meta.claudeCode.options.env` remove it?
2. Do claude.ai connectors show up in Consilium's Claude seat now (without `strictMcpConfig`)?
3. Does `agy acp` connect `session/new.mcpServers` (stdio and http, with `--process-per-session` and without)? Does it declare `additionalDirectories` and `systemPrompt` in `initialize`?
4. Which ACP `kind` and which `options` arrive in `request_permission` for MCP tools in each of the three agents?
5. What does `agy` load with `cwd` outside a repository: only `~/.gemini/*.md`? Does the CLI use Knowledge Items and where do they live? Does `--agent` affect it?
6. Codex through `codex-acp`: does `~/.codex/AGENTS.md` load with our permission profile (it is read by the Codex process, not the shell)? Does `project_doc_max_bytes=0` turn off only project files? Does Codex load `AGENTS.md` from `additionalDirectories`?
7. Are Codex memories tied to a project?
8. The folder name format in `~/.claude/projects/` for the user's specific project.
9. Real tokens at session start with a big `AGENTS.md` / `GEMINI.md` connected, for each CLI (through `usage_update` in ACP).
10. Does `codex-acp` skip our MCP server if the user's `~/.codex/config.toml` has a server with the same name?

---

## 9. Recommendation (approved by Nue 2026-12-08)

The principle: **the same inputs, independent reasoning.**

1. Close the isolation gaps: never put `cwd` into the project folder; Claude without auto memory and claude.ai connectors; Codex without `AGENTS.md`; the session folder outside any git repository; check `agy`'s global rules (`~/.gemini`) with a live test and warn about them in doctor.
2. One starting context pack for the question (README, documentation, relevant parts), the same for all roles.
3. Reveal code in phases with a barrier and a report by schema (section 6.3).
4. A shared findings log: everything anyone found in the code or on the web becomes visible to everyone before critique.
5. Don't give CLI memory to the "native" agent; if needed, export it as dated neutral material after review by the person.
6. First answers stay independent, so the diversity of positions isn't lost.

## Sources

- Claude Code memory: https://code.claude.com/docs/en/memory.md
- Claude Agent SDK, Claude Code features / settingSources: https://code.claude.com/docs/en/agent-sdk/claude-code-features.md
- `claude-agent-acp` 0.115.0 (code: `src/v1/acp-agent.ts`, `src/new-session-meta.ts`, `src/client-system-prompt.ts`, `src/mcp-servers.ts`, `src/tool-calls/reporters/interaction.ts`): https://github.com/agentclientprotocol/claude-agent-acp
- `codex-acp` 2.13.0 (code: `src/CodexAcpClient.ts`, `src/CodexAcpServer.ts`): https://github.com/agentclientprotocol/codex-acp
- Codex AGENTS.md: https://learn.chatgpt.com/docs/agent-configuration/agents-md.md
- Codex `agents_md.rs`: https://github.com/openai/codex/blob/main/codex-rs/core/src/agents_md.rs
- Codex config sample: https://learn.chatgpt.com/docs/config-file/config-sample.md
- Codex Memories: https://learn.chatgpt.com/docs/customization/memories.md?surface=app
- ACP session setup v1: https://agentclientprotocol.com/protocol/v1/session-setup.md
- ACP session setup v2: https://agentclientprotocol.com/protocol/v2/session-setup.md
- ACP additional directories RFD: https://agentclientprotocol.com/rfds/additional-directories
- Antigravity Rules: https://antigravity.google/docs/rules/
- Antigravity Customization discovery: https://antigravity.google/docs/customization-discovery/
- Antigravity CLI migration from Gemini CLI: https://antigravity.google/docs/cli/gcli-migration/
- Antigravity ACP (CLI quick start): https://antigravity.google/docs/cli/acp/
- Antigravity ACP guide: https://antigravity.google/docs/ide/extensions/acp
- Antigravity MCP: https://antigravity.google/docs/mcp/
- Antigravity Settings (CLI): https://antigravity.google/docs/settings/?tab=cli
- Forum: Knowledge Items across workspaces: https://discuss.ai.google.dev/t/workspace-knowledge-items-exposed-in-a-new-workspace/122315
- Forum: the `brain/` path: https://discuss.ai.google.dev/t/feature-request-configurable-path-for-gemini-antigravity-cli-brain/147404
- Gemini CLI GEMINI.md: https://geminicli.com/docs/cli/gemini-md/
- Gemini CLI Memory tool: https://geminicli.com/docs/tools/memory
- Gemini CLI Auto Memory: https://geminicli.com/docs/cli/auto-memory.md
- AGENTS.md: https://agents.md/
- MCP filesystem server README: https://raw.githubusercontent.com/modelcontextprotocol/servers/main/src/filesystem/README.md
- llms.txt: https://llmstxt.org/
- Consilium: [PLAN.md](../PLAN.md), [README.md](../../../README.md), `src/agents/*.ts`, `src/materials/materials.ts`, `src/prompts/builder.ts`
