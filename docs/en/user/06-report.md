# 6. Report, position map and export

[← Contents](README.md) · [Українська](../../uk/user/06-report.md)

## The report

When the moderator finishes, the report opens across the whole window, and the chat becomes a slide-out panel. The report always has the same sections:

<img src="img/report.webp" width="640" alt="The report: the short answer with the average confidence and the participants' position cards">

1. **Short answer** in 3–5 sentences and the participants' average final confidence.
2. **Participants' positions:** a card for each.
3. **Where participants agree.**
4. **Disagreements:** each side's arguments and the moderator's judgment.
5. **Sources:** all that participants cited, without repeats.
6. **Confidence and open questions.** The moderator merges the participants' questions into one list without repeats. Coloured dots after a question show which participants asked it. The separate "Participants' open questions" block under the report then does not appear; it shows only in older reports where the moderator did not mark the authors.

The report can contain tables and charts. A chart's numbers open with "Data as a table" under it, so there is no separate table with the same numbers next to it. A participant's lines and bars have the same colour as their dot in the overview. On a wide screen an overview sits on the right: contents, confidence and the participants' state.

<img src="img/report-rail.webp" width="300" alt="The report's right overview: contents, final confidence, how confidence changed">

**How much the consilium used.** The Usage card on the right shows how many tokens the agents processed over the whole consilium, for example "1.4M tokens in total". The ribbon under the number is split into three colours: fresh input, output (what the agents wrote) and cache. Cache is text the agent has already read, such as its own instructions or earlier rounds; it is processed far more cheaply. Below, each agent has the same thin ribbon, and hovering a segment shows the exact number. The line under the participants table repeats each agent's token total.


> **Under the hood.** The agents report tokens themselves after every turn. For Claude this includes background calls and Deep Research helpers. Older sessions have no tokens, so they have no Usage card. Consilium still records the share of the subscription limit in limits.json in the session folder, but the report does not show it.

**Checking links.** The Sources and context block under the report has a **Check links** button. Consilium opens every link the participants cited once and marks it: "opens", "does not open" (no such page or site), "site refused the check" (the site blocks automated requests or needs a sign-in) or "could not check". The top of the block shows a summary such as "12 of 14 open". The check runs only on the button, because it makes requests from your computer. Addresses on your local network are never opened. The result is saved with the session.

> **Under the hood.** The check only looks at whether the page answers and does not read it. It does not judge whether the source supports the participant's claim.

## Position map

The position map shows how each participant's confidence changed from the opening to the final, who agrees with whom (how many of each other's theses a participant accepted), and the theses by round. The map appears after the first critique round.

<img src="img/map.webp" width="100%" alt="The position map: how each participant's confidence changed">

<img src="img/map-agreement.webp" width="300" alt="The Who agrees with whom table">

**Consensus by round** gives one number per critique round: the participants' average confidence, reduced by how far they moved. Each participant marks whether it changed its conclusion or only refined it. A changed conclusion lowers the score noticeably, a refinement that keeps the conclusion barely does. The number rises when participants are sure and stop changing their minds. Hover the percentage to see how many changed their conclusion and how many only refined it. The moderator sees this number when deciding whether another round is needed, but decides by the arguments, not by it.

> **Under the hood.** A changed conclusion weighs 1, a refinement 0.2. In older sessions without that mark, movement is measured by the change in confidence between rounds: a move of 20 points or more counts as a full change.

## What next

- **The next question with the same line-up:** the box under the report.
- **A new question with this report:** the report goes to the participants as context.

## Export

<img src="img/export.webp" width="320" alt="The export menu: .md, PDF and .zip">

- **Copy** the short answer;
- **Export .md:** the report in Markdown;
- **Export PDF:** the report with contents and the participants' positions;
- **Export .zip:** the whole consilium folder, that is the transcript, materials and dossiers.

> **Under the hood.** The moderator gets the same report template in every scenario and mode, so the app always finds the short answer and positions in their places. Participants state their confidence themselves on every turn, and the map is built from that data.
