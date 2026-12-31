# 6. Report, position map and export

[← Contents](README.md) · [Українська](../../uk/user/06-report.md)

## The report

When the moderator finishes, the report opens. The **Progress** button at the top shows the course of the rounds next to it, in short messages. The whole discussion and the box for questions are on the **Chat** tab. The report always has the same sections:

<img src="img/report.webp" width="640" alt="The report: the short answer with the average confidence, and the participants' positions in the right panel">

1. **Short answer** in 3–5 sentences and the participants' average final confidence. If a minority view with evidence could change the decision, it is named here.
2. **Participants' positions:** a card for each in the panel on the right. In the exported files they stay a section of the report.
3. **Where participants agree.**
4. **Disagreements:** each side's arguments and the moderator's judgment, and the strong arguments that were set aside, with the reason.
5. **Sources:** all that participants cited, without repeats.
6. **Confidence and open questions.** The moderator merges the participants' questions into one list without repeats. Coloured dots after a question show which participants asked it. The separate "Participants' open questions" block under the report then does not appear; it shows only in older reports where the moderator did not mark the authors.

The moderator aims for about 1,100 words without the sources, except after Deep Research. It should mark what it adds itself, such as its own calculation, with "(moderator, not discussed)". Check the numbers that matter for your decision: the moderator can repeat a participant's mistake or make one of its own. The [Numbers tab](#checking-the-numbers) does part of this work.

The report can contain tables and charts. A chart's numbers open with "Data as a table" under it, so there is no separate table with the same numbers next to it. A participant's lines and bars have the same colour as their icon.

The panel on the right has three tabs. **Positions** shows each participant's position and confidence, with an **Ask** button. **Numbers** checks the [report's key numbers](#checking-the-numbers). **About** has the contents, how confidence changed and the facts about the session. The button with a panel icon at the top hides the panel, and Consilium remembers that.

<img src="img/report-panel.webp" width="300" alt="The right panel, About tab: contents, how confidence changed, the session's facts">

**How much the consilium used.** The Usage card on the "About" tab shows how many tokens the agents processed over the whole consilium, for example "1.4M tokens in total". The ribbon under the number is split into three colours: fresh input, output (what the agents wrote) and cache. Cache is text the agent has already read, such as its own instructions or earlier rounds; it is processed far more cheaply. Below, each agent has the same thin ribbon, and hovering a segment shows the exact number. The line under the participants table repeats each agent's token total.


> **Under the hood.** The agents report tokens themselves after every turn. For Claude this includes background calls and Deep Research helpers. Older sessions have no tokens, so they have no Usage card. Consilium still records the share of the subscription limit in limits.json in the session folder, but the report does not show it.

**Checking links.** The Sources and context block under the report has a **Check links** button. Consilium opens every link the participants cited once and marks it: "opens", "does not open" (no such page or site), "site refused the check" (the site blocks automated requests or needs a sign-in) or "could not check". The top of the block shows a summary such as "12 of 14 open". The check runs only on the button, because it makes requests from your computer. Addresses on your local network are never opened. The result is saved with the session.

> **Under the hood.** The check only looks at whether the page answers and does not read it. It does not judge whether the source supports the participant's claim.

## Checking the numbers

Together with the report, the moderator lists the numbers the decision rests on: amounts, shares, periods. Consilium checks this list itself and shows the result on the **Numbers** tab of the panel on the right.

<img src="img/numbers.webp" width="100%" alt="A report with underlined numbers, the strip One number does not match its calculation, and the Numbers tab with cards">

A card shows the number, what it means, the calculation, where it comes from and a mark:

- **Does not add up:** the calculation the moderator gave has another result. These cards come first.
- **No source:** it is a participant's or the moderator's own estimate, the named file or link is not in the consilium, or the file or your question has no such number.
- **Not verified:** the source is among the participants' sources, but Consilium did not read it. It does not open links. A number that your question or a file also has is here too when it is unclear whether it is the same one. Check these numbers yourself.
- **Adds up:** the calculation is right, or the number is in the named file or in your question.

These numbers are underlined in the report: with a solid line, dots ("Not verified") or dashes ("No source"), and a wrong one also has a background. Click a number to open its card. Click the number on a card to scroll the report to it. With the keyboard, use Tab and Enter.

**Correcting a number.** When something does not add up, a strip with **Correct in the report** appears under the short answer. Consilium shows the old and the new number and every place where the report has it; tick where to replace it. First make sure that the mistake is in the number and not in the calculation. The rest of the text does not change, so reread the conclusions that rested on the old number. A note about the change stays under the short answer and in the export, and **Put the report back** restores the moderator's text.

**Older reports.** Reports written earlier have no list of numbers. The **Check the numbers** button on this tab asks the moderator to make one. This takes one turn of the moderator; the approximate cost is shown under the button.

> **Under the hood.** Consilium does the arithmetic itself, not an agent. It allows for rounding: "1.8M" matches 1,812,000. "Adds up" does not mean that the figures a calculation starts from are right. The moderator decides which numbers are key and where they come from, so it can miss something.

## Position map

The position map shows how each participant's confidence changed from the opening to the final, who agrees with whom (how many of each other's theses a participant accepted), and the theses by round. The map appears after the first critique round.

<img src="img/map.webp" width="100%" alt="The position map: how each participant's confidence changed">

<img src="img/map-agreement.webp" width="300" alt="The Who agrees with whom table">

