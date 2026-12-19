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

When an agent runs out of limits or hits an error, Consilium retries the request a few times. If that doesn't help, the participant drops out, the consilium goes on without them, and the report notes it.

## While you are in another chat

The consilium keeps running even if you switch to another chat: the session is highlighted in the sidebar, and the app sends a notification when the report is ready.

> **Under the hood.** Each participant works in its own isolated session of its agent for the whole consilium. The orchestrator keeps the full transcript. In critique rounds it passes participants only the others' latest positions, and gives the moderator everything.
