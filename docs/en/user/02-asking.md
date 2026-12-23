# 2. Asking a question

[← Contents](README.md) · [Українська](../../uk/user/02-asking.md)

## The question box

Type a question on the home screen and press the arrow (or Enter). Below the box are quick scenarios: "Debate for and against", "Find the risks", "Expert panel".

<img src="img/composer.webp" width="640" alt="The question box with the +, participants and scenario buttons">

The **+** button next to the box adds context:

- **files and folders.** You can simply drag them onto the box. Images and PDFs (screenshots, diagrams, mockups) work too;
- **a link** `https://…` or a full path to a file;
- **a previous session.** Its report goes to the participants as context, so you can continue a topic;
- **a project space** (see [section 3](03-spaces.md)). You can also mention it by typing `@` right in the text.

The same menu has "Repeat on a schedule…": the question is asked [daily, weekly or monthly](07-sessions.md#a-consilium-on-a-schedule).

<img src="img/plus.webp" width="560" alt="The + menu: files, folder, link, previous session, repeat on a schedule">

Participants see images and PDFs right away, with the first message: Claude gets both pictures and PDFs, including their tables and diagrams, and other agents get pictures if they can accept them. Other files, and pictures over 5 MB or PDFs over 20 MB, the agents open themselves with their own tools, as before.

> **Under the hood.** Files go over ACP as `image` blocks and embedded resources, only to agents that announce support in `promptCapabilities`. Up to 20 files and 24 MB per participant. The list of files sent is saved in `transcript.json` (the `attached` field).

## Participants and roles

The button with the agents' circles opens the line-up. A consilium has 2 to 6 participants. For each seat choose:

- **the agent** (Claude, Gemini or GPT). One agent can take several seats;
- **the role**: analyst, skeptic, pragmatist, engineer, economist, risk analyst, researcher or advocate (in debates);
- **the model**: the list comes from the agent itself. If a new Claude model is missing, update Claude Code (`claude update`) and restart Consilium.

<img src="img/participants.webp" width="640" alt="The participants menu: ready panels, each participant's role and model, the moderator">

The **moderator** is set separately: it does not vote, it writes the report. If the main moderator is unavailable, a fallback takes over.

You can edit roles and create your own with "Edit roles…". A change to a built-in role is saved as your copy, and the original can be restored.

## Scenario

The scenario sets how the participants argue:

| Scenario | How the discussion goes |
|---|---|
| **Standard consilium** | Independent positions, cross-critique, the moderator's synthesis |
| **Debate for and against** | Sides defend opposite answers, the moderator acts as judge and gives a verdict |
| **Devil's advocate** | One participant always attacks the majority's position to expose groupthink |
| **Expert panel** | Each judges the question only from their own field, the moderator combines the judgments into one picture |

## Depth, rounds and other settings

<img src="img/scenario.webp" width="640" alt="The scenario menu: scenarios, depth, Deep Research, critique rounds, anonymous critique, early stop">

- **Depth** sets the length of each turn. **Fast** gives up to ~200 words and at most two searches. **Standard** gives up to ~400 words with key facts checked. **Deep** gives up to ~700 words and several sources per claim.
- **Critique rounds** set how many times the participants answer one another.
- **Early stop:** the moderator ends the discussion as soon as positions converge. Without it all rounds run to the end.
- **Anonymous critique:** participants don't know which model wrote what, and judge the arguments, not the brand.
- **Deep Research** runs a long research before round 1 (see [section 5](05-deep-research.md)).

> **Under the hood.** Line-ups and scenarios are stored as YAML presets. Your own roles live in `~/.config/consilium/roles`. How to describe your own panel or scenario is explained in the [reference guide](../GUIDE.md#panels).
