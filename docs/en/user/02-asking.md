# 2. Asking a question

[← Contents](README.md) · [Українська](../../uk/user/02-asking.md)

## The question box

Type a question on the home screen and press the arrow (or Enter). Below the box are quick scenarios: "Debate for and against", "Find the risks", "Expert panel".

<img src="img/composer.webp" width="640" alt="The home screen: the round table with the participants, the question box with the +, participants and scenario buttons">

The **+** button next to the box adds context:

- **files and folders.** You can simply drag them onto the box. Images and PDFs (screenshots, diagrams, mockups) work too;
- **a link** `https://…` to a page, a text, a PDF or an image. PDFs and images are saved as files. Consilium does not read other files by a link (archives, Word documents, video) and says so: download them yourself and add them as files;
- **a full path** to a file or folder. It may start with `~`, your home folder;
- **a previous session.** Its report goes to the participants as context, so you can continue a topic;
- **a project space** (see [section 3](03-spaces.md)). You can also mention it by typing `@` right in the text.

The same menu has "Repeat on a schedule…": the question is asked [daily, weekly or monthly](07-sessions.md#a-consilium-on-a-schedule).

<img src="img/plus.webp" width="560" alt="The + menu: files, folder, link, previous session, repeat on a schedule">

Participants see images and PDFs right away, with the first message: Claude gets both pictures and PDFs, including their tables and diagrams, and other agents get pictures if they can accept them. Other files, and pictures over 5 MB or PDFs over 20 MB, the agents open themselves with their own tools, as before.

> **Under the hood.** Files go over ACP as `image` blocks and embedded resources, only to agents that announce support in `promptCapabilities`. Up to 20 files and 24 MB per participant. The list of files sent is saved in `transcript.json` (the `attached` field).

## Dictation

You can dictate the question. Put the caret in the box, hold the right ⌥ (Option) key and speak. While you speak, the box shows in a pale color what Consilium has heard. When you let go, the final text takes its place where the caret was. Consilium never sends it by itself: read the text and press the arrow.

<img src="img/voice.webp" width="640" alt="The home screen while dictating: pale tentative text in the question box, and under it the word Listening, the sound level and the time">

- **The microphone button** does the same: click it, speak and click it again. In the question box it takes the place of the arrow while the box is empty. As soon as there is text the arrow is back, and you add more by holding the key. If the key is turned off in the settings, a separate microphone stays on the left while there is text.
- **The pale text is tentative.** The last words may change while you speak, and at the end the whole recording is recognized once more. Until then nothing in the box changes: the tentative text is not sent or saved, and the search waits for the final one.
- **Esc** cancels the dictation, and the box stays as it was. Recording also stops when you switch to another window, and a long one ends by itself after almost five minutes.
- **Where it works:** the question box, every mode of the box in a chat, a note during a consilium, search, decisions, roles and the name of a panel.
- **Typing does not change.** If you press another key together with ⌥, for example to type a special character, dictation does not start.

First download a speech model once, in the ["Voice input"](11-settings.md#voice-input) section. Dictation is available only in the macOS app.

## Participants and roles

The round table above the question box shows who will take part. Each participant is a bubble with the icon of its role, and the moderator is in the middle. When you add, remove or change a participant, or choose another panel, the table rearranges itself.

The colour belongs to the seat, not to the role. If the same role sits at the table twice, the participants get numbers ("Engineer 1", "Engineer 2") and different colours, and keep both in the chat, the report and the map.

The button with the agents' circles opens the line-up. A consilium has 2 to 6 participants. For each seat choose:

- **the agent** (Claude, Gemini or GPT). One agent can take several seats;
- **the role**: analyst, skeptic, pragmatist, engineer, economist, risk analyst, researcher or advocate (in debates);
- **the model**: the list comes from the agent itself. If a new Claude model is missing, update Claude Code (`claude update`) and restart Consilium.

<img src="img/participants.webp" width="640" alt="The participants menu: the panel picker, each participant's role and model, the moderator, the Add participant button">

The **moderator** is set separately: it does not vote, it writes the report. If the main moderator is unavailable, a fallback takes over.

You can edit roles and create your own: open the list next to a role's name and choose "Edit roles…" at the bottom. A change to a built-in role is saved as your copy, and the original can be restored. An app update does not change your copies or your own roles. With Gemini, two built-in roles also get a failure analysis (see [A consilium in progress](04-consilium.md#how-participants-work-in-the-first-round)). It goes only with their original instruction: once you change it, Gemini follows your text without this analysis.

In the same place you can choose an **icon** for the role. The search above the grid finds icons by a word. A role without a chosen icon gets a fitting one by itself.

### Your own panels

A panel is a saved line-up: the participants with their roles and models, the moderator and the default depth. The scenario, the number of rounds and the other settings from the scenario menu are saved with it.

**Save the current line-up.** Change the participants in the line-up menu. As soon as the line-up differs from the chosen panel, a "Line-up changed" bar appears at the bottom of the menu: "Reset" brings the panel's line-up back, and "Save as a panel…" opens the save form. There you can give it a name and change any seat, the moderator or the depth. "Save panel" adds it to your panels, and "Only for this run" applies the changes to the current question only. If a space is open, the panel can be offered in it: it then comes first in the list and has a button under the question box.

**Choose a panel.** Panels are chosen from the list at the top of the line-up menu: "My panels" come first, then the "Built-in" ones. A saved panel works both for an ordinary question and for [a consilium on a schedule](07-sessions.md#a-consilium-on-a-schedule).

**The "Participant panels" page** opens from "All panels" at the top of the line-up menu or from **Settings › General**. The question you typed and the changed line-up are not lost: they wait on the home screen until you send the question or close the app. It shows how many times each of your panels was run, and there you can change, rename or delete a panel. Built-in panels do not change, but you can make a copy of one.

<img src="img/panels.webp" width="640" alt="The participant panels page: your own and built-in panels, the form with the line-up, the moderator and the depth">

- **Import from YAML** adds a panel from a file. If the file has a mistake, Consilium shows what is wrong and changes nothing. If the name is already taken, the new panel gets a number.
- **An agent is not connected.** The panel stays, with a warning and a link to the agent settings next to it.
- **Changing or deleting a panel** does not affect old chats and series: they keep the line-up they were created with.
- **The run counter** counts consiliums started with the panel's own line-up, including the runs of a series. Branches, one-off changes to the line-up and chats made before this feature appeared are not counted.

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

> **Under the hood.** Line-ups and scenarios are stored as YAML presets. Your own roles live in `~/.config/consilium/roles`, your own panels in `~/.config/consilium/panels`. How to describe your own panel or scenario is explained in the [reference guide](../GUIDE.md#panels).
