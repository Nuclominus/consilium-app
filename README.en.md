<div align="center">

**English** · [Українська](README.md)

<img src="docs/en/assets/banner.svg" width="100%" alt="Consilium: let AI agents argue it out for you">

![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon-1f2937?logo=apple)
![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-3c873a?logo=node.js&logoColor=white)
[![release](https://img.shields.io/github/v/release/Nuclominus/consilium-app?color=12324f&label=release)](https://github.com/Nuclominus/consilium-app/releases)

[Features](#features) · [When it helps](#when-it-helps) · [Download](#download) · [Documentation](docs/en/README.md)

</div>

Claude, Gemini and GPT research your question in different roles and critique each other, while a moderator checks the arguments and writes a short summary. You get an answer, a confidence level and an honest list of disagreements.

## Features

<table>
<tr>
<td width="33%" valign="top">

**`01` Roles, not a chat**<br>
Analyst, skeptic, pragmatist, experts or debate sides. 2 to 6 participants at the table, and any role can go to any agent.

</td>
<td width="33%" valign="top">

**`02` Honest critique**<br>
Participants see each other's positions and change their minds only when convinced. Critique can be anonymous.

</td>
<td width="33%" valign="top">

**`03` Deep Research**<br>
Before the discussion, participants research the question on their own and write dossiers with sources.

</td>
</tr>
<tr>
<td width="33%" valign="top">

**`04` Knows your project**<br>
Mention a space with `@`, and the librarian builds the same context pack for everyone. You review the list before the start.

</td>
<td width="33%" valign="top">

**`05` Called by other agents (MCP)**<br>
Claude Code, Codex or Antigravity CLI call a consilium themselves, pass context and notes, and get the report back.

</td>
<td width="33%" valign="top">

**`06` Answer first**<br>
Short, with a confidence level, then agreements, disagreements, tables, charts and a position map. Export to Markdown, PDF and .zip.

</td>
</tr>
<tr>
<td width="33%" valign="top">

**`07` Questions after the report**<br>
Ask one participant or the moderator to clarify something: they remember the whole discussion, and the report stays the same.

</td>
<td width="33%" valign="top">

**`08` "What if" branch**<br>
Go back to any round, add a new condition, and the participants carry on from there. The original session does not change.

</td>
<td width="33%" valign="top">

**`09` Recurring consilium**<br>
The same question daily, weekly or monthly, with a list of what changed since the previous report.

</td>
</tr>
</table>

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/en/assets/how-it-works-dark.svg">
  <img src="docs/en/assets/how-it-works-light.svg" width="100%" alt="How a consilium runs: question, independent answers, cross-critique, moderator, report">
</picture>

## When it helps

| Situation | What you ask | Scenario |
|---|---|---|
| Architecture decision | "Should we move to GraphQL?" | `debate` |
| Finding risks | A release plan or design doc | `devils-advocate` |
| Research | A question with several professional angles | `expert-panel` |
| Reviewing code or docs | `@my-project` plus a question | `standard` |

### One chat vs. a consilium

| | One chat | Consilium |
|---|:---:|:---:|
| Points of view | 1 | **2–6 + moderator** |
| Someone hunts for weak spots | — | ✓ |
| Disagreements and confidence are visible | — | ✓ |
| Cost | a subscription | the subscriptions you already have |

## Download

<a href="https://github.com/Nuclominus/consilium-app/releases/latest/download/Consilium-arm64.dmg"><img src="https://img.shields.io/badge/Download_for_macOS-.dmg-0e7a72?style=for-the-badge&logo=apple&logoColor=white" alt="Download for macOS"></a>

For Macs with Apple Silicon. Open the `.dmg` and drag Consilium into Applications. On first launch the app checks your agents and shows how to connect the missing ones. Earlier versions are on the [releases page](https://github.com/Nuclominus/consilium-app/releases).

You need at least two agents. Each can be connected with a subscription or an API key:

| Agent | Subscription | CLI and sign-in | Or an API key |
|---|---|---|---|
| **Claude** | Claude Pro, Max or Ultra | [Claude Code](https://code.claude.com): `claude`, then `/login` | `ANTHROPIC_API_KEY` |
| **Gemini** | Google AI Pro or Ultra | Antigravity CLI `agy`, sign in with your Google account | `GEMINI_API_KEY` |
| **GPT** | ChatGPT Plus or Pro | Codex CLI: `codex login` | `OPENAI_API_KEY` |

You can enter a key right in the agent settings (the Connection step): it is stored encrypted in the Keychain. Details are in the [reference guide](docs/en/GUIDE.md#connecting-with-an-api-key).

Want to run from source, build your own `.dmg` or work in the terminal? See [Running and building from source](docs/en/BUILD.md).

## Security

- Agents can search the web and read only their own session's materials. They cannot write files or run commands.
- Claude and Codex start without your global instructions and memory, and `doctor` warns if one participant knows more than the others.
- The web server listens only on `127.0.0.1` and requires a one-time token.
- Agents that call Consilium over MCP use a separate token: only with your permission. They see the sessions that agents started, but not yours.

## Learn more

- [Running and building from source](docs/en/BUILD.md): web UI, your own `.dmg`, command line, development.
- [User guide](docs/en/user/README.md): how each part of the app works.
- [Full guide](docs/en/GUIDE.md): panels and scenarios, the command line, project context, starting a consilium from other agents over MCP, the server API.
- [Original plan (archived)](docs/en/PLAN.md) · [Context pack design](docs/en/design/context-pack.md) · [Signing and notarization](docs/en/signing.md)
- [All documentation](docs/en/README.md)

## License

MIT, see [LICENSE](LICENSE). The separate dictation program in `native/tinyasr` is under GPL-3.0-or-later.
