# 5. Deep Research

[← Contents](README.md) · [Українська](../../uk/user/05-deep-research.md)

Deep Research is a long stage before round 1. The chosen participants research the question on their own and write a **dossier** with sources, and only then take positions.

## How to turn it on

In the scenario menu turn on "Deep Research" and choose which participants will research. This adds roughly 10–25 minutes. If several participants run on one provider, its name is followed by the initials of the role, for example "Gemini · AN" for the analyst.

While the research runs, the chat shows each participant's step (splitting the question into sub-questions, searching and reading sources, writing the dossier), how many sources were found and how many searches were made.

<img src="img/research.webp" width="640" alt="Deep Research cards of three participants with their steps and search counts">

## What changes

- Depth is turned off: answers are not cut, and each participant reads and discusses the dossiers in full.
- The other participants get the dossiers in the first critique round, and so does the moderator.
- The moderator writes a fuller report.
- Dossiers open from the report in a separate window, with contents, the research steps and sources. "Research steps" lists the subtopics the participant split the work into for its researchers (with each one's steps and time where known), and below them one line with the number of web searches, opened pages and files read. The right column scrolls separately from the dossier.

## Limits

Research spends subscription limits quickly. If any researcher has already used more than half of their 5-hour limit, Consilium warns you before the start and offers to run without research.

> **Under the hood.** All three agents research by the same method. First the question is split into sub-questions, then each goes through a "search and read" loop, sources are rated, and gaps are marked honestly. Claude researches in a separate session with a team of helper researchers that only read. Each dossier is saved in the session folder as `research/<participant>.md`.
