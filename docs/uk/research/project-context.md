# Підключення Consilium до наявного проєкту: документація, пам'ять CLI і паритет учасників

**Українська** · [English](../../en/research/project-context.md)

> Дослідження, не план. Стан на 2026-12-07. Версії, перевірені в джерелах: `claude-agent-acp` 0.115.0 (Claude Agent SDK 0.3.337), `codex-acp` 2.13.0, Antigravity CLI `agy` (документація antigravity.google), Codex `main` (файл `codex-rs/core/src/agents_md.rs`). Усе, що позначено **[не перевірено]** або **[аналіз]**, не підтверджено першоджерелом або є моїм висновком.

## Коротко: які є можливості

1. **Кожен CLI має власну пам'ять про проєкт, і всі три вантажать її автоматично, але по-різному.** Claude Code: `CLAUDE.md`/`AGENTS.md`, `.claude/rules/`, auto memory у `~/.claude/projects/<project>/memory/`. Antigravity `agy`: `GEMINI.md`/`AGENTS.md`, `.agents/rules/`, глобальні `~/.gemini/GEMINI.md` тощо. Codex: `AGENTS.md` від кореня git до `cwd`, глобальний `~/.codex/AGENTS.md`, необов'язкові memories у `~/.codex/memories*`. Від чого саме залежить автозавантаження: від `cwd` сесії і від того, чи лежить він усередині git-репозиторію.
2. **Нинішній Consilium вимикає не все.** Для Claude `settingSources: []` прибирає `CLAUDE.md`, rules і settings, але за документацією **не** вимикає auto memory і claude.ai MCP-конектори. Для Codex вимкнено `features.memories`, але глобальний `~/.codex/AGENTS.md` і проєктні `AGENTS.md` (якщо `cwd` у git-репозиторії) не вимкнено. Для `agy` не вимкнено нічого з правил. Поки тека сесії порожня і не в репозиторії проєкту, це майже не проявляється. Якщо ж «підключити» проєкт, поставивши `cwd` у нього, учасники отримають **різні** набори знань.
3. **Механізми точкового доступу замість «вивантажити все»:**
   - (а) теки й файли, доступні лише на читання: `cwd` або ACP `additionalDirectories`, межі в нашій політиці дозволів;
   - (б) спільний MCP-сервер, який Consilium передає однаково всім у `session/new.mcpServers` (пошук по документації, файлова система лише на читання, пам'ять);
   - (в) заздалегідь підготовлений «пакет контексту» (briefing), який окремий крок-бібліотекар збирає під конкретне питання і однаково роздає всім ролям;
   - (г) гібриди: спільний пакет плюс спільний інструмент пошуку плюс журнал отриманих фрагментів, який стає видимим усім.
4. **ACP це підтримує на рівні протоколу.** `mcpServers` у `session/new` обов'язкові для stdio: агенти **SHOULD** підключатися до всіх переданих серверів ([ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup.md)). `claude-agent-acp` і `codex-acp` це реалізують (перевірено в коді). Для `agy acp` у документації це **не описано [не перевірено]**.
5. **Пам'ять CLI можна читати як звичайні файли (Markdown/JSON) і перетворювати на нейтральне джерело.** Тоді всі ролі отримують її однаково, а не лише «рідний» агент. Але це згенерований, можливо застарілий і приватний вміст, тож потрібна перевірка людиною.

---

## 1. Як влаштовано зараз у Consilium (з коду)

- Кожен учасник це окремий ACP-процес з однією сесією. `session/new` йде з `cwd = <тека сесії>` і `mcpServers: []` ([src/agents/acp-agent.ts](../../../src/agents/acp-agent.ts)).
- Матеріали **копіюються** в `<тека сесії>/materials/` (ліміт 50 МБ, пропускаються `.git`, `node_modules` тощо), а промпт містить лише список шляхів ([src/materials/materials.ts](../../../src/materials/materials.ts), [src/prompts/builder.ts](../../../src/prompts/builder.ts)). Агент сам вирішує, що читати. Це вже часткове «читання на вимогу», але без пошуку чи індексу.
- Claude: `_meta.claudeCode.options` = `settingSources: []`, `permissions.ask` для `Read/Grep/Glob`, `disallowedTools` (Bash, Edit, Write, Task, Agent…) ([src/agents/providers.ts](../../../src/agents/providers.ts)).
- Codex: профіль дозволів `consilium` (читання лише робочої теки), `features.memories=false`, `skills`, `plugins`, `apps` і `hooks` вимкнено, `developer_instructions` з поясненням правил ([src/agents/providers.ts](../../../src/agents/providers.ts)).
- Gemini (`agy acp`): спеціальних налаштувань немає. Межу тримає політика дозволів клієнта ([src/agents/permission-policy.ts](../../../src/agents/permission-policy.ts)).
- Політика дозволів пропускає лише `kind` ∈ {`read`, `search`, `fetch`, `think`}, а `read`/`search` лише в межах `readRoots`. Решта, включно з `other`, відхиляється.
- Тека сесій у CLI-режимі за замовчуванням `sessions/` у поточній теці (вона в `.gitignore` репозиторію Consilium), у macOS-додатку `~/Documents/Consilium` ([README.md](../../../README.md)). **[аналіз]** Якщо тека сесії лежить усередині git-репозиторію, усі три CLI вважають цей репозиторій «проєктом» (див. розділ 2).

---

## 2. Де кожен CLI зберігає пам'ять і як її вантажить

### 2.1 Claude Code (і `claude-agent-acp`)

**Інструкції (`CLAUDE.md`)** ([memory docs](https://code.claude.com/docs/en/memory.md)):
- Рівні: managed policy (macOS `/Library/Application Support/ClaudeCode/CLAUDE.md`), користувач `~/.claude/CLAUDE.md`, проєкт `./CLAUDE.md` або `./.claude/CLAUDE.md`, локальний `CLAUDE.local.md`.
- Файли **над** робочою текою вантажаться при старті, файли в **підтеках** лише тоді, коли Claude читає файл у тій підтеці.
- Імпорти `@path`, рекурсивно, «maximum depth of four hops». Імпорти не зменшують контекст: «imported files load together with the CLAUDE.md that imports them».
- `.claude/rules/*.md` (рекурсивно) з необов'язковим `paths:` у frontmatter: такі правила вантажаться лише при роботі з відповідними файлами.
- `claudeMdExcludes` (glob по абсолютних шляхах) пропускає окремі `CLAUDE.md`, крім managed.
- `--add-dir` / SDK `additionalDirectories` дають доступ до файлів, але `CLAUDE.md` з цих тек **не** вантажаться, якщо не задати `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`.
- **AGENTS.md:** з v2.1.277 Claude Code читає `AGENTS.md` замість `CLAUDE.md`, якщо в `cwd` і вище немає `CLAUDE.md`/`CLAUDE.local.md`. Режими `claude-md-or-agents-md` (за замовчуванням), `claude-md-and-agents-md`, `claude-md`, `managed-only` налаштовуються через `pluginConfigs["cc-plugin-agents-md@builtin"].options.instructionFiles`. Цей ключ читається лише з `~/.claude/settings.json`, `--settings` або managed, а з project/local settings ігнорується.
- Розміри: рекомендовано до 200 рядків на файл. Файл понад 4 MiB пропускається. Для файлів, що вантажаться на вимогу (підтеки, path-scoped rules), ліміт 40 000 символів при вікні 200K і 150 000–200 000 символів при вікні 1M; понад ліміт Claude бачить лише початок.
- `CLAUDE.md` подається як user-повідомлення після системного промпту, не як частина системного промпту.

**Auto memory** ([memory docs](https://code.claude.com/docs/en/memory.md)):
- Шлях `~/.claude/projects/<project>/memory/`: індекс `MEMORY.md` плюс по файлу на запис, з `type` у frontmatter (`user`, `feedback`, `project`, `reference`) і полем `modified`.
- «The `<project>` path is derived from the git repository, so all worktrees and subdirectories within the same repo share one auto memory directory. Outside a git repo, the project root is used instead.»
- При старті вантажаться перші 200 рядків або 25KB `MEMORY.md`. Тематичні файли Claude читає на вимогу своїми інструментами.
- Пам'ять лише локальна для машини і не прибирається `cleanupPeriodDays`.
- Вимкнення: `autoMemoryEnabled: false` у settings або `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`. Перенесення: `autoMemoryDirectory` або `CLAUDE_CODE_PROJECT_DIR_NAME` разом із `CLAUDE_CONFIG_DIR` (v2.1.234+).

**Що контролює `settingSources` в Agent SDK** ([Claude Code features in the SDK](https://code.claude.com/docs/en/agent-sdk/claude-code-features.md)):
- `"project"`: `settings.json`, hooks, `CLAUDE.md` і rules від `cwd` вгору, skills/commands/agents.
- `"user"`: `~/.claude/…`.
- `"local"`: `CLAUDE.local.md`, `settings.local.json`.
- Без параметра це те саме, що `["user","project","local"]`.
- **Не контролює** (таблиця «What settingSources does not control»):
  - managed policy;
  - `~/.claude.json`;
  - **auto memory**: «Loaded into the system prompt at session start», вимикається через `autoMemoryEnabled: false` або `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` в `env`;
  - **claude.ai MCP-конектори**: «Passing `mcpServers: {}` does not suppress the connectors», вимикаються через `strictMcpConfig: true`, `disableClaudeAiConnectors: true` або `ENABLE_CLAUDEAI_MCP_SERVERS=false`.
- Документація прямо попереджає: для ізоляції ставити `settingSources: []` **плюс** `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`.

**Що робить `claude-agent-acp` 0.115.0** (код, `src/v1/acp-agent.ts`, `src/client-system-prompt.ts`, `src/mcp-servers.ts`, `src/new-session-meta.ts` у [репозиторії](https://github.com/agentclientprotocol/claude-agent-acp)):
- За замовчуванням `settingSources: ["user","project","local"]`, а `_meta.claudeCode.options` розгортається поверх (`...userProvidedOptions`). Тому `settingSources: []` від Consilium справді перекриває значення за замовчуванням.
- `cwd`, `permissionMode`, `canUseTool`, `includePartialMessages` контролює адаптер. `mcpServers` і `disallowedTools` **зливаються** з нашими. `env` з `_meta.claudeCode.options.env` потрапляє в процес. **[аналіз]** Отже, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` можна передати через `_meta.claudeCode.options.env`, а `strictMcpConfig` як звичайну SDK-опцію.
- Адаптер оголошує `sessionCapabilities.additionalDirectories` і `systemPrompt` (режими `append`/`override`). `additionalDirectories` береться з поля ACP, або з legacy `_meta.additionalRoots`, або з `_meta.claudeCode.options.additionalDirectories`.
- `mcpServers` з `session/new` перетворюються на SDK-конфіг: stdio, `http`/`sse` і `acp` (MCP-over-ACP).
- **Важливо для нашої політики дозволів:** виклик MCP-інструмента (`mcp__<server>__<tool>`) адаптер репортить як `kind: "other"` (`GenericReporter` у `src/tool-calls/reporters/interaction.ts`). Нинішній `decidePermission` відхиляє `other`. **[аналіз]** Отже, будь-який підхід через MCP вимагатиме дозволяти конкретні MCP-інструменти за назвою, а не за `kind`.

### 2.2 Antigravity CLI `agy` (Gemini)

**Правила (контекстні файли)** ([Rules](https://antigravity.google/docs/rules/), [Customization discovery](https://antigravity.google/docs/customization-discovery/), [міграція з Gemini CLI](https://antigravity.google/docs/cli/gcli-migration/)):
- Глобальні, завжди активні: `~/.gemini/AGENTS.md`, `~/.gemini/GEMINI.md`, `~/.gemini/config/AGENTS.md`, `~/.gemini/config/GEMINI.md`. Модульні: `~/.gemini/config/rules/*.md` з frontmatter.
- Проєктні: у теці воркспейсу **і в кожній батьківській до кореня репозиторію (тека з `.git`)**: `AGENTS.md`, `GEMINI.md`, `.agents/AGENTS.md`, `.agents/GEMINI.md`, `.agents/rules/*.md` (legacy `.agent/rules`). Без репозиторію перевіряється лише тека воркспейсу. Підтеки воркспейсу не скануються.
- `trigger`: `always_on`, `model_decision` (у промпт іде лише шлях і `description`, повний текст агент читає сам, тобто вже вбудоване читання на вимогу), `glob`, `manual` (CLI не підтримує @-згадки правил).
- Ліміти: 24 KB на файл (після розгортання `@[label](path)`), сукупно 20 000 токенів на глобальні й `always_on` правила. Якщо бюджет перевищено, найбільші файли замінюються на вказівники `- <path>: <description>`.
- Правила й skills перечитуються перед кожним ходом. Маніфести `.agents/rules.json` тощо мають `inherits`/`entries`/`exclude`.
- **Глобального перемикача «не вантажити персональні або проєктні правила» в документації немає** ([Customization discovery](https://antigravity.google/docs/customization-discovery/): «Not covered… A global switch to disable discovery»).

**Пам'ять / Knowledge Items:**
- Офіційна сторінка налаштувань згадує лише, що `~/.gemini/antigravity-ide/` містить «artifacts, knowledge items, and configuration files» ([Settings, вкладка CLI](https://antigravity.google/docs/settings/?tab=cli)). Сторінка `antigravity.google/docs/knowledge` при перевірці не відкрилась. **[не перевірено]** Чи використовує CLI `agy` Knowledge Items, де вони лежать для CLI і як їх вимкнути.
- Транскрипти CLI лежать у `~/.gemini/antigravity-cli/brain/<conversation_id>/…` (наш [PLAN.md](../PLAN.md) §4.3 і [feature request на форумі](https://discuss.ai.google.dev/t/feature-request-configurable-path-for-gemini-antigravity-cli-brain/147404)).
- Користувачі повідомляють, що Knowledge Items з одного воркспейсу просочуються в інший, офіційної відповіді немає ([форум, лютий–травень 2026](https://discuss.ai.google.dev/t/workspace-knowledge-items-exposed-in-a-new-workspace/122315)). **[не перевірено]** Чи стосується це `agy acp`.
- Команда `/learn` перетворює виправлення в сесії на постійні правила або skills ([Rules](https://antigravity.google/docs/rules/)). Тобто «пам'ять» `agy` частково живе саме в `rules/` і `skills/`.

**Спадщина Gemini CLI** (якщо користувач раніше працював з `gemini`):
- `~/.gemini/GEMINI.md` це глобальний контекст Gemini CLI. Туди ж пишуться глобальні «memories» ([GEMINI.md](https://geminicli.com/docs/cli/gemini-md/), [Memory tool](https://geminicli.com/docs/tools/memory)). **[аналіз]** Той самий файл `agy` вантажить як глобальне правило, тож стара пам'ять Gemini CLI автоматично йде в кожну сесію `agy`.
- Experimental Auto Memory у Gemini CLI: транскрипти в `~/.gemini/tmp/<project>/chats/`, вмикається через `experimental.autoMemory` ([Auto Memory](https://geminicli.com/docs/cli/auto-memory.md)).
- Налаштування `context.fileName`, `/memory show|reload`, `@file.md`-імпорти ([GEMINI.md](https://geminicli.com/docs/cli/gemini-md/)). **[не перевірено]** `includeDirectories`, `.geminiignore` і `save_memory` на поточних сторінках не описані. Для `agy` вони, найімовірніше, неактуальні: `agy` має `--add-dir` і поважає `.gitignore` у strict mode ([Settings](https://antigravity.google/docs/settings/?tab=cli)).

**Налаштування й дозволи:**
- `~/.gemini/antigravity-cli/settings.json`: `permissions.allow|ask|deny` із синтаксисом `action(target)`, наприклад `command(git status)`, `read_url(github.com)`, `write_file(.env)`; deny > ask > allow. Також `trustedWorkspaces` ([Settings](https://antigravity.google/docs/settings/?tab=cli)).
- Прапорці `agy acp`: `--add-dir` (повторюваний), `--agent`, `--sandbox`, `--process-per-session` («Required for HTTP MCP servers that your editor configures»), `--log-file`, `--disable-telemetry` ([ACP guide](https://antigravity.google/docs/ide/extensions/acp)).

**MCP в `agy`:**
- Глобально `~/.gemini/config/mcp_config.json`, у воркспейсі `.agents/mcp_config.json`. Ключі `command/args/env` або `serverUrl` (лише Streamable HTTP). Є `enabledTools`/`disabledTools` для кожного сервера; інструменти вантажаться ліниво ([MCP](https://antigravity.google/docs/mcp/)).
- **[не перевірено]** Чи `agy acp` підключає MCP-сервери з `session/new.mcpServers`. Документація ACP цього не каже. Згадка `--process-per-session` для «HTTP MCP servers that your editor configures» непрямо вказує, що якась підтримка є.

### 2.3 Codex CLI (і `codex-acp`)

**AGENTS.md** ([AGENTS.md guide](https://learn.chatgpt.com/docs/agent-configuration/agents-md.md), код [`agents_md.rs`](https://github.com/openai/codex/blob/main/codex-rs/core/src/agents_md.rs)):
- Глобально: `$CODEX_HOME/AGENTS.override.md` або `AGENTS.md` (перший непорожній).
- Проєкт: від кореня (маркери `project_root_markers`, за замовчуванням `[".git"]`) **вниз** до `cwd`, по одному файлу на теку: `AGENTS.override.md` → `AGENTS.md` → `project_doc_fallback_filenames`. Без маркера лише `cwd`. Порожній список маркерів вимикає обхід батьківських тек.
- Конкатенація від кореня, сумарний ліміт `project_doc_max_bytes` = 32 768 байт ([config sample](https://learn.chatgpt.com/docs/config-file/config-sample.md)).
- У коді: `if config.active_project.is_untrusted() || config.project_doc_max_bytes == 0 { return Ok(loaded); }`. Отже, `project_doc_max_bytes = 0` або недовірений проєкт вимикають **проєктні** `AGENTS.md`. **[аналіз]** Глобальний `~/.codex/AGENTS.md` іде окремим шляхом; документованого способу вимкнути його, крім `AGENTS.override.md` чи переносу `CODEX_HOME`, я не знайшов. Перенос `CODEX_HOME` ламає вхід, бо там лежить логін.
- `developer_instructions` «injected before AGENTS.md». `model_instructions_file` замінює базові інструкції.
- **`codex-acp` 2.13.0 позначає `cwd` і `additionalDirectories` сесії як `trust_level: "trusted"`** (`createSessionConfig` у `src/CodexAcpClient.ts`, [репозиторій](https://github.com/agentclientprotocol/codex-acp)). Отже, проєктні `AGENTS.md` у сесії через ACP завжди вважаються довіреними і вантажаться, якщо `cwd` у git-репозиторії з `AGENTS.md`.

**Memories** ([Memories](https://learn.chatgpt.com/docs/customization/memories.md?surface=app)):
- Вимкнено за замовчуванням (`[features] memories = true` вмикає). Сховище `$CODEX_HOME/memories_v2/` (або старе `memories/`), це «generated state».
- Генерується у фоні з «eligible prior chats». Ключі `memories.use_memories` (ін'єкція в нові сесії), `generate_memories`, `disable_on_external_context` (не вчитися з чатів з MCP/вебпошуком).
- Секрети редагуються, але документація радить не зберігати їх і переглядати файли перед поширенням.
- **[не перевірено]** Чи memories Codex прив'язані до проєкту, чи глобальні: сторінка цього не каже.
- Consilium уже ставить `features.memories=false`.

**MCP і `codex-acp`:**
- `mcpCapabilities: { http: true, sse: false, acp: … }` (`src/CodexAcpServer.ts`).
- `mcpServers` з `session/new` нормалізуються і дописуються в конфіг сесії. Сервери з іменем, яке вже є в `config.toml`, пропускаються («Skipping requested MCP servers that the Codex config already defines»).
- У `config.toml` для кожного сервера є `enabled_tools`/`disabled_tools` ([config sample](https://learn.chatgpt.com/docs/config-file/config-sample.md)).
- `codex-acp` також оголошує `sessionCapabilities.additionalDirectories` і `systemPrompt`. `systemPrompt` дописується до `developer_instructions` (`resolveSessionInstructions`).
- **[не перевірено]** Який ACP `kind` має виклик MCP-інструмента в `codex-acp` і `agy`, тобто чи пройде він нашу політику дозволів.

### 2.4 Крос-інструментальна конвенція `AGENTS.md`

- Відкритий формат, «just standard Markdown», без обов'язкових полів. «The closest AGENTS.md to the edited file wins». Зараз опікується Agentic AI Foundation під Linux Foundation ([agents.md](https://agents.md/)).
- Підтримка: Codex, Gemini CLI, Cursor, Zed тощо (список на сайті). Claude Code читає з v2.1.277 ([memory docs](https://code.claude.com/docs/en/memory.md)). `agy` читає `AGENTS.md` у воркспейсі ([Rules](https://antigravity.google/docs/rules/)).
- **[аналіз]** Це єдиний файл, який усі три CLI вміють читати нативно. Але кожен вантажить його за своїми правилами: Claude лише якщо немає `CLAUDE.md`; Codex з бюджетом 32 KiB від кореня git до `cwd`; `agy` від `cwd` вгору до кореня, з лімітом 24 KB на файл. Тож навіть спільний `AGENTS.md` не дає гарантованого паритету, якщо його не подавати явно.

---

## 3. Порівняльна таблиця

| | Claude (`claude-agent-acp`) | Gemini (`agy acp`) | GPT (`codex-acp`) |
|---|---|---|---|
| Інструкції проєкту | `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/`, або `AGENTS.md` за відсутності `CLAUDE.md`; від `cwd` вгору, підтеки на вимогу | `AGENTS.md`, `GEMINI.md`, `.agents/{AGENTS,GEMINI}.md`, `.agents/rules/*.md`; від воркспейсу вгору до `.git` | `AGENTS.override.md` / `AGENTS.md` / fallback-імена від кореня git вниз до `cwd` |
| Глобальні інструкції | `~/.claude/CLAUDE.md`, `~/.claude/rules/` | `~/.gemini/{AGENTS,GEMINI}.md`, `~/.gemini/config/…` | `~/.codex/AGENTS(.override).md` |
| Накопичена пам'ять | auto memory `~/.claude/projects/<project>/memory/` (`MEMORY.md` + теми), ключ: git-репозиторій `cwd` | Knowledge Items `~/.gemini/antigravity-ide/` **[для CLI не перевірено]**; `/learn` пише в rules/skills; стара пам'ять Gemini CLI у `~/.gemini/GEMINI.md` | `~/.codex/memories_v2/` (вимкнено за замовчуванням) |
| Ліміти | `MEMORY.md`: 200 рядків / 25KB; `CLAUDE.md` пропускається понад 4 MiB; файли на вимогу 40k символів (200K вікно) | 24 KB на файл; 20 000 токенів на always-on правила | `project_doc_max_bytes` 32 KiB сумарно |
| Як вимкнути автозавантаження | `settingSources: []` (CLAUDE.md, rules, settings); `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` або `autoMemoryEnabled:false` (пам'ять); `strictMcpConfig` або `ENABLE_CLAUDEAI_MCP_SERVERS=false` (конектори) | Документованого перемикача немає; лише `cwd` поза репозиторієм, без `AGENTS.md`/`GEMINI.md`. Глобальні `~/.gemini/*.md` вантажаться завжди **[аналіз]** | `project_doc_max_bytes=0` (проєктні); `features.memories=false`; глобальний `AGENTS.md` лише через `CODEX_HOME` **[аналіз]** |
| Точковий контекст | `systemPrompt` (append/override) у `session/new`; `_meta.claudeCode.options.systemPrompt`; `additionalDirectories`; prompt | `--add-dir`; ACP `additionalDirectories` **[не перевірено]**; prompt | `systemPrompt` → `developer_instructions`; `additionalDirectories`; prompt |
| MCP з `session/new` | Так: stdio, http, sse, acp (код) | **[не перевірено]**; власний `mcp_config.json` | Так: stdio, http, acp; конфліктні імена з `config.toml` пропускаються (код) |
| Allow/deny для інструментів | `disallowedTools`, `allowedTools`, `permissions`; MCP-інструменти мають ACP `kind: "other"` | `permissions.allow/ask/deny` у settings.json; `enabledTools`/`disabledTools` для MCP | permission profiles; `enabled_tools`/`disabled_tools` для MCP |
| Холодний старт (наші заміри, [PLAN.md](../PLAN.md) §3.1) | ≈33k токенів системного промпту (`claude -p`) | ≈20,5k вхідних токенів (`agy -p`) | не міряли |

---

## 4. Механізми точкового доступу

### 4.1 Файли на читання (як зараз, але без копіювання)
- ACP `additionalDirectories`: абсолютні шляхи, `cwd` лишається основним; на `session/load` і `resume` клієнт MUST надіслати список повторно. Агент має оголосити `sessionCapabilities.additionalDirectories` ([ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup.md), [RFD](https://agentclientprotocol.com/rfds/additional-directories)). Claude і Codex оголошують (код). Для `agy` **[не перевірено]**, хоча документація згадує, що редактори з кількома коренями «can also send extra workspace folders» ([ACP guide](https://antigravity.google/docs/ide/extensions/acp)).
- **[аналіз]** Ризик: якщо дати теку проєкту як `cwd` або додатковий корінь, CLI можуть почати вантажити `AGENTS.md`/`GEMINI.md`/правила з неї або з її батьківських тек. Claude для `additionalDirectories` `CLAUDE.md` не вантажить; Codex для `additionalDirectories` невідомо **[не перевірено]**; `agy` вантажить для воркспейсу.
- Агенти шукають своїми інструментами: Claude через `Grep`/`Glob`, Codex через `rg` у пісочниці, `agy` своїми. Якість і стратегія пошуку відрізняються (асиметрія, див. §5).

### 4.2 Спільний MCP-сервер, переданий усім у `session/new.mcpServers`
- Протокол: stdio обов'язковий, http/sse за `mcpCapabilities`. «Agents SHOULD connect to all MCP servers specified by the Client» ([ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup.md)). У v2 типи лише `stdio` і `http`, власні мають починатися з `_` ([ACP v2](https://agentclientprotocol.com/protocol/v2/session-setup.md)).
- Варіанти серверів:
  - **Filesystem (офіційний референсний):** дозволені теки задаються аргументами. `--read-only` реєструє лише інструменти з `readOnlyHint: true`, `--read-only-dir` робить те саме для окремих тек. MCP Roots застаріли в протоколі 2026-07-28; `--confine-roots` не дає клієнту розширити теки ([README](https://raw.githubusercontent.com/modelcontextprotocol/servers/main/src/filesystem/README.md)). Інструменти читання, переліку й пошуку (`search_files`, `directory_tree`, `list_allowed_directories` тощо).
  - **Власний «docs search» сервер Consilium** **[аналіз]**: один процес на консиліум з інструментами на кшталт `search(query)` і `read(path, range)` поверх ripgrep, BM25 або локального векторного індексу. Плюс у тому, що кожен виклик і результат логуються в одному місці.
  - **Сервери документації за `llms.txt`:** формат `/llms.txt` це Markdown з H1, коротким описом і розділами посилань (Jeremy Howard, 2024-09-03, v2.1) ([llmstxt.org](https://llmstxt.org/)). Підходить, щоб дати агенту карту документації замість повного тексту.
  - **Memory-сервери:** зберігають факти між сесіями. **[аналіз]** Для паритету небезпечні, якщо пишуть учасники. Безпечніші в режимі лише читання.
- **Обмеження, специфічні для Consilium:**
  1. MCP-виклики в `claude-agent-acp` мають `kind: "other"` і будуть відхилені нинішньою політикою (код адаптера, див. §2.1).
  2. Claude без `strictMcpConfig` може підтягнути claude.ai-конектори користувача ([SDK docs](https://code.claude.com/docs/en/agent-sdk/claude-code-features.md)). Тоді в Claude-місця будуть інструменти, яких немає в інших.
  3. Codex пропускає сервер, якщо ім'я вже є в `config.toml` користувача (код `codex-acp`).
  4. Для `agy` підтримку не перевірено.

### 4.3 Інжекція контексту без файлів
- ACP `session/new.systemPrompt` (`append` або `override`): підтримують `claude-agent-acp` і `codex-acp` (код). Для Claude `override` замінює пресет Claude Code, але, за коментарем у коді, «settings (including the CLAUDE.md files that settingSources loads) are unchanged».
- Перше повідомлення сесії (як зараз роль і матеріали в `openingPrompt`). **[аналіз]** Це найбільш симетричний канал: текст однаковий для всіх, різниться лише обгортка CLI.

---

## 5. Паритет: підходи з плюсами й мінусами (без вибору)

**[аналіз]** Увесь розділ це мій аналіз на основі фактів вище.

| Підхід | Як працює | Плюси | Мінуси / ризики для паритету |
|---|---|---|---|
| A. Ізольована тека сесії + копія вибраних файлів (поточний) | Людина обирає файли, вони копіюються в `materials/` | Найпростіше; однаковий набір файлів; CLI не бачать проєктних `AGENTS.md`/`CLAUDE.md` | Людина мусить знати, що релевантно; великі доки = великий обсяг; агенти читають різні підмножини |
| B. Тека проєкту як `cwd`/`additionalDirectories`, читання на вимогу | Агенти самі шукають у проєкті | Нічого не копіюється; агент знаходить, що треба | Кожен CLI автоматично вантажить свої інструкції і, можливо, пам'ять (§2); різні пошукові інструменти; Codex довіряє теці автоматично; важко довести, хто що бачив |
| C. Бібліотекар готує спільний «пакет контексту» | Окремий крок (агент або детермінований пошук) під питання збирає витяги з цитатами шляхів; усі ролі отримують ідентичний текст | Найсильніший паритет вхідних даних; контрольований розмір; пакет зберігається в транскрипті; модератор бачить те саме | Упередження бібліотекаря (провайдер-бібліотекар «керує» дискусією); пропущене не потрапить нікуди; додатковий виклик і ліміти; потрібна політика «хто бібліотекар» |
| D. Спільний MCP-інструмент пошуку для всіх | Один сервер, усі учасники шукають через нього; рідні файлові інструменти обмежені | Однакові інструменти й індекс; централізований журнал запитів | Агенти ставлять різні запити й отримують різне; підтримка MCP через ACP у `agy` не перевірена; треба змінити політику дозволів (`kind: other`) |
| E. C + D + журнал | Спільний пакет на старті; доступ до пошуку в раундах; кожен отриманий фрагмент дописується в спільний «реєстр доказів», видимий усім у наступному раунді | Баланс між «нічого не пропустити» і паритетом; критика спирається на ті самі докази | Найскладніше; більше токенів у раундах критики; потребує дедуплікації |
| F. Нейтралізована пам'ять CLI як матеріал | Експортувати `MEMORY.md` і теми Claude, правила `agy`, memories Codex, `AGENTS.md`/`CLAUDE.md` проєкту у файли-матеріали (з позначкою джерела і дати); рідне автозавантаження вимкнено | Знання, накопичені одним CLI, стають доступні всім; прозоре походження | Пам'ять згенерована й може бути застарілою або хибною; приватні дані (пам'ять `user`/`feedback` Claude про людину); форматів багато; потрібен перегляд людиною |

**Асиметрії, які варто тримати в голові:**
- Різні вбудовані системні промпти й інструменти CLI (≈33k проти ≈20k токенів старту за нашими замірами). Повного паритету «середовища» немає в жодному підході, вирівнювати можна лише вхідні дані.
- Різні ліміти на інструкції (32 KiB, 24 KB на файл, 200 рядків/25KB `MEMORY.md`). Один і той самий великий `AGENTS.md` буде обрізаний по-різному.
- Глобальні персональні файли (`~/.claude/CLAUDE.md` вимкнено через `settingSources`; `~/.gemini/GEMINI.md` і `~/.codex/AGENTS.md` зараз **не** вимкнено) несуть знання й уподобання користувача лише в частину місць.
- Вебпошук різний за якістю: Codex `web_search = "live"` проти кешу за замовчуванням ([config sample](https://learn.chatgpt.com/docs/config-file/config-sample.md)).

**Індекси (варіанти, без вибору):**
- ripgrep/BM25 по Markdown: без залежностей, детерміновано, добре для точних термінів.
- Локальні ембедінги й векторний індекс: краще для перефразованих запитів, але потребує моделі ембедінгів. **[аналіз]** API-ключ суперечить принципу «лише підписки», тож лише локальна модель.
- `llms.txt` / оглавлення як «карта»: дешево, агент обирає розділи сам.
- Path-scoped або `model_decision` правила самих CLI (вбудоване читання на вимогу в Claude і `agy`) не дають паритету, бо механіка в кожного своя.

---

## 6. Як читати пам'ять CLI як нейтральне джерело і як не дати її вантажити

**Читання / експорт:**
- Claude: `~/.claude/projects/<project>/memory/MEMORY.md` + `*.md` з frontmatter (`type`, `modified`). `<project>` виводиться з git-репозиторію ([memory docs](https://code.claude.com/docs/en/memory.md)). **[не перевірено]** Точне правило кодування шляху в ім'я теки; на Mac варто подивитися `ls ~/.claude/projects/`. Проєктні `CLAUDE.md`, `.claude/rules/` і `CLAUDE.local.md` це звичайні файли в репозиторії.
- `agy`: проєктні `AGENTS.md`, `GEMINI.md`, `.agents/rules/*.md`, `.agents/skills/*/SKILL.md`; глобальні `~/.gemini/{AGENTS,GEMINI}.md`, `~/.gemini/config/rules/`. Knowledge Items **[не перевірено]**. Транскрипти в `~/.gemini/antigravity-cli/brain/`.
- Codex: `AGENTS.md` у репозиторії; `~/.codex/AGENTS.md`; `~/.codex/memories_v2/` або `memories/`, які документація називає «generated state» і не радить редагувати вручну ([Memories](https://learn.chatgpt.com/docs/customization/memories.md?surface=app)).
- Приватність і застарілість: Claude пам'ять типу `user`/`feedback` описує людину, а не проєкт ([memory docs](https://code.claude.com/docs/en/memory.md)). Codex прямо радить не зберігати секрети і переглядати файли ([Memories](https://learn.chatgpt.com/docs/customization/memories.md?surface=app)). Поле `modified` у Claude дає дату для оцінки свіжості.

**Запобігти автозавантаженню (симетрія):**
- Claude: `settingSources: []` (уже є) + `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` в `env` + `strictMcpConfig: true` або `ENABLE_CLAUDEAI_MCP_SERVERS=false` ([SDK docs](https://code.claude.com/docs/en/agent-sdk/claude-code-features.md)). Managed policy й server-managed settings вимкнути з SDK не можна.
- Codex: `features.memories=false` (уже є), `project_doc_max_bytes=0` вимикає проєктні `AGENTS.md` (код). Або `project_root_markers=[]` разом із `cwd` без `AGENTS.md` (код: «An empty marker list disables parent traversal»). Глобальний `~/.codex/AGENTS.md` **[аналіз]**: лише через `CODEX_HOME`, що зачіпає логін; можливо, допоможе `model_instructions_file` або порожній `AGENTS.override.md` **[не перевірено]**.
- `agy`: документованого перемикача немає. Залишається тримати `cwd` поза git-репозиторієм проєкту і без `AGENTS.md`/`GEMINI.md`. Глобальні `~/.gemini/*.md` вантажитимуться **[аналіз]**. **[не перевірено]** Чи дає `--agent` з власним агентом чистий профіль.
- Загальне **[аналіз]**: тримати теку сесії поза будь-яким git-репозиторієм. Для CLI-режиму Consilium `sessions/` лежить у репозиторії Consilium, тож Claude рахує auto memory за репозиторієм Consilium, а Codex і `agy` шукають `AGENTS.md`/правила до кореня Consilium. Зараз там таких файлів немає, тож нічого не вантажиться, але це крихко.

---

## 6.1 Чи є «incognito»-режим (доповнення 2026-12-07)

Окремого режиму incognito немає в жодного з трьох CLI. Найближчі аналоги:

- **Claude Code, `--safe-mode` / `CLAUDE_CODE_SAFE_MODE`.** Вимикає `CLAUDE.md`, skills, plugins, hooks, MCP-сервери, custom commands і agents, auto memory. «Authentication, model selection, built-in tools, and permissions work normally», тобто вхід через підписку працює ([Debug your configuration](https://code.claude.com/docs/en/debug-your-config.md#test-against-a-clean-configuration), [CLI reference](https://code.claude.com/docs/en/cli-reference)). Managed-налаштування організації частково лишаються. **[не перевірено]** Чи діє змінна, передана через `_meta.claudeCode.options.env` у `claude-agent-acp`, і чи вимикає вона також claude.ai-конектори.
- **Claude Code, `--bare` / `CLAUDE_CODE_SIMPLE`.** Пропускає hooks, skills, MCP, auto memory і `CLAUDE.md`, але «never reads OAuth credentials or the system keychain» і потребує `ANTHROPIC_API_KEY` ([Run Claude Code programmatically](https://code.claude.com/docs/en/headless#start-faster-with-bare-mode)). Тобто з підпискою не працює, а це суперечить ключовому обмеженню Consilium.
- **Codex.** `--ephemeral` лише не зберігає файли сесії. `--ignore-user-config` не читає `$CODEX_HOME/config.toml` (авторизація лишається). `--ignore-rules` вимикає execpolicy `.rules`, а не `AGENTS.md` ([codex-rs/exec/src/cli.rs](https://github.com/openai/codex/blob/main/codex-rs/exec/src/cli.rs)). Жоден із них не вимикає `AGENTS.md`. До того ж це прапорці `codex exec`, а `codex-acp` налаштовується через config overrides (див. розділ 2).
- **Antigravity `agy`.** У README і CHANGELOG немає incognito чи прапорця, що вимикає правила або пам'ять. Слово «Incognito» в changelog стосується лише вікон Chrome у субагенті `/browser` ([CHANGELOG](https://github.com/google-antigravity/antigravity-cli/blob/main/CHANGELOG.md)).

## 6.2 Спільний скіл «як досліджувати проєкт» для всіх провайдерів (доповнення 2026-12-08)

Ідея: один `SKILL.md` з порядком роботи (README, далі документація, лише потім пошук по коду), однаковий для всіх ролей.

**Формат спільний.** Усі три CLI підтримують відкритий стандарт [Agent Skills](https://agentskills.io): тека з `SKILL.md` і YAML frontmatter (`name`, `description`). Claude Code ([skills](https://code.claude.com/docs/en/skills.md)), Codex ([build skills](https://learn.chatgpt.com/docs/build-skills.md)), Antigravity ([skills](https://antigravity.google/docs/skills.md)). Один і той самий файл підходить усім трьом.

**Звідки кожен завантажує скіли:**

| CLI | Проєкт | Глобально | Як підключити лише наш скіл |
| - | - | - | - |
| Claude Code / Agent SDK | `.claude/skills/` від `cwd` до кореня репозиторію (`.agents/skills` не згадано) | `~/.claude/skills/`, плюс скіли з claude.ai у `~/.claude/skills/synced/` | При `settingSources: []` скіли з диска не вантажаться. Документ радить опцію `plugins` з локальним шляхом, а опція `skills: ["<name>"]` дозволяє лише названі ([Agent SDK skills](https://code.claude.com/docs/en/agent-sdk/skills.md)) |
| Codex | `.agents/skills/` від `cwd` до кореня репозиторію | `$HOME/.agents/skills`, `/etc/codex/skills`, вбудовані системні | Зараз у Consilium скіли вимкнено. Окремі скіли вмикаються/вимикаються через `[[skills.config]]` (`path` або `name`, `enabled`), вбудовані через `[skills.bundled] enabled=false` |
| Antigravity `agy` | `.agents/skills/` від workspace до кореня репозиторію | `~/.gemini/config/skills/`, `~/.gemini/antigravity-cli/skills/`, `~/.gemini/skills/`, плагіни | Задокументованого способу вимкнути глобальні скіли користувача не знайдено **[не перевірено]** |

**Як скіл запускається.** Скрізь за замовчуванням модель сама вирішує за `description`, чи читати скіл. Явний виклик різний: Claude `/<name>` на початку промпту, Codex `$<name>`, agy `/<name>` у TUI. Чи працює явний виклик через ACP у `agy` і `codex-acp`, **[не перевірено]**.

**Що з цього випливає для паритету [аналіз]:**
- Скіл це інструкція, а не обмеження. Що агент може прочитати, і далі визначає політика дозволів Consilium.
- Неявний запуск недетермінований: одна модель може скіл використати, інша ні. Для паритету його доведеться викликати явно або дублювати текст у промпті.
- Глобальні скіли користувача (особливо в `agy`) можуть потрапити лише до одного учасника і порушити симетрію.
- Consilium сам формує промпт для всіх ролей ([src/prompts/builder.ts](../../../src/prompts/builder.ts)), а ACP має `systemPrompt` append для Claude і Codex. Тому той самий порядок дій можна передати текстом напряму, і він гарантовано однаковий. Формат скіла корисний, якщо ту саму процедуру хочеться використовувати й поза Consilium, у звичайних сесіях цих CLI.

## 6.3 Жорстке дотримання одного порядку аналізу (доповнення 2026-12-08)

Проблема: текстову інструкцію (промпт чи скіл) кожна модель трактує по-своєму. Нижче перелічено, що Consilium може саме **примусити**, а не лише попросити. Розділ здебільшого **[аналіз]**, спирається на наш код і специфікацію ACP.

**Що Consilium бачить і контролює вже зараз (з коду):**
- Кожен хід агента це окремий ACP `session/prompt`, і оркестратор чекає, поки він завершиться (`stopReason`). Отже, межа між фазами вже є природною «точкою зупинки» ([ACP prompt turn](https://agentclientprotocol.com/protocol/prompt-turn)). Посеред ходу оркестратор може перервати агента через `session/cancel`.
- Усі виклики інструментів приходять як `tool_call` / `tool_call_update` ([src/agents/acp-agent.ts](../../../src/agents/acp-agent.ts)), тож журнал «хто що читав і в якому порядку» можна вести для всіх трьох.
- Claude і agy просять дозволу на кожне читання чи пошук через `session/request_permission`, а рішення ухвалює наша `decidePermission` ([src/agents/permission-policy.ts](../../../src/agents/permission-policy.ts)).
- **Codex дозволу на читання не просить.** Він читає shell-командами в sandbox з профілем лише на читання (`sandboxedShell: true` у [src/agents/providers.ts](../../../src/agents/providers.ts)). Тому для Codex окремий виклик заблокувати не можна, межу задає лише те, що лежить у дозволеній теці.

**Механізми, від найжорсткішого:**

1. **Фази, які оркестратор розкриває по черзі.** Аналіз ділиться на окремі ходи: (1) README, (2) документація, (3) код. Перед кожною фазою Consilium кладе в теку сесії лише файли цієї фази. Відхилитися фізично неможливо, бо наступних файлів ще немає. Це однаково працює для всіх трьох, Codex включно, бо спирається на межу файлової системи, а не на інструкцію. Мінус: кількість ходів (і витрата лімітів) зростає.
2. **Бар'єр між фазами.** Наступна фаза починається лише тоді, коли всі учасники завершили поточну. Тоді ніхто не «забігає вперед» і всі мають однакову базу. Сюди ж можна додати людську точку зупинки (у Consilium вже є ремарки між раундами).
3. **Обов'язковий структурований звіт у кінці фази.** Наприклад, JSON з прочитаними файлами, висновками й відкритими питаннями. Оркестратор перевіряє його схему й звіряє з журналом `tool_call`. Якщо звіт не проходить перевірку, агент повторює фазу, а якщо знову не проходить, вибуває з позначкою у звіті. Перевіряється результат, а не хід думок.
4. **Політика дозволів, що враховує фазу.** `decidePermission` дозволяє лише шляхи поточної фази, а решту відхиляє з поясненням. Це працює для Claude і agy, але **не для Codex** (див. вище), тож без механізму 1 симетрії не буде.
5. **Спільний MCP-сервер з інструментами за фазами** (`read_readme` → `search_docs` → `search_code`), де сервер сам не дає викликати наступний крок раніше. Для цього треба вимкнути вбудоване читання агентів, а для Codex і agy це не перевірено. Окрім того, MCP-виклики Claude мають `kind: other` (розділ 4).
6. **Детермінований бібліотекар.** Фази README і документації виконує сам Consilium (код, не модель) і роздає всім однаковий пакет. Агенти працюють лише на фазі коду. Тут інтерпретації немає взагалі, але агенти не обирають, що читати в документації.
7. **Хуки кожного CLI** (Claude `PreToolUse`, hooks в agy і Codex): три різні реалізації, та й у Consilium їх навмисно вимкнено. Для паритету це найслабший варіант.

**Межа можливого:** примусити можна однакові **входи й порядок доступу** (що, коли і в якій послідовності агент може прочитати) і перевірити **форму результату**. Однаково міркувати жодний механізм моделі не змусить, і для дебатів це якраз очікувано.

## 7. Ліміти й вартість

- Вікна контексту: Claude Code 200K або 1M залежно від моделі (на це посилаються ліміти файлів на вимогу) ([memory docs](https://code.claude.com/docs/en/memory.md)). Codex: `model_context_window` «default: auto for model», `tool_output_token_limit` (приклад 12000) ([config sample](https://learn.chatgpt.com/docs/config-file/config-sample.md)). Gemini в `agy` **[не перевірено]**: конкретне вікно для моделей підписки в документації CLI не знайдено.
- Холодний старт: ≈33k токенів у Claude Code і ≈20,5k в `agy -p` (наші заміри, [PLAN.md](../PLAN.md) §3.1). Сюди додаються автозавантажені інструкції й пам'ять.
- Повторне читання документації в кожній сесії: кожне місце читає ті самі файли окремо, тож вартість множиться на кількість учасників і раундів. **[аналіз]** Спільний пакет (C) читається один раз на крок бібліотекаря, а учасники отримують уже стиснений текст.
- Ліміти на інструкції: 32 KiB (Codex, сумарно), 24 KB на файл і 20k токенів (agy), 200 рядків/25KB `MEMORY.md`, 40k символів для файлів на вимогу (Claude, 200K).
- Матеріали Consilium: 50 МБ сумарно на копіювання ([src/materials/materials.ts](../../../src/materials/materials.ts)).

---

## 8. Відкриті питання, які треба перевірити живим тестом на Mac

1. Чи `claude-agent-acp` з `settingSources: []` справді вантажить auto memory, коли `cwd` у git-репозиторії з наявною `~/.claude/projects/<…>/memory/`? Чи прибирає це `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` через `_meta.claudeCode.options.env`?
2. Чи з'являються claude.ai-конектори в Claude-місці Consilium зараз (без `strictMcpConfig`)?
3. Чи `agy acp` підключає `session/new.mcpServers` (stdio і http, з `--process-per-session` і без)? Чи оголошує `additionalDirectories` і `systemPrompt` в `initialize`?
4. Який ACP `kind` і які `options` приходять у `request_permission` для MCP-інструментів у кожного з трьох агентів?
5. Що `agy` вантажить при `cwd` поза репозиторієм: лише `~/.gemini/*.md`? Чи використовує CLI Knowledge Items і де вони лежать? Чи впливає `--agent`?
6. Codex через `codex-acp`: чи вантажиться `~/.codex/AGENTS.md` при нашому профілі дозволів (читає його процес Codex, не shell)? Чи вимикає `project_doc_max_bytes=0` лише проєктні файли? Чи вантажить Codex `AGENTS.md` з `additionalDirectories`?
7. Чи memories Codex прив'язані до проєкту?
8. Формат імені теки в `~/.claude/projects/` для конкретного проєкту користувача.
9. Реальні токени на старт сесії з підключеним великим `AGENTS.md` / `GEMINI.md` у кожного CLI (через `usage_update` в ACP).
10. Чи `codex-acp` пропускає наш MCP-сервер, якщо в `~/.codex/config.toml` користувача є сервер з тим самим ім'ям?

---

## 9. Рекомендація (схвалено Nue 2026-12-08)

Принцип: **однакові входи, незалежні міркування.**

1. Закрити прогалини ізоляції: ніколи не ставити `cwd` у теку проєкту; Claude без auto memory і claude.ai-конекторів; Codex без `AGENTS.md`; тека сесії поза будь-яким git-репозиторієм; перевірити глобальні правила `agy` (`~/.gemini`) живим тестом і попереджати про них у doctor.
2. Один стартовий пакет контексту під питання (README, документація, релевантні частини), однаковий для всіх ролей.
3. Код відкривати фазами з бар'єром і звітом за схемою (розділ 6.3).
4. Спільний журнал знахідок: усе, що будь-хто знайшов у коді чи вебі, перед критикою стає видимим усім.
5. Пам'ять CLI не давати «рідному» агенту; за потреби експортувати як датований нейтральний матеріал після перегляду людиною.
6. Перші відповіді лишаються незалежними, щоб не втратити різноманіття позицій.

## Джерела

- Claude Code memory: https://code.claude.com/docs/en/memory.md
- Claude Agent SDK, Claude Code features / settingSources: https://code.claude.com/docs/en/agent-sdk/claude-code-features.md
- `claude-agent-acp` 0.115.0 (код: `src/v1/acp-agent.ts`, `src/new-session-meta.ts`, `src/client-system-prompt.ts`, `src/mcp-servers.ts`, `src/tool-calls/reporters/interaction.ts`): https://github.com/agentclientprotocol/claude-agent-acp
- `codex-acp` 2.13.0 (код: `src/CodexAcpClient.ts`, `src/CodexAcpServer.ts`): https://github.com/agentclientprotocol/codex-acp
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
- Форум: Knowledge Items між воркспейсами: https://discuss.ai.google.dev/t/workspace-knowledge-items-exposed-in-a-new-workspace/122315
- Форум: шлях `brain/`: https://discuss.ai.google.dev/t/feature-request-configurable-path-for-gemini-antigravity-cli-brain/147404
- Gemini CLI GEMINI.md: https://geminicli.com/docs/cli/gemini-md/
- Gemini CLI Memory tool: https://geminicli.com/docs/tools/memory
- Gemini CLI Auto Memory: https://geminicli.com/docs/cli/auto-memory.md
- AGENTS.md: https://agents.md/
- MCP filesystem server README: https://raw.githubusercontent.com/modelcontextprotocol/servers/main/src/filesystem/README.md
- llms.txt: https://llmstxt.org/
- Consilium: [PLAN.md](../PLAN.md), [README.md](../../../README.md), `src/agents/*.ts`, `src/materials/materials.ts`, `src/prompts/builder.ts`
