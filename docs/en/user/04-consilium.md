# 4. A consilium in progress

[← Contents](README.md) · [Українська](../../uk/user/04-consilium.md)

After the start the consilium's chat opens. It shows:

- **who is working right now** and what they are doing: thinking, searching the web, reading a file, writing;
- **the participants' answers** by round. Round 1 holds the independent positions, critique rounds follow;
- **the moderator's decision** after each round: go on or stop the discussion.

<img src="img/live-round.webp" width="640" alt="A critique round live: participants search the web, the note box and the stop button below">

## Notes between rounds

The box at the bottom of the chat takes notes. A note goes to all participants before the next critique round. This way you can correct a wrong assumption or add a fact without starting over.

## Stopping

The ■ button stops the consilium, and the moderator sums up the answers that are already in. Pressing it again while the moderator writes the summary cancels the summary too. The answers that have arrived stay.

## If a participant drops out

When an agent runs out of limits or hits an error, Consilium retries the request a few times. If that doesn't help, the participant drops out, the consilium goes on without them, and the report notes it with the reason. If the agent could not start at all, its error text is there too.

## If the consilium was interrupted

If the app closed, the Mac went to sleep or the run failed with an error, the work done is not lost. Consilium saves a checkpoint after every finished round. Such a chat is marked with an orange ring in the sidebar, and the chat itself has a **Continue** button.

The run continues from the next round. Each participant returns to its own agent session and remembers the whole discussion, including the files it read and what it found in search. If an agent cannot restore its session, the participant works in a new one and gets back its latest position, the question and the materials. Finished rounds, Deep Research dossiers and the chat's title are kept, so no limits are spent on them again. If the discussion was already over, the moderator writes the report straight away.

> **Under the hood.** Sessions are restored with ACP `session/resume` using the saved session id. This works for Claude, Gemini (agy) and GPT (codex-acp). GPT's restricted mode is checked again after the restore.

## While you are in another chat

The consilium keeps running even if you switch to another chat: the session is highlighted in the sidebar, and the app sends a notification when the report is ready.

> **Under the hood.** Each participant works in its own isolated session of its agent for the whole consilium. The orchestrator keeps the full transcript. In critique rounds it passes participants only the others' latest positions, and gives the moderator everything. Agents that support it (Claude, for example) get the participant's role as a system instruction for the whole session, so it does not fade in long rounds.
