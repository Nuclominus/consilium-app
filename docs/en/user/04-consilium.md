# 4. A consilium in progress

[← Contents](README.md) · [Українська](../../uk/user/04-consilium.md)

After the start the consilium's chat opens. It shows:

- **who is working right now** and what they are doing: thinking, searching the web, reading a file, writing;
- **the participants' answers** by round. Round 1 holds the independent positions, critique rounds follow;
- **the moderator's decision** after each round: go on or stop the discussion. It goes on only when an open disagreement could change the answer and the participants can settle it.

The bar at the top holds the title and the status, the **Chat**, **Report** and **Positions map** tabs, and on the right the buttons of the session. The dots next to a round's name have the participants' colours: a hollow dot means that the participant has not answered in this round yet.

The panel on the right shows where each participant stands now and how sure it is. The ring around an icon shows the same confidence. The "About the session" tab has the rounds, the time and the usage. The button with a panel icon hides the panel, and Consilium remembers that. In a narrow window the panel opens over the page.

<img src="img/live-round.webp" width="640" alt="A critique round live: participants search the web, the note box and the stop button below">

## How participants work in the first round

Before the discussion each participant answers on its own. For that, Consilium gives Gemini short working methods:

- **in any role** it splits the question into the parts that decide it, looks for evidence for each, traces the important numbers to their original source, and searches for evidence against its own conclusion;
- **as the skeptic or the risk analyst** it also imagines that the likely answer failed, and names the causes that could change it.

With this search method, Gemini has to name the exact page with the claim as a source, not a site's home page. If there is no such page, it says there is no source. At "Standard" depth it is asked to keep to about ten searches and opened pages, and to stop earlier once the deciding parts are clear. At "Fast" depth the methods are shorter. With Deep Research, Gemini follows the longer research method instead.

Claude and GPT work their own way: they open pages themselves, and in our test their sources were already good without these methods.

If you limit the sources or the scope in the question ("only the attached files", "no web search", "only Ukraine"), participants are told that your limit comes before these methods.

> **Under the hood.** The methods are text files inside the app, and Consilium puts them into the message to Gemini, the same through a subscription and through an API key. Nothing is installed into the agents, and their own skills are not used. Gemini through a subscription can search but cannot open pages, so its sources are marked "(unverified)" and may look like long Google addresses that lead to the page.

## Notes between rounds

The box at the bottom of the chat takes notes. A note goes to all participants before the next critique round. This way you can correct a wrong assumption or add a fact without starting over.

## Stopping

The ■ button stops the consilium, and the moderator sums up the answers that are already in. Pressing it again while the moderator writes the summary cancels the summary too. The answers that have arrived stay. The button also works while a participant is on a pause because of a rate limit, and a request through an API key is cut off at once.

## If a model is unavailable

When an agent runs out of limits or hits an error, Consilium retries the request a few times. If the model refused for good (for example, it needs paid credits), there are no retries.

Then a card with a short reason appears in the chat. Choose another model in it, from another provider if you like, and the same consilium goes on from that point. The new agent gets the question, the materials and the participant's latest position. Meanwhile the other participants finish their round. The moderator can be replaced the same way. If you are in another chat or app, Consilium sends a notification.

<img src="img/model-choice.webp" width="640" alt="The card for choosing another model: the reason, the list of models and two buttons">

The card waits for 10 minutes. If you don't answer, or choose not to replace the model, the participant drops out, the consilium goes on without them, and the report notes it with the reason. In place of the moderator, the fallback one writes the report, if the panel has one.

Consilium does not wait for a choice when nobody may be at the screen: in scheduled runs, planned launches, evaluations and consiliums that another agent started. If the retries don't help there, the participant drops out, and the fallback replaces the moderator.

> **Under the hood.** The chat shows only the short reason. The full error text and every change of model are kept in the `transcript.json` file in the session folder.

## If the consilium was interrupted

If the app closed, the Mac went to sleep or the run failed with an error, the work done is not lost. Consilium saves a checkpoint after every finished round. Such a chat is marked with an orange ring in the sidebar, and the chat itself has a **Continue** button.

The run continues from the next round. Each participant returns to its own agent session and remembers the whole discussion, including the files it read and what it found in search. If an agent cannot restore its session, the participant works in a new one and gets back its latest position, the question and the materials. Finished rounds, Deep Research dossiers and the chat's title are kept, so no limits are spent on them again. If the discussion was already over, the moderator writes the report straight away.

If the consilium still runs in another Consilium process (for example, an agent started it in the background, or you started it in a terminal), the chat says so and shows new answers after each round. It can be continued here only when that process has really ended. Right after the Mac wakes up, this check can take up to 15 seconds.

If a consilium ended before the discussion began (the agents could not start, or you cancelled it while the context was being prepared), its chat stays in the list with the reason. There is nothing to continue in it.

> **Under the hood.** Sessions are restored with ACP `session/resume` using the saved session id. This works for Claude, Gemini (agy) and GPT (codex-acp). GPT's restricted mode is checked again after the restore. The process that runs a consilium keeps an `owner.json` file in the session folder and refreshes it every few seconds.

## While you are in another chat

The consilium keeps running even if you switch to another chat: the session is highlighted in the sidebar, and the app sends a notification when the report is ready.

> **Under the hood.** Each participant works in its own isolated session of its agent for the whole consilium. The orchestrator keeps the full transcript. In critique rounds it passes participants only the others' latest positions, and gives the moderator everything. Participants do not see how sure the others are, so they argue about the claims, not the numbers. If the moderator continues, it can name up to three questions for the next round to settle. A participant also says which of its earlier arguments it has withdrawn, and why. Agents that support it (Claude, for example) get the participant's role as a system instruction for the whole session, so it does not fade in long rounds.
