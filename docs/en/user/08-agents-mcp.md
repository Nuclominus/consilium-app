# 8. Calls from other agents

[← Contents](README.md) · [Українська](../../uk/user/08-agents-mcp.md)

Claude Code, Codex, Antigravity CLI or any other agent that supports MCP can call a consilium itself. It picks a scenario, waits for the end and gets the report with a link that opens it in Consilium.

## How to turn it on

1. **Agent settings › Calls from other agents › "Allow agents to start a consilium".**
2. Copy the connect command for your agent (for Claude Code it is `claude mcp add …`) and run it in a terminal.

<img src="img/onboarding-agents.webp" width="640" alt="The Calls from other agents setting with the Allow agents to start a consilium switch">

## What you see

- A session started by an agent appears in the sidebar with the agent's mark. You get a notification.
- The session goes into the space of the project it was started from.
- The agent can send notes during the consilium: to all participants or only to the moderator.
- After the report the agent can ask one participant or the moderator a follow-up question. The question and the answer show in the session's chat.
- If Consilium is closed, the consilium runs in the background without a window, and the report lands in the same sessions folder.
- If the consilium was interrupted, the agent is told so and asks you to press **Continue** in the app instead of starting a new one.

> **Under the hood.** The agent talks to Consilium through a separate token. That token only allows starting and reading sessions that agents started, and an agent cannot turn access on for itself. An agent that already works in a project can pass the list of needed files itself, and then no librarian is needed. Details are in the [reference guide](../GUIDE.md#starting-a-consilium-from-other-ai-agents-mcp).