**Consensus by round** gives one number per critique round: the participants' average confidence, reduced by how far they moved. Each participant marks whether it changed its conclusion or only refined it. A changed conclusion lowers the score noticeably, a refinement that keeps the conclusion barely does. The number rises when participants are sure and stop changing their minds. Hover the column to see how many changed their conclusion and how many only refined it. The moderator sees this number when deciding whether another round is needed, but decides by the arguments, not by it.

> **Under the hood.** A changed conclusion weighs 1, a refinement 0.2. In older sessions without that mark, movement is measured by the change in confidence between rounds: a move of 20 points or more counts as a full change.

## Ask a participant

After the report you can ask one participant or the moderator a follow-up question without starting a new consilium. The same agent answers in the same role, and it remembers the whole discussion.

<img src="img/ask.webp" width="640" alt="A clarification in the chat: a question to the economist, the answer and the box with the Ask a participant switch">

1. On the **Chat** tab, in the box under the messages, switch **New consilium** to **Ask a participant** and pick who to ask. Or press **Ask** on a position card or in the participants table under the report: the Chat tab opens with that person already picked. What you have typed stays when you switch the mode.
2. Type the question and send it. The line under the box shows about how much of the limit one turn uses.
3. The answer appears in the chat after the moderator's summary, under "Clarifications".

The report does not change. Clarifications are saved with the session and go into the export as a separate section. Questions go one at a time: you can send the next one after the answer. If the agent did not answer, the chat shows the reason and an **Ask again** button. A participant who dropped out without a single answer cannot be asked.

> **Under the hood.** Consilium resumes the agent's saved session. If the agent no longer has it, a new one opens, and the agent gets its own answers, the other participants' positions and the report. The share of the limit comes from the average use per turn in this consilium, so it is approximate. Clarifications are kept in `followups.json` in the session folder.

## A "what if" branch

If a condition changes after the report, or you would like to hear a different participant, you don't have to start over. A branch continues the discussion from the round you pick, under the new condition or with a new line-up, and this chat and its report stay as they were. The rounds before the branching point and the Deep Research dossiers are not run again, so no limits are spent on them.

<img src="img/branch.webp" width="640" alt="The What if mode: the Branch after round 3 button on the divider, the choice of round, the 3 participants button and the new condition">

1. In the box under the chat, switch **New consilium** to **What if** and pick the round the branch starts after. Or press **Branch after round…** on a divider in the chat: the box opens with that round already picked.
2. Write what changes: a new condition, fact or constraint. If you changed the line-up, you can leave this empty.
3. If you like, press **3 participants** to the right of the rounds and change the line-up of the branch.
4. Choose how many critique rounds to add: 1, 2 or 3. The line next to it shows about how much of the limit this uses.
5. Send it. A new chat opens, and the participants go straight to critique.

### A different line-up in a branch

<img src="img/branch-lineup.webp" width="640" alt="The Line-up of the branch menu: two participants keep their answers, the third is new and answers from scratch, with the Put it back button at the bottom">

The "Line-up of the branch" menu works like the choice of participants for a new question. You can change a participant's role or model, remove one or add another, and **Take from a panel** puts in a panel's whole line-up. You can change the moderator's model too.

- **Keeps their answers:** the role and the model are the same as in this chat. Everything they said up to the chosen round still stands.
- **Answers from scratch:** the participant is new, or their role or model changed. They first answer the question on their own, without seeing the other positions, and then join the critique. So a branch with a new participant uses a little more of the limit.
- The answers of someone you removed do not count in the branch: not in the critique, the report or the confidence. They stay in the main chat.

At least one participant of this chat has to stay: otherwise it is a new consilium. **Put it back** restores the chat's line-up. The branch's chat, its report and the sidebar show that the line-up is new, and the report says who left and who joined.

### A branch's report

A branch's report opens with "What differs from the main branch": the recommendation, the main argument, who changed their mind and the confidence, side by side for both branches, and who took part if the line-up changed. At the top you see the new condition and a link to the **main branch**. Above the main chat's report there is a list, **Branches of this chat**, that takes you to the report of any branch.

<img src="img/branch-report.webp" width="100%" alt="A branch's report: the new condition, the table of differences from the main branch, the short answer; in the sidebar the branch sits under its chat">

You can make several branches, and branch from a branch too. Someone who dropped out before the chosen round is not in the branch, but you can add another participant instead.

> **Under the hood.** A branch is a separate session in its own folder. The participants work in new agent sessions and get their own position, the others' positions and the notes up to the chosen round, so they do not see the later rounds. A new participant first gets only the question, the materials and the notes. The moderator gets both outcomes and compares them. The share of the limit comes from the average use per turn in this consilium, so it is approximate.

## What next

- **The next question with the same line-up:** the box under the chat, in the New consilium mode. The participants and the moderator stay the same, and the new chat stays in the same space. No files are picked from the space again: this report goes along as context.
- **A new question with this report:** the report goes to the participants as context.
- **Write down a decision:** the button under the report's text. Consilium reminds you to check whether it came true. More in ["Decisions"](10-decisions.md).
- **The same question regularly:** "Repeat on a schedule…" in the session menu. The report of such a consilium opens with a section "What changed since last time". More in ["Sessions"](07-sessions.md#a-consilium-on-a-schedule).

## Export

The export button is at the top of the report:

- **Export .md:** the report in Markdown, with the clarifications at the end;
- **Export PDF:** the report with contents, the participants' positions and the clarifications;
- **Export .zip:** the whole consilium folder, that is the transcript, materials and dossiers.

> **Under the hood.** The moderator gets the same report template in every scenario and mode, so the app always finds the short answer and positions in their places. Participants state their confidence themselves on every turn, and the map is built from that data.
