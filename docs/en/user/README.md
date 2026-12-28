# Consilium: user guide

[Українська](../../uk/user/README.md) · **English**

Consilium seats several AI agents (Claude, Gemini and GPT) at one table and gives them your question. Each answers in its own role, then the participants critique one another's positions, and a separate moderator weighs the arguments and writes a report. You get a short answer, a confidence level, agreements, disagreements and sources.

The agents run on your subscriptions (or on an API key), and everything happens on your computer.

## How a consilium runs

1. **You ask a question** and, if you like, add files, links or a project space.
2. **The librarian** (if a space is mentioned) picks files from the project, and you confirm the list.
3. **Deep Research** (if turned on): the chosen participants first research the question at length.
4. **Round 1.** Each participant takes a position on their own.
5. **Critique rounds.** Participants see the others' positions, critique them and may change their minds.
6. **Report.** The moderator does not vote: it weighs the arguments and writes the summary.

## Contents

| Section | What it covers |
|---|---|
| [1. Getting started](01-getting-started.md) | Installing, updates, change log, reporting a bug, first launch, connecting agents, language and theme |
| [2. Asking a question](02-asking.md) | The question box, dictation, participants and roles, your own panels, scenarios, depth, rounds, files and links |
| [3. Spaces and the librarian](03-spaces.md) | Working with a project folder, mentions with @, picking the context |
| [4. A consilium in progress](04-consilium.md) | What you see live, notes between rounds, stopping |
| [5. Deep Research](05-deep-research.md) | Long research before round 1 and the participants' dossiers |
| [6. Report, position map and export](06-report.md) | How to read the report, the position map, Markdown, PDF and .zip |
| [7. Sessions and the sidebar](07-sessions.md) | History, search in reports, pinning, moving, a consilium on a schedule, subscription limits |
| [8. Calls from other agents](08-agents-mcp.md) | How Claude Code, Codex or Antigravity CLI start a consilium themselves |
| [9. Privacy and security](09-privacy.md) | What agents can and cannot do, where your data lives |
| [10. Decisions](10-decisions.md) | What you decided after the reports, reminders and whether it came true |
| [11. Settings](11-settings.md) | Theme, language, agents, voice input, the sessions folder, limits, calls by agents |

The screenshots in these sections were taken in demo mode, so the answer texts in them are placeholders.

Technical details (command line, YAML presets, server API) are in the [reference guide](../GUIDE.md), and building from source is described in [BUILD.md](../BUILD.md).
